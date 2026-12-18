/* ============================================================
   离线模型数据 + 加载拦截器
   模型数据占位符由 build.py 替换为内联的 manifest / 权重（仅赋值处替换一次）
   作用：让 face-api 在 file:// 双击打开时也能从内存加载模型，
        不依赖任何网络请求或本地 fetch 权限。
   ============================================================ */
window.__MODEL_FILES__ = __MODEL_JSON__;
window.__NETLOG__ = [];
(function () {
  "use strict";

  function b64ToBuf(b64) {
    var bin = atob(b64), len = bin.length, u8 = new Uint8Array(len);
    for (var i = 0; i < len; i++) u8[i] = bin.charCodeAt(i);
    return u8.buffer;
  }
  function keyOf(url) {
    return String(url == null ? "" : url).split("?")[0].split("#")[0].split("/").pop();
  }
  function isModel(url) {
    return Object.prototype.hasOwnProperty.call(window.__MODEL_FILES__, keyOf(url));
  }

  /* ---------- fetch 拦截（face-api 主路径） ---------- */
  var origFetch = window.fetch ? window.fetch.bind(window) : null;
  window.fetch = function (input, init) {
    var url = typeof input === "string" ? input : (input && input.url) || "";
    var key = keyOf(url);
    if (isModel(url)) {
      window.__NETLOG__.push("fetch:" + key);
      var f = window.__MODEL_FILES__[key];
      if (f.t === "j") {
        return Promise.resolve(new Response(JSON.stringify(f.d), {
          status: 200, headers: { "Content-Type": "application/json" }
        }));
      }
      return Promise.resolve(new Response(b64ToBuf(f.b), {
        status: 200, headers: { "Content-Type": "application/octet-stream" }
      }));
    }
    if (origFetch) return origFetch(input, init);
    return Promise.reject(new Error("fetch unavailable"));
  };

  /* ---------- XMLHttpRequest 拦截（备用路径，兼容同步/异步） ---------- */
  var NativeXHR = window.XMLHttpRequest;
  function MockXHR() {
    var xhr = new NativeXHR();
    var mock = null;
    var origOpen = xhr.open;
    xhr.open = function (method, url, async) {
      if (isModel(url)) {
        mock = { key: keyOf(url), async: async !== false };
        return;
      }
      window.__NETLOG__.push("xhr:" + keyOf(url));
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
          try { Object.defineProperty(xhr, "status", { value: 200, configurable: true }); } catch (e) {}
          try { Object.defineProperty(xhr, "readyState", { value: 4, configurable: true }); } catch (e) {}
          try { Object.defineProperty(xhr, "responseText", { value: text, configurable: true }); } catch (e) {}
          try { Object.defineProperty(xhr, "response", { value: resp, configurable: true }); } catch (e) {}
          if (typeof xhr.onreadystatechange === "function") xhr.onreadystatechange({ type: "readystatechange" });
          if (typeof xhr.onload === "function") xhr.onload({ type: "load" });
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
