# -*- coding: utf-8 -*-
"""静态校验优化后的源码关键不变量，不依赖浏览器。"""
import os, re

BASE = os.path.dirname(os.path.abspath(__file__))
app = open(os.path.join(BASE, "src", "app.js"), encoding="utf-8").read()
html = open(os.path.join(BASE, "src", "head.html"), encoding="utf-8").read()

checks = []
def chk(name, cond, detail=""):
    checks.append((name, bool(cond), detail))

# 1) 核心函数完整存在
for fn in ["readConfig", "getCfg", "makeSnapshot", "alertItemHtml", "prependAlertItem",
           "renderAlertList", "saveEvents", "loadEvents", "clearEvents", "exportCSV",
           "computePose", "analyzeTrack", "analyzePairs", "processDetections", "initModel",
           "startCamera", "stopCamera", "emitAlert", "init"]:
    chk("function %s()" % fn, re.search(r"function\s+%s\s*\(" % fn, app) is not None)

# 2) 自检接口保留
for key in ["state", "readConfig", "mockFrame", "mockAlert", "openModal", "renderList", "toast"]:
    chk("__MONITOR__.%s 保留" % key, re.search(r"\b%s\s*:" % key, app.split("window.__MONITOR__")[-1]) is not None)

# 3) 新增开关存在且被缓存/绑定
chk("head.html 有 togglePersist", 'id="togglePersist"' in html)
chk("cacheDom 含 togglePersist", '"togglePersist"' in app)
chk("绑定 togglePersist change", "el.togglePersist.addEventListener" in app)

# 4) 热路径不再每帧读 DOM（readConfig 只在参数变更/兜底调用）
chk("analyzeTrack 用 getCfg", "function analyzeTrack" in app and app.count("var cfg = getCfg();") >= 3)

# 5) 持久化开关状态记忆
chk("持久化开关状态记忆", "cm_persist_on" in app)

# 6) 截图缩放（不再全分辨率 dataURL）
chk("截图缩放 makeSnapshot(720", "makeSnapshot(720" in app)
chk("缩略图 makeSnapshot(240", "makeSnapshot(240" in app)

# 7) CSV 摘要增强
chk("CSV 导出时间摘要", "导出时间" in app and "复核情况" in app)

# 8) 姿态交叉验证
chk("转头交叉验证 yawCross", "yawCross" in app)
chk("低头面部尺度辅助 faceCue", "faceCue" in app)

# 9) 构建产物占位符清理
built = open(os.path.join(BASE, "课堂行为监测.html"), encoding="utf-8").read()
for ph in ["__MODEL_JSON__", "__SCRIPTS__"]:
    chk("产物无占位符 %s" % ph, ph not in built)
chk("产物含新代码 makeSnapshot", "makeSnapshot" in built)
chk("产物含 togglePersist", 'id="togglePersist"' in built)

passed = sum(1 for _, ok, _ in checks if ok)
total = len(checks)
for name, ok, detail in checks:
    print(("PASS " if ok else "FAIL ") + name + (("  -- " + detail) if detail else ""))
print("\n%d/%d passed" % (passed, total))
print("STATUS:", "PASS" if passed == total else "FAIL")
