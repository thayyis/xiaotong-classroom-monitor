# -*- coding: utf-8 -*-
"""基于 Chrome DevTools Protocol 的轻量浏览器回归（无需 playwright）。
启动系统 Edge headless，加载 file:// 单文件，注入自检脚本，捕获 console/pageerror。"""
import os, json, time, pathlib, subprocess, urllib.request, itertools, tempfile, shutil
import websocket

BASE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(BASE)
HTML = os.environ.get("CM_HTML") or os.path.join(ROOT, "课堂行为监测.html")
EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
PORT = 9333
FILE_URL = "file:///" + HTML.replace("\\", "/")


def http_json(path, timeout=10):
    with urllib.request.urlopen("http://127.0.0.1:%d%s" % (PORT, path), timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


class CDP:
    def __init__(self, ws_url):
        self.ws = websocket.create_connection(ws_url, timeout=60, suppress_origin=True)
        self.i = itertools.count(1)
        self.console_errors = []
        self.page_errors = []
        self._drain_events()

    def send(self, method, params=None, timeout=60):
        mid = next(self.i)
        self.ws.send(json.dumps({"id": mid, "method": method, "params": params or {}}))
        deadline = time.time() + timeout
        pending_events = []
        while time.time() < deadline:
            msg = json.loads(self.ws.recv())
            if msg.get("id") == mid:
                # 先处理沿途事件
                for e in pending_events:
                    self._handle_event(e)
                if "error" in msg:
                    return {"__error__": msg["error"]}
                return msg.get("result", {})
            else:
                pending_events.append(msg)
        return {"__error__": "timeout waiting for " + method}

    def _handle_event(self, msg):
        m = msg.get("method", "")
        p = msg.get("params", {})
        if m == "Runtime.exceptionThrown":
            d = p.get("exceptionDetails", {})
            txt = d.get("text", "") + " " + (d.get("exception", {}).get("description", "") or "")
            self.page_errors.append(txt.strip())
        elif m == "Log.entryAdded":
            e = p.get("entry", {})
            if e.get("level") == "error":
                self.console_errors.append({
                    "text": e.get("text", ""),
                    "url": e.get("url", ""),
                    "source": e.get("source", ""),
                })
        elif m == "Runtime.consoleAPICalled" and p.get("type") == "error":
            args = p.get("args", [])
            txt = " ".join(str(a.get("value", a.get("description", ""))) for a in args)
            self.console_errors.append(txt)

    def _drain_events(self):
        self.ws.settimeout(0.3)
        try:
            while True:
                self._handle_event(json.loads(self.ws.recv()))
        except Exception:
            pass
        self.ws.settimeout(60)

    def evaluate(self, expression, await_promise=False):
        r = self.send("Runtime.evaluate", {
            "expression": expression,
            "returnByValue": True,
            "awaitPromise": await_promise,
            "userGesture": True,
        })
        if "__error__" in r:
            return {"__eval_error__": r["__error__"]}
        res = r.get("result", {})
        if r.get("exceptionDetails"):
            return {"__exception__": r["exceptionDetails"].get("text", "") + " " + (r["exceptionDetails"].get("exception", {}).get("description", "") or "")}
        return res.get("value")

    def close(self):
        try: self.ws.close()
        except Exception: pass


def run():
    profile = os.path.join(tempfile.gettempdir(), "cm_edge_cdp_profile")
    os.makedirs(profile, exist_ok=True)
    proc = subprocess.Popen([
        EDGE, "--headless=new", "--no-first-run", "--no-default-browser-check",
        "--disable-gpu", "--disable-extensions",
        "--remote-debugging-port=%d" % PORT,
        "--user-data-dir=" + profile,
        "about:blank",
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    targets = None
    for _ in range(40):
        try:
            targets = http_json("/json")
            break
        except Exception:
            time.sleep(0.5)
    if not targets:
        proc.terminate()
        print("ERROR: Edge CDP did not start")
        return

    page = next((t for t in targets if t.get("type") == "page"), None)
    cdp = CDP(page["webSocketDebuggerUrl"])
    cdp.send("Runtime.enable")
    cdp.send("Log.enable")
    cdp.send("Page.enable")
    cdp.send("Emulation.setDeviceMetricsOverride", {"width": 1440, "height": 900, "deviceScaleFactor": 1, "mobile": False})

    report = {"file": HTML, "status": "pass", "evals": {}}
    cdp.send("Page.navigate", {"url": FILE_URL})

    # 等 __MONITOR__ 就绪
    ready = False
    for _ in range(80):
        v = cdp.evaluate("!!(window.__MONITOR__ && window.__MONITOR__.state && window.__MONITOR__.state.modelReady)")
        if v is True:
            ready = True
            break
        time.sleep(0.4)
    report["evals"]["modelReady"] = ready

    def eval_file(name, wait=0):
        src = pathlib.Path(os.path.join(BASE, name)).read_text(encoding="utf-8")
        # 包裹为 async IIFE 以支持顶层 await/return
        expr = "(async function(){\n" + src + "\n})()"
        if wait:
            time.sleep(wait)
        return cdp.evaluate(expr, await_promise=True)

    report["evals"]["idle"] = eval_file("eval_idle.js")
    report["evals"]["mock"] = eval_file("eval_mock.js", 0.3)
    report["evals"]["modal"] = eval_file("eval_modal.js", 0.3)

    # 新增优化项的运行时验证
    report["evals"]["optimizations"] = cdp.evaluate("""(function(){
      var M = window.__MONITOR__;
      var cfg = M.readConfig();
      var out = {
        persistToggle: !!document.getElementById('togglePersist'),
        cfgCached: !!(M.state.cfg && M.state.cfg.downPitch === cfg.downPitch),
        getCfgExposed: typeof M.getCfg === 'function',
        saveLoadExposed: typeof M.saveEvents === 'function' && typeof M.loadEvents === 'function',
        snapshotSize: null
      };
      if (M.state.events.length && M.state.events[0].snapshot) {
        out.snapshotSize = M.state.events[0].snapshot.length;
      }
      return out;
    })()""")

    # 2.0-a：PnP/EAR 自测 + 新增 doze 告警闭环
    report["evals"]["pose20a"] = cdp.evaluate("""(function(){
      var M = window.__MONITOR__;
      if (typeof M.poseSelfTest !== 'function') return { __exception__: 'poseSelfTest missing' };
      var t = M.poseSelfTest();
      M.mockAlert('doze');
      var ev = M.state.events[0];
      return {
        selfTest: t,
        dozeAlert: ev ? { type: ev.type, label: ev.typeLabel, detail: ev.detail } : null,
        dozeCard: !!document.getElementById('statDoze'),
        dozeDist: !!document.getElementById('num-doze'),
        pnpExposed: typeof M.solvePnP === 'function' && typeof M.calcEAR === 'function'
      };
    })()""")

    # 结构/console 汇总
    report["evals"]["structure"] = cdp.evaluate("""(function(){
      return {
        title: document.title,
        buttons: document.querySelectorAll('button').length,
        alertItems: document.querySelectorAll('.alert-item').length,
        modelText: document.getElementById('modelText').textContent
      };
    })()""")

    # 记录 tf 后端（验证 wasm 失败后成功回退）
    report["evals"]["backend"] = cdp.evaluate("window.__MONITOR__ && window.__MONITOR__.state.backend")
    report["evals"]["tfBackend"] = cdp.evaluate("typeof faceapi!=='undefined' && faceapi.tf ? faceapi.tf.getBackend() : null")

    cdp._drain_events()
    # 区分「file:// 下 wasm 后端探测的良性 CORS 失败」与「真实错误」
    benign_tokens = ("tfjs-backend-wasm", "wasm-simd.wasm", "ERR_FAILED")
    benign, real = [], []
    for e in cdp.console_errors:
        text = e.get("text", "") if isinstance(e, dict) else str(e)
        url = e.get("url", "") if isinstance(e, dict) else ""
        if any(t in text or t in url for t in benign_tokens):
            benign.append(e)
        else:
            real.append(e)
    report["benignConsoleErrors"] = benign
    report["consoleErrors"] = real
    report["pageErrors"] = cdp.page_errors[:]

    bad = (not ready) or real or cdp.page_errors
    for key in ["idle", "mock", "modal", "pose20a"]:
        val = report["evals"].get(key)
        if isinstance(val, dict) and ("__exception__" in val or "__eval_error__" in val):
            bad = True
    pose = report["evals"].get("pose20a")
    if isinstance(pose, dict):
        if pose.get("selfTest") and pose["selfTest"].get("pass") is not True: bad = True
        if not pose.get("dozeCard") or not pose.get("dozeDist") or not pose.get("pnpExposed"): bad = True
        if not pose.get("dozeAlert") or pose["dozeAlert"].get("type") != "doze": bad = True
    report["status"] = "fail" if bad else "pass"

    out_dir = os.environ.get("CM_REPORT_DIR") or os.path.join(BASE, "_shots_optimized")
    out = os.path.join(out_dir, "report.json")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    pathlib.Path(out).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    cdp.close()
    proc.terminate()
    try: proc.wait(timeout=10)
    except Exception: proc.kill()

    print(json.dumps(report, ensure_ascii=False, indent=2))
    print("REPORT:", out)
    print("STATUS:", report["status"])


if __name__ == "__main__":
    run()
