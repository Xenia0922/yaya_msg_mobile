"""
统一生成原生开屏 logo 与 launcher 图标，全部源自 assets/logo.jpg。

- 圆角算法：与原生 ContinuousRoundRect.kt 完全同源的 Apple iOS G2 连续曲率超椭圆
  （每角 3 段三次贝塞尔曲线，EXTENDED_FRACTION=2/3，ARC_FRACTION=0.5，r=22.37% Apple Icon 网格比例），
  4× 超采样抗锯齿。
- 开屏 splashscreen_logo.png / logo-rounded.png / splash-icon.png / legacy ic_launcher*.png：
  frac=1.0（铺满），真 iOS 连续曲率超椭圆透明外框。
- Android 自适应图标：
  - ic_launcher_background_img.png：从原图四角采样的柔粉-浅蓝无缝渐变背景。
  - ic_launcher_foreground.png：在 Android 108dp 安全区内居中（frac=0.76），
    以连续曲率遮罩柔和羽化 alpha，并与背景渐变 RGB 融合（零灰边），兼容各厂商桌面遮罩。
"""
import glob
import math
import os
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "assets", "logo.jpg")

# Apple iOS App Icon 标准连续曲率圆角半径比（229 / 1024 ≈ 0.2237）
IOS_ICON_RADIUS_RATIO = 0.2237

# ─── Apple CoreAnimation / ContinuousRoundRect.kt 同源 G2 连续曲率求解器 ───
_SQRT_2 = math.sqrt(2.0)
_FRAC_1_SQRT_2 = 1.0 / _SQRT_2
_FRAC_PI_4 = math.pi / 4.0
_EXTENDED_FRACTION = 2.0 / 3.0
_ARC_FRACTION = 0.5

_THETA = (1.0 - _ARC_FRACTION) * _FRAC_PI_4
_COS = math.cos(_THETA)
_SIN = math.sin(_THETA)
_COT = 1.0 / math.tan(_THETA)
_COS2 = _COS * _COS
_SIN2 = _SIN * _SIN
_COS3 = _COS2 * _COS
_SIN3 = _SIN2 * _SIN

_K0 = (
    ((_SQRT_2 - _COS * 6.0 + _COS2 * 8.485281374238571 - _COS3 * 4.0) * 27.0 * _COT)
    + (
        _SIN
        * 2.0
        * (
            (((_SQRT_2 - _SIN * 2.0) * 2.0) * _SIN3 - 9.0)
            + (_COS * 2.8284271247461903) * (_SIN2 + 9.0)
            - (_COS2 * 2.0) * ((_SIN2 * 2.0) + 9.0)
        )
    )
)
_K1 = (
    (((_COS * 1.6568542494923806 - 0.5857864376269049) + _COS2 * -1.1715728752538097) * -81.0 * _COT)
    - (
        _SIN
        * 4.0
        * (
            (_SIN3 * 1.4142135623730951 + 3.727922061357857)
            + (_COS * -0.5857864376269049) * (_SIN2 + 9.0)
        )
    )
)
_K2 = (
    (((_COS * -0.3431457505076194 + 0.24264068711928566) * 9.0 * _COT) + _SIN * -0.3431457505076194)
    * 9.0
)
_K3 = _COT * 2.7136367114850355


def _cbrt(x: float) -> float:
    return math.copysign(abs(x) ** (1.0 / 3.0), x)


def _solve_cubic_single(a: float, b: float, c: float, d: float) -> float:
    f = ((c * 3.0) / a - (b * b) / (a * a)) / 3.0
    g = (
        (((b * 2.0) * b * b) / ((a * a) * a))
        - ((9.0 * b * c) / (a * a))
        + ((d * 27.0) / a)
    ) / 27.0
    h = (g * g) / 4.0 + (f * f * f) / 27.0
    sh = math.sqrt(max(0.0, h))
    return _cbrt(-g / 2.0 + sh) + _cbrt(-g / 2.0 - sh) - b / (3.0 * a)


def _even_corner(t: float) -> list[float]:
    k = _EXTENDED_FRACTION * t
    kappa = _solve_cubic_single(_K3, _K2, _K1 + (-k) * 8.0 * _SIN3 * _SIN, _K0)
    x3 = (_SIN - _FRAC_1_SQRT_2) / kappa + _FRAC_1_SQRT_2
    y3 = (_FRAC_1_SQRT_2 - _COS) / kappa + 0.2928932188134524
    x2 = x3 - _COT * y3
    x1 = x2 - (kappa * 1.5 * y3 * y3) / _SIN3
    x0 = -k
    x6 = 1.0 - y3
    y6 = 1.0 - x3
    y7 = 1.0 - x2
    y8 = 1.0 - x1
    y9 = 1.0 - x0
    a = 1.5 * kappa
    g = _COS2 - _SIN2
    x36 = x6 - x3
    y36 = y6 - y3
    cc = -((_COS * y36) - (_SIN * x36))
    lam = (-g + math.sqrt(max(0.0, (g * g) - (4.0 * a * cc)))) / (2.0 * a)
    x4 = _COS * lam + x3
    y4 = _SIN * lam + y3
    x7 = x6 - _SIN * lam
    y10 = y6 - _COS * lam
    return [
        x0, 0.0, x1, 0.0, x2, 0.0, x3, y3, x4, y4,
        x7, y10, x6, y6, 1.0, y7, 1.0, y8, 1.0, y9,
    ]


def _sample_cubic(
    p0: tuple[float, float],
    p1: tuple[float, float],
    p2: tuple[float, float],
    p3: tuple[float, float],
    steps: int = 40,
) -> list[tuple[float, float]]:
    pts: list[tuple[float, float]] = []
    for s in range(1, steps + 1):
        u = s / steps
        inv = 1.0 - u
        inv2 = inv * inv
        u2 = u * u
        b0 = inv2 * inv
        b1 = 3.0 * inv2 * u
        b2 = 3.0 * inv * u2
        b3 = u2 * u
        pts.append(
            (
                b0 * p0[0] + b1 * p1[0] + b2 * p2[0] + b3 * p3[0],
                b0 * p0[1] + b1 * p1[1] + b2 * p2[1] + b3 * p3[1],
            )
        )
    return pts


def _append_corner_polygon(
    out: list[tuple[float, float]],
    pts: list[float],
    ox: float,
    oy: float,
    sx: float,
    sy: float,
    radius: float,
    steps: int = 40,
) -> None:
    cur = (ox + sx * pts[0] * radius, oy + sy * pts[1] * radius)
    out.append(cur)
    for seg in range(3):
        i = 2 + seg * 6
        c1 = (ox + sx * pts[i] * radius, oy + sy * pts[i + 1] * radius)
        c2 = (ox + sx * pts[i + 2] * radius, oy + sy * pts[i + 3] * radius)
        end = (ox + sx * pts[i + 4] * radius, oy + sy * pts[i + 5] * radius)
        out.extend(_sample_cubic(cur, c1, c2, end, steps=steps))
        cur = end


def build_ios_continuous_polygon(
    w: float,
    h: float,
    radius: float,
    offset_x: float = 0.0,
    offset_y: float = 0.0,
    steps: int = 40,
) -> list[tuple[float, float]]:
    """生成正方形/矩形的真 iOS G2 连续曲率超椭圆轮廓点集。"""
    r = min(radius, min(w, h) * 0.5)
    ext = r * _EXTENDED_FRACTION
    t = max(0.0, min(1.0, ((min(w, h) * 0.5) - r) / ext)) if ext > 0 else 0.0
    p = _even_corner(t)
    pr = [p[(9 - idx // 2) * 2 + (idx % 2)] for idx in range(20)]

    poly: list[tuple[float, float]] = []
    x_right = offset_x + w - r
    x_left = offset_x + r
    y_top = offset_y
    y_bottom = offset_y + h

    # Top-right -> Bottom-right -> Bottom-left -> Top-left (clockwise)
    _append_corner_polygon(poly, p, x_right, y_top, 1.0, 1.0, r, steps=steps)
    _append_corner_polygon(poly, pr, x_right, y_bottom, 1.0, -1.0, r, steps=steps)
    _append_corner_polygon(poly, p, x_left, y_bottom, -1.0, -1.0, r, steps=steps)
    _append_corner_polygon(poly, pr, x_left, y_top, -1.0, 1.0, r, steps=steps)
    return poly


def make_continuous_mask(
    size: int,
    radius_ratio: float = IOS_ICON_RADIUS_RATIO,
    inset: int = 0,
    aa: int = 4,
) -> Image.Image:
    """渲染 4× 超采样抗锯齿的真 iOS 连续曲率超椭圆 Alpha 遮罩。"""
    hi = size * aa
    inset_hi = inset * aa
    box = hi - 2 * inset_hi
    r_hi = max(1.0, box * radius_ratio)
    mask_hi = Image.new("L", (hi, hi), 0)
    poly = build_ios_continuous_polygon(
        float(box),
        float(box),
        r_hi,
        offset_x=float(inset_hi),
        offset_y=float(inset_hi),
        steps=44,
    )
    ImageDraw.Draw(mask_hi).polygon(poly, fill=255)
    return mask_hi.resize((size, size), Image.LANCZOS)


def make_corner_gradient(src_rgb: Image.Image, size: int) -> Image.Image:
    """从源图内缩四角采样，生成无缝平滑的双线性渐变画布。"""
    w, h = src_rgb.size
    m = max(4, min(w, h) // 10)
    tl = src_rgb.getpixel((m, m))
    tr = src_rgb.getpixel((w - 1 - m, m))
    bl = src_rgb.getpixel((m, h - 1 - m))
    br = src_rgb.getpixel((w - 1 - m, h - 1 - m))
    tiny = Image.new("RGB", (2, 2))
    tiny.putdata([tl, tr, bl, br])
    return tiny.resize((size, size), Image.BICUBIC).convert("RGBA")


def make_rounded(src_rgba: Image.Image, size: int, frac: float, tile=None) -> Image.Image:
    """在 size×size 画布中央放置 frac*size 的真 iOS 连续曲率超椭圆 logo（4x 超采样）。"""
    canvas_color = tile if tile is not None else (0, 0, 0, 0)
    canvas = Image.new("RGBA", (size, size), canvas_color)
    L = int(round(size * frac))
    w, h = src_rgba.size
    s = min(w, h)
    left, top = (w - s) // 2, (h - s) // 2
    sq = src_rgba.crop((left, top, left + s, top + s)).resize((L, L), Image.LANCZOS)
    mask = make_continuous_mask(L, radius_ratio=IOS_ICON_RADIUS_RATIO, inset=0, aa=4)
    offset = (size - L) // 2
    canvas.paste(sq, (offset, offset), mask)
    return canvas


def make_adaptive_foreground(src_rgba: Image.Image, size: int, frac: float = 0.76) -> Image.Image:
    """在 108dp 自适应前景画布内居中放置 logo；用原图四角渐变作底色并以连续曲率柔和羽化 alpha，
    避免透明通道与黑色 RGB 预乘产生灰边，实现与背景图的零接缝融合。"""
    bg = make_corner_gradient(src_rgba.convert("RGB"), size)
    L = int(round(size * frac))
    w, h = src_rgba.size
    s = min(w, h)
    left, top = (w - s) // 2, (h - s) // 2
    sq = src_rgba.crop((left, top, left + s, top + s)).resize((L, L), Image.LANCZOS)

    feather = max(2, int(round(L * 0.08)))
    inner_mask = make_continuous_mask(L, radius_ratio=IOS_ICON_RADIUS_RATIO, inset=feather, aa=4)
    inner_mask = inner_mask.filter(ImageFilter.GaussianBlur(radius=max(1.0, feather * 0.55)))

    offset = (size - L) // 2
    rgb_layer = bg.copy()
    rgb_layer.paste(sq, (offset, offset), inner_mask)

    full_alpha = Image.new("L", (size, size), 0)
    full_alpha.paste(inner_mask, (offset, offset))
    rgb_layer.putalpha(full_alpha)
    return rgb_layer


def main() -> None:
    src = Image.open(SRC).convert("RGBA")
    src_rgb = src.convert("RGB")
    # 同步 assets 派生图
    src.resize((1024, 1024), Image.LANCZOS).save(os.path.join(ROOT, "assets", "icon.png"))
    make_rounded(src, 1024, 1.0).save(os.path.join(ROOT, "assets", "splash-icon.png"))
    make_rounded(src, 512, 1.0).save(os.path.join(ROOT, "assets", "logo-rounded.png"))
    make_adaptive_foreground(src, 1024, 0.76).save(
        os.path.join(ROOT, "assets", "adaptive-icon.png")
    )

    # 开屏：铺满，真 iOS 连续曲率超椭圆透明外框
    for path in sorted(
        glob.glob(os.path.join(ROOT, "android/app/src/main/res/drawable-*", "splashscreen_logo.png"))
    ):
        size = Image.open(path).size[0]
        out = make_rounded(src, size, 1.0, tile=None)
        out.save(path)
        print(f"wrote {os.path.relpath(path, ROOT)} {size}x{size} splash (iOS squircle)")

    # launcher legacy：铺满，真 iOS 连续曲率超椭圆透明外框
    for name in ("ic_launcher.png", "ic_launcher_round.png"):
        for path in sorted(glob.glob(os.path.join(ROOT, "android/app/src/main/res/mipmap-*", name))):
            size = Image.open(path).size[0]
            out = make_rounded(src, size, 1.0, tile=None)
            out.save(path)
            print(f"wrote {os.path.relpath(path, ROOT)} {size}x{size} legacy (iOS squircle)")

    # 自适应图标背景与前景（安全区居中 + 连续曲率羽化无缝融合）
    for path in sorted(
        glob.glob(
            os.path.join(ROOT, "android/app/src/main/res/mipmap-*", "ic_launcher_background_img.png")
        )
    ):
        size = Image.open(path).size[0]
        bg = make_corner_gradient(src_rgb, size)
        bg.save(path)
        print(f"wrote {os.path.relpath(path, ROOT)} {size}x{size} adaptive-bg")

    for path in sorted(
        glob.glob(
            os.path.join(ROOT, "android/app/src/main/res/mipmap-*", "ic_launcher_foreground.png")
        )
    ):
        size = Image.open(path).size[0]
        fg = make_adaptive_foreground(src, size, 0.76)
        fg.save(path)
        print(f"wrote {os.path.relpath(path, ROOT)} {size}x{size} adaptive-fg (iOS squircle)")


if __name__ == "__main__":
    main()
