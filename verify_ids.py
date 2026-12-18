# -*- coding: utf-8 -*-
"""核对 app.js 中引用的元素 id 与 head.html 中定义的 id 是否一致。"""
import re, os

BASE = os.path.dirname(os.path.abspath(__file__))
html = open(os.path.join(BASE, "src", "head.html"), encoding="utf-8").read()
app = open(os.path.join(BASE, "src", "app.js"), encoding="utf-8").read()

html_ids = set(re.findall(r'id="([^"]+)"', html))

m = re.search(r'function cacheDom\(\) \{(.*?)\.forEach', app, re.S)
cached = set(re.findall(r'"([^"]+)"', m.group(1)))

# 所有 el.xxx 与 el["xxx"] 访问
dot = set(re.findall(r'\bel\.([A-Za-z_$][\w$]*)', app))
brk = set(re.findall(r'el\["([^"]+)"\]', app))
used = dot | brk

print("html ids:", len(html_ids), "| cached:", len(cached), "| used keys:", len(used))
print("[1] cached but missing in HTML:", sorted(cached - html_ids))
print("[2] used via el.* but not cached:", sorted(used - cached))
print("[3] cached but never used:", sorted(cached - used))
print("[4] html ids not cached (info):", sorted(html_ids - cached))

# 检查 getElementById / $( 直接引用但未缓存的 id
direct = set(re.findall(r'\$\("([^"]+)"\)', app)) | set(re.findall(r'getElementById\("([^"]+)"\)', app))
print("[5] direct $() ids missing in HTML:", sorted(direct - html_ids))
