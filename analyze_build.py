# -*- coding: utf-8 -*-
"""分析最终单文件的 script 块构成与占位符残留。"""
import re, os

BASE = os.path.dirname(os.path.abspath(__file__))
p = os.path.join(BASE, "课堂行为监测.html")
raw = open(p, "rb").read()
html = raw.decode("utf-8")
print("total bytes:", len(raw), "= %.2f MiB" % (len(raw) / 1048576))

blocks = re.findall(r"<script[^>]*>(.*?)</script>", html, flags=re.S | re.I)
print("script blocks:", len(blocks))
for i, b in enumerate(blocks):
    head = b.strip()[:60].replace("\n", " ")
    print("  block#%d chars=%d bytes=%d  head=%r" % (i, len(b), len(b.encode("utf-8")), head))

for ph in ["__MODEL_JSON__", "__SCRIPTS__", "__APP_PART2__", "__BODY2__", "__MODALS__"]:
    c = html.count(ph)
    if c:
        print("PLACEHOLDER LEFT:", ph, c)

# 模型 key 与 base64 体量
for key in ["tiny_face_detector_model.bin", "face_landmark_68_model.bin",
            "tiny_face_detector_model-weights_manifest.json",
            "face_landmark_68_model-weights_manifest.json"]:
    print("key %-55s count=%d" % (key, html.count(key)))
print("faceapi global present:", "faceapi" in html)
print("tf backend register present:", "backend-webgl" in html or "webgl" in html)
