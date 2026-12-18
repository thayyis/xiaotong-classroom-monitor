# -*- coding: utf-8 -*-
"""回归：用 Playwright + 系统 Edge 打开优化后的单文件，注入 eval 脚本验证核心链路。"""
import os, json, pathlib

BASE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(BASE)
HTML = os.path.join(ROOT, "课堂行为监测.html")
EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"

from playwright.sync_api import sync_playwright

def read_eval(name):
    p = os.path.join(BASE, name)
    return pathlib.Path(p).read_text(encoding="utf-8")

def run():
    report = {"file": HTML, "status": "pass", "consoleErrors": [], "pageErrors": [], "evals": {}}
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=EDGE, headless=True)
        for vp in [("desktop", 1440, 900), ("mobile", 390, 844)]:
            label, w, h = vp
            ctx = browser.new_context(viewport={"width": w, "height": h}, reduced_motion="reduce")
            page = ctx.new_page()
            errs, perrs = [], []
            page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: perrs.append(str(e)))
            page.goto("file:///" + HTML.replace("\\", "/"), wait_until="load")
            page.wait_for_timeout(2500)
            entry = {"consoleErrors": errs[:], "pageErrors": perrs[:]}
            # structure
            entry["structure"] = page.evaluate("""() => ({
              title: document.title,
              buttons: document.querySelectorAll('button').length,
              hasPersistToggle: !!document.getElementById('togglePersist'),
              modelText: document.getElementById('modelText').textContent,
              statsSubs: [...document.querySelectorAll('.stats-grid .s-sub')].map(e=>e.textContent.trim())
            })""")
            report["evals"][label] = entry
            ctx.close()
        # 自检链路（桌面上下文）
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        page = ctx.new_page()
        perrs = []
        page.on("pageerror", lambda e: perrs.append(str(e)))
        page.goto("file:///" + HTML.replace("\\", "/"), wait_until="load")
        page.wait_for_function("window.__MONITOR__ && window.__MONITOR__.state.modelReady", timeout=30000)
        idle = page.evaluate(read_eval("eval_idle.js"))
        mock = page.evaluate(read_eval("eval_mock.js"))
        modal = page.evaluate(read_eval("eval_modal.js"))
        report["evals"]["idle"] = idle
        report["evals"]["mock"] = mock
        report["evals"]["modal"] = modal
        report["evals"]["selfcheckPageErrors"] = perrs[:]
        ctx.close()
        browser.close()
    if report["consoleErrors"] or report["pageErrors"] or report["evals"].get("selfcheckPageErrors"):
        report["status"] = "fail"
    out = os.path.join(BASE, "_shots_optimized", "report.json")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    pathlib.Path(out).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print("REPORT:", out)

if __name__ == "__main__":
    run()
