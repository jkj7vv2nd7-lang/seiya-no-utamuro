#!/usr/bin/env python3
"""静夜の歌室の背景・和紙テクスチャ・アイコン・OG画像を手続き生成する。
外部素材は使わない。実行すれば assets/ と icon/og を再生成できる。
"""
import math, random
from PIL import Image, ImageDraw, ImageFilter

random.seed(20261218)

def backdrop(path="assets/study_backdrop.jpg", W=1600, H=900):
    img = Image.new("RGB", (W, H), (18, 25, 38))
    d = ImageDraw.Draw(img, "RGBA")
    # 壁のグラデーション
    for y in range(H):
        t = y / H
        r = int(18 + 14 * t); g = int(25 + 10 * t); b = int(38 - 6 * t)
        d.line([(0, y), (W, y)], fill=(r, g, b))
    # 奥の壁
    d.rectangle([W*0.24, H*0.14, W*0.78, H*0.72], fill=(32, 33, 36, 255))
    d.rectangle([W*0.24, H*0.14, W*0.78, H*0.72], outline=(12, 13, 16, 255), width=6)
    d.line([(W*0.24, H*0.30), (W*0.78, H*0.30)], fill=(16, 17, 20, 255), width=5)
    # 左右の障子（透視）
    for side in (0, 1):
        if side == 0:
            quad = [(0, H*0.06), (W*0.24, H*0.14), (W*0.24, H*0.72), (0, H*0.94)]
        else:
            quad = [(W, H*0.06), (W*0.78, H*0.14), (W*0.78, H*0.72), (W, H*0.94)]
        d.polygon(quad, fill=(52, 54, 56, 255))
        # 格子
        for i in range(1, 4):
            t = i / 4
            x1 = quad[0][0] + (quad[1][0]-quad[0][0]) * t
            y1 = quad[0][1] + (quad[1][1]-quad[0][1]) * t
            x2 = quad[3][0] + (quad[2][0]-quad[3][0]) * t
            y2 = quad[3][1] + (quad[2][1]-quad[3][1]) * t
            d.line([(x1, y1), (x2, y2)], fill=(20, 21, 24, 255), width=5)
        for i in range(1, 5):
            t = i / 5
            x1 = quad[0][0] + (quad[3][0]-quad[0][0]) * t
            y1 = quad[0][1] + (quad[3][1]-quad[0][1]) * t
            x2 = quad[1][0] + (quad[2][0]-quad[1][0]) * t
            y2 = quad[1][1] + (quad[2][1]-quad[1][1]) * t
            d.line([(x1, y1), (x2, y2)], fill=(20, 21, 24, 255), width=5)
    # 床
    d.polygon([(0, H*0.94), (W*0.24, H*0.72), (W*0.78, H*0.72), (W, H*0.94), (W, H), (0, H)],
              fill=(38, 36, 34, 255))
    # 机（手前）
    d.polygon([(W*0.18, H), (W*0.30, H*0.90), (W*0.72, H*0.90), (W*0.84, H)],
              fill=(16, 15, 14, 255))
    img = img.filter(ImageFilter.GaussianBlur(2))
    # 行灯の光（加算的なグロー）
    glow = Image.new("RGB", (W, H), (0, 0, 0))
    gd = ImageDraw.Draw(glow)
    cx, cy = W*0.40, H*0.60
    for r in range(420, 0, -6):
        a = int(120 * (1 - r/420) ** 2)
        gd.ellipse([cx-r, cy-r*0.82, cx+r, cy+r*0.82], fill=(a, int(a*0.62), int(a*0.28)))
    glow = glow.filter(ImageFilter.GaussianBlur(30))
    from PIL import ImageChops
    img = ImageChops.add(img, glow)
    d = ImageDraw.Draw(img, "RGBA")
    # 行灯本体
    lw, lh = 92, 128
    x0, y0 = cx-lw/2, cy-lh/2
    d.rounded_rectangle([x0, y0, x0+lw, y0+lh], radius=34, fill=(248, 196, 128, 255))
    d.rounded_rectangle([x0, y0, x0+lw, y0+lh], radius=34, outline=(120, 78, 40, 255), width=3)
    for i in range(1, 5):
        x = x0 + lw*i/5
        d.line([(x, y0+8), (x, y0+lh-8)], fill=(196, 138, 76, 200), width=2)
    for i in range(1, 4):
        y = y0 + lh*i/4
        d.line([(x0+6, y), (x0+lw-6, y)], fill=(196, 138, 76, 160), width=2)
    d.ellipse([cx-26, y0-10, cx+26, y0+8], fill=(90, 60, 34, 255))
    d.ellipse([cx-30, y0+lh-6, cx+30, y0+lh+10], fill=(70, 46, 26, 255))
    # 紙の粒子
    px = img.load()
    for _ in range(26000):
        x = random.randrange(W); y = random.randrange(H)
        r, g, b = px[x, y]
        n = random.randint(-7, 7)
        px[x, y] = (max(0, min(255, r+n)), max(0, min(255, g+n)), max(0, min(255, b+n)))
    # 周辺減光
    vig = Image.new("L", (W, H), 0)
    vd = ImageDraw.Draw(vig)
    vd.ellipse([-W*0.25, -H*0.35, W*1.25, H*1.35], fill=255)
    vig = vig.filter(ImageFilter.GaussianBlur(160))
    black = Image.new("RGB", (W, H), (4, 6, 10))
    img = Image.composite(img, black, vig)
    img.save(path, quality=86)
    print(path, img.size)

def washi(path="assets/washi_texture.jpg", S=512):
    img = Image.new("RGB", (S, S), (232, 226, 212))
    px = img.load()
    for y in range(S):
        for x in range(S):
            n = random.randint(-9, 9) + int(6*math.sin(x*0.11+y*0.03))
            px[x, y] = (232+n, 226+n, 212+n)
    d = ImageDraw.Draw(img, "RGBA")
    for _ in range(900):  # 繊維
        x = random.randrange(S); y = random.randrange(S)
        ln = random.randint(6, 26); ang = random.uniform(0, math.pi)
        d.line([(x, y), (x+ln*math.cos(ang), y+ln*math.sin(ang))],
               fill=(255, 252, 244, random.randint(28, 70)), width=1)
    img = img.filter(ImageFilter.GaussianBlur(0.6))
    img.save(path, quality=88)
    print(path, img.size)

def icon(path, S):
    img = Image.new("RGB", (S, S), (18, 25, 38))
    d = ImageDraw.Draw(img, "RGBA")
    m = S*0.07
    d.rounded_rectangle([m, m, S-m, S-m], radius=S*0.14, outline=(194, 163, 120, 160), width=max(2, S//90))
    cx, cy, r = S*0.46, S*0.46, S*0.21
    for rr in range(int(r*2.6), 0, -4):
        a = int(90*(1-rr/(r*2.6))**2)
        d.ellipse([cx-rr, cy-rr, cx+rr, cy+rr], fill=(223, 179, 118, a))
    d.ellipse([cx-r, cy-r, cx+r, cy+r], fill=(223, 179, 118, 255))       # 月
    d.ellipse([cx-r*0.35, cy-r*1.18, cx+r*1.65, cy+r*0.82], fill=(18, 25, 38, 255))  # 欠け
    sx, sy, ss = S*0.60, S*0.60, S*0.20
    d.rounded_rectangle([sx, sy, sx+ss, sy+ss], radius=S*0.03, outline=(185, 107, 82, 255), width=max(2, S//70))
    d.ellipse([sx+ss*0.36, sy+ss*0.36, sx+ss*0.64, sy+ss*0.64], fill=(185, 107, 82, 255))
    img.save(path)
    print(path, img.size)

if __name__ == "__main__":
    import os
    os.makedirs("assets", exist_ok=True)
    backdrop()
    washi()
    for s in (180, 192, 512):
        icon(f"icon-{s}.png", s)
    # OG は背景を 1200x630 に切り出す
    bg = Image.open("assets/study_backdrop.jpg")
    w, h = bg.size
    th = int(w*630/1200)
    bg.crop((0, (h-th)//2, w, (h-th)//2+th)).resize((1200, 630)).save("og.jpg", quality=88)
    print("og.jpg (1200, 630)")
