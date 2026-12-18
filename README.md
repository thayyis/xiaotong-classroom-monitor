# 课堂行为智能监测 · 项目 README

纯前端、完全离线的课堂行为辅助监测单页应用。摄像头采集 → face-api 多人脸 + 68 关键点 → 跟踪 / 姿态估算 / 动作状态机 → Canvas 圈注 + 告警截图留证。最终产物是一个可双击打开、无需联网的 `课堂行为监测.html`。

---

## 1. 目录结构

```
Classroom Monitor/
├─ 课堂行为监测.html        # 最终交付：单文件离线应用（约 2.09 MB）
├─ src/
│  ├─ head.html             # 页面结构 + 全部 CSS（深色监控台视觉）
│  ├─ app.js                # 应用逻辑：跟踪/姿态/状态机/UI/导出/持久化
│  └─ bootstrap.js          # 离线模型数据 + fetch/XHR 拦截（__MODEL_JSON__ 占位）
├─ vendor/
│  ├─ face-api.min.js       # 人脸检测引擎
│  ├─ tf.min.js             # TensorFlow.js 内核（供调试/替换）
│  └─ models/               # tinyFaceDetector + faceLandmark68 权重（bin + manifest）
├─ build.py                 # 打包：把模型 base64 内联，拼三个 script 块为单文件
├─ build/
│  ├─ cdp_regress.py        # 浏览器回归（Edge CDP，无需 playwright）
│  ├─ eval_idle/mock/modal.js  # 注入式自检脚本
│  ├─ smoke_test.py         # 内联模型加载链路冒烟测试
│  └─ _shots_optimized/report.json  # 最新回归报告
├─ verify_ids.py            # 校验 app.js 引用的 DOM id 与 head.html 一致
├─ static_check.py          # 静态不变量校验（函数/接口/占位符）
├─ analyze_build.py         # 分析产物 script 块构成与占位符残留
└─ smoke_test.py            # 生成 build/smoke.html
```

## 2. 构建

```bash
python build.py               # 输出 课堂行为监测.html
python verify_ids.py          # DOM id 一致性
python static_check.py        # 静态不变量（需先 build）
python analyze_build.py       # 产物构成分析
```

`build.py` 做三件事：把 `models/*.bin` 转 base64 内联进 `bootstrap.js` 的 `__MODEL_JSON__`；对三个 script 块做 `</script>` 转义；按 **bootstrap → face-api → app** 顺序拼进 `head.html` 的 `<!--__SCRIPTS__-->` 占位符，并断言占位符被清除、模型引用与标题存在。

产物约 2.09 MB，其中绝大部分是内联的模型权重。`file://` 双击打开时，`bootstrap.js` 通过拦截 `fetch`/`XHR`，把 face-api 对 `models/` 的请求改为从内存数据返回，因此完全无需网络或本地服务器。

## 3. 技术架构

| 层 | 实现 |
|---|---|
| 检测引擎 | `@vladmandic/face-api`：TinyFaceDetector + faceLandmark68Net |
| 运行后端 | tfjs 自动选择（WebGL / CPU）；无 GPU 环境回退 CPU |
| 目标跟踪 | 检测框 IoU + 中心邻近度 + 尺寸相似度综合评分，EMA 平滑（0.55），连续漏检 9 帧删除 |
| 姿态估算 | 由 68 点几何计算 yaw / pitch / yawRatio / lowerFace / roll |
| 行为状态机 | 持续确认时长 + 冷却时间（COOLDOWN_MS=12000）双门槛，避免抖动刷屏 |
| 渲染 | `requestAnimationFrame` 绘制视频帧 + Canvas 圈注/HUD/横幅 |
| 数据 | 默认仅内存；可选 localStorage 留档（缩略图，≤60 条） |

### 四类行为的判定（2.0-a 起）

| 类型 | 条件 | 关键参数 |
|---|---|---|
| `down` 低头看桌底 | pitch ≥ 阈值，下半脸投影压缩、非明显侧脸，且 PnP 俯仰确认 | `downPitch = 0.80 − downSlider×0.16`（0.80 严格 → 0.64 宽松）；`pnpPitch ≥ 8°` |
| `look` 东张西望 | `|yaw| ≥ 阈值` 且 `|yawRatio|` + PnP 偏航交叉验证 | `yaw = 0.30 − yawSlider×0.14`；`|pnpYaw| ≥ 6°` |
| `whisper` 交头接耳 | 两人脸部中心距 ≤ 眼宽×倍数，且朝向彼此 | `distRatio = 1.85 − distSlider×0.55` |
| `doze` 疑似打盹（2.0-a） | EAR < 0.15 持续确认，排除明显侧脸与深低头 | `durDoze = dur×1.1`（比默认更长，眨眼不触发） |

> PnP 用内置的 9 个 3D 锚点 + 正交投影闭式解（`solvePnP`）从已有 68 点反解角度，与脸大小/距离无关；它只做「第二意见」交叉验证，关键点不足时返回 null 并放行，**不改变滑块阈值语义**。EAR 用双眼纵横比（`calcEAR`），PnP/EAR 均可通过 `__MONITOR__.poseSelfTest()` 在浏览器内自检。

灵敏度预设（滑块值）：`loose` = 85/85/85/10，`normal` = 55/55/55/18，`strict` = 20/20/20/28（第 4 位为确认时长 ×0.1 秒）。

性能模式：`smooth` inputSize 320 / 间隔 300ms，`balanced` 416 / 230ms，`precise` 512 / 170ms；检测阈值 `scoreThreshold = 0.42`。

## 4. 关键接口（供自检/二次开发）

全局 `window.__MONITOR__` 暴露：

```
state, readConfig, getCfg, saveEvents, loadEvents,
mockFrame, mockAlert, openModal, renderList, toast
```

- `mockFrame()`：注入一帧模拟检测，画 4 个目标。
- `mockAlert(type)`：注入一条告警（`down`/`look`/`whisper`）。
- `state.events` / `state.counts` / `state.tracks`：核心运行时状态。

自检脚本依赖这些接口及若干 DOM id（`modelText`/`camText`/`overlay`/`bannerTitle`/`alertList`/`modalShot`/`btnMarkReviewed` 等），改动 UI 时需同步 `cacheDom()` 与 `head.html`，并用 `verify_ids.py` 校验。

## 5. 回归测试

环境无法安装 playwright 时，用 Edge 内置 CDP + `websocket-client` 驱动：

```bash
pip install -i https://mirrors.aliyun.com/pypi/simple/ websocket-client
python build/cdp_regress.py     # 需系统装有 Edge，路径见脚本 EDGE 常量
```

脚本启动 headless Edge → 加载 `file://` 产物 → 注入 `eval_idle/mock/modal.js` → 捕获 console/pageerror → 写 `build/_shots_optimized/report.json`。

**最新结果：`status=pass`**
- modelReady=true；idle/mock/modal 三组自检全绿（3 条告警、4 目标、弹窗/复核闭环正常）
- 0 pageError、0 真实 console 错误
- `file://` 下 tfjs 的 `wasm-simd.wasm` CORS 失败属良性后端探测回退（最终 cpu 后端、模型正常就绪），脚本已归入 `benignConsoleErrors`
- 2.0-a 版另含 `poseSelfTest` 四姿态自测（正脸/低头/转头/闭眼全过）与 `doze` 告警闭环验证，报告在 `build/_shots_2.0a/report.json`

## 6. 优化记录（2026-12-18）

- **性能**：阈值配置缓存 `state.cfg` + `getCfg()` 热路径；告警列表增量插入 `prependAlertItem()`；截图 `makeSnapshot()` 缩放至 720px（缩略图 240px，单张 ~19KB，原为全分辨率 1280px）；`btnRetry` 改轮询等待 `modelReady`，消除固定延时竞态。
- **准确率**：跟踪匹配改综合评分；转头加 yawRatio 交叉验证；低头加下半脸投影抑制写字/侧脸误报。灵敏度滑块语义与手感保持不变。
- **功能**：localStorage 本地留档（默认关闭，`cm_events_v1` + 开关记忆 `cm_persist_on`，仅存缩略图）；CSV 导出增加会话摘要与日期列；`__MONITOR__` 暴露 getCfg/saveEvents/loadEvents。
- **界面**：新增"本地留档"开关；统计卡文案与实测口径对齐；隐私说明同步更新。

### 2.0-a 最小验证版（2026-12-18 晚）
- **PnP 姿态**：内置 9 个 3D 锚点 + 弱透视正交投影闭式解，从已有 68 点反解俯仰/偏航/翻滚角；作为几何法的交叉验证（俯仰 ≥8°、偏航 ≥6°），阈值与滑块手感不变，关键点不足时放行。
- **EAR 眼状态**：双眼纵横比识别持续闭眼，新增第 4 类 `doze` 疑似打盹（EAR<0.15 持续 `dur×1.1`，排除侧脸/深低头），同步统计卡、分布条、CSV、弹窗与持久化。
- **验证**：`poseSelfTest()` 合成四姿态自测全过；`__MONITOR__` 暴露 `solvePnP/calcEAR/poseSelfTest`；Edge CDP 回归 `status=pass`。合成自测只证明算法正确，真实误报率仍需实拍 A/B 统计。详见 `2.0a_验证报告.md`。
- **构建**：`build.py` 支持 `CM_OUT` 自定义输出名，`cdp_regress.py` 支持 `CM_HTML` / `CM_REPORT_DIR`。
- **提示音修复**：原音量 0.05~0.06 的短正弦 beep 在一体机上几乎听不见；改为 0.20~0.24 的 2~3 声递进警报音（`soundSequence`），开开关立即播确认音，新增「试听」按钮（不受开关限制），并在 `resume()` 完成后再排程避免静音。`build/diag_audio.py` 可实测开关→AudioContext→振荡器链路。

## 7. 已知限制

- 基于头部姿态（几何 + PnP 交叉验证）、眼睑闭合（EAR）与双人距离的视觉特征，**无法识别手部动作**，无法完全区分"看桌底"与"低头写字/看书"。
- 遮挡、侧脸、逆光、人脸过小时可能误报或漏报；告警须由教师人工复核，不作为处分依据。
- 检测间隔 170–300ms，目标快速移动时可能有短暂延迟；同一 ID 在遮挡后可能重编号。
- `file://` 下浏览器可能提示 wasm 后端加载失败的 console 信息，不影响功能。

---

*文档生成于 2026-12-18*

---

## 二进制依赖

模型权重（`vendor/models/*.bin`）与封面图（`cover/`）以原生文件提交，clone 后无需额外还原，直接运行 `python build.py` 即可重新打包单文件 HTML。

> 本项目仅作技术验证与教研辅助用途，涉及未成年人场景时请遵守所在地关于个人信息保护与人脸识别的相关规定，使用前应充分告知并取得必要同意，**不得作为处分学生的唯一依据**。
