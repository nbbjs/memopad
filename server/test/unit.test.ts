/**
 * 纯函数（v1.9）
 * ------------------------------------------------------------------
 * 这些函数没有 IO，但被很多东西依赖：标题派生决定了双链能不能匹配上、
 * cron 解析决定了定时备份半夜跑不跑、版本比较决定了插件升级是覆盖还是 409。
 * 它们的错法都很安静——不报错，只是结果不对，所以值得单测。
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { htmlToText, deriveTitle } from '../src/lib/text.js'
import { tokenizeQuery, snippetOf } from '../src/search.js'
import { parseCron, matchCron, minuteKey } from '../src/lib/cron.js'
import { compareVersion } from '../src/plugins/installer.js'
import { parseWikiTitles } from '../src/links.js'
import { normalizeTagName } from '../src/routes/tags.js'

describe('htmlToText / deriveTitle', () => {
  test('HTML → 纯文本：去标签、br 与块尾换行、实体还原、空白折叠', () => {
    const html = '<h2>标题</h2><p>第一段 &amp; 第二句</p><p>a<br>b</p>'
    const text = htmlToText(html)
    assert.equal(text, '标题\n第一段 & 第二句\na\nb')

    assert.equal(htmlToText('<script>alert(1)</script><style>p{}</style>正文'), '正文',
      'script/style 的内容不能混进检索文本')
    assert.equal(htmlToText('<p>&nbsp;&lt;tag&gt;&quot;x&quot;&#39;</p>'), '<tag>"x"\'')
    assert.equal(htmlToText('<p>a     b</p>'), 'a b', '连续空格折叠成一个')
    assert.equal(htmlToText('<p></p>\n\n\n<p>x</p>'), 'x')
    assert.equal(htmlToText(''), '')
  })

  test('deriveTitle：给了就用（截 120），没给取首行，空内容给空串', () => {
    assert.equal(deriveTitle('手写标题', '正文首行'), '手写标题')
    assert.equal(deriveTitle('  ', '  第一行  \n第二行'), '第一行', '空白标题等于没给')
    assert.equal(deriveTitle('', ''), '')
    assert.equal(deriveTitle('x'.repeat(200), '').length, 120)
    // 首行超长也截断：标题字段要能塞进列表卡片
    assert.equal(deriveTitle('', 'y'.repeat(300)).length, 120)
  })
})

describe('tokenizeQuery / snippetOf', () => {
  test('切词：空白与全角空格都算分隔，去重、转小写、丢空', () => {
    assert.deepEqual(tokenizeQuery('Docker  镜像'), ['docker', '镜像'])
    assert.deepEqual(tokenizeQuery('备份\u3000恢复'), ['备份', '恢复'])
    assert.deepEqual(tokenizeQuery('a A a'), ['a'])
    assert.deepEqual(tokenizeQuery('   '), [])
    assert.deepEqual(tokenizeQuery(''), [])
  })

  test('摘要：命中词附近开窗，窗口以前加省略号；没命中就从头截', () => {
    const long = 'a'.repeat(500) + '关键词' + 'b'.repeat(500)
    const cut = snippetOf(long, ['关键词'], 100)
    assert.ok(cut.includes('关键词'))
    assert.ok(cut.startsWith('…'), '从中间开窗要标省略号')
    assert.ok(cut.length <= 101, '宽度 100 + 一个省略号')

    assert.equal(snippetOf('短文本', ['不存在']), '短文本')
    assert.equal(snippetOf('短文本', []), '短文本')
    assert.equal(snippetOf('', ['x']), '')
    // 命中在开头时不该加省略号
    assert.equal(snippetOf('关键词在开头', ['关键词'], 50), '关键词在开头')
    // 多词取最靠前那个
    assert.ok(snippetOf('a'.repeat(50) + '甲' + 'b'.repeat(50) + '乙', ['乙', '甲'], 40).includes('甲'))
  })
})

describe('cron 解析与匹配', () => {
  test('5 段 + 范围校验：非法表达式当注册时就抛', () => {
    assert.throws(() => parseCron('* * * *'), /5 段/)
    assert.throws(() => parseCron('60 * * * *'), /超出范围/)
    assert.throws(() => parseCron('* * * * 8'), /超出范围/)
    assert.throws(() => parseCron('*/0 * * * *'), /步长/)
    assert.throws(() => parseCron('a * * * *'), /数值非法/)
  })

  test('步长、区间、列表都按 cron 老规矩展开', () => {
    assert.deepEqual([...parseCron('*/15 * * * *').minute].sort((a, b) => a - b), [0, 15, 30, 45])
    assert.deepEqual([...parseCron('10-12 * * * *').minute].sort((a, b) => a - b), [10, 11, 12])
    assert.deepEqual([...parseCron('1,5,9 * * * *').minute].sort((a, b) => a - b), [1, 5, 9])
    // 周里 7 等于 0（周日），两种写法都收
    assert.deepEqual([...parseCron('0 0 * * 7').weekday], [0])
    assert.deepEqual([...parseCron('0 0 * * 0').weekday], [0])
  })

  test('匹配：分钟/小时/月都要对上；日与周同时指定取"或"（cron 传统语义）', () => {
    const at = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo - 1, d, h, mi, 0, 0)

    const daily = parseCron('0 9 * * *')
    assert.equal(matchCron(daily, at(2026, 12, 15, 9, 0)), true)
    assert.equal(matchCron(daily, at(2026, 12, 15, 9, 1)), false)
    assert.equal(matchCron(daily, at(2026, 12, 15, 10, 0)), false)

    // 2026-12-14 是周一、2027-01-01 是周五且是 1 号
    const mixed = parseCron('0 9 1 * 1')
    assert.equal(matchCron(mixed, at(2026, 12, 14, 9, 0)), true, '周一命中')
    assert.equal(matchCron(mixed, at(2027, 1, 1, 9, 0)), true, '1 号命中')
    assert.equal(matchCron(mixed, at(2026, 12, 15, 9, 0)), false, '周二且不是 1 号')

    // 月限制生效
    const monthly = parseCron('0 3 1 6 *')
    assert.equal(matchCron(monthly, at(2026, 6, 1, 3, 0)), true)
    assert.equal(matchCron(monthly, at(2026, 7, 1, 3, 0)), false)
  })

  test('minuteKey：同一分钟同一个键，跨分钟就变（定时任务靠它去重）', () => {
    assert.equal(minuteKey(new Date(2026, 11, 15, 9, 0, 0)), minuteKey(new Date(2026, 11, 15, 9, 0, 59)))
    assert.notEqual(minuteKey(new Date(2026, 11, 15, 9, 0, 0)), minuteKey(new Date(2026, 11, 15, 9, 1, 0)))
  })
})

describe('compareVersion / parseWikiTitles / normalizeTagName', () => {
  test('版本比较：按数字比，不按字符串比；v 前缀与多段都容错', () => {
    assert.equal(compareVersion('1.10.0', '1.9.9'), 1, '字符串比较会错成 1.10 < 1.9')
    assert.equal(compareVersion('1.9.9', '1.10.0'), -1)
    assert.equal(compareVersion('1.2.3', '1.2.3'), 0)
    assert.equal(compareVersion('v1.2', '1.2.0'), 0)
    assert.equal(compareVersion('1.2.3.4', '1.2.3'), 0, '只看前三段')
    assert.equal(compareVersion('0.21.0-fixed', '0.21.0'), 0, '后缀不影响')
  })

  test('[[标题]] 解析：去重、跳过空、上限 200', () => {
    assert.deepEqual(parseWikiTitles('见 [[甲]] 和 [[乙]]，再来一次 [[甲]]'), ['甲', '乙'])
    assert.deepEqual(parseWikiTitles('[[]] [[   ]]'), [])
    assert.deepEqual(parseWikiTitles('没有链接'), [])
    assert.deepEqual(parseWikiTitles('[[ 两边有空格 ]]'), ['两边有空格'])
    const many = Array.from({ length: 250 }, (_, i) => `[[t${i}]]`).join(' ')
    assert.equal(parseWikiTitles(many).length, 200, '防止恶意正文把边表撑爆')
  })

  test('标签名规范化：逗号断开、空白折叠、截 24 字、空给 null', () => {
    assert.equal(normalizeTagName('  工作  '), '工作')
    assert.equal(normalizeTagName('工作,生活'), '工作 生活', '逗号是前端的分隔符，不能留在名字里')
    assert.equal(normalizeTagName('a    b'), 'a b')
    assert.equal(normalizeTagName('x'.repeat(50))!.length, 24)
    assert.equal(normalizeTagName('   '), null)
    assert.equal(normalizeTagName(123 as any), null)
  })
})
