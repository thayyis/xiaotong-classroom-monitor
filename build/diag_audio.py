# -*- coding: utf-8 -*-
"""诊断告警提示音链路：开关 → AudioContext → createOscillator → start。
用系统 Edge + CDP 实测，输出每一环的实际状态。"""
import os, sys, json, time, subprocess, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from cdp_regress import CDP, http_json, EDGE, PORT

HTML = os.environ.get("CM_HTML") or os.path.join(os.path.dirname(HERE), "课堂行为监测_2.0a.html")
FILE_URL = "file:///" + HTML.replace("\\", "/")


def run():
    profile = os.path.join(tempfile.gettempdir(), "cm_audio_diag_profile")
    os.makedirs(profile, exist_ok=True)
    proc = subprocess.Popen([
        EDGE, "--headless=new", "--no-first-run", "--no-default-browser-check",
        "--disable-gpu", "--disable-extensions",
        "--autoplay-policy=no-user-gesture-required",
        "--remote-debugging-port=%d" % PORT,
        "--user-data-dir=" + profile, "about:blank",
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    targets = None
    for _ in range(40):
        try:
            targets = http_json("/json")
            break
        except Exception:
            time.sleep(0.5)
    if not targets:
        print("ERROR: Edge CDP did not start")
        proc.terminate()
        return

    page = next(t for t in targets if t.get("type") == "page")
    cdp = CDP(page["webSocketDebuggerUrl"])
    cdp.send("Runtime.enable")
    cdp.send("Page.navigate", {"url": FILE_URL})

    ready = False
    for _ in range(80):
        if cdp.evaluate("!!(window.__MONITOR__ && window.__MONITOR__.state && window.__MONITOR__.state.modelReady)") is True:
            ready = True
            break
        time.sleep(0.4)

    result = cdp.evaluate("""(function(){
      var M = window.__MONITOR__;
      var out = { modelReady: !!M && !!M.state.modelReady };
      out.before = { soundOn: M.state.soundOn, hasCtx: !!M.state.audioCtx };

      var btn = document.getElementById('btnSound');
      btn.click();
      out.afterClick = {
        soundOn: M.state.soundOn,
        text: document.getElementById('soundText').textContent,
        pressed: btn.getAttribute('aria-pressed'),
        hasCtx: !!M.state.audioCtx,
        ctxState: M.state.audioCtx ? M.state.audioCtx.state : null,
        t: M.state.audioCtx ? M.state.audioCtx.currentTime : null
      };

      var created = 0, started = 0, errors = [];
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) { out.noAudioContextAPI = true; return out; }
      var orig = AC.prototype.createOscillator;
      AC.prototype.createOscillator = function () {
        created++;
        var o = orig.apply(this, arguments);
        var os = o.start;
        o.start = function () { started++; return os.apply(this, arguments); };
        return o;
      };
      try { M.mockAlert('down'); } catch (e) { errors.push(String(e)); }
      out.afterAlert = {
        created: created, started: started, errors: errors,
        ctxState: M.state.audioCtx ? M.state.audioCtx.state : null,
        t: M.state.audioCtx ? M.state.audioCtx.currentTime : null,
        events: M.state.events.length,
        playSoundType: typeof M.playSound
      };
      return out;
    })()""")

    print(json.dumps(result, ensure_ascii=False, indent=2))
    cdp.close()
    proc.terminate()
    try:
        proc.wait(timeout=10)
    except Exception:
        proc.kill()


if __name__ == "__main__":
    run()
