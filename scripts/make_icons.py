#!/usr/bin/env python3
"""Генерирует иконку приложения (эмблема отряда «Гранит») для всех плотностей mipmap."""
import math
import os
import sys

from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RES = os.path.join(ROOT, "android-wrapper", "res")
SIZES = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}


def emblem(size: int) -> Image.Image:
    s = size * 4  # суперсэмплинг
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # фон — тёмная сталь со скруглением
    r = int(s * 0.2)
    d.rounded_rectangle([0, 0, s - 1, s - 1], radius=r, fill=(28, 33, 38, 255))
    # вертикальный градиент
    grad = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    gd = ImageDraw.Draw(grad)
    for y in range(s):
        a = int(70 * (1 - y / s))
        gd.line([(0, y), (s, y)], fill=(90, 105, 115, a))
    mask = Image.new("L", (s, s), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, s - 1, s - 1], radius=r, fill=255)
    img = Image.composite(Image.alpha_composite(img, grad), img, mask)
    d = ImageDraw.Draw(img)

    cx, cy = s / 2, s * 0.52
    # щит
    w, h = s * 0.56, s * 0.66
    top = cy - h / 2
    pts = [
        (cx - w / 2, top), (cx + w / 2, top),
        (cx + w / 2, top + h * 0.55), (cx, top + h), (cx - w / 2, top + h * 0.55),
    ]
    d.polygon(pts, fill=(52, 60, 66, 255), outline=(176, 150, 92, 255), width=max(2, s // 48))
    # шеврон
    t = s * 0.07
    for i, col in enumerate([(186, 64, 44, 255), (176, 150, 92, 255)]):
        yy = top + h * (0.30 + i * 0.2)
        d.polygon([
            (cx - w * 0.36, yy), (cx, yy + h * 0.16), (cx + w * 0.36, yy),
            (cx + w * 0.36, yy + t), (cx, yy + h * 0.16 + t), (cx - w * 0.36, yy + t),
        ], fill=col)
    # звезда сверху
    sr = s * 0.07
    sx, sy = cx, top + h * 0.15
    star = []
    for k in range(10):
        ang = -math.pi / 2 + k * math.pi / 5
        rr = sr if k % 2 == 0 else sr * 0.45
        star.append((sx + rr * math.cos(ang), sy + rr * math.sin(ang)))
    d.polygon(star, fill=(214, 190, 128, 255))
    img = img.filter(ImageFilter.SMOOTH)
    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    for dens, px in SIZES.items():
        out_dir = os.path.join(RES, f"mipmap-{dens}")
        os.makedirs(out_dir, exist_ok=True)
        emblem(px).save(os.path.join(out_dir, "ic_launcher.png"))
    # иконка для веба / PWA
    pub = os.path.join(ROOT, "public")
    os.makedirs(pub, exist_ok=True)
    emblem(192).save(os.path.join(pub, "icon-192.png"))
    emblem(512).save(os.path.join(pub, "icon-512.png"))
    print("icons ok", file=sys.stderr)


if __name__ == "__main__":
    main()
