let vessels = [];
let particles = [];
let debris = [];
let groundY;

// 【修改】：更灰暗沉稳的莫兰迪/矿物调色板
let morandiColors = [
  [140, 130, 120], // 深灰陶
  [110, 125, 120], // 暗黛绿/鼠尾草灰
  [135, 110, 105], // 暗粉灰/冷棕红
  [95, 110, 125],  // 哑光雾蓝
  [155, 145, 130], // 沉砂灰
  [115, 100, 115], // 灰紫灰
  [85, 92, 100],   // 深石墨灰
  [140, 115, 90],  // 瓦泥灰棕
  [100, 112, 105], // 深苔灰
  [120, 100, 92]   // 枯陶灰
];

let colWidth = 3;
let terrainHeights = [];

// 记录最近生成的容器造型历史（最多保留 2 个）
let recentTypes = [];

let camReady = false;
let bgMix = 0;             // 0 = 纯白开场，1 = 摄像头画面
let stageMode = 'intro';   // intro | live
let introVessel = null;
window.PoCAM = { ready: false };
window.addEventListener('po-cam-ready', function () {
  window.PoCAM.ready = true;
  camReady = true;
});

function setup() {
  const surface = createCanvas(600, 450);
  surface.parent('stage');
  bindInput(surface.elt);
  groundY = height - 40;

  for (let x = 0; x <= width; x += colWidth) {
    terrainHeights.push(groundY);
  }

  // 开场那只罐子：带把手的细颈瓶（原版造型之一），矮胖一点、偏棕
  introVessel = new Vessel(width / 2, height * 0.42);
  introVessel.reveal = 0;   // 从空的开始长，不要先整只再缩回去
  introVessel.type = 1;
  introVessel.w = random(78, 90);
  introVessel.h = introVessel.w * random(1.06, 1.16);
  const browns = [[140, 115, 90], [120, 100, 92], [140, 112, 84]];
  const bc = random(browns);
  introVessel.col = color(bc[0], bc[1], bc[2]);
  const tilt = random(0.12, 0.20);
  introVessel.rotation = random() < 0.5 ? -tilt : tilt;
  introVessel.vRot = 0;
}

// 整屏一起淡入：白纱从全白均匀退到半透，露出摄像头
function drawCameraMask(mix) {
  noStroke();
  fill(255, 255, 255, lerp(255, 104, mix));
  rect(0, 0, width, height);
}

function draw() {
  // 背景：摄像头就绪后从纯白渐变到真实画面（白纱压住对比）
  if (camReady) {
    // 约 0.6 秒淡入；deltaTime 限幅，页面切回来或长卡顿时不会一帧跳到全亮
    if (bgMix < 1) bgMix = min(1, bgMix + min(deltaTime, 60) / 1200);
    clear();
    drawCameraMask(bgMix);
  } else {
    background(255);
  }

  // 1. 先绘制地形沙丘作为背景底色
  noStroke();
  fill(245, 243, 240);
  beginShape();
  vertex(0, height);
  for (let i = 0; i < terrainHeights.length; i++) {
    let x = i * colWidth;
    let h = min(groundY, terrainHeights[i]);
    vertex(x, h);
  }
  vertex(width, height);
  endShape(CLOSE);

  // 2. 后绘制堆积的碎片（地面上）
  for (let d of debris) {
    d.display();
  }

  // 2.5 开场：斜放的一只罐子，罐身写着「开始」
  if (stageMode === 'intro' && introVessel) {
    drawIntroVessel();
  }

  // 3. 攥在手里的容器（可能同时有好几只）
  for (const v of heldVessels.values()) {
    v.display();
  }

  // 4. 更新与绘制所有下落的容器
  for (let i = vessels.length - 1; i >= 0; i--) {
    let v = vessels[i];
    v.update();
    v.display();

    let currentFloorY = v.getTerrainHeightAt(v.x);

    if (!v.broken && v.vy >= 0 && v.y + v.h / 2 >= currentFloorY) {
      v.breakApart(currentFloorY);
      vessels.splice(i, 1);
    }
  }

  // 5. 更新与绘制下落粒子
  for (let i = particles.length - 1; i >= 0; i--) {
    let p = particles[i];
    p.update();
    p.display();

    let targetY = getTerrainHeight(p.x);
    if (p.y >= targetY) {
      for (let k = 0; k < 2; k++) {
        let offsetX = random(-3, 3);
        let finalX = constrain(p.x + offsetX, 0, width);
        let actualTargetY = getTerrainHeight(finalX);
        debris.push(new Debris(finalX, actualTargetY, p.col, p.type));
      }

      updateTerrain(p.x, 0.8);
      particles.splice(i, 1);
    }
  }
}

function getTerrainHeight(x) {
  let index = constrain(floor(x / colWidth), 0, terrainHeights.length - 1);
  return terrainHeights[index];
}

function updateTerrain(x, amount) {
  let centerIndex = constrain(floor(x / colWidth), 0, terrainHeights.length - 1);
  let radius = 6;
  for (let i = centerIndex - radius; i <= centerIndex + radius; i++) {
    if (i >= 0 && i < terrainHeights.length) {
      let distanceFactor = map(abs(i - centerIndex), 0, radius, 1, 0.1);
      terrainHeights[i] -= amount * distanceFactor;
    }
  }
}

function hash2(x, y) {
  const v = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return v - Math.floor(v);
}

// ---------- 开场 ----------
let introTextAlpha = 0;

function drawIntroVessel() {
  const v = introVessel;
  const load = window.PoLoad || { progress: 1, ready: true, error: null };

  // 罐子的点阵从下往上长出来，长到哪 = 加载到哪
  const target = load.ready ? 1 : constrain(load.progress || 0, 0, 1);
  if (target > v.reveal) v.reveal += (target - v.reveal) * 0.12;
  if (v.reveal > 0.995) v.reveal = 1;

  v.display();

  if (load.ready) {
    if (introTextAlpha < 255 && v.reveal > 0.99) introTextAlpha = min(255, introTextAlpha + 8);

    let bestY = 0, bestW = 0;
    for (let py = -v.h / 2; py <= v.h / 2; py += 3) {
      const hw = v.getHalfWidthAt(py);
      if (hw > bestW) { bestW = hw; bestY = py; }
    }
    const ty = constrain(bestY, -v.h * 0.04, v.h * 0.20);
    const hw = Math.max(v.getHalfWidthAt(ty), v.w * 0.22);
    const size = constrain(hw * 0.72, 13, 22);
    const gap = size * 0.10;
    const dx = size / 2 + gap / 2;

    push();
    translate(v.x, v.y);
    rotate(v.rotation);
    noStroke();
    textAlign(CENTER, CENTER);
    textFont('PingFang SC');
    textStyle(BOLD);
    textSize(size);
    noStroke();
    fill(255, 255, 255, introTextAlpha);
    text('开', -dx, ty);
    text('始', dx, ty);
    textStyle(NORMAL);
    pop();
  } else {
    introTextAlpha = 0;
  }

  if (load.error) {
    textAlign(CENTER, CENTER);
    textFont('PingFang SC');
    textSize(11);
    noStroke();
    fill(156, 90, 78, 225);
    text('加载失败，点击重试', v.x, v.y + v.h * 0.5 + 26);
  }
}

function hitIntro(p) {
  const v = introVessel;
  if (!v) return false;
  const inside = Math.abs(p.x - v.x) < v.w * 0.85 && Math.abs(p.y - v.y) < v.h * 0.80;
  if (!inside) return false;
  const load = window.PoLoad;
  if (!load) return true;
  if (load.error) { if (load.retry) load.retry(); return false; }
  return !!load.ready;
}

function launchIntro() {
  const v = introVessel;
  if (!v) return;
  introVessel = null;
  stageMode = 'live';

  if (window.fireworkAudio) window.fireworkAudio.unlock();
  v.vy = 1.0;
  v.gravity = 0.11;
  v.vx = 0;
  v.vRot = -0.012;
  v.dropStartY = v.y;
  const dist = Math.max(0, v.getTerrainHeightAt(v.x) - v.h / 2 - v.y);
  if (window.fireworkAudio) v.fallVoice = window.fireworkAudio.falling(dist);
  vessels.push(v);

  // 同一手势里请求摄像头，摔罐子和镜头淡入同时发生
  if (window.PoGesture && window.PoGesture.start) window.PoGesture.start();
}

// 每只手 / 每个指针各占一个 key，可以同时攥着各自的罐子
const heldVessels = new Map();   // key -> Vessel
const heldStart = new Map();     // key -> {x, y}

function pressAt(key, x, y) {
  if (heldVessels.has(key)) return false;
  if (x < 0 || x > width || y < 0 || y > groundY) return false;
  if (window.fireworkAudio) window.fireworkAudio.unlock();
  heldStart.set(key, { x: x, y: y });
  heldVessels.set(key, new Vessel(x, y));
  return true;
}

// 手往下挥到这个速度以上，罐子直接脱手甩出去（px/秒）
const THROW_DOWN_PX_S = 1100;
let handVel = new Map();

function moveTo(key, x, y, t) {
  const v = heldVessels.get(key);
  if (!v) return;
  const nx = constrain(x, 0, width);
  const ny = constrain(y, 0, groundY);

  const now = (typeof t === 'number') ? t : performance.now();
  let hs = handVel.get(key);
  if (!hs) { hs = { vx: 0, vy: 0, t: now }; handVel.set(key, hs); }
  const dt = Math.max(10, now - hs.t);
  hs.vx = hs.vx * 0.5 + ((nx - v.x) * 1000 / dt) * 0.5;
  hs.vy = hs.vy * 0.5 + ((ny - v.y) * 1000 / dt) * 0.5;
  hs.t = now;

  // 快挥时补半帧前瞻，抵掉识别滞后（约 33ms 一个采样）
  const px = nx + hs.vx * 0.016;
  const py = ny + hs.vy * 0.016;
  v.x += (constrain(px, 0, width) - v.x) * 0.88;
  v.y += (constrain(py, 0, groundY) - v.y) * 0.88;

  if (hs.vy > THROW_DOWN_PX_S) {
    const kk = 1 / 60 * 0.9;
    // 甩出的瞬间罐子在手的位置，别从滞后位置往下掉
    releaseAt(key, nx, ny, constrain(hs.vx * kk, -14, 14), constrain(hs.vy * kk, 3, 18));
    handVel.delete(key);
  }
}

function releaseAt(key, x, y, vxIn, vyIn) {
  const v = heldVessels.get(key);
  if (!v) return;
  v.x = constrain(x, 0, width);
  v.y = constrain(y, 0, groundY);
  handVel.delete(key);
  const s0 = heldStart.get(key) || { x: x, y: y };
  let vx, vy;
  if (typeof vxIn === 'number' && typeof vyIn === 'number') {
    vx = constrain(vxIn, -16, 16);
    vy = constrain(vyIn, -16, 20);
  } else {
    vx = (v.x - s0.x) * 0.05;
    vy = max(1, (v.y - s0.y) * 0.08);
  }
  v.vx = vx;
  v.vy = vy;
  v.thrown = Math.abs(vx) > 2.5 || Math.abs(vy) > 5;
  v.vRot = constrain(vx * 0.014, -0.2, 0.2);
  v.dropStartY = v.y;
  const fallDistance = Math.max(0, v.getTerrainHeightAt(v.x) - v.h / 2 - v.y);
  if (window.fireworkAudio) v.fallVoice = window.fireworkAudio.falling(fallDistance);
  vessels.push(v);
  heldVessels.delete(key);
  heldStart.delete(key);
}

function cancelInput(key) {
  if (key) { heldVessels.delete(key); heldStart.delete(key); handVel.delete(key); return; }
  heldVessels.clear();
  heldStart.clear();
  handVel.clear();
}

window.PoInput = {
  pressAt: pressAt,
  moveTo: moveTo,
  releaseAt: releaseAt,
  cancel: cancelInput,
  isActive: function (key) { return key ? heldVessels.has(key) : heldVessels.size > 0; },
  count: function () { return heldVessels.size; }
};
// 验收用：读场景内对象数量
window.PoState = function () {
  return {
    vessels: vessels.length,
    particles: particles.length,
    debris: debris.length,
    holding: heldVessels.size,
    held: Array.from(heldVessels.keys())
  };
};

// Coordinates must use the displayed canvas rectangle, not device pixels.
function bindInput(canvas) {
  let active = null;
  let lastTouch = 0;
  function point(e) {
    const r = canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) * width / r.width,
             y: (e.clientY - r.top) * height / r.height };
  }
  function prevent(e) { if (e.cancelable) e.preventDefault(); }
  function begin(e, id) {
    if (active !== null) return;
    const p = point(e);
    if (stageMode === 'intro') {
      if (hitIntro(p)) { active = id; launchIntro(); }
      return;
    }
    if (!pressAt('pointer', p.x, p.y)) return;
    active = id;
  }
  function move(e, id) {
    if (active !== id) return;
    const p = point(e);
    moveTo('pointer', p.x, p.y);
  }
  function end(e, id) {
    if (active !== id) return;
    const p = point(e);
    releaseAt('pointer', p.x, p.y);
    active = null;
  }
  function cancel() { active = null; cancelInput('pointer'); }
  if (window.PointerEvent) {
    canvas.addEventListener('pointerdown', function(e) {
      if (e.button !== 0 || e.isPrimary === false) return;
      prevent(e); begin(e, e.pointerId);
      if (active === e.pointerId && canvas.setPointerCapture) {
        try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* window listeners still handle release */ }
      }
    });
    window.addEventListener('pointermove', function(e) {
      if (active === e.pointerId) { prevent(e); move(e, e.pointerId); }
    }, { passive: false });
    window.addEventListener('pointerup', function(e) { end(e, e.pointerId); });
    window.addEventListener('pointercancel', function(e) { if (active === e.pointerId) cancel(); });
    canvas.addEventListener('lostpointercapture', function(e) { if (active === e.pointerId) cancel(); });
  } else {
    canvas.addEventListener('touchstart', function(e) {
      lastTouch = Date.now(); prevent(e);
      if (e.changedTouches.length) begin(e.changedTouches[0], e.changedTouches[0].identifier);
    }, { passive: false });
    window.addEventListener('touchmove', function(e) {
      if (active === null) return;
      prevent(e);
      for (let i = 0; i < e.changedTouches.length; i++) move(e.changedTouches[i], e.changedTouches[i].identifier);
    }, { passive: false });
    window.addEventListener('touchend', function(e) {
      lastTouch = Date.now();
      if (active !== null) prevent(e);
      for (let i = 0; i < e.changedTouches.length; i++) end(e.changedTouches[i], e.changedTouches[i].identifier);
    }, { passive: false });
    window.addEventListener('touchcancel', function(e) {
      lastTouch = Date.now();
      for (let i = 0; i < e.changedTouches.length; i++) if (active === e.changedTouches[i].identifier) cancel();
    });
    canvas.addEventListener('mousedown', function(e) {
      if (e.button === 0 && Date.now() - lastTouch > 800) { prevent(e); begin(e, 'mouse'); }
    });
    window.addEventListener('mousemove', function(e) { move(e, 'mouse'); });
    window.addEventListener('mouseup', function(e) { end(e, 'mouse'); });
  }
  window.addEventListener('blur', cancel);
  document.addEventListener('visibilitychange', function() {
    if (document.hidden) { cancel(); noLoop(); } else { loop(); }
  });
}

// 容器类
class Vessel {
  constructor(x, y) {
    this.x = x;
    this.y = y;
    this.dropStartY = y;
    this.w = random(45, 85);
    this.h = random(55, 95);
    this.vx = 0;
    this.vy = 0;
    this.vRot = 0;
    this.rotation = random(-0.08, 0.08);
    this.gravity = 0.18;
    this.thrown = false;

    // 避免连续生成与前两次重复的造型
    let selectedType;
    do {
      selectedType = floor(random(6));
    } while (recentTypes.includes(selectedType));

    this.type = selectedType;

    recentTypes.push(this.type);
    if (recentTypes.length > 2) {
      recentTypes.shift();
    }

    let baseCol = random(morandiColors);
    this.col = color(baseCol[0], baseCol[1], baseCol[2]);
    this.broken = false;
    this.reveal = 1;  // 1 = 完整；小于 1 时点阵从底部往上长出来
    this.scale = 1;   // 点阵颗粒密度：放大展示时同步放大步长，避免变花
    this.grain = 18;  // 点阵颜色抖动幅度
    this.mono = false; // true = 只抖明暗，不抖色相（开场那只干净陶罐用）
  }

  // 单个点阵颗粒的颜色
  grainColor() {
    if (this.mono) {
      const n = randomGaussian() * this.grain;
      return [red(this.col) + n, green(this.col) + n, blue(this.col) + n];
    }
    return [red(this.col) + randomGaussian() * this.grain,
            green(this.col) + randomGaussian() * this.grain,
            blue(this.col) + randomGaussian() * this.grain];
  }

  // 计算不同高度 (py) 处容器的半宽
  getHalfWidthAt(py) {
    let normY = map(py, -this.h/2, this.h/2, 0, 1);
    if (normY < 0 || normY > 1) return 0;

    let halfW = this.w / 2;

    if (this.type === 0) { // 曲线花瓶
      if (normY < 0.2) {
        return map(normY, 0, 0.2, halfW * 0.6, halfW * 0.4);
      } else if (normY < 0.6) {
        return map(sin(map(normY, 0.2, 0.6, -HALF_PI, HALF_PI)), -1, 1, halfW * 0.4, halfW * 0.95);
      } else {
        return map(normY, 0.6, 1, halfW * 0.95, halfW * 0.5);
      }
    } else if (this.type === 1) { // 细颈瓶
      if (normY < 0.45) {
        return halfW * 0.28;
      } else {
        let angle = map(normY, 0.45, 1, 0, PI);
        return halfW * 0.28 + sin(angle) * (halfW * 0.65);
      }
    } else if (this.type === 2) { // 椭圆碗/浅盘
      let angle = map(normY, 0, 1, 0, PI);
      return sin(angle) * halfW * 1.1;
    } else if (this.type === 3) { // 经典双弧罐
      if (normY < 0.15) {
        return halfW * 0.75;
      } else {
        let angle = map(normY, 0.15, 1, 0, PI);
        return halfW * 0.4 + sin(angle) * (halfW * 0.55);
      }
    } else if (this.type === 4) { // 弧面茶杯
      return map(pow(normY, 0.8), 0, 1, halfW * 0.85, halfW * 0.4);
    } else { // 葫芦/高足瓶
      if (normY < 0.4) {
        return halfW * 0.35 + sin(map(normY, 0, 0.4, 0, PI)) * (halfW * 0.25);
      } else {
        return halfW * 0.35 + sin(map(normY, 0.4, 1, 0, PI)) * (halfW * 0.6);
      }
    }
  }

  getTerrainHeightAt(xPos) {
    let minH = height;
    for (let px = xPos - this.w / 3; px <= xPos + this.w / 3; px += colWidth) {
      let hVal = getTerrainHeight(px);
      if (hVal < minH) {
        minH = hVal;
      }
    }
    return minH;
  }

  update() {
    this.vy += this.gravity;
    this.vy = this.thrown ? constrain(this.vy, -16, 26) : constrain(this.vy, -5, 8);

    this.x += this.vx;
    this.y += this.vy;
    this.rotation += this.vRot;
    this.vx *= this.thrown ? 0.997 : 0.98;
  }

  // 用点阵噪点绘制弧形把手
  drawGrainArc(cx, cy, rx, ry, startAngle, endAngle, thickness) {
    let step = 3 * this.scale;
    for (let a = startAngle; a <= endAngle; a += 0.08) {
      let baseX = cx + cos(a) * rx;
      let baseY = cy + sin(a) * ry;

      for (let t = -thickness/2; t <= thickness/2; t += step) {
        let px = baseX + cos(a) * t;
        let py = baseY + sin(a) * t;

        const c = this.grainColor();
        fill(c[0], c[1], c[2], random(180, 240));
        rect(px, py, step, step);
      }
    }
  }

  display() {
    push();
    translate(this.x, this.y);
    rotate(this.rotation);
    noStroke();

    // === 瓶身动态点阵噪点填充 ===
    let step = 4 * this.scale;
    const reveal = (this.reveal === undefined) ? 1 : this.reveal;
    for (let py = -this.h/2; py <= this.h/2; py += step) {
      let hw = this.getHalfWidthAt(py);
      if (hw <= 0) continue;

      const rowT = (py + this.h / 2) / this.h;   // 0 顶 → 1 底
      const bottomFirst = 1 - rowT;              // 底部优先
      for (let px = -hw; px <= hw; px += step) {
        if (reveal < 1 &&
            (bottomFirst * 0.86 + hash2(px * 0.53, py * 0.47) * 0.20) > reveal) continue;
        const c = this.grainColor();
        fill(c[0], c[1], c[2], random(180, 240));
        rect(px, py, step, step);
      }
    }

    // === 把手与细节点阵化绘制（长齐了才画） ===
    if (reveal > 0.99 && this.type === 1) { // 细颈瓶把手
      this.drawGrainArc(this.w * 0.15, -this.h * 0.1, this.w * 0.22, this.h * 0.2, -HALF_PI, HALF_PI, 4);
    } else if (reveal > 0.99 && this.type === 4) { // 茶杯把手
      this.drawGrainArc(this.w * 0.38, 0, this.w * 0.2, this.h * 0.25, -HALF_PI, HALF_PI, 5);
    } else if (reveal > 0.99 && (this.type === 0 || this.type === 3)) { // 瓶腹高光
      fill(255, 255, 255, 35);
      ellipse(-this.w * 0.15, -this.h * 0.05, this.w * 0.2, this.h * 0.35);
    }

    pop();
  }

  breakApart(currentFloorY) {
    if (this.broken) return;
    this.broken = true;
    let dropHeight = currentFloorY - this.dropStartY;
    let heightFactor = constrain(dropHeight / 250, 0.5, 1.3);
    let sizeFactor = constrain((this.w * this.h) / 3500, 0.7, 1.3);
    let energyFactor = heightFactor * sizeFactor;
    if (window.fireworkAudio) window.fireworkAudio.impact(Math.max(0, currentFloorY - this.h / 2 - this.dropStartY), this.fallVoice);
    this.fallVoice = null;

    let numParticles = 35;
    for (let i = 0; i < numParticles; i++) {
      particles.push(new Particle(this.x, this.y, energyFactor));
    }
  }
}

// 粒子类（高饱和度生命力色彩）
class Particle {
  constructor(x, y, energyFactor) {
    this.x = x;
    this.y = y;
    let angle = random(-PI, 0);

    let speed = random(1.5, 6.5) * energyFactor;
    this.vx = cos(angle) * speed;
    this.vy = sin(angle) * speed;
    this.gravity = 0.28;

    this.size = random(8, 16) * constrain(energyFactor, 0.8, 1.1);

    let colorType = floor(random(5));
    if (colorType === 0) {
      this.col = color(random(230, 255), random(30, 90), random(70, 130));   // 鲜艳朱红/玫红
    } else if (colorType === 1) {
      this.col = color(random(30, 100), random(190, 255), random(220, 255)); // 璀璨天蓝
    } else if (colorType === 2) {
      this.col = color(random(240, 255), random(210, 255), random(20, 90));  // 亮丽柠檬黄
    } else if (colorType === 3) {
      this.col = color(random(160, 240), random(40, 120), random(220, 255)); // 梦幻紫罗兰
    } else {
      this.col = color(random(40, 120), random(200, 255), random(130, 200)); // 活力翡翠绿
    }

    this.type = random(['flower', 'sparkle', 'shard']);
    this.rotation = random(TWO_PI);
    this.vRot = random(-0.1, 0.1);
  }

  update() {
    this.vy += this.gravity;
    this.x += this.vx;
    this.y += this.vy;
    this.rotation += this.vRot;

    let currentTerrainY = getTerrainHeight(this.x);
    if (this.y >= currentTerrainY) {
      this.y = currentTerrainY;
    }
  }

  display() {
    push();
    translate(this.x, this.y);
    rotate(this.rotation);
    noStroke();

    if (this.type === 'flower') {
      fill(this.col);
      for (let i = 0; i < 5; i++) {
        ellipse(0, -this.size/2, this.size/2, this.size);
        rotate(TWO_PI / 5);
      }
      fill(255, 235, 100);
      ellipse(0, 0, this.size/3);
    } else if (this.type === 'sparkle') {
      fill(255, random(220, 255), 120);
      ellipse(0, 0, this.size * 0.8);
    } else {
      fill(this.col);
      rect(-this.size/2, -this.size/4, this.size, this.size/2, 2);
    }
    pop();
  }
}

// 地面堆积物类
class Debris {
  constructor(x, y, col, type) {
    this.x = x;
    this.y = y;
    this.size = random(7, 13);
    this.col = col;
    this.type = type;
    this.rotation = random(TWO_PI);
  }

  display() {
    push();
    translate(this.x, this.y);
    rotate(this.rotation);
    noStroke();
    fill(this.col);

    if (this.type === 'flower') {
      ellipse(0, 0, this.size, this.size * 0.65);
      fill(255, 235, 120, 230);
      ellipse(0, 0, this.size * 0.35);
    } else {
      rect(-this.size/2, -2.5, this.size, 5, 1.5);
    }
    pop();
  }
}

(function() {
  function dismiss() {
    const hint = document.getElementById('start-hint');
    if (hint) hint.remove();
    document.removeEventListener('pointerdown', dismiss);
    document.removeEventListener('touchstart', dismiss);
    document.removeEventListener('mousedown', dismiss);
  }
  document.addEventListener('pointerdown', dismiss);
  document.addEventListener('touchstart', dismiss, {passive:true});
  document.addEventListener('mousedown', dismiss);
}());
