# -*- coding: utf-8 -*-
import os, re, json, urllib.request

BASE = os.path.dirname(os.path.abspath(__file__))
V = os.path.join(BASE, "vendor")
fa = open(os.path.join(V, "face-api.min.js"), "r", encoding="utf-8", errors="replace").read()
tf = open(os.path.join(V, "tf.min.js"), "r", encoding="utf-8", errors="replace").read()

print("== face-api package.json ==")
req = urllib.request.Request("https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/package.json",
                             headers={"User-Agent": "Mozilla/5.0"})
pkg = json.loads(urllib.request.urlopen(req, timeout=30).read().decode("utf-8"))
for k in ["version", "main", "module", "browser", "unpkg", "jsdelivr", "dependencies", "peerDependencies"]:
    print("  %s: %s" % (k, json.dumps(pkg.get(k), ensure_ascii=False)[:500]))

print()
print("== face-api backend markers ==")
for token in ["registerBackend", "backend-webgl", "WebGLBackend", "webgl", "backend-cpu",
              "tfjs-core", "tensorflow", "engine", "fetchNetWeights", "decodeWeights"]:
    print("  %-22s count=%d" % (token, fa.count(token)))

print()
print("== tf.min.js backend markers ==")
for token in ["registerBackend", "backend-webgl", "WebGLBackend", "backend-cpu", "tfjs-core", "version"]:
    print("  %-22s count=%d" % (token, tf.count(token)))
m = re.search(r'version["\']?\s*[:=]\s*["\'](\d+\.\d+\.\d+)', tf)
print("  tf version guess:", m.group(1) if m else "?")

print()
print("== require targets in face-api ==")
for m in re.finditer(r'require\(["\']([^"\']+)["\']\)', fa):
    print("  require(%s)" % m.group(1))

print()
print("== fetchNetWeights / tQ context ==")
for pat in [r"fetchNetWeights:\(\)=>\w+", r"function \w+\([^)]*\)\{[^}]{0,400}fetchNetWeights"]:
    mm = re.search(pat, fa)
    if mm:
        print("  ", mm.group(0)[:500])

# 找 tQ= 定义（fetchNetWeights 的实现）
for m in re.finditer(r"[,;]tQ=", fa):
    i = m.start()
    print("  --- tQ def @", i, "---")
    print("  ", fa[i:i+700].replace("\n", " "))
    break

# 找 aQ= 定义（loadFromUri 调用）
for m in re.finditer(r"[,;]aQ=", fa):
    i = m.start()
    print("  --- aQ def @", i, "---")
    print("  ", fa[i:i+500].replace("\n", " "))
    break

# 找 XHR 异步加载权重的完整函数 d=
for m in re.finditer(r"[,;]d=\(e,t,n\)=>\{var r=new XMLHttpRequest", fa):
    i = m.start()
    print("  --- xhr async loader @", i, "---")
    print("  ", fa[i:i+600].replace("\n", " "))
    break

# faceapi 全局导出尾部
print()
print("== face-api tail (global assignment) ==")
print(fa[-400:])
