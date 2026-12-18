# -*- coding: utf-8 -*-
"""把生成的横版图裁成公众号封面 2.35:1，叠加中文标题。"""
import os
from PIL import Image, ImageDraw, ImageFont, ImageFilter

BASE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(BASE, "A_premium_technology_magazine__2026-12-18T15-06-09.png")
OUT = os.path.join(BASE, "公众号封面_课堂行为智能监测.png")
OUT2 = os.path.join(BASE, "公众号封面_课堂行为智能监测_900x383.jpg")

FONT_BD = r"C:\Windows\Fonts\msyhbd.ttc"
FONT_RG = r"C:\Windows\Fonts\msyh.ttc"

img = Image.open(SRC).convert("RGB")
W, H = img.size
print("source:", W, H)

# 目标比例 2.35:1；裁掉右侧底部水印区域，保留左侧留白与右侧人物
RATIO = 2.35
# 以宽度优先：裁出一个 2.35:1 的窗口，垂直方向尽量包含人物上半身与检测框
target_w = W
target_h = int(round(W / RATIO))
if target_h > H:
    target_h = H
    target_w = int(round(H * RATIO))
# 垂直居中偏上一点（人物头部在上方），避开右下角水印
top = max(0, int((H - target_h) * 0.42))
left = max(0, (W - target_w) // 2)
img = img.crop((left, top, left + target_w, top + target_h))
W, H = img.size
print("cropped:", W, H)

# 在左侧加一层由深到透明的渐变遮罩，保证标题可读
overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
od = ImageDraw.Draw(overlay)
for x in range(0, int(W * 0.62)):
    # 左侧最深处 alpha 约 150，向右平滑衰减到 0
    t = 1 - x / (W * 0.62)
    a = int(150 * (t ** 1.35))
    od.line([(x, 0), (x, H)], fill=(6, 10, 14, a))
img = Image.alpha_composite(img.convert("RGBA"), overlay).convert("RGB")

d = ImageDraw.Draw(img)
TEAL = (45, 212, 191)
INK = (233, 240, 247)
INK2 = (154, 171, 189)

def fit_font(text, font_path, target_w, start_size, min_size=18):
    size = start_size
    while size > min_size:
        f = ImageFont.truetype(font_path, size)
        if d.textlength(text, font=f) <= target_w:
            return f
        size -= 2
    return ImageFont.truetype(font_path, min_size)

# 标题区（左侧留白）—— 纵向分区：标签 / 主标题两行 / 装饰线 / 副标题 / 品牌条
tx = int(W * 0.055)
tag_y = int(H * 0.10)          # 小标签
title_y = int(H * 0.20)        # 主标题第一行

# 小标签
tag_font = ImageFont.truetype(FONT_RG, max(14, int(H * 0.048)))
tag = "AI 课堂辅助 · 本地离线"
d.text((tx, tag_y), tag, font=tag_font, fill=TEAL)

# 主标题两行（字号收紧，给下方文字留出空间）
line1 = "课堂行为"
line2 = "智能监测"
title_size = int(H * 0.245)
f1 = fit_font(line1, FONT_BD, int(W * 0.46), title_size)
f2 = fit_font(line2, FONT_BD, int(W * 0.46), title_size)
line_gap = int(H * 0.245)
d.text((tx, title_y), line1, font=f1, fill=INK)
d.text((tx, title_y + line_gap), line2, font=f2, fill=INK)

# 青绿装饰线
ly = title_y + line_gap + f2.size + int(H * 0.03)
d.rounded_rectangle([tx, ly, tx + int(H * 0.10), ly + max(3, int(H * 0.011))], radius=4, fill=TEAL)

# 副标题
sub = "实时识别 · 圈注留证 · 视频不出本机"
sub_font = fit_font(sub, FONT_RG, int(W * 0.50), int(H * 0.072))
sub_y = ly + int(H * 0.05)
d.text((tx, sub_y), sub, font=sub_font, fill=INK2)

# 品牌条（放在副标题下方，留足间距）
brand = "希沃一体机版  ·  双击即用 · 无需联网"
bf = fit_font(brand, FONT_RG, int(W * 0.50), int(H * 0.045))
brand_y = sub_y + sub_font.size + int(H * 0.05)
d.text((tx, brand_y), brand, font=bf, fill=(120, 140, 155))

img.save(OUT)
img.resize((900, 383), Image.LANCZOS).save(OUT2, quality=92)
print("saved:", OUT, img.size)
print("saved:", OUT2, (900, 383))
