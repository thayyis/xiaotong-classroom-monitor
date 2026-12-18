# -*- coding: utf-8 -*-
"""检查下载的库：全局变量名、模型加载方式（fetch/XHR）、manifest 结构。"""
import os, re, json

BASE = os.path.dirname(os.path.abspath(__file__))
V = os.path.join(BASE, "vendor")

def read(name):
    with open(os.path.join(V, name), "r", encoding="utf-8", errors="replace") as f:
        return f.read()

tf = read("tf.min.js")
fa = read("face-api.min.js")
print("tf.min.js len:", len(tf))
print("tf head:", tf[:300].replace("\n", " "))
print()
print("face-api.min.js len:", len(fa))
print("face-api head:", fa[:900].replace("\n", " "))
print()

print("== global tokens in face-api ==")
for token in ["faceapi", "globalThis", "self.", "window.", "exports", "module.exports", "define"]:
    print("  %-16s count=%d" % (repr(token), fa.count(token)))

print("== dependency on global tf ==")
for token in ["globalThis.tf", "self.tf", "window.tf", "global.tf", "require(\"@tensorflow", "require('@tensorflow"]:
    print("  %-28s count=%d" % (repr(token), fa.count(token)))

print("== model loading mechanism ==")
for token in ["XMLHttpRequest", "new XMLHttpRequest", "fetch(", "fetchJson", "loadFromUri",
              "loadFromWeightMap", "fromMemory", "arrayBuffer", "responseType"]:
    idxs = [m.start() for m in re.finditer(re.escape(token), fa)]
    print("  %-24s count=%d" % (repr(token), len(idxs)))
    for i in idxs[:2]:
        print("      ...", fa[max(0, i - 100):i + 150].replace("\n", " "))

print("== manifest ==")
for mf in ["tiny_face_detector_model-weights_manifest.json",
           "face_landmark_68_model-weights_manifest.json"]:
    p = os.path.join(V, "models", mf)
    if not os.path.exists(p):
        print("missing", mf)
        continue
    m = json.load(open(p, encoding="utf-8"))
    g = m[0]
    print(" ", mf, "| paths:", g.get("paths"), "| weights:", len(g.get("weights", [])))
    print("    first weight:", json.dumps(g["weights"][0], ensure_ascii=False)[:260])

print("== bin sizes ==")
for f in os.listdir(os.path.join(V, "models")):
    print("  ", f, os.path.getsize(os.path.join(V, "models", f)))
