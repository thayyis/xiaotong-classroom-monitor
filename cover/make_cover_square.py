# -*- coding: utf-8 -*-
"""生成 1:1 方版公众号封面（分享卡片用）。"""
import os
from PIL import Image, ImageDraw, ImageFont

BASE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(BASE, "A_premium_technology_magazine__2026-12-18T15-06-09.png")
OUT = os.path.join(BASE, "公众号封面_课堂行为智能监测_方版1x1.png")
FONT_BD = r"C:\Windows\Fonts\msyhbd.ttc"
FONT_RG = r"C:\Windows\Fonts\msyh.ttc"

img = Image.open(SRC).convert("RGB")
W0, H0 = img.size
# 裁一个偏右的 1:1 区域，包含人物；左侧留出标题空间
side = int(H0 * 0.92)
left = int(W0 * 0.30)
top = int(H0 * 0.03)
img = img.crop((left, top, left + side, top + side))
W, H = img.size

# 自上而下的暗化渐变，保证上半部标题可读
ov = Image.new("RGBA", (W, H), (0, 0, 0, 0))
od = ImageDraw.Draw(ov)
for y in range(H):
    t = 1 - y / (H * 0.72)
    if t > 0:
        od.line([(0, y), (W, y)], fill=(6, 10, 14, int(175 * (t ** 1.2))))
img = Image.alpha_composite(img.convert("RGBA"), ov).convert("RGB")
d = ImageDraw.Draw(img)
TEAL, INK, INK2 = (45, 212, 191), (233, 240, 247), (154, 171, 189)

def fit(text, path, target_w, size, min_size=18):
    while size > min_size:
        f = ImageFont.truetype(path, size)
        if d.textlength(text, font=f) <= target_w: return f
        size -= 2
    return ImageFont.truetype(path, min_size)

tx = int(W * 0.075)
y = int(H * 0.10)
d.text((tx, y), "AI 课堂辅助 · 本地离线", font=ImageFont.truetype(FONT_RG, int(H * 0.035)), fill=TEAL)
y += int(H * 0.085)
f1 = fit("课堂行为", FONT_BD, int(W * 0.85), int(H * 0.135))
f2 = fit("智能监测", FONT_BD, int(W * 0.85), int(H * 0.135))
d.text((tx, y), "课堂行为", font=f1, fill=INK)
d.text((tx, y + int(H * 0.135)), "智能监测", font=f2, fill=INK)
ly = y + int(H * 0.135) + f2.size + int(H * 0.02)
d.rounded_rectangle([tx, ly, tx + int(H * 0.09), ly + max(3, int(H * 0.008))], radius=3, fill=TEAL)
subf = fit("实时识别 · 圈注留证 · 视频不出本机", FONT_RG, int(W * 0.86), int(H * 0.05))
d.text((tx, ly + int(H * 0.035)), "实时识别 · 圈注留证 · 视频不出本机", font=subf, fill=INK2)
bf = fit("希沃一体机版 · 双击即用 · 无需联网", FONT_RG, int(W * 0.86), int(H * 0.038))
d.text((tx, H - int(H * 0.10)), "希沃一体机版 · 双击即用 · 无需联网", font=bf, fill=(120, 140, 155))

img.save(OUT)
print("saved:", OUT, img.size)
