// 手势输入层：握拳 = 按下生成陶罐，张开 = 松手摔落。支持多只手同时进行。
// 只负责把「手」翻译成 PoInput 的 press / move / release，不改任何视觉元素。
// 依赖走国内可直连的镜像；连不上再退回站内 vendor 副本
const CDN = {
  bundle: 'https://registry.npmmirror.com/@mediapipe/tasks-vision/0.10.14/files/vision_bundle.mjs',
  wasm: 'https://registry.npmmirror.com/@mediapipe/tasks-vision/0.10.14/files/wasm',
  model: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task'
};
const LOCAL = {
  bundle: './vendor/vision_bundle.mjs',
  wasm: './vendor/wasm',
  model: './vendor/hand_landmarker.task'
};
let vision = null;
async function loadVision() {
  if (vision) return vision;
  try {
    vision = await import(CDN.bundle);
  } catch (e) {
    vision = await import(LOCAL.bundle);
  }
  return vision;
}

const video = document.getElementById('cam');
const hint = document.getElementById('hint');
const errEl = document.getElementById('err');
const loadingEl = document.getElementById('loading');
const debugOn = new URLSearchParams(location.search).has('debug');

const TIP_IDS = [8, 12, 16, 20];   // 食指 / 中指 / 无名指 / 小指指尖
const MCP_IDS = [5, 9, 13, 17];    // 对应的指根
const PALM_IDS = [0, 5, 9, 13, 17];

// 手指伸直程度 = 指尖到指根距离 / 掌长。握拳时小、张开时大。
// 两个阈值之间是「中间态」，保持当前状态不动，避免手抖连摔。
const CFG = {
  fistBelow: 0.42,
  openAbove: 0.60,
  throwSpeedPerFrame: 8,
  fistHoldMs: 110,
  openHoldMs: 80,
  lostMs: 150,
  cooldownMs: 320,
  detectIntervalMs: 30,
  maxHands: 2,
  trackLostMs: 600,
  trackMatchDist: 0.42,
};

let landmarker = null;
let running = false;
let lastVideoTime = -1;
let lastDetect = 0;

// 每只手一份状态：握拳生成、张开摔落互不干扰
const hands = new Map();   // key -> state
let trackers = [];         // [{key, cx, cy, lostAt}]
let nextKey = 1;

const dbg = { score: 0, handsSeen: 0 };

// 供开场罐子读取的加载状态：progress 0-1，ready 后罐子上才出现「开始」
window.PoLoad = { progress: 0, ready: false, error: null, retry: null };
let dbgEl = null;

function handState(key) {
  let st = hands.get(key);
  if (!st) {
    st = {
      mode: 'idle', cooldownUntil: 0, lastSeen: 0,
      fistStart: 0, openStart: 0, cur: null, samples: []
    };
    hands.set(key, st);
  }
  return st;
}

// ---------- 坐标映射：摄像头画面 cover 到画布，再水平镜像 ----------
function toStage(nx, ny) {
  const W = window.width || 600;
  const H = window.height || 450;
  const vw = video.videoWidth || 1280;
  const vh = video.videoHeight || 960;
  const s = Math.max(W / vw, H / vh);
  const dw = vw * s;
  const dh = vh * s;
  const ox = (W - dw) / 2;
  const oy = (H - dh) / 2;
  const x = ox + nx * dw;
  const y = oy + ny * dh;
  return { x: W - x, y: y };   // 前置摄像头镜像
}

function analyze(lm) {
  let cx = 0, cy = 0;
  for (const i of PALM_IDS) { cx += lm[i].x; cy += lm[i].y; }
  cx /= PALM_IDS.length;
  cy /= PALM_IDS.length;
  const palm = Math.hypot(lm[9].x - lm[0].x, lm[9].y - lm[0].y) || 1e-4;
  let sum = 0;
  for (let k = 0; k < TIP_IDS.length; k++) {
    sum += Math.hypot(lm[TIP_IDS[k]].x - lm[MCP_IDS[k]].x,
                      lm[TIP_IDS[k]].y - lm[MCP_IDS[k]].y);
  }
  return { score: (sum / TIP_IDS.length) / palm, cx, cy };
}

function velocityOf(st) {
  if (st.samples.length < 2) return null;
  const a = st.samples[0];
  const b = st.samples[st.samples.length - 1];
  const dt = Math.max(1, b.t - a.t);
  const f = 16.7 / dt;
  return { vx: (b.x - a.x) * f * 0.7, vy: (b.y - a.y) * f * 0.7 };
}

function clampStage(p) {
  const W = window.width || 600;
  const H = (window.groundY || 410) - 8;
  return {
    x: Math.min(Math.max(p.x, 8), W - 8),
    y: Math.min(Math.max(p.y, 8), H),
  };
}

function doRelease(key, now, keepVelocity) {
  const st = handState(key);
  const v = keepVelocity ? velocityOf(st) : null;
  const p = clampStage(st.cur || { x: (window.width || 600) / 2, y: 120 });
  const id = 'hand:' + key;
  if (v) {
    window.PoInput.releaseAt(id, p.x, p.y,
      Math.max(-14, Math.min(14, v.vx * 1.15)),
      Math.max(-14, Math.min(18, v.vy * 1.15)));
  } else {
    window.PoInput.releaseAt(id, p.x, p.y, 0, 0);
  }
  st.mode = 'idle';
  st.cooldownUntil = now + CFG.cooldownMs;
  st.fistStart = 0;
  st.openStart = 0;
}

// 单只手的一帧：跟随 + 握拳生成 + 张开释放
function updateHand(key, m, now) {
  const st = handState(key);
  st.lastSeen = now;

  const raw = toStage(m.cx, m.cy);
  if (st.cur) {
    st.cur.x += (raw.x - st.cur.x) * 0.72;
    st.cur.y += (raw.y - st.cur.y) * 0.72;
  } else {
    st.cur = { x: raw.x, y: raw.y };
  }
  st.samples.push({ t: now, x: st.cur.x, y: st.cur.y });
  while (st.samples.length > 2 && now - st.samples[0].t > 160) st.samples.shift();

  const isFist = m.score < CFG.fistBelow;
  const isOpen = m.score > CFG.openAbove;
  const id = 'hand:' + key;

  if (st.mode === 'idle') {
    if (now < st.cooldownUntil) { st.fistStart = 0; return; }
    if (isFist) {
      if (!st.fistStart) st.fistStart = now;
      if (now - st.fistStart >= CFG.fistHoldMs) {
        const p = clampStage(st.cur);
        if (window.PoInput && window.PoInput.pressAt(id, p.x, p.y)) {
          st.mode = 'holding';
          st.openStart = 0;
        } else {
          st.fistStart = 0;
        }
      }
    } else {
      st.fistStart = 0;
    }
    return;
  }

  // holding
  if (window.PoInput) window.PoInput.moveTo(id, st.cur.x, st.cur.y, now);
  // 往下挥得够狠：脱手甩出去（速度按每帧像素算，8 ≈ 每秒 480px）
  if (window.PoInput.count() > 0) {
    const vel = velocityOf(st);
    if (vel && Math.hypot(vel.vx, vel.vy) > CFG.throwSpeedPerFrame) {
      doRelease(key, now, true);
      return;
    }
  }
  if (isOpen) {
    if (!st.openStart) st.openStart = now;
    if (now - st.openStart >= CFG.openHoldMs) doRelease(key, now, true);
  } else {
    st.openStart = 0;
  }
}

// 手消失太久：手里那只按松手处理，别卡在空中
function supervise(now) {
  for (const [key, st] of hands) {
    const gone = now - st.lastSeen;
    if (st.mode === 'holding' && gone > CFG.lostMs) {
      // 手快速划出画面时按最后的速度甩出去，不要原地直落
      doRelease(key, now, true);
      st.cur = null;
      st.samples.length = 0;
    } else if (st.mode === 'idle' && gone > 1500) {
      hands.delete(key);
    }
  }
}

// 给检测到的每只手分配稳定的 key：优先按上一帧位置就近匹配
function assignKeys(seen, now) {
  const used = new Array(seen.length).fill(false);
  const pairs = [];
  const next = [];

  for (const t of trackers) {
    let bi = -1, bd = CFG.trackMatchDist;
    seen.forEach((m, i) => {
      if (used[i]) return;
      const d = Math.hypot(m.cx - t.cx, m.cy - t.cy);
      if (d < bd) { bd = d; bi = i; }
    });
    if (bi >= 0) {
      used[bi] = true;
      pairs.push({ key: t.key, m: seen[bi] });
      next.push({ key: t.key, cx: seen[bi].cx, cy: seen[bi].cy, lostAt: 0 });
    } else {
      // 这一帧没看到这只手，先留着位置，短暂消失后回来还能接上同一只
      next.push({ key: t.key, cx: t.cx, cy: t.cy, lostAt: t.lostAt || now });
    }
  }
  seen.forEach((m, i) => {
    if (used[i]) return;
    const key = 'h' + (nextKey++);
    pairs.push({ key: key, m: m });
    next.push({ key: key, cx: m.cx, cy: m.cy, lostAt: 0 });
  });

  trackers = next.filter(function (t) { return !t.lostAt || now - t.lostAt < CFG.trackLostMs; });
  return pairs;
}

function handleResults(res, now) {
  const lms = (res && res.landmarks) || [];
  dbg.handsSeen = lms.length;
  const seen = lms.map(analyze);
  if (seen.length) dbg.score = seen[0].score;

  const pairs = assignKeys(seen, now);
  for (const p of pairs) updateHand(p.key, p.m, now);
  supervise(now);
}

function tick() {
  if (!running) return;
  const now = performance.now();
  if (landmarker && video.readyState >= 2 &&
      video.currentTime !== lastVideoTime && now - lastDetect >= CFG.detectIntervalMs) {
    lastVideoTime = video.currentTime;
    lastDetect = now;
    let res = null;
    try {
      res = landmarker.detectForVideo(video, now);
    } catch (_) { res = null; }
    handleResults(res, now);
  } else {
    supervise(now);
  }
  if (dbgEl) {
    dbgEl.textContent = 'hands ' + dbg.handsSeen + ' · score ' + dbg.score.toFixed(2) + ' · ' +
      Array.from(hands.entries()).map(function (e) { return e[0] + ':' + e[1].mode; }).join(' ');
  }
  requestAnimationFrame(tick);
}

async function fetchWithProgress(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('http ' + res.status);
  const total = Number(res.headers.get('content-length') || 0);
  if (!res.body || !total) return await res.blob();
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const step = await reader.read();
    if (step.done) break;
    chunks.push(step.value);
    got += step.value.length;
    onProgress(got / total);
  }
  return new Blob(chunks, { type: 'application/octet-stream' });
}

async function buildLandmarker(v, fileset, model) {
  let last = null;
  for (const delegate of ['GPU', 'CPU']) {
    try {
      const lm = await v.HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: model, delegate: delegate },
        runningMode: 'VIDEO',
        numHands: CFG.maxHands,
        minHandDetectionConfidence: 0.5,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
      if (lm) return lm;
    } catch (e) { last = e; }
  }
  throw last || new Error('model');
}

async function createLandmarker() {
  window.PoLoad.progress = Math.max(window.PoLoad.progress, 0.08);
  const v = await loadVision();

  // wasm 和模型并行下，模型顺便报进度
  const wasmJob = v.FilesetResolver.forVisionTasks(CDN.wasm)
    .catch(function () { return v.FilesetResolver.forVisionTasks(LOCAL.wasm); });
  const modelJob = fetchWithProgress(CDN.model, function (r) {
    window.PoLoad.progress = 0.18 + r * 0.78;
  }).catch(function () { return null; });

  const fileset = await wasmJob;
  if (!fileset) throw new Error('wasm');
  window.PoLoad.progress = Math.max(window.PoLoad.progress, 0.18);
  const blob = await modelJob;

  let blobUrl = null;
  if (blob) {
    blobUrl = URL.createObjectURL(blob);
    try {
      const lm = await buildLandmarker(v, fileset, blobUrl);
      if (lm) return lm;
    } catch (e) { /* blob 用法不被接受时退回原 URL */ }
  }
  try {
    const lm = await buildLandmarker(v, fileset, CDN.model);
    if (lm) return lm;
  } catch (e) { /* 再退回站内副本 */ }
  return await buildLandmarker(v, fileset, LOCAL.model);
}

function fail(msg) {
  if (!errEl) return;
  errEl.textContent = msg;
  errEl.hidden = false;
}

let starting = false;
let preloading = null;
let stream = null;
let cameraLive = false;

// 进页面就把摄像头打开：画面藏在白色画布下面，用户看不到。
// 点「开始」时已经有画面，淡入才能和罐子坠落同步。
async function primeCamera() {
  if (stream && cameraLive) return stream;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('insecure');
  if (!stream) {
    stream = await Promise.race([
      navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      }),
      new Promise(function (_, rej) {
        setTimeout(function () { rej(new Error('timeout')); }, 20000);
      }),
    ]);
  }
  video.srcObject = stream;
  await video.play().catch(function () {});
  const t0 = performance.now();
  while (!video.videoWidth && performance.now() - t0 < 2500) {
    await new Promise(function (r) { setTimeout(r, 50); });
  }
  cameraLive = !!video.videoWidth;
  return stream;
}

async function preloadModel() {
  if (landmarker) { window.PoLoad.ready = true; return landmarker; }
  if (preloading) return preloading;
  window.PoLoad.error = null;
  window.PoLoad.progress = 0.05;
  preloading = (async function () {
    try {
      landmarker = await createLandmarker();
    } catch (e) {
      window.PoLoad.error = (e && e.message) || 'load failed';
      window.PoLoad.progress = 0;
      preloading = null;
      throw e;
    }
    window.PoLoad.progress = 1;
    window.PoLoad.ready = true;
    return landmarker;
  })();
  return preloading;
}
window.PoLoad.retry = function () {
  preloading = null;
  window.PoLoad.error = null;
  window.PoLoad.progress = 0.05;
  return preloadModel().catch(function () {});
};

async function start() {
  if (starting) return;
  starting = true;
  try {
    // 预热若还没回来（首次授权会被拦），点击这一下是用户手势，再请求一次
    await Promise.race([primeCamera(), new Promise(function (r) { setTimeout(r, 2500); })]);
    if (!cameraLive) await primeCamera();
    if (!landmarker) {
      if (loadingEl) loadingEl.classList.add('show');
      await preloadModel();
      if (loadingEl) loadingEl.classList.remove('show');
    }
    if (loadingEl) loadingEl.classList.remove('show');
    if (video) video.classList.add('live');
    window.dispatchEvent(new Event('po-cam-ready'));
    if (window.fireworkAudio) window.fireworkAudio.unlock();
    if (hint) {
      // 等开场那只罐子摔完再浮出操作提示，两段动画不打架
      setTimeout(function () { hint.classList.add('show'); }, 1200);
      setTimeout(function () { hint.classList.add('gone'); }, 11000);
    }
    if (debugOn) {
      dbgEl = document.createElement('div');
      dbgEl.style.cssText = 'position:fixed;left:8px;top:8px;z-index:20;font:11px monospace;color:#333;background:#fff8;padding:4px 6px;border-radius:3px';
      document.body.appendChild(dbgEl);
    }
    running = true;
    requestAnimationFrame(tick);
  } catch (err) {
    starting = false;
    if (loadingEl) loadingEl.classList.remove('show');
    const name = (err && (err.name || err.message)) || '';
    if (name === 'insecure' || location.protocol === 'file:') {
      fail('这个页面需要用 https 或 localhost 打开才能调用摄像头。');
    } else if (name === 'NotAllowedError' || name === 'SecurityError') {
      fail('摄像头权限被拒绝，请在浏览器地址栏左侧重新允许。');
    } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      fail('没有找到摄像头设备。');
    } else if (name === 'timeout') {
      fail('摄像头没有响应，可能权限弹窗被挡住了，检查浏览器与系统设置后重试。');
    } else {
      fail('摄像头启动失败：' + name);
    }
  }
}

// 进页面就开始下载模型，用户点之前就绪
// 直接排定时器，不挂 load：模块是 defer，此时 DOM 已就绪
setTimeout(function () { preloadModel().catch(function () { window.PoCamErr = 'model ' + (arguments[0] || ''); }); }, 300);
setTimeout(function () { primeCamera().catch(function (e) { window.PoCamErr = (e && e.name) + ' ' + (e && e.message); }); }, 500);

// 自动化测试用：?autostart=1 直接启动（headless 假摄像头验画面）
if (new URLSearchParams(location.search).has('autostart')) setTimeout(start, 200);

window.PoGesture = {
  start: start,
  state: function () {
    return {
      seen: dbg.handsSeen,
      score: dbg.score,
      hands: Array.from(hands.entries()).map(function (e) {
        return { key: e[0], mode: e[1].mode };
      })
    };
  },
  // 验收用：直接喂一份假检测结果（landmarks 数组）
  feed: function (landmarkArrays, t) {
    handleResults({ landmarks: landmarkArrays }, t || performance.now());
  }
};
