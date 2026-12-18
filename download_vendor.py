# -*- coding: utf-8 -*-
"""下载课堂行为监测页面所需的本地 AI 引擎与模型权重（离线内联用）。"""
import urllib.request, json, os, time, sys

BASE = os.path.dirname(os.path.abspath(__file__))
VENDOR = os.path.join(BASE, "vendor")
MODELS = os.path.join(VENDOR, "models")
os.makedirs(MODELS, exist_ok=True)

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"}

def fetch(url, dest=None, retries=4):
    last = None
    for i in range(retries):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=90) as r:
                data = r.read()
            if dest:
                with open(dest, "wb") as f:
                    f.write(data)
            return data
        except Exception as e:
            last = e
            print("  retry %d/%d %s -> %s" % (i + 1, retries, url, e), flush=True)
            time.sleep(2 + i * 2)
    raise RuntimeError("download failed: %s (%s)" % (url, last))

# 1) 列出 face-api 模型目录，确认文件名
api = "https://data.jsdelivr.com/v1/packages/npm/@vladmandic/face-api@1.7.15?structure=flat"
meta = json.loads(fetch(api).decode("utf-8"))
names = [f.get("name", "") for f in meta.get("files", [])]
model_files = sorted(n for n in names if n.startswith("/model/"))
print("== model dir listing ==")
for n in model_files:
    print("  ", n)

# 2) 下载 UMD 库
libs = {
    "tf.min.js": "https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js",
    "face-api.min.js": "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/dist/face-api.min.js",
}
print("== libs ==")
for name, url in libs.items():
    dest = os.path.join(VENDOR, name)
    if os.path.exists(dest) and os.path.getsize(dest) > 100000:
        print("  exists %s %d bytes" % (name, os.path.getsize(dest)))
        continue
    data = fetch(url, dest)
    print("  downloaded %s %d bytes" % (name, len(data)))

# 3) 下载需要的模型权重（tiny 人脸检测 + 68 关键点）
need = [
    "tiny_face_detector_model-weights_manifest.json",
    "tiny_face_detector_model.bin",
    "face_landmark_68_model-weights_manifest.json",
    "face_landmark_68_model.bin",
]
print("== models ==")
for n in need:
    dest = os.path.join(MODELS, n)
    if os.path.exists(dest) and os.path.getsize(dest) > 100:
        print("  exists %s %d bytes" % (n, os.path.getsize(dest)))
        continue
    url = "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/model/" + n
    data = fetch(url, dest)
    print("  downloaded %s %d bytes" % (n, len(data)))

# 4) 校验文件头
print("== verify ==")
for root, _, fs in os.walk(VENDOR):
    for f in sorted(fs):
        p = os.path.join(root, f)
        with open(p, "rb") as fh:
            head = fh.read(100)
        rel = os.path.relpath(p, BASE)
        print("  %-55s %10d  head=%r" % (rel, os.path.getsize(p), head[:70]))

# 5) 校验 manifest 可解析且引用的 shard 存在
for mf in ["tiny_face_detector_model-weights_manifest.json",
           "face_landmark_68_model-weights_manifest.json"]:
    p = os.path.join(MODELS, mf)
    with open(p, "r", encoding="utf-8") as fh:
        m = json.load(fh)
    paths = []
    for grp in m:
        paths.extend(grp.get("paths", []))
    print("manifest", mf, "paths=", paths)
    for shard in paths:
        sp = os.path.join(MODELS, shard)
        print("   shard exists:", shard, os.path.exists(sp), os.path.getsize(sp) if os.path.exists(sp) else "-")

print("DONE")
