# -*- coding: utf-8 -*-
"""空态渲染诊断：不注入 mock，查 alertEmpty 图标是否溢出到行为分布卡片。"""
import os, sys, json, time, pathlib, subprocess, tempfile, urllib.request, itertools, base64
import websocket

BASE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(BASE)
HTML = os.environ.get("CM_HTML") or os.path.join(ROOT, "课堂行为监测_2.0a.html")
OUT = os.environ.get("CM_SHOT") or os.path.join(BASE, "_shots_2.0a", "ui_empty_diag.png")
EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
PORT = 9336
FILE_URL = "file:///" + HTML.replace("\\", "/")

def http_json(path):
    with urllib.request.urlopen("http://127.0.0.1:%d%s" % (PORT, path), timeout=10) as r:
        return json.loads(r.read().decode("utf-8"))

class CDP:
    def __init__(self, url):
        self.ws = websocket.create_connection(url, timeout=60, suppress_origin=True)
        self.i = itertools.count(1)
    def send(self, method, params=None):
        mid = next(self.i)
        self.ws.send(json.dumps({"id": mid, "method": method, "params": params or {}}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get("id") == mid:
                return msg.get("result", {})
    def ev(self, expr):
        r = self.send("Runtime.evaluate", {"expression": expr, "returnByValue": True, "awaitPromise": True})
        return r.get("result", {}).get("value")

profile = os.path.join(tempfile.gettempdir(), "cm_empty_diag_profile")
os.makedirs(profile, exist_ok=True)
proc = subprocess.Popen([
    EDGE, "--headless=new", "--no-first-run", "--no-default-browser-check",
    "--disable-gpu", "--disable-extensions", "--remote-debugging-port=%d" % PORT,
    "--user-data-dir=" + profile, "about:blank",
], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

try:
    targets = None
    for _ in range(40):
        try:
            targets = http_json("/json"); break
        except Exception: time.sleep(0.5)
    if not targets: print("NO_CDP"); sys.exit(1)
    page = next(t for t in targets if t.get("type") == "page")
    cdp = CDP(page["webSocketDebuggerUrl"])
    cdp.send("Runtime.enable"); cdp.send("Page.enable")
    cdp.send("Emulation.setDeviceMetricsOverride", {"width": 1600, "height": 950, "deviceScaleFactor": 1, "mobile": False})
    cdp.send("Page.navigate", {"url": FILE_URL})
    for _ in range(80):
        if cdp.ev("!!(window.__MONITOR__ && window.__MONITOR__.state && window.__MONITOR__.state.modelReady)") is True: break
        time.sleep(0.4)
    time.sleep(0.6)
    rects = cdp.ev("""(function(){
      function r(sel){var e=document.querySelector(sel); if(!e) return null; var b=e.getBoundingClientRect();
        return {sel:sel, x:Math.round(b.x), y:Math.round(b.y), w:Math.round(b.width), h:Math.round(b.height), bottom:Math.round(b.bottom)};}
      var items=[r('#alertList'), r('#alertEmpty'), r('.alert-empty .ic')];
      var cards=document.querySelectorAll('.side .card');
      cards.forEach(function(c,i){var b=c.getBoundingClientRect(); var h=c.querySelector('h2');
        items.push({sel:'card['+i+'] '+(h?h.textContent:''), y:Math.round(b.y), h:Math.round(b.height), bottom:Math.round(b.bottom)});});
      var al=document.querySelector('#alertList');
      items.push({alertList_scrollH:al.scrollHeight, alertList_clientH:al.clientHeight, alertList_overflow:getComputedStyle(al).overflowY});
      return items;
    })()""")
    print(json.dumps(rects, ensure_ascii=False, indent=2))
    data = cdp.send("Page.captureScreenshot", {"format": "png"}).get("data")
    if data:
        pathlib.Path(OUT).parent.mkdir(parents=True, exist_ok=True)
        pathlib.Path(OUT).write_bytes(base64.b64decode(data))
        print("SHOT:", OUT, os.path.getsize(OUT), "bytes")
except Exception as e:
    print("ERR:", repr(e))
finally:
    proc.terminate()
    try: proc.wait(timeout=5)
    except Exception: pass
