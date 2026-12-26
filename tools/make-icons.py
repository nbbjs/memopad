#!/usr/bin/env python3
"""从设计源图生成 MemoPad 全套图标（v2.0.3 起）。

为什么要这个脚本
------------------------------------------------------------------
源图是白底（1536×1536），方块本身是深灰蓝，但方块里的 M 和底部横线
**也是白色**——所以不能"把所有白像素抠掉"，那样会把 M 抠穿。
只能从四角做泛洪（连通域），只抠"与画面外边界连通的白"，M 被深色
包围，泛洪走不进去，自然保住。

顺带解决的问题：源图自带一层柔光投影，泛洪到的区域里如果按"离纯白多远"
给半透明，贴到深色界面上会变成一圈灰雾。这里直接二值化（<242 才算实体），
再内缩 1px 去掉边缘过渡白边，最后 0.6px 高斯补回抗锯齿。

用法
------------------------------------------------------------------
    python3 tools/make-icons.py            # 用默认源图
    python3 tools/make-icons.py 别的图.png

产出（全部覆盖写）
------------------------------------------------------------------
    fpk/app/ui/images/icon_{32,48,64,96,128,144,192,256,512}.png   飞牛桌面/应用中心（下划线旧档）
    fpk/app/ui/images/icon-{64,256}.png                          飞牛文档规定的命名（中划线）
    fpk/ICON.PNG (64)   fpk/ICON_256.PNG (256)                   安装器/桌面读的包图标
    web/public/icon-{32,96,144,192}.png / icon-512.png
    web/public/icon-{192,512}-maskable.png                       Android 自适应图标（80% 安全区）
    web/public/apple-touch-icon-180.png                          iOS
    web/public/favicon.ico (16/32/48)                            浏览器标签页
    web/public/icon.svg                                          （内嵌 512 PNG 的 SVG）

为什么 ICON.PNG 回到 64（2.3.10）：飞牛开发者文档里 ICON.PNG 是「小图标 64x64」，
ICON_256.PNG 是「大图标 256x256」，桌面/应用中心取图标走 app/ui/images/icon-{0}.png
（{0} 由系统替换成 64 / 256，官方示例文件名是 icon-64.png / icon-256.png）。
2.3.8 把 ICON.PNG 抬到 256 是偏离规范的，也补错命名（当时只出了下划线 icon_*.png）。
现在规范命名 + 旧下划线命名两套都出，ICON.PNG 严格 64。
"""
import base64
import io
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SRC = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "fpk" / "design" / "icon-source.png"

FN_SIZES = [32, 48, 64, 96, 128, 144, 192, 256, 512]


def cutout(src: Image.Image) -> Image.Image:
    """白底 → 透明底。四角泛洪，保住白色 M。"""
    im = src.convert("RGB")
    w, h = im.size
    work = im.copy()
    magic = (255, 0, 255)  # 哨兵色，原图里不存在
    for xy in [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)]:
        if work.getpixel(xy) != magic:
            # thresh=60：把圆角外的淡阴影一起吃掉，但不越过深色方块本体
            ImageDraw.floodfill(work, xy, magic, thresh=60)

    arr = np.asarray(work).astype(np.int16)
    is_out = (arr[:, :, 0] == 255) & (arr[:, :, 1] == 0) & (arr[:, :, 2] == 255)
    light = np.asarray(im).astype(np.float32).min(axis=2)

    # 外圈：<242 视为方块实体（含边缘抗锯齿），其余全透明
    alpha = np.where(is_out, np.where(light < 242, 255, 0), 255).astype(np.uint8)
    a = Image.fromarray(alpha, "L")
    a = a.filter(ImageFilter.MedianFilter(3))   # 只去源图白底上的零星噪点
    # v2.2.9：这里原来还有 MinFilter(3) 内缩 + GaussianBlur(0.6) 补边，
    # 等于把边缘主动磨了一遍 —— 真机上就是"图标发糊"的主因，已去掉；
    # 抗锯齿交给后面 1024 主图 → 各尺寸的 LANCZOS 缩放下采样。

    out = im.convert("RGBA")
    out.putalpha(a)
    return matt(out)


def matt(im: Image.Image) -> Image.Image:
    """把全透明像素的 RGB 垫成图标主色。

    为什么需要：Pillow 缩放 RGBA 时内部会预乘再反预乘，反预乘时除数为 0 的像素
    会被写成 (0,0,0,0)。肉眼看不出来，但**部分老渲染器 / 非预乘插值**在缩放时
    会把这块黑 RGB 混进边缘，表现为一圈黑边（在深色或彩色背景上特别明显）。
    垫成本体色就没有这个风险。
    """
    a = np.asarray(im)
    alpha = a[:, :, 3]
    if (alpha > 8).any():
        main = np.median(a[alpha > 200][:, :3], axis=0)
    else:
        main = np.array([102, 112, 132])
    out = a.copy()
    mask = alpha <= 8
    out[mask, 0:3] = main.astype(np.uint8)
    return Image.fromarray(out, "RGBA")


def rounded_mask(size: int, ratio: float, ss: int = 4) -> Image.Image:
    """圆角遮罩：4 倍超采样再缩，边缘才是干净的抗锯齿。"""
    big = Image.new("L", (size * ss, size * ss), 0)
    ImageDraw.Draw(big).rounded_rectangle(
        [0, 0, size * ss - 1, size * ss - 1], radius=int(size * ss * ratio), fill=255)
    return big.resize((size, size), Image.LANCZOS)


MASTER = 1024        # 主图边长：所有尺寸都从它缩一次，避免各缩各的、边缘糊成一团
CORNER_RATIO = 0.225  # 圆角 / 边长。飞牛桌面里其它应用差不多这个弧度


def rebuild(src: Image.Image) -> Image.Image:
    """按源图重建一张"纯色 + 硬边"的主图（v2.2.9）。

    为什么不再直接缩放源图：
      源图是一张带柔光投影、深色块上又有压缩噪点的位图。抠掉白底之后，
      那些噪点和灰雾跟着进了图标，缩到 96px 就糊成一片。
    做法：
      1. 裁到方块的实际边界（源图方块只占 74%，不裁就等于四周留白、图标缩水一圈）
      2. 三种颜色压平成纯色：底 #646E82 / 白 #FEFEFE / 橙 #FF7151
      3. 圆角按 CORNER_RATIO 重画，比源图的圆角更贴近飞牛桌面其它应用
      4. 之后所有尺寸都从这张主图缩放下采样
    """
    cut = cutout(src)
    arr = np.asarray(cut)
    ys, xs = np.where(arr[:, :, 3] > 24)
    if not len(xs):
        return cut
    box = (xs.min(), ys.min(), xs.max() + 1, ys.max() + 1)
    content = cut.crop(box).resize((MASTER, MASTER), Image.LANCZOS)

    a = np.asarray(content).astype(np.int32)
    lum = a[:, :, :3].mean(axis=2)
    orange = (a[:, :, 0] > 170) & (a[:, :, 1] < 160) & ((a[:, :, 0] - a[:, :, 2]) > 40)
    white = (lum > 215) & ~orange

    fg = np.zeros((MASTER, MASTER, 4), np.uint8)
    fg[white] = [254, 254, 254, 255]
    fg[orange] = [255, 113, 81, 255]
    fg_im = Image.fromarray(fg, "RGBA")
    # 源图方块自带一圈 1px 白轮廓（柔光投影内边），抠底后同样被判成"白"。
    # 圆角版被 mask 盖住看不出来，但 maskable 是满底色、下采样后那圈轮廓
    # 会变成一圈淡虚线框。开运算（先腐蚀后膨胀）只去细线，M 的笔画和横线够粗。
    alpha = fg_im.split()[3].filter(ImageFilter.MinFilter(5)).filter(ImageFilter.MaxFilter(5))
    # 图形边缘按主图尺度的亚像素柔一下，缩放后不会出现硬阶梯
    fg_im.putalpha(alpha.filter(ImageFilter.GaussianBlur(0.8)))

    base = Image.new("RGBA", (MASTER, MASTER), (100, 110, 130, 255))
    base.putalpha(rounded_mask(MASTER, CORNER_RATIO))
    base.alpha_composite(fg_im)

    # maskable 要"整块铺满"：不返回方片，直接给图形本身，由 maskable() 铺底色。
    # 用方片缩小贴会沿方片边界留一圈极淡的接缝，看着像虚线框。
    return base, fg_im


def resize(im: Image.Image, size: int) -> Image.Image:
    # 预乘 alpha 下采样：边缘不会混进"垫底色"，也就没有那圈灰边
    small = im.convert("RGBa").resize((size, size), Image.LANCZOS).convert("RGBA")
    small = matt(small)
    if size <= 64:
        # 小尺寸 Lanczos 会糊，轻微锐化让 M 的斜边在 32px 下也认得出
        small = small.filter(ImageFilter.UnsharpMask(radius=0.6, percent=90, threshold=2))
    return small


def maskable(fg: Image.Image, size: int, bg=(100, 110, 130, 255)) -> Image.Image:
    """Android 自适应图标：满底色 + 图形原比例居中。
    图形本身只占中间约 55%（x 23%~72%），落在 80% 安全区以内，
    所以不需要再缩，直接按整张铺满即可，避免任何方片边界接缝。"""
    canvas = Image.new("RGBA", (size, size), bg)
    canvas.alpha_composite(resize(fg, size))
    return canvas


def main() -> None:
    if not SRC.exists():
        sys.exit(f"找不到源图：{SRC}")
    base, fg_im = rebuild(Image.open(SRC))

    imgdir = ROOT / "fpk" / "app" / "ui" / "images"
    imgdir.mkdir(parents=True, exist_ok=True)
    for s in FN_SIZES:
        resize(base, s).save(imgdir / f"icon_{s}.png", optimize=True)
    # 飞牛文档规定的命名（中划线）：config 里 icon = "images/icon-{0}.png"，
    # 系统把 {0} 换成 64 / 256 后正好命中这两张
    for s in (64, 256):
        resize(base, s).save(imgdir / f"icon-{s}.png", optimize=True)

    # 安装器读的包图标（历史命名，大写 + .PNG）
    # 文档：ICON.PNG = 小图标 64x64，ICON_256.PNG = 大图标 256x256
    resize(base, 64).save(ROOT / "fpk" / "ICON.PNG", optimize=True)
    resize(base, 256).save(ROOT / "fpk" / "ICON_256.PNG", optimize=True)

    pub = ROOT / "web" / "public"
    for s_ in (32, 96, 144, 192):
        resize(base, s_).save(pub / f"icon-{s_}.png", optimize=True)
    resize(base, 512).save(pub / "icon-512.png", optimize=True)
    resize(base, 180).save(pub / "apple-touch-icon-180.png", optimize=True)
    # Android 装到桌面用（不带这份，多数启动器会把图标裁出白边或干脆不显示）
    maskable(fg_im, 192).save(pub / "icon-192-maskable.png", optimize=True)
    maskable(fg_im, 512).save(pub / "icon-512-maskable.png", optimize=True)
    # 有些浏览器只认 /favicon.ico，缺了标签页就是空白
    resize(base, 256).save(
        pub / "favicon.ico",
        format="ICO",
        sizes=[(16, 16), (32, 32), (48, 48)],
    )

    # icon.svg 内嵌 512 PNG：浏览器 favicon 两条都能吃，且不用维护两套图形
    buf = io.BytesIO()
    resize(base, 512).save(buf, format="PNG", optimize=True)
    b64 = base64.b64encode(buf.getvalue()).decode()
    (pub / "icon.svg").write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" '
        'viewBox="0 0 512 512">\n'
        "  <!-- 由 tools/make-icons.py 生成，勿手改 -->\n"
        f'  <image width="512" height="512" href="data:image/png;base64,{b64}"/>\n'
        "</svg>\n",
        encoding="utf-8",
    )

    print("图标已生成：")
    for s in FN_SIZES:
        p = imgdir / f"icon_{s}.png"
        print(f"  {p.relative_to(ROOT)}  {p.stat().st_size} B")
    for s in (64, 256):
        p = imgdir / f"icon-{s}.png"
        print(f"  {p.relative_to(ROOT)}  {p.stat().st_size} B")
    for p in [ROOT / "fpk/ICON.PNG", ROOT / "fpk/ICON_256.PNG",
              pub / "icon-32.png", pub / "icon-96.png", pub / "icon-144.png",
              pub / "icon-192.png", pub / "icon-512.png",
              pub / "icon-192-maskable.png", pub / "icon-512-maskable.png",
              pub / "apple-touch-icon-180.png", pub / "favicon.ico", pub / "icon.svg"]:
        print(f"  {p.relative_to(ROOT)}  {p.stat().st_size} B")


if __name__ == "__main__":
    main()
