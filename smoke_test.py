# -*- coding: utf-8 -*-
"""构建最小冒烟测试页 build/smoke.html，验证内联 face-api + 模型拦截加载链路。"""
import os, json, base64

BASE = os.path.dirname(os.path.abspath(__file__))
V = os.path.join(BASE, "vendor")
MODELS = os.path.join(V, "models")
BUILD = os.path.join(BASE, "build")
os.makedirs(BUILD, exist_ok=True)

fa_js = open(os.path.join(V, "face-api.min.js"), "r", encoding="utf-8").read()
fa_js = fa_js.replace("</script>", "<\\/script>")

def b64(path):
    with open(path, "rb") as f:
        return base64.b64encode(f.read()).decode("ascii")

model_files = {}
for mf in ["tiny_face_detector_model-weights_manifest.json",
           "face_landmark_68_model-weights_manifest.json"]:
    with open(os.path.join(MODELS, mf), "r", encoding="utf-8") as f:
        model_files[mf] = {"t": "j", "d": json.load(f)}
for bn in ["tiny_face_detector_model.bin", "face_landmark_68_model.bin"]:
    model_files[bn] = {"t": "b", "b": b64(os.path.join(MODELS, bn))}

model_json = json.dumps(model_files, ensure_ascii=False)

TEMPLATE = r'''<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>SMOKE_TEST</title>
<style>
  body{margin:0;padding:24px;background:#0b0f14;color:#7ee787;font:14px/1.7 Consolas,"Microsoft YaHei",monospace}
  h2{color:#fff;margin:0 0 12px}
  pre{white-space:pre-wrap;word-break:break-all;background:#11181f;border:1px solid #24303d;border-radius:8px;padding:16px;min-height:300px}
  .pass{color:#34d399;font-weight:bold}
  .fail{color:#f87171;font-weight:bold}
</style>
</head>
<body>
<h2>FaceAPI 离线内联冒烟测试</h2>
<pre id="log">starting...</pre>
<script>
window.__MODEL_FILES__ = __MODEL_JSON__;
window.__NETLOG__ = [];
(function () {
  function b64ToBuf(b64) {
    var bin = atob(b64), len = bin.length, u8 = new Uint8Array(len);
    for (var i = 0; i < len; i++) u8[i] = bin.charCodeAt(i);
    return u8.buffer;
  }
  function keyOf(url) { return String(url).split("?")[0].split("/").pop(); }
  // ---- fetch 拦截 ----
  var origFetch = window.fetch ? window.fetch.bind(window) : null;
  window.fetch = function (input, init) {
    var url = typeof input === "string" ? input : (input && input.url) || "";
    var key = keyOf(url);
    window.__NETLOG__.push("fetch:" + key);
    if (window.__MODEL_FILES__[key]) {
      var f = window.__MODEL_FILES__[key];
      if (f.t === "j") return Promise.resolve(new Response(JSON.stringify(f.d), {status: 200, headers: {"Content-Type": "application/json"}}));
      return Promise.resolve(new Response(b64ToBuf(f.b), {status: 200, headers: {"Content-Type": "application/octet-stream"}}));
    }
    return origFetch(input, init);
  };
  // ---- XHR 拦截（包装原生实例）----
  var NativeXHR = window.XMLHttpRequest;
  function MockXHR() {
    var xhr = new NativeXHR();
    var mock = null;
    var origOpen = xhr.open;
    xhr.open = function (method, url, async) {
      var key = keyOf(url);
      if (window.__MODEL_FILES__[key]) { mock = {key: key, async: async !== false}; return; }
      window.__NETLOG__.push("xhr:" + key);
      return origOpen.apply(xhr, arguments);
    };
    var origSend = xhr.send;
    xhr.send = function () {
      if (mock) {
        var f = window.__MODEL_FILES__[mock.key];
        var deliver = function () {
          var isJson = f.t === "j";
          var text = isJson ? JSON.stringify(f.d) : "";
          var buf = isJson ? null : b64ToBuf(f.b);
          var resp;
          if (xhr.responseType === "arraybuffer") resp = buf;
          else if (xhr.responseType === "json") resp = isJson ? f.d : null;
          else resp = text;
          try { Object.defineProperty(xhr, "status", {value: 200, configurable: true}); } catch (e) {}
          try { Object.defineProperty(xhr, "readyState", {value: 4, configurable: true}); } catch (e) {}
          try { Object.defineProperty(xhr, "responseText", {value: text, configurable: true}); } catch (e) {}
          try { Object.defineProperty(xhr, "response", {value: resp, configurable: true}); } catch (e) {}
          if (typeof xhr.onreadystatechange === "function") xhr.onreadystatechange({type: "readystatechange"});
          if (typeof xhr.onload === "function") xhr.onload({type: "load"});
          if (xhr.dispatchEvent) { try { xhr.dispatchEvent(new Event("load")); } catch (e) {} }
        };
        if (mock.async) setTimeout(deliver, 0); else deliver();
        return;
      }
      return origSend.apply(xhr, arguments);
    };
    return xhr;
  }
  MockXHR.prototype = NativeXHR.prototype;
  window.XMLHttpRequest = MockXHR;
})();
</script>
<script>
__FACEAPI_JS__
</script>
<script>
(function () {
  var el = document.getElementById("log");
  var lines = [];
  function log() {
    var a = Array.prototype.slice.call(arguments);
    lines.push(a.join(" "));
    el.textContent = lines.join("\n");
  }
  window.__SMOKE_DONE__ = false;
  (async function () {
    try {
      log("faceapi type:", typeof faceapi);
      log("faceapi.tf type:", typeof (window.faceapi && faceapi.tf));
      if (window.faceapi && faceapi.tf) {
        await faceapi.tf.ready();
        log("tf backend:", faceapi.tf.getBackend());
      }
      log("nets keys:", Object.keys(faceapi.nets).join(","));
      await faceapi.nets.tinyFaceDetector.loadFromUri("models");
      log("tinyFaceDetector loaded:", faceapi.nets.tinyFaceDetector.isLoaded);
      await faceapi.nets.faceLandmark68Net.loadFromUri("models");
      log("faceLandmark68Net loaded:", faceapi.nets.faceLandmark68Net.isLoaded);
      var c = document.createElement("canvas");
      c.width = 640; c.height = 480;
      var ctx = c.getContext("2d");
      ctx.fillStyle = "#777"; ctx.fillRect(0, 0, 640, 480);
      var det = await faceapi.detectAllFaces(c, new faceapi.TinyFaceDetectorOptions({inputSize: 320, scoreThreshold: 0.4})).withFaceLandmarks();
      log("blank-canvas faces:", det.length, "(expect 0)");
      log("netlog:", JSON.stringify(window.__NETLOG__));
      var external = window.__NETLOG__.filter(function (u) { return u.indexOf("models/") === -1; });
      log("external requests:", external.length ? JSON.stringify(external) : "none");
      log("RESULT: PASS");
      el.innerHTML = lines.map(function (l) { return l.indexOf("RESULT: PASS") === 0 ? '<span class="pass">' + l + "</span>" : l; }).join("\n");
      document.title = "SMOKE_PASS";
      window.__SMOKE_DONE__ = true;
    } catch (e) {
      log("RESULT: FAIL");
      log((e && e.stack) ? e.stack : String(e));
      el.innerHTML = lines.map(function (l) { return l.indexOf("RESULT: FAIL") === 0 ? '<span class="fail">' + l + "</span>" : l; }).join("\n");
      document.title = "SMOKE_FAIL";
      window.__SMOKE_DONE__ = true;
    }
  })();
})();
</script>
</body>
</html>
'''

html = TEMPLATE.replace("__MODEL_JSON__", model_json).replace("__FACEAPI_JS__", fa_js)
out = os.path.join(BUILD, "smoke.html")
with open(out, "w", encoding="utf-8") as f:
    f.write(html)
print("smoke.html written:", out, os.path.getsize(out), "bytes")
