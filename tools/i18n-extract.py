#!/usr/bin/env python3
"""
把界面里的中文文案换成 t('中文原文')，并把原文收集成词条。

设计取舍：key 直接用中文原文，不另起 theme.title 这类代号。
理由：替换是机械的、可回滚的，且 i18next 在 en 缺词条时会原样返回 key（还是中文），
不会出现 "settings.theme.title" 这种裸露的 key 掉到界面上。
"""
import re, sys, json, os

CJK = re.compile(r'[\u4e00-\u9fa5]')
# 纯文案：只允许中文、全角标点、ASCII 标点、数字、空格、少量符号；不能有 ${ 或反引号变量
ALLOWED_TAIL = re.compile(r'^[^A-Za-z_$<>{}]*$')

def is_plain(text: str) -> bool:
    if not CJK.search(text): return False
    if '${' in text or '&' in text: return False
    # 去掉中文后，剩下的不能出现像变量名/标签的东西
    rest = CJK.sub('', text)
    return bool(ALLOWED_TAIL.match(rest))

def process(path, dry=True):
    src = open(path, encoding='utf-8').read()
    if 'useTranslation' not in src and not path.endswith('i18n.ts'):
        return None
    found = set()
    # 只在组件函数体内替换：模块级常量里没有 t，替换了就是编译错误
    m = re.search(r'\n(export default function|export function)\s+\w+[\s\S]*?\n\s*const \{[^}]*\bt\b[^}]*\} = useTranslation', src)
    if not m:
        return None
    cut = m.end()
    head, body = src[:cut], src[cut:]
    out = body

    # 1) JSX 文本节点 > 文案 <
    def jsx_text(m):
        t = m.group(1).strip()
        if is_plain(t) and not t.startswith('{'):
            found.add(t)
            return '>' + '{t(' + json.dumps(t, ensure_ascii=False) + ')}' + '<'
        return m.group(0)
    out = re.sub(r'>([^<>{}\n]*[\u4e00-\u9fa5][^<>{}\n]*)<', jsx_text, out)

    # 2) JSX 属性 ="文案"
    def jsx_attr(m):
        name, val = m.group(1), m.group(2)
        if is_plain(val):
            found.add(val)
            return f'{name}={{t({json.dumps(val, ensure_ascii=False)})}}'
        return m.group(0)
    out = re.sub(r'\b(title|placeholder|label|ariaLabel|aria-label|alt|hint)="([^"]*[\u4e00-\u9fa5][^"]*)"', jsx_attr, out)

    # 3) 字符串字面量 '文案'
    def lit(m):
        val = m.group(1)
        if not is_plain(val): return m.group(0)
        # 已经是 t('...') 里的就别套第二次
        start = m.start()
        before = out[max(0, start-3):start]
        if before.endswith('t(') or before.endswith("t('"):
            return m.group(0)
        found.add(val)
        return 't(' + json.dumps(val, ensure_ascii=False) + ')'
    lines = out.split('\n')
    new_lines = []
    for ln in lines:
        if re.match(r'\s*(import|export \* from)\b', ln) or ln.strip().startswith('//') or ln.strip().startswith('*'):
            new_lines.append(ln); continue
        new_lines.append(re.sub(r"'([^'\n]*[\u4e00-\u9fa5][^'\n]*)'", lit, ln))
    out = '\n'.join(new_lines)
    return head + out, found

if __name__ == '__main__':
    if sys.argv[1] == '--collect':
        out = {}
        for target in sys.argv[2:]:
            res = process(target, dry=True)
            if not res: continue
            _, found = res
            out.update({k: k for k in found})
        print(json.dumps(out, ensure_ascii=False, indent=1))
        sys.exit(0)
    target = sys.argv[1]
    dry = '--write' not in sys.argv
    res = process(target, dry)
    if not res:
        print('跳过（没有 useTranslation）', target); sys.exit(0)
    out, found = res
    print(f'{target}: 命中 {len(found)} 条')
    for f in sorted(found, key=len, reverse=True)[:8]:
        print('   ·', f[:60])
    if not dry:
        open(target, 'w', encoding='utf-8').write(out)
        print('  已写入')
