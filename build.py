# -*- coding: utf-8 -*-
"""
构建脚本：把 src/ 下的页面与逻辑、vendor/ 下的 AI 引擎和模型权重，
内联打包成单个完全离线的「课堂行为监测.html」（双击即可用）。
"""
import os, re, json, base64

BASE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(BASE, "src")
VENDOR = os.path.join(BASE, "vendor")
MODELS = os.path.join(VENDOR, "models")
OUT = os.environ.get("CM_OUT") or os.path.join(BASE, "课堂行为监测.html")


def read(p):
    with open(p, "r", encoding="utf-8") as f:
        return f.read()


def safe_js(s):
    # 防止第三方库 / 代码中的字面 </script> 提前闭合脚本块
    return re.sub(r"</script", lambda m: "<\\/script", s, flags=re.IGNORECASE)


# 1) 内联模型数据（manifest 直接作为对象，bin 转 base64）
model_files = {}
for mf in ["tiny_face_detector_model-weights_manifest.json",
           "face_landmark_68_model-weights_manifest.json"]:
    model_files[mf] = {"t": "j", "d": json.loads(read(os.path.join(MODELS, mf)))}
for bn in ["tiny_face_detector_model.bin", "face_landmark_68_model.bin"]:
    with open(os.path.join(MODELS, bn), "rb") as f:
        model_files[bn] = {"t": "b", "b": base64.b64encode(f.read()).decode("ascii")}
model_json = json.dumps(model_files, ensure_ascii=False)

# 2) 读取各片段
head = read(os.path.join(SRC, "head.html"))
bootstrap = read(os.path.join(SRC, "bootstrap.js"))
marker = "window.__MODEL_FILES__ = __MODEL_JSON__;"
assert marker in bootstrap, "model assignment marker not found in bootstrap.js"
bootstrap = bootstrap.replace(marker, "window.__MODEL_FILES__ = " + model_json + ";", 1)
faceapi = read(os.path.join(VENDOR, "face-api.min.js"))
app = read(os.path.join(SRC, "app.js"))

bootstrap = safe_js(bootstrap)
faceapi = safe_js(faceapi)
app = safe_js(app)

# 3) 按顺序组装：模型/拦截器 → face-api 引擎 → 应用逻辑
scripts = (
    "<script>\n" + bootstrap + "\n</script>\n"
    "<script>\n" + faceapi + "\n</script>\n"
    "<script>\n" + app + "\n</script>"
)
html = head.replace("<!--__SCRIPTS__-->", scripts)

with open(OUT, "w", encoding="utf-8") as f:
    f.write(html)

# 4) 校验
assert "<!--__SCRIPTS__-->" not in html, "scripts placeholder not replaced"
assert "__MODEL_JSON__" not in html, "model placeholder not replaced"
assert "tinyFaceDetector" in html and "faceLandmark68Net" in html, "model refs missing"
assert "课堂行为智能监测" in html, "title missing"

size_mb = os.path.getsize(OUT) / 1024 / 1024
print("BUILT:", OUT)
print("SIZE: %.2f MB" % size_mb)
print("OK")
