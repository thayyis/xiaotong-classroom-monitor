/* ============================================================
   课堂行为智能监测 —— 应用逻辑
   纯前端本地运行：摄像头采集 → face-api 多人脸+68 关键点 →
   跟踪 / 姿态估算 / 动作状态机 → Canvas 圈注 + 告警留证
   ============================================================ */
(function () {
  "use strict";

  /* ---------------- 基础工具 ---------------- */
  var $ = function (id) { return document.getElementById(id); };
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
  function mid(a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function fmtClock(d) { return pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds()); }
  function fmtTime(d) { return pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds()); }
  function dateStamp(d) {
    d = d || new Date();
    return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + "_" + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
  }
  function downloadBlob(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 400);
  }
  function downloadDataURL(dataUrl, name) {
    var a = document.createElement("a");
    a.href = dataUrl; a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { document.body.removeChild(a); }, 400);
  }
  function csvCell(v) {
    v = v == null ? "" : String(v);
    if (/[",\n\r]/.test(v)) return '"' + v.replace(/"/g, '""') + '"';
    return v;
  }
  // 生成缩放后的留证截图：限制最大边，显著降低 60 条告警的内存占用
  var shotCanvas = null;
  function makeSnapshot(maxEdge, quality) {
    var src = state.canvas;
    if (!src || !src.width) return null;
    maxEdge = maxEdge || 720; quality = quality || 0.72;
    var w = src.width, h = src.height;
    var scale = Math.min(1, maxEdge / Math.max(w, h));
    var tw = Math.max(1, Math.round(w * scale)), th = Math.max(1, Math.round(h * scale));
    if (!shotCanvas) shotCanvas = document.createElement("canvas");
    shotCanvas.width = tw; shotCanvas.height = th;
    var c = shotCanvas.getContext("2d");
    c.drawImage(src, 0, 0, tw, th);
    return shotCanvas.toDataURL("image/jpeg", quality);
  }

  /* ---------------- 行为类型元数据 ---------------- */
  var TYPE_META = {
    down: {
      label: "低头看桌底", short: "看桌底", tag: "t-down", color: "#fb6b6b", sev: "danger",
      note: "检测到头部持续深低头、面部朝向桌面下方。该动作可能是在看桌底，也可能是低头写字或看书，请结合现场情况复核。"
    },
    look: {
      label: "东张西望", short: "东张西望", tag: "t-look", color: "#fbbf24", sev: "warn",
      note: "检测到头部明显左右转动、视线偏离讲台方向。请结合学生是否在看黑板、同学或其他物品综合判断。"
    },
    whisper: {
      label: "交头接耳", short: "交头接耳", tag: "t-whisper", color: "#fb923c", sev: "danger",
      note: "检测到两名学生脸部距离很近且头部朝向彼此，呈交谈姿态。请结合座位距离与现场情况复核。"
    },
    doze: {
      label: "疑似打盹", short: "打盹", tag: "t-doze", color: "#a78bfa", sev: "warn",
      note: "检测到双眼持续闭合、头部姿态相对稳定的疑似打盹/走神状态。短暂眨眼不会触发（需持续闭合），请结合现场情况复核。"
    }
  };

  /* ---------------- 灵敏度预设 / 性能模式 ---------------- */
  var PRESETS = {
    loose:  { down: 85, yaw: 85, dist: 85, dur: 10 },
    normal: { down: 55, yaw: 55, dist: 55, dur: 18 },
    strict: { down: 20, yaw: 20, dist: 20, dur: 28 }
  };
  var PERF = {
    smooth:   { inputSize: 320, interval: 300, hint: "流畅模式：检测更快、占用更低，适合配置较老的一体机；人脸较小时精度略降。" },
    balanced: { inputSize: 416, interval: 230, hint: "均衡模式：兼顾识别速度与准确率，适合大多数教室电脑。" },
    precise:  { inputSize: 512, interval: 170, hint: "精准模式：学生较远、人脸较小时识别更准，对电脑性能要求更高。" }
  };
  var COOLDOWN_MS = 12000;   // 同一目标同一动作告警冷却
  var MISS_LIMIT = 9;        // 连续漏检帧数后删除目标
  var EMA = 0.55;            // 关键点/框平滑系数

  /* ---------------- 全局状态 ---------------- */
  var state = {
    modelReady: false,
    modelLoading: false,
    running: false,
    starting: false,
    stream: null,
    video: null,
    canvas: null,
    ctx: null,
    tracks: new Map(),
    pairStates: new Map(),
    nextId: 1,
    events: [],
    eventSeq: 0,
    counts: { down: 0, look: 0, whisper: 0, doze: 0 },
    perf: "balanced",
    soundOn: false,
    showNormalBox: true,
    autoShot: true,
    monitorStart: 0,
    rafId: null,
    detectTimer: null,
    detecting: false,
    backend: "—",
    currentEventId: null,
    audioCtx: null,
    bannerTimer: null,
    lastFrameTs: 0,
    cfg: null,          // 阈值配置缓存（避免每帧读 DOM）
    persist: false,     // 是否在本地保留告警记录（默认关闭）
    filter: "all"       // 告警列表筛选：all / unreviewed
  };

  var el = {};
  function cacheDom() {
    [
      "modelBadge", "modelDot", "modelText", "camBadge", "camDot", "camText", "countNum", "clock",
      "btnHelp", "btnFullscreen", "stage", "view", "video", "recBox", "recText", "backendText",
      "resText", "alertBanner", "bannerTitle", "bannerSub", "hudHint", "timerText",
      "overlay", "ovIllus", "ovTitle", "ovDesc", "ovTags", "loadBar", "loadText", "errMsg",
      "btnStart", "btnStartText", "btnRetry", "btnStartStop", "btnStartStopText", "presetGroup",
      "btnSound", "btnTestSound", "soundText", "btnSnapshot", "btnExport", "btnClear", "sessionPill",
      "statTracks", "statCheat", "statLook", "statNormal", "statDoze", "distTotal",
      "num-down", "fill-down", "num-look", "fill-look", "num-whisper", "fill-whisper", "num-doze", "fill-doze",
      "alertCount", "btnClear2", "alertList", "alertEmpty",
      "rangeDown", "valDown", "rangeYaw", "valYaw", "rangeDist", "valDist", "rangeDur", "valDur",
      "perfGroup", "perfHint", "toggleNormalBox", "toggleAutoShot", "togglePersist",
      "alertModal", "modalHeadIcon", "alertModalTitle", "btnModalClose", "modalShot",
      "mTime", "mTarget", "mType", "mConf", "mDur", "mStatus", "mNote",
      "btnDownloadShot", "btnMarkReviewed", "mReviewText", "btnModalClose2",
      "helpModal", "btnHelpClose", "btnHelpOk", "toastWrap"
    ].forEach(function (id) { el[id] = $(id); });
    state.video = el.video;
    state.canvas = el.view;
    state.ctx = el.view.getContext("2d");
  }

  /* ---------------- 配置读取（滑块 → 阈值） ---------------- */
  // 从滑块实时计算配置；仅在参数变更时调用，结果写入缓存供热路径使用
  function readConfig() {
    var ds = (+el.rangeDown.value) / 100;
    var ys = (+el.rangeYaw.value) / 100;
    var rs = (+el.rangeDist.value) / 100;
    var dur = (+el.rangeDur.value) / 10;
    state.cfg = {
      downPitch: 0.80 - ds * 0.16,          // 0.80(严格) ~ 0.64(宽松)
      yaw: 0.30 - ys * 0.14,               // 0.30 ~ 0.16
      distRatio: 1.85 - rs * 0.55,         // 1.85 ~ 1.30（脸宽倍数）
      durBase: dur,
      durDown: dur * 1.15,
      durLook: dur * 0.8,
      durWhisper: dur * 0.9,
      durDoze: dur * 1.1        // 闭眼需持续更久，避免眨眼误报（2.0-a）
    };
    return state.cfg;
  }
  // 热路径直接读缓存，避免每帧、每目标重复访问 DOM
  function getCfg() { return state.cfg || readConfig(); }
  function sensWord(v) { return v <= 30 ? "严格" : (v >= 70 ? "宽松" : "标准"); }
  function syncRangeLabels() {
    readConfig(); // 参数变更后刷新阈值缓存
    el.valDown.textContent = sensWord(+el.rangeDown.value);
    el.valYaw.textContent = sensWord(+el.rangeYaw.value);
    el.valDist.textContent = sensWord(+el.rangeDist.value);
    el.valDur.textContent = (+el.rangeDur.value / 10).toFixed(1) + " 秒";
    [["rangeDown", "valDown"], ["rangeYaw", "valYaw"], ["rangeDist", "valDist"], ["rangeDur", "valDur"]].forEach(function (pair) {
      var r = el[pair[0]];
      var pct = ((r.value - r.min) / (r.max - r.min)) * 100;
      r.style.setProperty("--fill", pct + "%");
    });
  }
  function applyPreset(name) {
    var p = PRESETS[name];
    if (!p) return;
    el.rangeDown.value = p.down;
    el.rangeYaw.value = p.yaw;
    el.rangeDist.value = p.dist;
    el.rangeDur.value = p.dur;
    syncRangeLabels();
    Array.prototype.forEach.call(el.presetGroup.querySelectorAll(".seg-btn"), function (b) {
      b.classList.toggle("active", b.getAttribute("data-preset") === name);
    });
  }

  /* ---------------- 徽章 / 覆盖层 ---------------- */
  function setModelBadge(mode, text) {
    el.modelDot.className = "dot " + mode;
    el.modelText.textContent = text;
  }
  function setCamBadge(mode, text) {
    el.camDot.className = "dot " + mode;
    el.camText.textContent = text;
  }
  var ICON_CAMERA = '<svg class="ic"><use href="#i-camera" xlink:href="#i-camera"></use></svg>';
  var ICON_VIDEO_OFF = '<svg class="ic"><use href="#i-video-off" xlink:href="#i-video-off"></use></svg>';
  function setOverlay(mode, opts) {
    opts = opts || {};
    var ov = el.overlay;
    if (mode === "hidden") { ov.classList.add("hidden"); return; }
    ov.classList.remove("hidden");
    el.ovTags.classList.toggle("hidden", mode !== "idle");
    el.loadBar.classList.toggle("hidden", mode !== "loading");
    el.loadText.classList.toggle("hidden", mode !== "loading");
    el.errMsg.classList.toggle("hidden", mode !== "error");
    el.btnStart.classList.toggle("hidden", mode === "loading" || mode === "error");
    el.btnRetry.classList.toggle("hidden", mode !== "error");
    el.ovIllus.classList.toggle("ov-error", mode === "error");
    if (mode === "idle") {
      el.ovIllus.innerHTML = ICON_CAMERA;
      el.ovTitle.textContent = opts.title || "开启摄像头，开始课堂行为监测";
      el.ovDesc.textContent = opts.desc || "AI 将在本机实时识别学生的异常动作，发现疑似作弊行为时立即圈出目标并标注动作类型，同时记录截图与时间，供老师复核。";
      el.btnStartText.textContent = opts.btnText || "开启摄像头开始监测";
    } else if (mode === "loading") {
      el.ovIllus.innerHTML = '<div class="spinner"></div>';
      el.ovTitle.textContent = opts.title || "正在启动…";
      el.ovDesc.textContent = opts.desc || "正在加载本地 AI 模型并打开摄像头，请稍候。";
      el.loadText.textContent = opts.loadText || "正在加载本地 AI 模型…";
    } else if (mode === "error") {
      el.ovIllus.innerHTML = ICON_VIDEO_OFF;
      el.ovTitle.textContent = opts.title || "无法开启摄像头";
      el.ovDesc.textContent = opts.desc || "请根据下面的提示检查摄像头与浏览器权限。";
      el.errMsg.textContent = opts.msg || "";
    }
  }

  /* ---------------- 模型加载（页面打开后自动进行） ---------------- */
  function initModel() {
    if (state.modelReady || state.modelLoading) return;
    state.modelLoading = true;
    setModelBadge("loading", "模型加载中");
    setOverlay("loading", { title: "正在加载本地 AI 模型", desc: "模型已内置在本文件中，无需联网，首次加载约需几秒钟。", loadText: "正在初始化视觉引擎与人脸模型…" });
    Promise.resolve()
      .then(function () { return faceapi.tf.ready(); })
      .then(function () {
        state.backend = faceapi.tf.getBackend() || "unknown";
        el.backendText.textContent = "引擎 " + state.backend;
        return faceapi.nets.tinyFaceDetector.loadFromUri("models");
      })
      .then(function () { return faceapi.nets.faceLandmark68Net.loadFromUri("models"); })
      .then(function () {
        state.modelReady = true;
        state.modelLoading = false;
        setModelBadge("ok", "模型就绪");
        el.backendText.textContent = "引擎 " + state.backend + " · 本地模型";
        setOverlay("idle");
      })
      .catch(function (err) {
        state.modelLoading = false;
        state.modelReady = false;
        setModelBadge("danger", "模型加载失败");
        setOverlay("error", {
          title: "AI 模型加载失败",
          desc: "视觉引擎未能从本文件内联数据中加载。请关闭本页面后重新双击打开；若仍失败，请确认文件完整（大小约 2MB 以上）。",
          msg: "错误信息：" + ((err && err.message) ? err.message : String(err))
        });
        console.error("model init failed", err);
      });
  }

  /* ---------------- 摄像头 ---------------- */
  function startCamera() {
    if (state.running || state.starting) return;
    if (!state.modelReady) {
      toast("AI 模型尚未就绪，请稍候或点击「重新加载」", "warn");
      initModel();
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setOverlay("error", {
        title: "当前浏览器不支持摄像头调用",
        desc: "请使用 Microsoft Edge 或 Google Chrome 最新版打开本文件；希沃一体机自带浏览器若过旧，请安装 Edge 后重试。",
        msg: "navigator.mediaDevices 不可用（可能是浏览器过旧，或页面未在安全上下文中打开）。"
      });
      return;
    }
    state.starting = true;
    setCamBadge("loading", "摄像头启动中");
    setOverlay("loading", { title: "正在打开摄像头", desc: "浏览器可能弹出权限请求，请点击「允许」。", loadText: "正在请求摄像头权限…" });
    navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" },
      audio: false
    }).then(function (stream) {
      state.stream = stream;
      state.video.srcObject = stream;
      return state.video.play();
    }).then(function () {
      state.starting = false;
      state.running = true;
      state.monitorStart = Date.now();
      setCamBadge("ok", "监测中");
      el.recBox.classList.remove("idle");
      el.recText.textContent = "监测中";
      el.btnStartStop.className = "btn-stop";
      el.btnStartStop.querySelector("use").setAttribute("href", "#i-stop");
      el.btnStartStop.querySelector("use").setAttribute("xlink:href", "#i-stop");
      el.btnStartStopText.textContent = "停止监测";
      el.hudHint.innerHTML = '<svg class="ic"><use href="#i-eye" xlink:href="#i-eye"></use></svg><span>监测中 · 发现疑似动作会立即圈出并记录，请老师留意右侧告警</span>';
      setOverlay("hidden");
      el.stage.classList.add("is-live");
      var v = state.video;
      el.resText.textContent = (v.videoWidth || "?") + "×" + (v.videoHeight || "?");
      state.rafId = requestAnimationFrame(renderLoop);
      scheduleDetect(60);
      toast("监测已开始，请确认画面中每个学生都有检测框", "ok");
    }).catch(function (err) {
      state.starting = false;
      handleCameraError(err);
    });
  }

  function handleCameraError(err) {
    var name = err && err.name ? err.name : "";
    var msg = "";
    var title = "无法开启摄像头";
    if (name === "NotAllowedError" || name === "SecurityError") {
      title = "摄像头权限被拒绝";
      msg = "请点击浏览器地址栏左侧的锁形/摄像头图标，将「摄像头」权限设为「允许」，然后点击「重新尝试」。若使用希沃一体机，请同时检查系统设置中的摄像头隐私开关是否开启。";
    } else if (name === "NotFoundError" || name === "OverconstrainedError" || name === "DevicesNotFoundError") {
      title = "未检测到摄像头";
      msg = "请确认一体机自带摄像头或外接 USB 摄像头已连接、驱动正常；可先打开系统「相机」应用确认画面正常，再回到本页重试。";
    } else if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") {
      title = "摄像头被占用或无法读取";
      msg = "请关闭其他正在使用摄像头的程序（如会议软件、直播软件、系统相机、其他网页），然后点击「重新尝试」。";
    } else {
      msg = "摄像头启动失败：" + ((err && err.message) ? err.message : String(err)) + "。请检查设备连接与浏览器权限后重试。";
    }
    setCamBadge("danger", "摄像头异常");
    setOverlay("error", { title: title, msg: msg });
    console.error("getUserMedia failed", err);
  }

  function stopCamera() {
    state.running = false;
    state.starting = false;
    if (state.detectTimer) { clearTimeout(state.detectTimer); state.detectTimer = null; }
    if (state.rafId) { cancelAnimationFrame(state.rafId); state.rafId = null; }
    if (state.stream) { state.stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} }); state.stream = null; }
    if (state.video) state.video.srcObject = null;
    state.tracks.clear();
    state.pairStates.clear();
    state.detecting = false;
    el.stage.classList.remove("is-live");
    if (state.ctx && state.canvas) state.ctx.clearRect(0, 0, state.canvas.width, state.canvas.height);
    setCamBadge("", "摄像头未开启");
    el.recBox.classList.add("idle");
    el.recText.textContent = "待机";
    el.timerText.textContent = "00:00";
    el.btnStartStop.className = "btn-start";
    el.btnStartStop.querySelector("use").setAttribute("href", "#i-play");
    el.btnStartStop.querySelector("use").setAttribute("xlink:href", "#i-play");
    el.btnStartStopText.textContent = "开始监测";
    el.hudHint.innerHTML = '<svg class="ic"><use href="#i-eye" xlink:href="#i-eye"></use></svg><span>点击下方「开启摄像头」开始监测，建议摄像头正对学生、光线充足</span>';
    el.countNum.textContent = "0";
    el.resText.textContent = "—";
    setOverlay("idle", { title: "监测已停止", desc: "告警记录仍保留在右侧，可导出 CSV 或点击查看截图；重新开始监测将继续识别。", btnText: "重新开启摄像头" });
    updateStats();
  }

  /* ---------------- 检测循环（串行，避免堆积） ---------------- */
  function scheduleDetect(delay) {
    if (!state.running) return;
    state.detectTimer = setTimeout(detectLoop, delay == null ? PERF[state.perf].interval : delay);
  }
  function detectLoop() {
    if (!state.running) return;
    runOneDetection().then(function () {
      if (state.running) scheduleDetect();
    }).catch(function (e) {
      console.error("detect loop error", e);
      if (state.running) scheduleDetect(400);
    });
  }
  function runOneDetection() {
    if (state.detecting || !state.video || state.video.readyState < 2 || !state.video.videoWidth) return Promise.resolve();
    state.detecting = true;
    var perf = PERF[state.perf];
    var opts = new faceapi.TinyFaceDetectorOptions({ inputSize: perf.inputSize, scoreThreshold: 0.42 });
    return faceapi.detectAllFaces(state.video, opts).withFaceLandmarks().then(function (dets) {
      processDetections(dets, performance.now());
    }).then(function () { state.detecting = false; }, function (e) { state.detecting = false; throw e; });
  }

  /* ---------------- 人脸跟踪 ---------------- */
  function iouBox(a, b) {
    var x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
    var x2 = Math.min(a.x + a.width, b.x + b.width), y2 = Math.min(a.y + a.height, b.y + b.height);
    var inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    var union = a.width * a.height + b.width * b.height - inter;
    return union > 0 ? inter / union : 0;
  }
  function centerOf(b) { return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; }

  function createTrack(d, now) {
    var id = state.nextId++;
    return {
      id: id,
      box: { x: d.box.x, y: d.box.y, width: d.box.width, height: d.box.height },
      score: d.score,
      lm: d.lm.map(function (p) { return { x: p.x, y: p.y }; }),
      lastSeen: now, miss: 0, pose: null,
      acts: {
        down: { active: false, since: 0, lastTrue: 0, fired: false, lastFire: 0, strength: 0 },
        look: { active: false, since: 0, lastTrue: 0, fired: false, lastFire: 0, strength: 0, dir: 0 },
        doze: { active: false, since: 0, lastTrue: 0, fired: false, lastFire: 0, strength: 0 }
      },
      whisper: null,
      activeKinds: []
    };
  }
  function updateTrackFromDet(t, d, now) {
    t.miss = 0; t.lastSeen = now; t.score = d.score;
    var a = EMA;
    t.box.x = t.box.x * (1 - a) + d.box.x * a;
    t.box.y = t.box.y * (1 - a) + d.box.y * a;
    t.box.width = t.box.width * (1 - a) + d.box.width * a;
    t.box.height = t.box.height * (1 - a) + d.box.height * a;
    if (t.lm && d.lm && t.lm.length === d.lm.length) {
      for (var i = 0; i < d.lm.length; i++) {
        t.lm[i].x = t.lm[i].x * (1 - a) + d.lm[i].x * a;
        t.lm[i].y = t.lm[i].y * (1 - a) + d.lm[i].y * a;
      }
    } else {
      t.lm = d.lm.map(function (p) { return { x: p.x, y: p.y }; });
    }
  }

  function processDetections(dets, now) {
    var tracks = state.tracks;
    var detections = dets.map(function (d) {
      return { box: d.detection.box, score: d.detection.score, lm: d.landmarks.positions };
    });
    var pairs = [];
    tracks.forEach(function (t) {
      detections.forEach(function (d, di) {
        var iou = iouBox(t.box, d.box);
        // 综合评分：IoU + 中心邻近度 + 尺寸相似度，快速移动时更不易丢失 ID
        var cT = centerOf(t.box), cD = centerOf(d.box);
        var scale = Math.max(t.box.width, t.box.height, d.box.width, d.box.height, 1);
        var prox = 1 - Math.min(1, dist(cT, cD) / (scale * 0.6));
        var sizeSim = 1 - Math.min(1, Math.abs(t.box.width - d.box.width) / Math.max(t.box.width, d.box.width, 1));
        var score = iou * 0.6 + prox * 0.3 + sizeSim * 0.1;
        if (iou > 0.2 || (prox > 0.7 && sizeSim > 0.5)) {
          pairs.push({ tid: t.id, di: di, iou: score });
        }
      });
    });
    pairs.sort(function (a, b) { return b.iou - a.iou; });
    var matchedT = {}, matchedD = {};
    pairs.forEach(function (p) {
      if (matchedT[p.tid] || matchedD[p.di]) return;
      matchedT[p.tid] = true; matchedD[p.di] = true;
      updateTrackFromDet(tracks.get(p.tid), detections[p.di], now);
    });
    detections.forEach(function (d, i) {
      if (!matchedD[i]) {
        var t = createTrack(d, now);
        tracks.set(t.id, t);
      }
    });
    tracks.forEach(function (t) {
      if (!matchedT[t.id]) {
        t.miss++;
        if (t.miss > MISS_LIMIT) tracks.delete(t.id);
      }
    });
    tracks.forEach(function (t) { if (t.miss === 0) analyzeTrack(t, now); });
    analyzePairs(now);
    updateStats();
  }

  /* ---------------- 2.0-a：PnP 头部姿态 + EAR 眼状态 ----------------
     只用已有的 68 个 2D 关键点，不引入新模型、不联网：
     · PnP：把 2D 点反解成与脸大小/距离无关的俯仰/偏航角，作为几何法的「第二意见」
     · EAR：双眼纵横比，识别闭眼/打盹，并抑制侧脸误判
  ------------------------------------------------------------------ */
  // 内置 3D 人脸模型锚点（X 右 / Y 下 / Z 朝相机，以眼距归一化）
  var P3D = [
    { i: 36, x: -0.32, y: -0.13, z: 0.00 },
    { i: 39, x: -0.11, y: -0.13, z: 0.04 },
    { i: 42, x:  0.11, y: -0.13, z: 0.04 },
    { i: 45, x:  0.32, y: -0.13, z: 0.00 },
    { i: 30, x:  0.00, y:  0.13, z: 0.30 },
    { i: 33, x:  0.00, y:  0.05, z: 0.22 },
    { i:  8, x:  0.00, y:  0.52, z: 0.06 },
    { i: 48, x: -0.17, y:  0.34, z: 0.12 },
    { i: 54, x:  0.17, y:  0.34, z: 0.12 }
  ];

  // 3×3 线性方程组求解（高斯-约当消元），供正交投影最小二乘使用
  function solve3(G, b) {
    var M = [
      [G[0][0], G[0][1], G[0][2], b[0]],
      [G[1][0], G[1][1], G[1][2], b[1]],
      [G[2][0], G[2][1], G[2][2], b[2]]
    ];
    for (var c = 0; c < 3; c++) {
      var piv = c;
      for (var r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
      if (Math.abs(M[piv][c]) < 1e-9) return null;
      if (piv !== c) { var sw = M[piv]; M[piv] = M[c]; M[c] = sw; }
      var dv = M[c][c];
      for (var k = c; k < 4; k++) M[c][k] /= dv;
      for (var rr = 0; rr < 3; rr++) {
        if (rr === c) continue;
        var f = M[rr][c];
        if (!f) continue;
        for (var kk = c; kk < 4; kk++) M[rr][kk] -= f * M[c][kk];
      }
    }
    return [M[0][3], M[1][3], M[2][3]];
  }

  // 弱透视（正交投影）PnP：返回与距离无关的头部角度（度），null 表示关键点不可用
  function solvePnP(lm) {
    if (!lm || lm.length < 68) return null;
    var pts = P3D.map(function (p) {
      return { P: p, q: lm[p.i] };
    }).filter(function (o) { return o.q && isFinite(o.q.x) && isFinite(o.q.y); });
    if (pts.length < 6) return null;

    // 兼容镜像画面：统一强制「画面右为 +x」，y 向下为正
    var xs = (lm[45].x - lm[36].x) >= 0 ? 1 : -1;
    var cx = 0, cy = 0, mx = 0, my = 0, mz = 0;
    pts.forEach(function (o) {
      o.u = xs * o.q.x; o.v = o.q.y;
      cx += o.u; cy += o.v;
      mx += o.P.x; my += o.P.y; mz += o.P.z;
    });
    var n = pts.length;
    cx /= n; cy /= n; mx /= n; my /= n; mz /= n;

    var G = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], bx = [0, 0, 0], by = [0, 0, 0];
    pts.forEach(function (o) {
      var V = [o.P.x - mx, o.P.y - my, o.P.z - mz];
      var u = o.u - cx, v = o.v - cy;
      for (var a = 0; a < 3; a++) {
        bx[a] += u * V[a]; by[a] += v * V[a];
        for (var b = 0; b < 3; b++) G[a][b] += V[a] * V[b];
      }
    });
    var r1 = solve3(G, bx), r2 = solve3(G, by);
    if (!r1 || !r2) return null;
    var n1 = Math.hypot(r1[0], r1[1], r1[2]) || 1;
    var n2 = Math.hypot(r2[0], r2[1], r2[2]) || 1;
    r1 = [r1[0] / n1, r1[1] / n1, r1[2] / n1];
    r2 = [r2[0] / n2, r2[1] / n2, r2[2] / n2];
    var r3 = [
      r1[1] * r2[2] - r1[2] * r2[1],
      r1[2] * r2[0] - r1[0] * r2[2],
      r1[0] * r2[1] - r1[1] * r2[0]
    ];
    var rad = 180 / Math.PI;
    return {
      pitch: Math.asin(clamp(r2[2], -1, 1)) * rad,   // 正 = 低头
      yaw: Math.atan2(r1[2], r3[2]) * rad,           // 正 = 鼻尖偏画面右
      roll: Math.atan2(-r2[0], r1[0]) * rad          // 正 = 头部倾斜
    };
  }

  // 双眼 EAR（眼睛纵横比）：睁眼约 0.25~0.35，闭眼趋近 0
  function calcEAR(lm) {
    if (!lm || lm.length < 48) return 0;
    var r = (dist(lm[37], lm[41]) + dist(lm[38], lm[40])) / (2 * Math.max(1e-3, dist(lm[36], lm[39])));
    var l = (dist(lm[43], lm[47]) + dist(lm[44], lm[46])) / (2 * Math.max(1e-3, dist(lm[42], lm[45])));
    return (r + l) / 2;
  }

  /* ---------------- 头部姿态估算（68 关键点几何法） ---------------- */
  function computePose(lm) {
    var rEye = mid(lm[36], lm[39]);   // 人物右眼（画面左侧）
    var lEye = mid(lm[42], lm[45]);   // 人物左眼（画面右侧）
    var E = mid(rEye, lEye);
    var eyeW = Math.max(1, dist(lm[36], lm[45]));
    var N = lm[30], Nb = lm[33], M = mid(lm[48], lm[54]), C = lm[8];
    var yaw = (N.x - E.x) / eyeW;                       // 正：鼻尖偏向画面右侧
    var dR = dist(N, rEye), dL = dist(N, lEye);
    var yawRatio = (dR - dL) / Math.max(1, dR + dL);
    var eyeMouthY = Math.max(1, M.y - E.y);
    var pitch = (N.y - E.y) / eyeMouthY;                 // 正面约 0.55~0.65，低头增大
    var lowerFace = dist(Nb, C) / eyeW;                // 鼻底到下巴 / 眼宽（辅助）
    var roll = Math.atan2(lEye.y - rEye.y, lEye.x - rEye.x);
    var pnp = solvePnP(lm);
    var ear = calcEAR(lm);
    return {
      yaw: yaw, yawRatio: yawRatio, pitch: pitch, lowerFace: lowerFace, roll: roll, eyeW: eyeW,
      pnpPitch: pnp ? pnp.pitch : null,
      pnpYaw: pnp ? pnp.yaw : null,
      pnpRoll: pnp ? pnp.roll : null,
      ear: ear,
      eyeClosed: ear > 0 && ear < 0.15
    };
  }

  // 合成关键点自测：验证 PnP/EAR 在正脸/低头/转头/闭眼四种姿态下的解算
  function poseSelfTest() {
    function synth(pitchDeg, yawDeg, open) {
      var pr = pitchDeg * Math.PI / 180, yr = yawDeg * Math.PI / 180;
      var cy = Math.cos(yr), sy = Math.sin(yr), cp = Math.cos(pr), sp = Math.sin(pr);
      function proj(p) {
        // 与 solvePnP 的角度约定一致：pitch 正 = 低头，yaw 正 = 鼻尖偏画面右
        var y = p.y * cp + p.z * sp;
        var z = -p.y * sp + p.z * cp;
        var x = p.x * cy + z * sy;
        return { x: 240 + x * 200, y: 160 + y * 200 };
      }
      var lm = new Array(68).fill(0).map(function () { return { x: 240, y: 160 }; });
      P3D.forEach(function (p) { lm[p.i] = proj(p); });
      var rE = mid(lm[36], lm[39]), lE = mid(lm[42], lm[45]);
      var dy = open ? 6 : 0.8;
      // 眼睑上下点保持同一 x，EAR 分子才只反映「开口高度」
      lm[37] = { x: rE.x - 8, y: rE.y - dy };
      lm[41] = { x: rE.x - 8, y: rE.y + dy };
      lm[38] = { x: rE.x + 8, y: rE.y - dy };
      lm[40] = { x: rE.x + 8, y: rE.y + dy };
      lm[43] = { x: lE.x - 8, y: lE.y - dy };
      lm[47] = { x: lE.x - 8, y: lE.y + dy };
      lm[44] = { x: lE.x + 8, y: lE.y - dy };
      lm[46] = { x: lE.x + 8, y: lE.y + dy };
      return lm;
    }
    function probe(pitchDeg, yawDeg, open) {
      var p = computePose(synth(pitchDeg, yawDeg, open));
      return { pnpPitch: p.pnpPitch, pnpYaw: p.pnpYaw, ear: p.ear, eyeClosed: p.eyeClosed };
    }
    function num(v) { return typeof v === "number" && isFinite(v); }
    var front = probe(0, 0, true), down = probe(26, 0, true);
    var turn = probe(0, 26, true), closed = probe(0, 0, false);
    var pass = num(front.pnpPitch) && num(front.pnpYaw) &&
      Math.abs(front.pnpPitch) < 8 && Math.abs(front.pnpYaw) < 8 && !front.eyeClosed &&
      num(down.pnpPitch) && down.pnpPitch > 15 &&
      num(turn.pnpYaw) && Math.abs(turn.pnpYaw) > 15 && closed.eyeClosed;
    return { front: front, down: down, turn: turn, closed: closed, pass: pass };
  }

  function confidenceOf(score, str) {
    return clamp(score * 0.55 + str * 0.45, 0.5, 0.98);
  }

  /* ---------------- 动作状态机（持续确认 + 冷却） ---------------- */
  function updateAct(act, cond, strength, now, durMs, cooldownMs, onFire) {
    if (cond) {
      if (!act.active) { act.active = true; act.since = now; act.fired = false; }
      act.lastTrue = now;
      act.strength = strength;
      var held = now - act.since;
      if (held >= durMs && (!act.fired || now - act.lastFire >= cooldownMs)) {
        act.fired = true;
        act.lastFire = now;
        onFire(strength, held / 1000);
      }
    } else if (act.active && now - (act.lastTrue || now) > 350) {
      act.active = false; act.since = 0; act.fired = false; act.strength = 0;
    }
  }

  function analyzeTrack(t, now) {
    var cfg = getCfg();
    var pose = computePose(t.lm);
    t.pose = pose;
    var pnpPitchTxt = pose.pnpPitch == null ? "—" : pose.pnpPitch.toFixed(1) + "°";

    // 低头判定（2.0-a）：几何俯仰 + 面部尺度 + PnP 角度「第二意见」。
    // PnP 角度与脸大小/距离无关，可过滤近距离学生几何比值虚高造成的误报；滑块阈值不变。
    var yrAbs = Math.abs(pose.yawRatio);
    var deep = pose.pitch >= cfg.downPitch;
    var faceCue = pose.lowerFace <= 2.05;   // 深低头时下半脸投影压缩
    var pnpDownOk = pose.pnpPitch == null || pose.pnpPitch >= 8;  // 关键点不足时不误伤
    var downCond = deep && faceCue && yrAbs < 0.55 && pnpDownOk;
    var downStr = clamp((pose.pitch - (cfg.downPitch - 0.10)) / 0.20, 0.12, 1);
    updateAct(t.acts.down, downCond, downStr, now, cfg.durDown * 1000, COOLDOWN_MS, function (str, held) {
      emitAlert({
        type: "down", tracks: [t], confidence: confidenceOf(t.score, str), duration: held,
        detail: "头部俯仰特征 " + pose.pitch.toFixed(2) + "（阈值 " + cfg.downPitch.toFixed(2) + "）、PnP 俯仰 " + pnpPitchTxt + "，持续 " + held.toFixed(1) + " 秒，疑似低头看向桌面/桌底。"
      });
    });

    // 转头判定：鼻尖偏移 + 双眼距离差 + PnP 偏航三重交叉验证，减少正脸微偏误报
    var yawAbs = Math.abs(pose.yaw);
    var yawCross = yrAbs >= Math.abs(pose.yaw) * 0.18;
    var pnpYawOk = pose.pnpYaw == null || Math.abs(pose.pnpYaw) >= 6;
    var lookCond = yawAbs >= cfg.yaw && yawCross && pnpYawOk;
    var lookStr = clamp((yawAbs - cfg.yaw) / 0.18, 0.12, 1);
    t.acts.look.dir = pose.yaw > 0 ? 1 : -1;
    updateAct(t.acts.look, lookCond, lookStr, now, cfg.durLook * 1000, COOLDOWN_MS, function (str, held) {
      emitAlert({
        type: "look", tracks: [t], confidence: confidenceOf(t.score, str), duration: held,
        detail: "头部转向画面" + (pose.yaw > 0 ? "右" : "左") + "侧，偏转特征 " + pose.yaw.toFixed(2) + "（阈值 ±" + cfg.yaw.toFixed(2) + "）、PnP 偏航 " + (pose.pnpYaw == null ? "—" : pose.pnpYaw.toFixed(1) + "°") + "，持续 " + held.toFixed(1) + " 秒，疑似东张西望。"
      });
    });

    // 疑似打盹（2.0-a）：EAR 持续过低 + 非侧脸/非深低头，短暂眨眼不会触发
    var dozeCond = pose.eyeClosed && yrAbs < 0.5 && !(pose.pnpPitch != null && pose.pnpPitch > 34);
    var dozeStr = clamp((0.15 - pose.ear) / 0.12, 0.25, 1);
    if (!t.acts.doze) t.acts.doze = { active: false, since: 0, lastTrue: 0, fired: false, lastFire: 0, strength: 0 };
    updateAct(t.acts.doze, dozeCond, dozeStr, now, cfg.durDoze * 1000, COOLDOWN_MS, function (str, held) {
      emitAlert({
        type: "doze", tracks: [t], confidence: confidenceOf(t.score, str), duration: held,
        detail: "双眼 EAR " + pose.ear.toFixed(3) + "（闭眼阈值 0.15）、PnP 俯仰 " + pnpPitchTxt + "，持续 " + held.toFixed(1) + " 秒，疑似打盹或走神；短暂眨眼不会触发。"
      });
    });

    t.activeKinds = [];
    if (t.acts.doze && t.acts.doze.active) t.activeKinds.push("doze");
    if (t.acts.down.active) t.activeKinds.push("down");
    if (t.acts.look.active) t.activeKinds.push("look");
    if (t.whisper && t.whisper.active) t.activeKinds.push("whisper");
  }

  /* ---------------- 交头接耳（双人距离 + 朝向） ---------------- */
  function analyzePairs(now) {
    var cfg = getCfg();
    var arr = [];
    state.tracks.forEach(function (t) { if (t.miss === 0 && t.pose) arr.push(t); });
    var liveKeys = {};
    arr.forEach(function (t) { t.whisper = null; });

    for (var i = 0; i < arr.length; i++) {
      for (var j = i + 1; j < arr.length; j++) {
        var A = arr[i], B = arr[j];
        var key = A.id < B.id ? A.id + "-" + B.id : B.id + "-" + A.id;
        liveKeys[key] = true;
        var cA = centerOf(A.box), cB = centerOf(B.box);
        var d = Math.hypot(cA.x - cB.x, cA.y - cB.y);
        var faceW = (A.box.width + B.box.width) / 2;
        var ratio = d / Math.max(1, faceW);
        var aLeft = cA.x < cB.x;
        var towardAB = aLeft ? A.pose.yaw > 0.10 : A.pose.yaw < -0.10;
        var towardBA = aLeft ? B.pose.yaw < -0.10 : B.pose.yaw > 0.10;
        var both = towardAB && towardBA;
        var one = towardAB || towardBA;
        var close = ratio <= cfg.distRatio;
        var cond = close && (both || (one && ratio <= cfg.distRatio * 0.82));
        var str = clamp((cfg.distRatio - ratio) / Math.max(0.2, cfg.distRatio * 0.5) + (both ? 0.25 : 0.1), 0.15, 1);

        var ps = state.pairStates.get(key);
        if (!ps) {
          ps = { key: key, aId: A.id, bId: B.id, active: false, since: 0, lastTrue: 0, fired: false, lastFire: 0, strength: 0 };
          state.pairStates.set(key, ps);
        }
        updateAct(ps, cond, str, now, cfg.durWhisper * 1000, COOLDOWN_MS, function (s, held) {
          emitAlert({
            type: "whisper", tracks: [A, B], confidence: confidenceOf(Math.min(A.score, B.score), s), duration: held,
            detail: "两人脸部间距约为脸宽的 " + ratio.toFixed(2) + " 倍（阈值 " + cfg.distRatio.toFixed(2) + "），且头部朝向彼此，持续 " + held.toFixed(1) + " 秒，疑似交头接耳。"
          });
        });
        if (ps.active) { A.whisper = ps; B.whisper = ps; }
      }
    }
    state.pairStates.forEach(function (ps, key) { if (!liveKeys[key]) state.pairStates.delete(key); });
  }

  /* ---------------- 告警触发（数据 + 截图 + 界面） ---------------- */
  function emitAlert(data) {
    var meta = TYPE_META[data.type];
    var ids = data.tracks.map(function (t) { return t.id; });
    var targetLabel = ids.map(function (id) { return "#" + id; }).join(" 与 ");
    var snapshot = null, thumb = null;
    if (state.autoShot) {
      try {
        drawFrame();
        snapshot = makeSnapshot(720, 0.72);
        thumb = makeSnapshot(240, 0.5);
      } catch (e) { snapshot = null; thumb = null; }
    }
    var ev = {
      id: ++state.eventSeq,
      ts: Date.now(),
      time: fmtTime(new Date()),
      type: data.type,
      typeLabel: meta.label,
      targetIds: ids,
      targetLabel: targetLabel,
      confidence: Math.round(data.confidence * 100),
      duration: Math.round(data.duration * 10) / 10,
      snapshot: snapshot,
      thumb: thumb,
      detail: data.detail || "",
      reviewed: false
    };
    state.events.unshift(ev);
    if (state.events.length > 60) state.events.length = 60;
    state.counts[data.type]++;
    saveEvents();
    prependAlertItem(ev);
    updateStats();
    updateDist();
    showBanner(ev);
    playSound(data.type);
  }

  /* ---------------- Canvas 渲染 ---------------- */
  function roundRectPath(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function trackVisual(t, cfg) {
    var k = t.activeKinds || [];
    if (k.indexOf("whisper") >= 0) return { kind: "whisper", color: TYPE_META.whisper.color };
    if (k.indexOf("doze") >= 0) return { kind: "doze", color: TYPE_META.doze.color };
    if (k.indexOf("down") >= 0) return { kind: "down", color: TYPE_META.down.color };
    if (k.indexOf("look") >= 0) return { kind: "look", color: TYPE_META.look.color };
    return { kind: "normal", color: "#34d399" };
  }

  function currentConf(t, kind, cfg) {
    if (!t.pose) return 0;
    if (kind === "doze") {
      if (!isFinite(t.pose.ear)) return 0;
      return Math.round(confidenceOf(t.score, clamp((0.15 - t.pose.ear) / 0.12, 0.25, 1)) * 100);
    }
    if (kind === "down") {
      var s1 = clamp((t.pose.pitch - (cfg.downPitch - 0.10)) / 0.20, 0.12, 1);
      return Math.round(confidenceOf(t.score, s1) * 100);
    }
    if (kind === "look") {
      var s2 = clamp((Math.abs(t.pose.yaw) - cfg.yaw) / 0.18, 0.12, 1);
      return Math.round(confidenceOf(t.score, s2) * 100);
    }
    if (kind === "whisper" && t.whisper) {
      return Math.round(confidenceOf(t.score, t.whisper.strength) * 100);
    }
    return 0;
  }

  function drawTag(ctx, b, text, color, kind, s) {
    ctx.font = "700 " + Math.round(18 * s) + 'px "Microsoft YaHei UI","PingFang SC",sans-serif';
    var tw = ctx.measureText(text).width;
    var padX = 10 * s, h = 28 * s, w = tw + padX * 2;
    var x = b.x, y = b.y - h - 7 * s;
    if (y < 4 * s) y = b.y + 6 * s;
    if (x + w > ctx.canvas.width - 4 * s) x = ctx.canvas.width - w - 4 * s;
    if (x < 4 * s) x = 4 * s;
    var bg = kind === "normal" ? "rgba(8,14,20,.8)" : color;
    var fg = kind === "look" ? "#3a2a00" : (kind === "normal" ? color : "#ffffff");
    roundRectPath(ctx, x, y, w, h, 7 * s);
    ctx.fillStyle = bg; ctx.fill();
    ctx.fillStyle = fg;
    ctx.textAlign = "left"; ctx.textBaseline = "middle";
    ctx.fillText(text, x + padX, y + h / 2 + 1 * s);
  }

  function drawPill(ctx, cx, cy, text, bg, fg, s) {
    ctx.font = "700 " + Math.round(17 * s) + 'px "Microsoft YaHei UI","PingFang SC",sans-serif';
    var tw = ctx.measureText(text).width;
    var padX = 12 * s, h = 27 * s, w = tw + padX * 2;
    var x = cx - w / 2, y = cy - h / 2;
    roundRectPath(ctx, x, y, w, h, 8 * s);
    ctx.fillStyle = bg; ctx.fill();
    ctx.fillStyle = fg;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(text, cx, cy + 1 * s);
  }

  function drawOverlay(ctx, canvas) {
    var W = canvas.width, s = W / 1280;
    var now = performance.now();
    var cfg = getCfg();

    // 交头接耳连线（先画，压在框下）
    state.pairStates.forEach(function (ps) {
      if (!ps.active) return;
      var A = state.tracks.get(ps.aId), B = state.tracks.get(ps.bId);
      if (!A || !B) return;
      var cA = centerOf(A.box), cB = centerOf(B.box);
      ctx.save();
      ctx.setLineDash([10 * s, 7 * s]);
      ctx.strokeStyle = "rgba(251,146,60,.95)";
      ctx.lineWidth = 3 * s;
      ctx.beginPath(); ctx.moveTo(cA.x, cA.y); ctx.lineTo(cB.x, cB.y); ctx.stroke();
      ctx.restore();
      drawPill(ctx, (cA.x + cB.x) / 2, (cA.y + cB.y) / 2, "交头接耳", "#fb923c", "#2a1503", s);
    });

    // 目标框 + 标签
    state.tracks.forEach(function (t) {
      if (t.miss > 0) return;
      var vis = trackVisual(t, cfg);
      var isAbn = vis.kind !== "normal";
      if (!isAbn && !state.showNormalBox) return;
      var b = t.box;
      var lw = (isAbn ? 3.4 : 2) * s;
      if (isAbn && (vis.kind === "down" || vis.kind === "whisper")) {
        lw += (Math.sin(now / 170) * 0.5 + 0.5) * 1.4 * s;
        ctx.shadowColor = vis.color; ctx.shadowBlur = 12 * s;
      }
      ctx.strokeStyle = vis.color;
      ctx.lineWidth = lw;
      roundRectPath(ctx, b.x, b.y, b.width, b.height, 9 * s);
      ctx.stroke();
      ctx.shadowBlur = 0;

      var label;
      if (vis.kind === "normal") {
        label = "#" + t.id;
      } else {
        label = "#" + t.id + " " + TYPE_META[vis.kind].short + " " + currentConf(t, vis.kind, cfg) + "%";
      }
      drawTag(ctx, b, label, vis.color, vis.kind, s);
    });
  }

  function drawFrame() {
    var video = state.video, canvas = state.canvas, ctx = state.ctx;
    if (video && video.readyState >= 2 && video.videoWidth) {
      if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      drawOverlay(ctx, canvas);
    }
  }

  function renderLoop() {
    if (!state.running) return;
    drawFrame();
    state.rafId = requestAnimationFrame(renderLoop);
  }

  /* ---------------- 告警列表 / 统计 / 分布 ---------------- */
  function alertItemHtml(ev, highlightFirst, isFirst) {
    var meta = TYPE_META[ev.type];
    var thumb = ev.snapshot
      ? '<img class="alert-thumb" loading="lazy" src="' + ev.snapshot + '" alt="告警截图">'
      : '<div class="alert-thumb" style="display:grid;place-items:center;color:var(--ink-3)"><svg class="ic" style="width:22px;height:22px"><use href="#i-camera" xlink:href="#i-camera"></use></svg></div>';
    var confClass = ev.confidence >= 80 ? "hi" : "mid";
    return '<div class="alert-item sev-' + meta.sev + (isFirst && highlightFirst ? " is-new" : "") + '" data-id="' + ev.id + '" role="button" tabindex="0">' +
        thumb +
        '<div class="alert-body">' +
          '<div class="alert-top"><span class="alert-tag ' + meta.tag + '">' + meta.label + '</span><span class="alert-time">' + ev.time + '</span></div>' +
          '<div class="alert-target"><svg class="ic"><use href="#i-users" xlink:href="#i-users"></use></svg>' + ev.targetLabel + (ev.reviewed ? " · 已复核" : "") + '</div>' +
          '<div class="alert-meta"><span class="conf ' + confClass + '">置信度 ' + ev.confidence + '%</span><span>持续 ' + ev.duration.toFixed(1) + 's</span></div>' +
        '</div>' +
        '<span class="alert-go"><svg class="ic" style="transform:rotate(-90deg)"><use href="#i-chevron" xlink:href="#i-chevron"></use></svg></span>' +
      '</div>';
  }
  function bindAlertNodes(list) {
    Array.prototype.forEach.call(list.querySelectorAll(".alert-item"), function (node) {
      if (node.__bound) return;
      node.__bound = true;
      var id = +node.getAttribute("data-id");
      node.addEventListener("click", function () { openAlertModal(id); });
      node.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openAlertModal(id); }
      });
    });
  }
  // 增量插入：新告警只 prepend 一个节点，不再全量重建含 base64 的 60 条列表
  function prependAlertItem(ev) {
    var list = el.alertList;
    var empty = list.querySelector(".alert-empty");
    if (empty) list.removeChild(empty);
    var wrap = document.createElement("div");
    wrap.innerHTML = alertItemHtml(ev, true, true);
    var node = wrap.firstChild;
    list.insertBefore(node, list.firstChild);
    // 超出上限时移除列表末尾多余的 DOM
    while (list.children.length > 60) list.removeChild(list.lastChild);
    bindAlertNodes(list);
    // 若列表滚动过，回到顶部让用户看到最新告警
    list.scrollTop = 0;
  }
  function renderAlertList(highlightFirst) {
    var list = el.alertList;
    if (!state.events.length) {
      list.innerHTML =
        '<div class="alert-empty" id="alertEmpty">' +
        '<svg class="ic"><use href="#i-shield-eye" xlink:href="#i-shield-eye"></use></svg>' +
        '<p>暂无告警记录<br>开始监测后，疑似动作会实时圈出并截图留证</p></div>';
      return;
    }
    var html = "";
    state.events.forEach(function (ev, idx) {
      html += alertItemHtml(ev, highlightFirst, idx === 0);
    });
    list.innerHTML = html;
    bindAlertNodes(list);
  }

  function updateStats() {
    // 实时口径：五张卡片统计“当前画面”，互斥归类使 疑似作弊+东张西望+疑似打盹+正常 = 在场人数
    var active = 0, normal = 0, cheat = 0, look = 0, doze = 0;
    state.tracks.forEach(function (t) {
      if (t.miss > 0) return;
      active++;
      var kinds = t.activeKinds || [];
      if (kinds.indexOf("doze") >= 0) doze++;
      else if (kinds.indexOf("whisper") >= 0 || kinds.indexOf("down") >= 0) cheat++;
      else if (kinds.indexOf("look") >= 0) look++;
      else normal++;
    });
    el.countNum.textContent = active;
    el.statTracks.textContent = active;
    el.statNormal.textContent = normal;
    el.statCheat.textContent = cheat;
    el.statLook.textContent = look;
    if (el.statDoze) el.statDoze.textContent = doze;
    el.sessionPill.textContent = "本次 " + state.events.length + " 条";
    el.alertCount.textContent = state.events.length;
  }

  function updateDist() {
    var c = state.counts;
    var max = Math.max(1, c.down, c.look, c.whisper, c.doze || 0);
    el["num-down"].textContent = c.down;
    el["fill-down"].style.width = (c.down / max * 100) + "%";
    el["num-look"].textContent = c.look;
    el["fill-look"].style.width = (c.look / max * 100) + "%";
    el["num-whisper"].textContent = c.whisper;
    el["fill-whisper"].style.width = (c.whisper / max * 100) + "%";
    if (el["num-doze"]) {
      el["num-doze"].textContent = c.doze || 0;
      el["fill-doze"].style.width = ((c.doze || 0) / max * 100) + "%";
    }
    el.distTotal.textContent = (c.down + c.look + c.whisper + (c.doze || 0)) + " 次";
  }

  function showBanner(ev) {
    var meta = TYPE_META[ev.type];
    el.bannerTitle.textContent = meta.label + " · " + ev.targetLabel;
    el.bannerSub.textContent = "置信度 " + ev.confidence + "% · 持续 " + ev.duration.toFixed(1) + " 秒 · " + ev.time;
    el.alertBanner.className = "alert-banner show" + (meta.sev === "warn" ? " warn" : "");
    if (state.bannerTimer) clearTimeout(state.bannerTimer);
    state.bannerTimer = setTimeout(function () { el.alertBanner.classList.remove("show"); }, 3600);
  }

  /* ---------------- Toast ---------------- */
  function toast(msg, type) {
    var node = document.createElement("div");
    node.className = "toast" + (type ? " " + type : "");
    var icon = type === "err" ? "#i-alert" : (type === "warn" ? "#i-alert" : "#i-check");
    node.innerHTML = '<svg class="ic"><use href="' + icon + '" xlink:href="' + icon + '"></use></svg><span></span>';
    node.querySelector("span").textContent = msg;
    el.toastWrap.appendChild(node);
    setTimeout(function () {
      node.classList.add("out");
      setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 260);
    }, 2800);
  }

  /* ---------------- 提示音（修复：提高音量 / 延长为警报音 / 可试听） ---------------- */
  function ensureAudio() {
    if (!state.audioCtx) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (AC) state.audioCtx = new AC();
    }
    if (state.audioCtx && state.audioCtx.state === "suspended" && state.audioCtx.resume) {
      state.audioCtx.resume();
    }
    return state.audioCtx;
  }

  // 三声递进警报音：原实现音量仅 0.05~0.06、时长 0.12~0.2s，一体机上几乎听不见
  function soundSequence(ac, type) {
    var t0 = ac.currentTime + 0.01;
    function beep(freq, start, dur, vol) {
      var o = ac.createOscillator(), g = ac.createGain();
      // 三角波比纯正弦含更多谐波、更亮更尖锐；轻微上扬制造急促的"啾"感
      o.type = "triangle";
      o.frequency.setValueAtTime(freq, t0 + start);
      o.frequency.exponentialRampToValueAtTime(freq * 1.06, t0 + start + dur * 0.8);
      g.gain.setValueAtTime(0.0001, t0 + start);
      g.gain.exponentialRampToValueAtTime(vol, t0 + start + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + start + dur);
      o.connect(g); g.connect(ac.destination);
      o.start(t0 + start); o.stop(t0 + start + dur + 0.02);
    }
    if (type === "look") {
      beep(1480, 0, 0.11, 0.20); beep(1480, 0.16, 0.11, 0.20);
    } else if (type === "doze") {
      beep(1040, 0, 0.10, 0.18); beep(1040, 0.15, 0.10, 0.18); beep(1040, 0.30, 0.16, 0.20);
    } else {
      beep(1320, 0, 0.11, 0.20); beep(1660, 0.15, 0.11, 0.20); beep(1980, 0.30, 0.18, 0.22);
    }
  }

  function playSound(type) {
    if (!state.soundOn) return;
    try {
      var ac = ensureAudio();
      if (!ac) return;
      if (ac.state === "suspended" && ac.resume) {
        // 恢复是异步的：等恢复完成再排程，避免 currentTime 冻结导致静音
        var p = ac.resume();
        if (p && typeof p.then === "function") {
          p.then(function () { soundSequence(ac, type); });
          return;
        }
      }
      soundSequence(ac, type);
    } catch (e) {}
  }

  // 试听 / 开启开关时的确认音：不受 soundOn 限制，直接验证设备是否出声
  function playTestSound() {
    try {
      var ac = ensureAudio();
      if (!ac) { toast("浏览器不支持音频输出，请检查系统音量", "warn"); return false; }
      if (ac.state === "suspended" && ac.resume) {
        var p = ac.resume();
        if (p && typeof p.then === "function") {
          p.then(function () { soundSequence(ac, "down"); });
          return true;
        }
      }
      soundSequence(ac, "down");
      return true;
    } catch (e) {
      toast("音频播放失败，请检查系统音量与浏览器设置", "warn");
      return false;
    }
  }

  /* ---------------- 告警详情弹窗 ---------------- */
  var TYPE_ICON = { down: "#i-down", look: "#i-look", whisper: "#i-whisper", doze: "#i-eye" };
  function openAlertModal(id) {
    var ev = null;
    for (var i = 0; i < state.events.length; i++) if (state.events[i].id === id) { ev = state.events[i]; break; }
    if (!ev) return;
    state.currentEventId = id;
    var meta = TYPE_META[ev.type];
    el.alertModalTitle.textContent = meta.label + " · " + ev.targetLabel;
    var mUse = el.modalHeadIcon.querySelector("use");
    if (mUse) {
      mUse.setAttribute("href", TYPE_ICON[ev.type]);
      mUse.setAttribute("xlink:href", TYPE_ICON[ev.type]);
    }
    el.modalHeadIcon.style.color = meta.color;
    if (ev.snapshot) { el.modalShot.src = ev.snapshot; el.modalShot.classList.remove("hidden"); }
    else { el.modalShot.removeAttribute("src"); el.modalShot.classList.add("hidden"); }
    el.mTime.textContent = ev.time;
    el.mTarget.textContent = ev.targetLabel;
    el.mType.textContent = meta.label;
    el.mConf.textContent = ev.confidence + "%";
    el.mDur.textContent = ev.duration.toFixed(1) + " 秒";
    el.mStatus.textContent = ev.reviewed ? "已复核" : "待老师复核";
    el.mNote.textContent = meta.note + "  " + ev.detail;
    el.mReviewText.textContent = ev.reviewed ? "已标记复核" : "标记已复核";
    el.btnMarkReviewed.disabled = !!ev.reviewed;
    el.alertModal.classList.remove("hidden");
  }
  function closeAlertModal() {
    el.alertModal.classList.add("hidden");
    state.currentEventId = null;
  }
  function downloadCurrentShot() {
    var ev = null;
    for (var i = 0; i < state.events.length; i++) if (state.events[i].id === state.currentEventId) { ev = state.events[i]; break; }
    if (!ev) return;
    if (!ev.snapshot) { toast("该条告警未保存截图（可在参数中开启「告警自动截图」）", "warn"); return; }
    downloadDataURL(ev.snapshot, "课堂监测_" + ev.time.replace(/:/g, "") + "_" + ev.targetLabel.replace(/\s/g, "") + ".jpg");
    toast("截图已下载", "ok");
  }
  function markReviewed() {
    var ev = null;
    for (var i = 0; i < state.events.length; i++) if (state.events[i].id === state.currentEventId) { ev = state.events[i]; break; }
    if (!ev) return;
    ev.reviewed = true;
    el.mStatus.textContent = "已复核";
    el.mReviewText.textContent = "已标记复核";
    el.btnMarkReviewed.disabled = true;
    saveEvents();
    renderAlertList();
    toast("已标记为复核", "ok");
  }

  /* ---------------- 本地持久化（可选） ---------------- */
  var STORE_KEY = "cm_events_v1";
  function saveEvents() {
    if (!state.persist) return;
    try {
      // 仅存缩略图，控制体积；最多 60 条
      var slim = state.events.slice(0, 60).map(function (ev) {
        return {
          id: ev.id, ts: ev.ts, time: ev.time, type: ev.type,
          typeLabel: ev.typeLabel, targetIds: ev.targetIds, targetLabel: ev.targetLabel,
          confidence: ev.confidence, duration: ev.duration,
          thumb: ev.thumb || null, detail: ev.detail || "", reviewed: !!ev.reviewed
        };
      });
      localStorage.setItem(STORE_KEY, JSON.stringify({ v: 1, seq: state.eventSeq, counts: state.counts, events: slim }));
    } catch (e) {
      console.warn("save events failed", e);
    }
  }
  function loadEvents() {
    if (!state.persist) return;
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (!raw) return;
      var data = JSON.parse(raw);
      if (!data || data.v !== 1 || !Array.isArray(data.events)) return;
      state.events = data.events.map(function (ev) {
        ev.snapshot = ev.thumb || null; // 恢复时用缩略图作为详情/下载图
        return ev;
      }).slice(0, 60);
      state.eventSeq = data.seq || state.events.reduce(function (m, e) { return Math.max(m, e.id || 0); }, 0);
      if (data.counts) {
        state.counts = {
          down: data.counts.down || 0,
          look: data.counts.look || 0,
          whisper: data.counts.whisper || 0,
          doze: data.counts.doze || 0
        };
      }
      renderAlertList(); updateDist();
    } catch (e) {
      console.warn("load events failed", e);
    }
  }
  function clearEvents() {
    state.events = [];
    state.counts = { down: 0, look: 0, whisper: 0, doze: 0 };
    state.eventSeq = 0;
    try { localStorage.removeItem(STORE_KEY); } catch (e) {}
  }

  /* ---------------- 导出 / 清空 / 截图 ---------------- */
  function exportCSV() {
    if (!state.events.length) { toast("暂无告警记录可导出", "warn"); return; }
    var c = state.counts;
    var reviewed = state.events.filter(function (e) { return e.reviewed; }).length;
    var rows = [
      ["课堂行为监测记录"],
      ["导出时间", new Date().toLocaleString("zh-CN")],
      ["告警总数", state.events.length],
      ["统计", "低头看桌底 " + c.down + " 次；东张西望 " + c.look + " 次；交头接耳 " + c.whisper + " 次；疑似打盹 " + (c.doze || 0) + " 次"],
      ["复核情况", "已复核 " + reviewed + " 条；待复核 " + (state.events.length - reviewed) + " 条"],
      [],
      ["序号", "日期", "时间", "目标编号", "疑似行为", "置信度(%)", "持续(秒)", "状态", "检测说明"]
    ];
    state.events.slice().reverse().forEach(function (ev, i) {
      var d = new Date(ev.ts || Date.now());
      var date = d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
      rows.push([i + 1, date, ev.time, ev.targetLabel, ev.typeLabel, ev.confidence, ev.duration.toFixed(1), ev.reviewed ? "已复核" : "待复核", ev.detail]);
    });
    var csv = "﻿" + rows.map(function (r) { return r.map(csvCell).join(","); }).join("\r\n");
    var blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    downloadBlob(blob, "课堂行为监测记录_" + dateStamp() + ".csv");
    toast("已导出 " + state.events.length + " 条告警记录（CSV）", "ok");
  }

  var clearArmed = false, clearTimer = null;
  function resetClearBtns() {
    clearArmed = false;
    if (clearTimer) { clearTimeout(clearTimer); clearTimer = null; }
    el.btnClear.innerHTML = '<svg class="ic"><use href="#i-trash" xlink:href="#i-trash"></use></svg>清空';
    el.btnClear2.innerHTML = '<svg class="ic"><use href="#i-trash" xlink:href="#i-trash"></use></svg>清空';
  }
  function armClear() {
    if (!state.events.length) { toast("当前没有告警记录", "warn"); return; }
    if (clearArmed) {
      clearEvents();
      resetClearBtns();
      renderAlertList(); updateStats(); updateDist();
      toast("告警记录已清空", "ok");
      return;
    }
    clearArmed = true;
    el.btnClear.innerHTML = '<svg class="ic"><use href="#i-check" xlink:href="#i-check"></use></svg>确认清空？';
    el.btnClear2.innerHTML = '<svg class="ic"><use href="#i-check" xlink:href="#i-check"></use></svg>确认清空？';
    clearTimer = setTimeout(resetClearBtns, 3000);
  }

  function manualSnapshot() {
    if (!state.running) { toast("请先开始监测", "warn"); return; }
    drawFrame();
    try {
      var url = state.canvas.toDataURL("image/jpeg", 0.9);
      downloadDataURL(url, "课堂监测截图_" + dateStamp() + ".jpg");
      toast("当前画面截图已保存", "ok");
    } catch (e) { toast("截图失败：" + e.message, "err"); }
  }

  /* ---------------- 全屏 ---------------- */
  function toggleFullscreen() {
    try {
      if (!document.fullscreenElement) {
        var p = document.documentElement.requestFullscreen && document.documentElement.requestFullscreen();
        if (p && p.catch) p.catch(function () { toast("当前浏览器不支持全屏", "warn"); });
      } else if (document.exitFullscreen) {
        document.exitFullscreen();
      }
    } catch (e) { toast("全屏切换失败", "err"); }
  }

  /* ---------------- 时钟 / 计时 ---------------- */
  function tickClock() {
    var d = new Date();
    el.clock.textContent = fmtClock(d);
    if (state.running && state.monitorStart) {
      var sec = Math.floor((Date.now() - state.monitorStart) / 1000);
      el.timerText.textContent = pad(Math.floor(sec / 60)) + ":" + pad(sec % 60);
    }
  }

  /* ---------------- UI 事件绑定 ---------------- */
  function bindUI() {
    el.btnStart.addEventListener("click", startCamera);
    el.btnStartStop.addEventListener("click", function () { state.running ? stopCamera() : startCamera(); });
    el.btnRetry.addEventListener("click", function () {
      initModel();
      // 等待模型真正就绪后再启动，避免固定延时导致竞态
      var waited = 0;
      var retryWait = setInterval(function () {
        if (state.modelReady) { clearInterval(retryWait); startCamera(); }
        else if (waited >= 20000 || (!state.modelLoading && !state.modelReady)) { clearInterval(retryWait); }
        waited += 120;
      }, 120);
    });

    el.presetGroup.addEventListener("click", function (e) {
      var b = e.target.closest(".seg-btn");
      if (!b) return;
      applyPreset(b.getAttribute("data-preset"));
      toast("已切换到「" + b.textContent + "」灵敏度", "ok");
    });

    [el.rangeDown, el.rangeYaw, el.rangeDist, el.rangeDur].forEach(function (r) {
      r.addEventListener("input", function () {
        syncRangeLabels();
        Array.prototype.forEach.call(el.presetGroup.querySelectorAll(".seg-btn"), function (b) { b.classList.remove("active"); });
      });
    });

    el.perfGroup.addEventListener("click", function (e) {
      var b = e.target.closest(".seg-btn");
      if (!b) return;
      state.perf = b.getAttribute("data-perf");
      Array.prototype.forEach.call(el.perfGroup.querySelectorAll(".seg-btn"), function (x) { x.classList.toggle("active", x === b); });
      el.perfHint.textContent = PERF[state.perf].hint;
      toast("性能模式：" + b.textContent, "ok");
    });

    el.toggleNormalBox.addEventListener("change", function () { state.showNormalBox = el.toggleNormalBox.checked; });
    el.toggleAutoShot.addEventListener("change", function () { state.autoShot = el.toggleAutoShot.checked; });
    el.togglePersist.addEventListener("change", function () {
      state.persist = el.togglePersist.checked;
      try { localStorage.setItem("cm_persist_on", state.persist ? "1" : "0"); } catch (e) {}
      if (state.persist) { loadEvents(); saveEvents(); toast("已开启本地留档，告警记录刷新后仍保留", "ok"); }
      else { clearEvents(); renderAlertList(); updateStats(); updateDist(); toast("已关闭本地留档并清除本机记录"); }
    });

    el.btnSound.addEventListener("click", function () {
      state.soundOn = !state.soundOn;
      el.btnSound.classList.toggle("active", state.soundOn);
      el.btnSound.setAttribute("aria-pressed", state.soundOn ? "true" : "false");
      el.soundText.textContent = state.soundOn ? "提示音开" : "提示音关";
      var icon = state.soundOn ? "#i-volume" : "#i-volume-off";
      el.btnSound.querySelector("use").setAttribute("href", icon);
      el.btnSound.querySelector("use").setAttribute("xlink:href", icon);
      if (state.soundOn) {
        playTestSound();   // 立即给一声确认音，让用户当场知道设备出不出声
        toast("告警提示音已开启（已播放确认音）", "ok");
      } else toast("告警提示音已关闭");
    });
    if (el.btnTestSound) {
      el.btnTestSound.addEventListener("click", function () {
        if (playTestSound()) toast("试听已播放；若听不到请检查系统音量", "ok");
      });
    }

    el.btnSnapshot.addEventListener("click", manualSnapshot);
    el.btnExport.addEventListener("click", exportCSV);
    el.btnClear.addEventListener("click", armClear);
    el.btnClear2.addEventListener("click", armClear);

    el.btnFullscreen.addEventListener("click", toggleFullscreen);
    document.addEventListener("fullscreenchange", function () {
      el.btnFullscreen.classList.toggle("active", !!document.fullscreenElement);
    });

    el.btnHelp.addEventListener("click", function () { el.helpModal.classList.remove("hidden"); });
    el.btnHelpClose.addEventListener("click", function () { el.helpModal.classList.add("hidden"); });
    el.btnHelpOk.addEventListener("click", function () { el.helpModal.classList.add("hidden"); });

    el.btnModalClose.addEventListener("click", closeAlertModal);
    el.btnModalClose2.addEventListener("click", closeAlertModal);
    el.btnDownloadShot.addEventListener("click", downloadCurrentShot);
    el.btnMarkReviewed.addEventListener("click", markReviewed);
    el.alertModal.addEventListener("click", function (e) { if (e.target === el.alertModal) closeAlertModal(); });
    el.alertBanner.addEventListener("click", function () {
      if (state.events.length) openAlertModal(state.events[0].id);
    });
    el.alertBanner.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if (state.events.length) openAlertModal(state.events[0].id);
      }
    });
    el.helpModal.addEventListener("click", function (e) { if (e.target === el.helpModal) el.helpModal.classList.add("hidden"); });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") { closeAlertModal(); el.helpModal.classList.add("hidden"); }
    });
  }

  /* ---------------- 自检 / 调试接口（不暴露在界面上） ---------------- */
  function mockFrame() {
    var canvas = state.canvas, ctx = state.ctx;
    canvas.width = 1280; canvas.height = 720;
    var g = ctx.createLinearGradient(0, 0, 0, 720);
    g.addColorStop(0, "#1b2733"); g.addColorStop(1, "#0c131a");
    ctx.fillStyle = g; ctx.fillRect(0, 0, 1280, 720);
    // 黑板与课桌，营造教室感
    ctx.fillStyle = "rgba(46,68,84,.55)"; ctx.fillRect(120, 56, 1040, 150);
    ctx.fillStyle = "rgba(150,190,215,.35)";
    ctx.font = '700 30px "Microsoft YaHei",sans-serif'; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText("模拟教室画面（自检用，非真实摄像头）", 640, 132);
    ctx.fillStyle = "rgba(30,46,60,.6)";
    [150, 430, 700, 930].forEach(function (x) { ctx.fillRect(x - 16, 548, 200, 24); });
    // 4 名学生：1 名低头看桌底、1 名东张西望、2 名交头接耳
    var students = [
      { id: 1, x: 150, y: 300, w: 170, h: 230, kind: "down", yaw: 0.04, pitch: 0.78 },
      { id: 2, x: 430, y: 292, w: 170, h: 238, kind: "look", yaw: 0.36, pitch: 0.58 },
      { id: 3, x: 700, y: 300, w: 165, h: 230, kind: "whisper", yaw: 0.30, pitch: 0.58 },
      { id: 4, x: 930, y: 300, w: 165, h: 230, kind: "whisper", yaw: -0.30, pitch: 0.58 }
    ];
    state.tracks.clear(); state.pairStates.clear();
    students.forEach(function (s) {
      var kinds = s.kind === "down" ? ["down"] : (s.kind === "look" ? ["look"] : ["whisper"]);
      var t = {
        id: s.id, box: { x: s.x, y: s.y, width: s.w, height: s.h }, score: 0.93,
        lm: new Array(68).fill(0).map(function () { return { x: 0, y: 0 }; }),
        miss: 0, pose: { yaw: s.yaw, pitch: s.pitch },
        acts: {
          down: { active: s.kind === "down", strength: 0.82 },
          look: { active: s.kind === "look", strength: 0.8 },
          doze: { active: false, strength: 0 }
        },
        whisper: s.kind === "whisper" ? { active: true, strength: 0.86 } : null,
        activeKinds: kinds
      };
      state.tracks.set(t.id, t);
    });
    state.pairStates.set("3-4", { key: "3-4", aId: 3, bId: 4, active: true, since: performance.now() - 2000, lastTrue: performance.now(), fired: true, lastFire: performance.now(), strength: 0.86 });
    el.stage.classList.add("is-live");
    el.overlay.classList.add("hidden");
    drawOverlay(ctx, canvas);
    updateStats();
    return "mockFrame drawn";
  }

  window.__MONITOR__ = {
    state: state,
    readConfig: readConfig,
    computePose: computePose,
    mockFrame: mockFrame,
    mockAlert: function (type) {
      mockFrame();
      type = type || "down";
      var pick = {
        down: [state.tracks.get(1)],
        look: [state.tracks.get(2)],
        whisper: [state.tracks.get(3), state.tracks.get(4)],
        doze: [state.tracks.get(1)]
      }[type] || [state.tracks.get(1)];
      var conf = { down: 0.89, look: 0.85, whisper: 0.9, doze: 0.84 }[type] || 0.88;
      emitAlert({ type: type, tracks: pick, confidence: conf, duration: 2.3, detail: "【自检模拟数据】用于验证告警列表、截图与弹窗展示。" });
    },
    openModal: openAlertModal,
    renderList: renderAlertList,
    toast: toast,
    // 新增：便于自检缓存/持久化优化
    getCfg: getCfg,
    saveEvents: saveEvents,
    loadEvents: loadEvents,
    // 2.0-a：PnP / EAR 自检入口
    solvePnP: solvePnP,
    calcEAR: calcEAR,
    poseSelfTest: poseSelfTest
  };

  /* ---------------- 启动 ---------------- */
  function init() {
    cacheDom();
    syncRangeLabels();
    applyPreset("normal");
    state.showNormalBox = true;
    el.toggleNormalBox.checked = true;
    state.autoShot = true;
    el.toggleAutoShot.checked = true;
    bindUI();
    try { state.persist = localStorage.getItem("cm_persist_on") === "1"; } catch (e) {}
    el.togglePersist.checked = state.persist;
    loadEvents();
    renderAlertList();
    updateStats();
    updateDist();
    tickClock();
    setInterval(tickClock, 1000);
    initModel();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
