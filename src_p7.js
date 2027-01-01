
// ---------------- A/B ----------------
function toggleAB() {
  // 连同顶部快捷旋钮、预设名和强度一起对照，B 侧必须是彻底的原音
  var cur = { modules: deepClone(state.modules), knobs: deepClone(state.knobs || { bass: 0, air: 0 }), preset: state.preset, intensity: state.intensity };
  if (state.ab) {
    var a = state.ab;
    state.modules = a.modules; state.knobs = a.knobs || { bass: 0, air: 0 };
    state.preset = a.preset || 'off'; state.intensity = (a.intensity != null ? a.intensity : 100);
    state.ab = null;
  } else {
    state.ab = cur;
    state.modules = defaultState().modules;
    state.knobs = { bass: 0, air: 0 };
    state.preset = 'off'; state.intensity = 100;
  }
  if (!Array.isArray(state.modules.eq.bands) || state.modules.eq.bands.length !== 10) state.modules.eq = { bands: defaultBands() };
  cancelSmart();
  state.smart = false; state.modules.input.autoGainDb = 0; autoDb = 0; kwMs = 0;
  sanitizeState();
  saveStateNow(); applyAll();
  toast(state.ab ? 'B · 原音' : 'A · 我的调音', state.ab ? 'off' : 'ok');
}

// ---------------- 装配 ----------------
function isMainUI() {
  var h = (location.hash || '').toLowerCase();
  if (h.indexOf('lyrics') >= 0 || h.indexOf('/mv') >= 0 || h.indexOf('/video') >= 0) return false;
  if (!document.body) return false;
  if (document.querySelector('.lyrics-screen, .lyrics-content-wrapper')) return false;
  return true;
}
function ensureUI() {
  if (ui.panel && ui.panel.parentNode) return;   // 面板已建就不重复
  if (!isMainUI()) return;
  var host = document.querySelector('.extra-controls');
  if (host) {
    var btn = el('button', 'ss-toggle', '♪'); btn.id = 'ss-toggle'; btn.title = '声境音效 (Alt+Shift+P)';
    btn.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); try { btn.blur(); } catch (er) {} togglePanel(); });
    var ref = host.querySelector('.playback-speed');
    if (ref) host.insertBefore(btn, ref.nextSibling); else host.appendChild(btn);
    ui.btn = btn;
  }
  // 没有播放栏控件区（某些布局）就不放按钮，但面板照建，快捷键仍能打开

  ui.panel = buildPanel();
  document.body.appendChild(ui.panel);
  // 面板重建时把挂在旧节点上的缓存全部作废，避免继续改到已脱离文档的节点
  ui._eqGridKey = null; ui._eqPtsKey = null; ui._eqPts = null; ui._curveDisp = null; ui._curveDrawT = 0;
  ui._dotEls = null; ui._selPath = null; ui._guideLine = null; ui._guideChip = null; ui._guideTxt = null; ui._guideLabel = null;
  ui._guideAnim = null; ui._guideX = null; ui._specMap = null; ui._specCur = null; ui._specPeak = null; ui._specHeights = null; ui._specX = null;
  ui._specPow = null; ui._vbW = null; ui._vbH = null; ui._bbBaseBand = -1; ui._bbKey = ''; ui._presetKey = ''; ui._presetInited = false;
  buildPresetSide(page(ui.pages, 'lib'));
  buildHero(page(ui.pages, 'hero'));
  buildDynPage(page(ui.pages, 'dyn'));
  buildSpacePage(page(ui.pages, 'space'));
  buildStereoPage(page(ui.pages, 'stereo'));
  buildIOPage(page(ui.pages, 'io'));
  buildLibPage(page(ui.pages, 'lib'));
  switchTab(state.tab === 'presets' || state.tab === 'eq' ? 'hero' : (state.tab || 'hero'));
  syncBands(); updateUI(); renderUserPresets(); ui.eqDirty = true;
  drawEQCurve();
  // 上次状态是打开面板时，启动后就要把渲染循环跑起来，否则曲线/电平不刷新
  if (state.open) { fitPlayerGap(); if (ui.fitEQCanvas) ui.fitEQCanvas(); startLoop(); sampleLevels(); updateDiag(); }
  // 任何调参动作自动开总开关，避免「关了以后调半天没反应」
  ['input', 'change', 'click'].forEach(function (ev) { ui.panel.addEventListener(ev, autoEnable, true); });
  installFocusGuard();
  installTooltip();
  installMotionFX();
  // 所有滑块初始化时按当前值铺一层液面
  var _rgs = ui.panel.querySelectorAll('input[type=range]');
  for (var _ri = 0; _ri < _rgs.length; _ri++) paintFill(_rgs[_ri]);
}

// ── 液态玻璃 4.0 透光介质光学引擎 ──────────────────────────────────────
// 光不是贴在控件上的固定贴图：表面镜面高光用硬弹簧紧跟指针，玻璃内部折射与底部映光滞后并反向，
// 水介质尾迹用软弹簧拖出随速度拉伸的椭园长尾，色散只在真正移动时显现；
// 棱镜边高光弧指向指针相对玻璃中心的真实方位，绕控件转一圈，亮弧就贴着边缘扫过一圈；
// 跨控件时继承上一段指针速度，快进是细长冷光，慢进是宽软水光，急转才甩出新的折射扫光。
// 只有正在悬停的目标控件在运动时跑 rAF，停稳 140ms 后彻底停下，空闲零开销。
var fxState = {
  active: null, raf: 0, mx: 0, my: 0,
  px: 0, py: 0, pt: 0, hasPtr: false,
  w: 1, h: 1, zoom: 1,
  ax: 0, ay: 0, avx: 0, avy: 0,
  bx: 0, by: 0, bvx: 0, bvy: 0,
  rim: 0, rimv: 0,
  speed: 0, dir: 0, energy: 0,
  flareDir: 0, lastFlare: 0, lastTick: 0, idleAt: 0,
  poolRect: null, poolSeen: false, leftAt: 0, morphs: null, bleedM: 20, bleedA: 1, glideId: 0,
  arriveAt: 0, arriveDur: 240, ripAnims: null,
  kind: 'liquid', snapX: 12, snapY: 12, lastRx: 9, lastRy: 9,
  leaving: false, leaveEl: null, leaveAt: 0, leaveDur: 360, leaveStart: 1, fade: 1, settle: 1
};
var FX_SEL = '.ss-btn, .ss-item, .ss-band, .ss-knob, .ss-tab, .ss-check, .ss-row2, .ss-field, .ss-bandbar, .ss-bandbar-c, .ss-eqframe, .ss-user-row, .ss-top-strength, .ss-top-meter, .ss-brand, .ss-del';
// 不同尺度与角色的控件用不同材质家族，不再把同一团水光等比缩小套到所有控件上
function fxKindOf(t) {
  if (!t || !t.classList) return 'liquid';
  if (t.classList.contains('ss-band')) return 'liquid';
  if (t.classList.contains('ss-eqframe')) return 'pane';
  if (t.classList.contains('ss-knob')) return 'gauge';
  if (t.classList.contains('ss-bandbar') || t.classList.contains('ss-bandbar-c')) return 'rail';
  if (t.classList.contains('ss-top-strength') || t.classList.contains('ss-top-meter')) return 'meter';
  if (t.classList.contains('ss-tab') || t.classList.contains('ss-item') || t.classList.contains('ss-user-row') || t.classList.contains('ss-brand')) return 'foil';
  if (t.classList.contains('ss-del') || t.classList.contains('ss-close') || t.classList.contains('ss-btn-icon')) return 'bead';
  if (t.classList.contains('ss-btn')) return 'capsule';
  if (t.classList.contains('ss-check')) return 'snap';
  if (t.classList.contains('ss-field') || t.classList.contains('ss-row2')) return 'edge';
  return 'liquid';
}
function fxHasFlare(kind) {
  return kind === 'liquid' || kind === 'pane' || kind === 'foil' || kind === 'capsule' || kind === 'bead';
}
function installMotionFX() {
  if (installMotionFX._done) return;
  installMotionFX._done = true;
  var panel = ui.panel;
  // 面板建好就把 6 个独立光池节点一次性预热并挂在面板里，首次悬停和快速划过都不再临时建节点
  for (var pi = 0; pi < FX_POOL_COUNT; pi++) {
    var pp = fxBuildPool();
    panel.appendChild(pp.root);
    fxFree.push(pp);
  }
  panel.addEventListener('pointerover', function (e) {
    if (e.pointerType === 'touch') return;
    var t = e.target && e.target.closest ? e.target.closest(FX_SEL) : null;
    if (t && !panel.contains(t)) t = null;
    if (t) {
      if (t !== fxState.active) enterFx(t, e);
      if (t.classList.contains('ss-btn') && t.closest('.ss-acts')) moveActPill(t); else clearActPill();
    } else {
      clearActPill();
      if (fxState.active) leaveFx(fxState.active);
    }
  });
  panel.addEventListener('pointerleave', function () {
    fxState.hasPtr = false;
    clearActPill();
    if (fxState.active) leaveFx(fxState.active);
  });
  panel.addEventListener('pointermove', function (e) {
    if (e.pointerType === 'touch') return;
    var now = performance.now();
    // 即使当前没悬停控件也记录最后一个指针采样，跨控件进入时才能继承真实运动方向与速度
    fxState.px = e.clientX; fxState.py = e.clientY; fxState.pt = now; fxState.hasPtr = true;
    if (!fxState.active) return;
    fxState.mx = e.clientX; fxState.my = e.clientY;
    fxKick();
  });
  panel.addEventListener('pointerdown', function (e) {
    if (e.pointerType === 'touch' || e.button !== 0) return;
    var raw = e.target;
    if (raw && raw.closest && raw.closest('input, select, textarea, option')) return;
    var t = raw && raw.closest ? raw.closest(FX_SEL) : null;
    if (!t || !panel.contains(t)) return;
    var k = fxKindOf(t);
    if (t !== fxState.active) enterFx(t, e);
    fxRipple(t, e.clientX, e.clientY);
  });
  panel.addEventListener('scroll', function () {
    if (!fxState.active) return;
    fxState.active._fxR = null;
    fxKick();
  }, true);
  window.addEventListener('resize', function () {
    if (!fxState.active) return;
    fxState.active._fxR = null;
    fxKick();
  });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && fxState.active) fxKick();
  });
  panel.addEventListener('focusin', function (e) {
    var t = e.target;
    if (!t || !t.classList) return;
    if (t.classList.contains('ss-txt') || t.classList.contains('ss-sel') || t.classList.contains('ss-numin') || t.classList.contains('ss-code') || t.type === 'checkbox') {
      t.classList.remove('ss-focus-pulse'); void t.offsetWidth; t.classList.add('ss-focus-pulse');
    }
  });
  panel.addEventListener('input', function (e) { if (e.target && e.target.type === 'range') paintFill(e.target); }, true);
}

function fxKick() {
  // 十三轮只保留一次性的小波纹，由 WAAPI 在合成层播放，不再需要逐帧 rAF 追指针
  return;
}

function fxClamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
function fxNormDeg(a) {
  a = a % 360;
  if (a > 180) a -= 360;
  if (a < -180) a += 360;
  return a;
}

// 每个控件各用各的独立光池：正在用的池只属于当前控件，离开的池在原位独立渐隐后回收进空闲池复用，
// 不再跨控件搬运，也不重复建节点、建合成层。固定只建 6 个池轮流用，快速划过一整排控件也不会堆积节点。
var FX_POOL_COUNT = 6;
var fxPool = null;
var fxFree = [];
var fxGhosts = [];
function fxBuildPool() {
  var root = el('div', 'ss-fx-pool'); root.setAttribute('aria-hidden', 'true');
  var gl = el('span', 'ss-fx-glint');
  // 十一轮水镜：斜向水光带、细透镜弧、局部棱边反光与紫青回声、细光带、折射色散
  var veil = el('i', 'ss-fx-veil');
  var orb = el('i', 'ss-fx-orb');
  var ribbon = el('i', 'ss-fx-ribbon');
  var disp = el('i', 'ss-fx-disp');
  var rimg = el('i', 'ss-fx-rimg');
  var rimg2 = el('i', 'ss-fx-rimg2');
  gl.appendChild(veil); gl.appendChild(orb); gl.appendChild(ribbon); gl.appendChild(disp); gl.appendChild(rimg); gl.appendChild(rimg2);
  root.appendChild(gl);
  // 按压水滴波纹：裁在控件圆角内，三圈细环依次扩散
  var ripclip = el('div', 'ss-fx-ripclip');
  var rip1 = el('i', 'ss-fx-rip ss-fx-rip1');
  var rip2 = el('i', 'ss-fx-rip ss-fx-rip2');
  var rip3 = el('i', 'ss-fx-rip ss-fx-rip3');
  ripclip.appendChild(rip1); ripclip.appendChild(rip2); ripclip.appendChild(rip3);
  root.appendChild(ripclip);
  return { root: root, gl: gl, anim: null, veil: veil, orb: orb, rimg: rimg, rimg2: rimg2, ribbon: ribbon, disp: disp, ripclip: ripclip, rip1: rip1, rip2: rip2, rip3: rip3 };
}
function fxResetPool(L) {
  if (!L) return;
  if (L.anim) { try { L.anim.cancel(); } catch (e) {} L.anim = null; }
  try { var aa = L.gl.getAnimations ? L.gl.getAnimations() : []; for (var i = 0; i < aa.length; i++) aa[i].cancel(); } catch (e) {}
  try { if (L.orb && L.orb.getAnimations) { var oa = L.orb.getAnimations(); for (var oi = 0; oi < oa.length; oi++) oa[oi].cancel(); } if (L.orb) L.orb._ha = null; } catch (e) {}
  try { var ra = L.root.getAnimations ? L.root.getAnimations({ subtree: true }) : []; for (var ri = 0; ri < ra.length; ri++) ra[ri].cancel(); } catch (e) {}
  var nodes = [L.veil, L.orb, L.ribbon, L.disp, L.rimg, L.rimg2];
  for (var j = 0; j < nodes.length; j++) { nodes[j]._fxC = null; nodes[j].style.transform = ''; nodes[j].style.opacity = ''; }
  L.gl.style.opacity = ''; L.gl.style.transform = '';
  var r = L.root; r.className = 'ss-fx-pool'; r.removeAttribute('data-fx-kind');
  r.style.left = ''; r.style.top = ''; r.style.width = ''; r.style.height = ''; r.style.borderRadius = ''; r.style.transform = '';
  fxPool = L;
  return L;
}
function ensureFxPool() {
  if (fxPool && fxPool.root) return fxPool;
  if (fxFree.length) return fxResetPool(fxFree.pop());
  return fxResetPool(fxBuildPool());
}
var FX_BLEED = 28;
function fxPositionPool(t) {
  if (!fxPool || !fxPool.root || !t) return;
  var root = fxPool.root;
  if (root.parentNode !== ui.panel) ui.panel.appendChild(root);
  var r = t._fxR;
  if (!r) return;
  var b = ui.panel.getBoundingClientRect();
  // 宿主页面给 html 设了 zoom（1.05），面板里的绝对定位坐标是缩放前的布局坐标，
  // getBoundingClientRect 返回的是缩放后的视觉坐标；这里必须除回缩放倍数，否则光池会整体偏移放大
  var z = fxState.zoom > 0 ? fxState.zoom : 1;
  var l = (r.left - b.left) / z, tp = (r.top - b.top) / z, w = r.width / z, h = r.height / z;
  var rad = parseFloat(getComputedStyle(t).borderRadius) || 0;
  var s = root.style;
  s.left = l.toFixed(1) + 'px';
  s.top = tp.toFixed(1) + 'px';
  s.width = w.toFixed(1) + 'px';
  s.height = h.toFixed(1) + 'px';
  s.borderRadius = rad > 0 ? rad + 'px' : '0px';
  s.transform = '';
  var kd = fxState.kind || 'liquid';
  if (root.getAttribute('data-fx-kind') !== kd) root.setAttribute('data-fx-kind', kd);
  fxState.poolRect = { l: l, t: tp, w: w, h: h };
  if (kd === 'snap') {
    var inp = t.querySelector ? t.querySelector('input[type=checkbox]') : null;
    if (inp) {
      var ir = inp.getBoundingClientRect();
      fxState.snapX = (ir.left + ir.width / 2 - r.left) / z;
      fxState.snapY = (ir.top + ir.height / 2 - r.top) / z;
    } else { fxState.snapX = 12; fxState.snapY = h / 2; }
  }
}

function fxAnim(node, frames, opts) {
  if (!node || !node.animate) return null;
  try {
    if (node._ha) { node._ha.cancel(); node._ha = null; }
    var a = node.animate(frames, opts);
    node._ha = a;
    a.onfinish = function () { if (node._ha === a) node._ha = null; };
    return a;
  } catch (e) { return null; }
}
function fxTr(x, y, extra) {
  return 'translate3d(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px,0) translate(-50%,-50%) ' + (extra || '');
}
function fxClampPt(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
// 十四轮：每个材质模块一套独立的小动效，各自形状、方向、节奏都不同，但都只占指针附近很小一块、峰值很淡、播完即散
function fxHoverKind(L, kind, lx, ly, w, h) {
  if (!L) return;
  var e = 'cubic-bezier(.22,.68,.3,1)';
  var e2 = 'cubic-bezier(.28,.58,.34,1)';
  var x = fxClampPt(lx, 0, w), y = fxClampPt(ly, 0, h);
  if (kind === 'liquid') {
    var cy = fxClampPt(y, 14, Math.max(14, h - 14));
    fxAnim(L.orb, [
      { transform: fxTr(x, cy, 'scale(.42,.50)'), opacity: 0, offset: 0, easing: 'cubic-bezier(.2,.72,.3,1)' },
      { transform: fxTr(x, cy - 1, 'scale(.90,.92)'), opacity: .30, offset: .30, easing: e2 },
      { transform: fxTr(x, cy - 1, 'scale(1.06,1.06)'), opacity: .13, offset: .64, easing: 'linear' },
      { transform: fxTr(x, cy - 2, 'scale(1.20,1.18)'), opacity: 0, offset: 1 }
    ], { duration: 460, fill: 'none' });
    var ry = fxClampPt(y - 2, 16, Math.max(16, h - 22));
    fxAnim(L.rimg, [
      { transform: fxTr(x, ry, 'scaleY(.45)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, ry - 5, 'scaleY(1)'), opacity: .30, offset: .32, easing: 'cubic-bezier(.3,.55,.35,1)' },
      { transform: fxTr(x, ry - 14, 'scaleY(.72)'), opacity: 0, offset: 1 }
    ], { duration: 430, fill: 'none' });
    return;
  }
  if (kind === 'pane') {
    fxAnim(L.orb, [
      { transform: fxTr(x, y, 'scale(.30)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scale(.96)'), opacity: .32, offset: .26, easing: e2 },
      { transform: fxTr(x, y, 'scale(1.12)'), opacity: .13, offset: .62, easing: 'linear' },
      { transform: fxTr(x, y, 'scale(1.26)'), opacity: 0, offset: 1 }
    ], { duration: 390, fill: 'none' });
    var px = fxClampPt(x, 20, Math.max(20, w - 20));
    fxAnim(L.rimg, [
      { transform: fxTr(px - 5, y, 'scaleX(.18)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(px + 1, y, 'scaleX(.82)'), opacity: .30, offset: .28, easing: e2 },
      { transform: fxTr(px + 7, y, 'scaleX(1)'), opacity: .14, offset: .66, easing: 'linear' },
      { transform: fxTr(px + 11, y, 'scaleX(.88)'), opacity: 0, offset: 1 }
    ], { duration: 480, fill: 'none' });
    return;
  }
  if (kind === 'gauge') {
    fxAnim(L.orb, [
      { transform: fxTr(x, y, 'rotate(-55deg) scale(.72)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'rotate(-18deg) scale(.96)'), opacity: .34, offset: .30, easing: e2 },
      { transform: fxTr(x, y, 'rotate(8deg) scale(1.06)'), opacity: .14, offset: .64, easing: 'linear' },
      { transform: fxTr(x, y, 'rotate(24deg) scale(1.14)'), opacity: 0, offset: 1 }
    ], { duration: 460, fill: 'none' });
    fxAnim(L.rimg, [
      { transform: fxTr(x, y, 'rotate(-55deg) translateY(-13px)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'rotate(-18deg) translateY(-13px)'), opacity: .28, offset: .30, easing: e2 },
      { transform: fxTr(x, y, 'rotate(8deg) translateY(-13px)'), opacity: .10, offset: .64, easing: 'linear' },
      { transform: fxTr(x, y, 'rotate(24deg) translateY(-13px)'), opacity: 0, offset: 1 }
    ], { duration: 460, fill: 'none' });
    return;
  }
  if (kind === 'foil') {
    var fy = fxClampPt(y, 14, Math.max(14, h - 14));
    var f0 = fxClampPt(x - 14, 8, Math.max(8, w - 8));
    var f1 = fxClampPt(x + 16, 8, Math.max(8, w - 8));
    fxAnim(L.ribbon, [
      { transform: fxTr(f0, fy, 'skewX(-18deg) scaleX(.7)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(f0 + (f1 - f0) * .4, fy, 'skewX(-18deg) scaleX(1)'), opacity: .28, offset: .26, easing: 'cubic-bezier(.3,.55,.35,1)' },
      { transform: fxTr(f0 + (f1 - f0) * .75, fy, 'skewX(-18deg) scaleX(1)'), opacity: .17, offset: .66, easing: 'linear' },
      { transform: fxTr(f1, fy, 'skewX(-18deg) scaleX(.85)'), opacity: 0, offset: 1 }
    ], { duration: 420, fill: 'none' });
    var ux = fxClampPt(x, 12, Math.max(12, w - 12));
    fxAnim(L.disp, [
      { transform: fxTr(ux, h - 2, 'scaleX(.15)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(ux, h - 2, 'scaleX(.9)'), opacity: .24, offset: .34, easing: 'cubic-bezier(.3,.55,.35,1)' },
      { transform: fxTr(ux, h - 2, 'scaleX(1.05)'), opacity: .10, offset: .7, easing: 'linear' },
      { transform: fxTr(ux, h - 2, 'scaleX(1.1)'), opacity: 0, offset: 1 }
    ], { duration: 380, fill: 'none' });
    return;
  }
  if (kind === 'capsule') {
    fxAnim(L.orb, [
      { transform: fxTr(x, y, 'scale(.55,.80)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scale(.98,1)'), opacity: .30, offset: .30, easing: e2 },
      { transform: fxTr(x, y, 'scale(1.08,1.02)'), opacity: .13, offset: .64, easing: 'linear' },
      { transform: fxTr(x, y, 'scale(1.16,1.05)'), opacity: 0, offset: 1 }
    ], { duration: 420, fill: 'none' });
    var clx = fxClampPt(x, 14, Math.max(14, w - 14));
    fxAnim(L.rimg, [
      { transform: fxTr(clx - 4, h - 2, 'scaleX(.35)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(clx + 1, h - 2, 'scaleX(.95)'), opacity: .26, offset: .32, easing: 'cubic-bezier(.3,.55,.35,1)' },
      { transform: fxTr(clx + 6, h - 2, 'scaleX(1)'), opacity: 0, offset: 1 }
    ], { duration: 380, fill: 'none' });
    return;
  }
  if (kind === 'bead') {
    fxAnim(L.orb, [
      { transform: fxTr(x, y, 'scale(.35)'), opacity: 0, offset: 0, easing: 'cubic-bezier(.2,.72,.3,1)' },
      { transform: fxTr(x, y, 'scale(.94)'), opacity: .34, offset: .28, easing: e2 },
      { transform: fxTr(x, y, 'scale(1.10)'), opacity: .12, offset: .62, easing: 'linear' },
      { transform: fxTr(x, y, 'scale(1.20)'), opacity: 0, offset: 1 }
    ], { duration: 330, fill: 'none' });
    fxAnim(L.rimg, [
      { transform: fxTr(x, y, 'scale(.25)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scale(.95)'), opacity: .20, offset: .34, easing: 'cubic-bezier(.3,.55,.35,1)' },
      { transform: fxTr(x, y, 'scale(1.28)'), opacity: 0, offset: 1 }
    ], { duration: 320, delay: 45, fill: 'none' });
    return;
  }
  if (kind === 'rail') {
    var rmx = fxClampPt(x, 8, Math.max(8, w - 8));
    var rmy = h / 2;
    fxAnim(L.orb, [
      { transform: fxTr(rmx, rmy, 'scaleY(.3)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(rmx, rmy - 1, 'scaleY(1)'), opacity: .40, offset: .28, easing: e2 },
      { transform: fxTr(rmx, rmy - 1, 'scaleY(.75)'), opacity: .15, offset: .64, easing: 'linear' },
      { transform: fxTr(rmx, rmy, 'scaleY(.45)'), opacity: 0, offset: 1 }
    ], { duration: 340, fill: 'none' });
    var rlx = fxClampPt(x, 16, Math.max(16, w - 16));
    fxAnim(L.rimg, [
      { transform: fxTr(rlx, h - 2, 'scaleX(.22)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(rlx, h - 2, 'scaleX(.95)'), opacity: .30, offset: .32, easing: 'cubic-bezier(.3,.55,.35,1)' },
      { transform: fxTr(rlx, h - 2, 'scaleX(1.06)'), opacity: 0, offset: 1 }
    ], { duration: 380, fill: 'none' });
    return;
  }
  if (kind === 'meter') {
    var mx = fxClampPt(x, 10, Math.max(10, w - 10));
    fxAnim(L.orb, [
      { transform: fxTr(mx, y, 'scaleX(.35)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(mx, y, 'scaleX(1)'), opacity: .36, offset: .28, easing: e2 },
      { transform: fxTr(mx, y, 'scaleX(1.10)'), opacity: .14, offset: .64, easing: 'linear' },
      { transform: fxTr(mx, y, 'scaleX(1.22)'), opacity: 0, offset: 1 }
    ], { duration: 360, fill: 'none' });
    fxAnim(L.rimg, [
      { transform: fxTr(mx - 11, y, 'scale(.45)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(mx - 11, y, 'scale(1)'), opacity: .28, offset: .32, easing: 'cubic-bezier(.3,.55,.35,1)' },
      { transform: fxTr(mx - 11, y, 'scale(1.2)'), opacity: 0, offset: 1 }
    ], { duration: 330, delay: 25, fill: 'none' });
    return;
  }
  if (kind === 'edge') {
    var ex = fxClampPt(x, 16, Math.max(16, w - 16));
    fxAnim(L.orb, [
      { transform: fxTr(ex, h - 2, 'scaleX(.15)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(ex + 1, h - 2, 'scaleX(.88)'), opacity: .36, offset: .30, easing: e2 },
      { transform: fxTr(ex + 2, h - 2, 'scaleX(1.02)'), opacity: .16, offset: .64, easing: 'linear' },
      { transform: fxTr(ex + 3, h - 2, 'scaleX(1.12)'), opacity: 0, offset: 1 }
    ], { duration: 360, fill: 'none' });
    var ey = fxClampPt(y, 8, Math.max(8, h - 8));
    fxAnim(L.rimg, [
      { transform: fxTr(ex, ey + 4, 'scaleY(.4)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(ex, ey - 1, 'scaleY(1)'), opacity: .30, offset: .30, easing: e2 },
      { transform: fxTr(ex, ey - 2, 'scaleY(.8)'), opacity: 0, offset: 1 }
    ], { duration: 380, fill: 'none' });
    return;
  }
  if (kind === 'snap') {
    var sx = (typeof fxState.snapX === 'number') ? fxState.snapX : x;
    var sy = (typeof fxState.snapY === 'number') ? fxState.snapY : y;
    fxAnim(L.orb, [
      { transform: fxTr(sx, sy, 'rotate(0deg) scale(.55)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(sx, sy, 'rotate(-6deg) scale(.98)'), opacity: .36, offset: .28, easing: e2 },
      { transform: fxTr(sx, sy, 'rotate(-2deg) scale(1.06)'), opacity: .15, offset: .64, easing: 'linear' },
      { transform: fxTr(sx, sy, 'rotate(0deg) scale(1.14)'), opacity: 0, offset: 1 }
    ], { duration: 360, fill: 'none' });
    return;
  }
  fxAnim(L.orb, [
    { transform: fxTr(x, y, 'scale(.34)'), opacity: 0, offset: 0, easing: e },
    { transform: fxTr(x, y, 'scale(.82)'), opacity: .30, offset: .28, easing: e2 },
    { transform: fxTr(x, y, 'scale(1.04)'), opacity: .13, offset: .64, easing: 'linear' },
    { transform: fxTr(x, y, 'scale(1.26)'), opacity: 0, offset: 1 }
  ], { duration: 440, fill: 'none' });
}
function fxRipple(t, cx, cy) {
  var L = fxPool;
  if (!L || !L.root || !t || !t._fxR || t !== fxState.active) return;
  var z = fxState.zoom > 0 ? fxState.zoom : 1;
  var x = fxClamp((cx - t._fxR.left) / z, 0, fxState.w), y = fxClamp((cy - t._fxR.top) / z, 0, fxState.h);
  if (!(x === x) || !isFinite(x) || !(y === y) || !isFinite(y)) return;
  if (fxState.ripAnims) { for (var i = 0; i < fxState.ripAnims.length; i++) { try { fxState.ripAnims[i].cancel(); } catch (e) {} } }
  fxState.ripAnims = [];
  function rip(node, frames, opts) {
    if (!node || !node.animate) return;
    if (node._a) { try { node._a.cancel(); } catch (e) {} node._a = null; }
    try {
      var a = node.animate(frames, opts); node._a = a; fxState.ripAnims.push(a);
      a.onfinish = function () { if (node._a === a) node._a = null; };
    } catch (e) {}
  }
  var kind = fxState.kind || 'liquid';
  var e = 'cubic-bezier(.2,.7,.3,1)';
  var h1 = fxState.h;
  if (kind === 'liquid') {
    rip(L.rip1, [
      { transform: fxTr(x, y, 'translateY(0px) scale(.55,.65)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'translateY(-1px) scale(1.05,1.02)'), opacity: .42, offset: .28, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'translateY(-2px) scale(1.38,1.32)'), opacity: .13, offset: .68, easing: 'linear' },
      { transform: fxTr(x, y, 'translateY(-2px) scale(1.55,1.42)'), opacity: 0, offset: 1 }
    ], { duration: 460, fill: 'none' });
    rip(L.rip2, [
      { transform: fxTr(x, y, 'scale(.45,.55)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scale(.92,.88)'), opacity: .22, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'scale(1.22,1.16)'), opacity: 0, offset: 1 }
    ], { duration: 500, delay: 45, fill: 'none' });
    return;
  }
  if (kind === 'pane') {
    rip(L.rip1, [
      { transform: fxTr(x, y, 'scaleX(.22)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x + 2, y, 'scaleX(.86)'), opacity: .40, offset: .28, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x + 5, y, 'scaleX(1.05)'), opacity: .15, offset: .66, easing: 'linear' },
      { transform: fxTr(x + 7, y, 'scaleX(1.15)'), opacity: 0, offset: 1 }
    ], { duration: 400, fill: 'none' });
    rip(L.rip2, [
      { transform: fxTr(x, y, 'scale(.5)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scale(1)'), opacity: .20, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'scale(1.22)'), opacity: 0, offset: 1 }
    ], { duration: 340, delay: 25, fill: 'none' });
    return;
  }
  if (kind === 'gauge') {
    rip(L.rip1, [
      { transform: fxTr(x, y, 'rotate(-45deg) scale(.72)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'rotate(-8deg) scale(.98)'), opacity: .38, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'rotate(18deg) scale(1.10)'), opacity: .12, offset: .68, easing: 'linear' },
      { transform: fxTr(x, y, 'rotate(30deg) scale(1.16)'), opacity: 0, offset: 1 }
    ], { duration: 420, fill: 'none' });
    rip(L.rip2, [
      { transform: fxTr(x, y, 'scale(.5)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scale(1.05)'), opacity: .24, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'scale(1.4)'), opacity: 0, offset: 1 }
    ], { duration: 320, fill: 'none' });
    return;
  }
  if (kind === 'foil') {
    var fy = fxClampPt(y, 14, Math.max(14, h1 - 14));
    var fx0 = fxClampPt(x - 12, 8, Math.max(8, fxState.w - 8));
    var fx1 = fxClampPt(x + 14, 8, Math.max(8, fxState.w - 8));
    rip(L.rip1, [
      { transform: fxTr(fx0, fy, 'skewX(-18deg) scaleX(.8)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(fx0 + (fx1 - fx0) * .45, fy, 'skewX(-18deg) scaleX(1)'), opacity: .32, offset: .28, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(fx0 + (fx1 - fx0) * .8, fy, 'skewX(-18deg) scaleX(.96)'), opacity: .12, offset: .68, easing: 'linear' },
      { transform: fxTr(fx1, fy, 'skewX(-18deg) scaleX(.85)'), opacity: 0, offset: 1 }
    ], { duration: 400, fill: 'none' });
    rip(L.rip2, [
      { transform: fxTr(x, h1 - 2, 'scaleX(.2)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, h1 - 2, 'scaleX(.92)'), opacity: .28, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, h1 - 2, 'scaleX(1.15)'), opacity: 0, offset: 1 }
    ], { duration: 380, fill: 'none' });
    return;
  }
  if (kind === 'capsule') {
    rip(L.rip1, [
      { transform: fxTr(x, y, 'scale(.55,.80)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scale(.98,1)'), opacity: .42, offset: .28, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'scale(1.10,1.03)'), opacity: .14, offset: .68, easing: 'linear' },
      { transform: fxTr(x, y, 'scale(1.18,1.04)'), opacity: 0, offset: 1 }
    ], { duration: 420, fill: 'none' });
    rip(L.rip2, [
      { transform: fxTr(x, y, 'scale(.45,.70)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scale(.86,.92)'), opacity: .22, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'scale(1.05,.95)'), opacity: 0, offset: 1 }
    ], { duration: 460, delay: 35, fill: 'none' });
    return;
  }
  if (kind === 'bead') {
    rip(L.rip1, [
      { transform: fxTr(x, y, 'scale(.55)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scale(.98)'), opacity: .40, offset: .28, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'scale(1.38)'), opacity: 0, offset: 1 }
    ], { duration: 280, fill: 'none' });
    rip(L.rip2, [
      { transform: fxTr(x, y, 'scale(.45)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scale(.86)'), opacity: .22, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'scale(1.20)'), opacity: 0, offset: 1 }
    ], { duration: 300, delay: 30, fill: 'none' });
    return;
  }
  if (kind === 'rail') {
    var ry = h1 / 2;
    rip(L.rip1, [
      { transform: fxTr(x, ry, 'scaleX(.30)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, ry, 'scaleX(1.0)'), opacity: .42, offset: .28, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, ry, 'scaleX(1.35)'), opacity: .13, offset: .68, easing: 'linear' },
      { transform: fxTr(x, ry, 'scaleX(1.55)'), opacity: 0, offset: 1 }
    ], { duration: 360, fill: 'none' });
    rip(L.rip2, [
      { transform: fxTr(x, h1 - 2, 'scaleX(.35)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, h1 - 2, 'scaleX(.95)'), opacity: .24, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, h1 - 2, 'scaleX(1.25)'), opacity: 0, offset: 1 }
    ], { duration: 340, delay: 25, fill: 'none' });
    return;
  }
  if (kind === 'meter') {
    rip(L.rip1, [
      { transform: fxTr(x, y, 'scaleX(.35)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scaleX(1)'), opacity: .40, offset: .28, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'scaleX(1.18)'), opacity: .13, offset: .68, easing: 'linear' },
      { transform: fxTr(x, y, 'scaleX(1.30)'), opacity: 0, offset: 1 }
    ], { duration: 340, fill: 'none' });
    rip(L.rip2, [
      { transform: fxTr(x - 10, y, 'scale(.4)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x - 10, y, 'scale(1)'), opacity: .22, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x - 10, y, 'scale(1.3)'), opacity: 0, offset: 1 }
    ], { duration: 300, delay: 25, fill: 'none' });
    return;
  }
  if (kind === 'edge') {
    rip(L.rip1, [
      { transform: fxTr(x, h1 - 2, 'scaleX(.12)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x + 1, h1 - 2, 'scaleX(.9)'), opacity: .40, offset: .28, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x + 2, h1 - 2, 'scaleX(1.08)'), opacity: .14, offset: .68, easing: 'linear' },
      { transform: fxTr(x + 3, h1 - 2, 'scaleX(1.22)'), opacity: 0, offset: 1 }
    ], { duration: 360, fill: 'none' });
    rip(L.rip2, [
      { transform: fxTr(x, y, 'translateY(1px) scaleY(.5)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'translateY(-2px) scaleY(1)'), opacity: .28, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'translateY(-6px) scaleY(.8)'), opacity: 0, offset: 1 }
    ], { duration: 340, fill: 'none' });
    return;
  }
  if (kind === 'snap') {
    rip(L.rip1, [
      { transform: fxTr(x, y, 'rotate(0deg) scale(.62)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'rotate(6deg) scale(.98)'), opacity: .40, offset: .28, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'rotate(8deg) scale(1.22)'), opacity: 0, offset: 1 }
    ], { duration: 340, fill: 'none' });
    rip(L.rip2, [
      { transform: fxTr(x, y, 'scale(.4)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scale(1)'), opacity: .24, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'scale(1.4)'), opacity: 0, offset: 1 }
    ], { duration: 300, delay: 20, fill: 'none' });
    return;
  }
  rip(L.rip1, [
    { transform: fxTr(x, y, 'scale(.26)'), opacity: 0, offset: 0, easing: e },
    { transform: fxTr(x, y, 'scale(.94)'), opacity: .42, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
    { transform: fxTr(x, y, 'scale(1.32)'), opacity: .13, offset: .68, easing: 'linear' },
    { transform: fxTr(x, y, 'scale(1.45)'), opacity: 0, offset: 1 }
  ], { duration: 440, fill: 'none' });
  rip(L.rip2, [
    { transform: fxTr(x, y, 'scale(.20)'), opacity: 0, offset: 0, easing: e },
    { transform: fxTr(x, y, 'scale(.78)'), opacity: .24, offset: .32, easing: 'cubic-bezier(.28,.58,.34,1)' },
    { transform: fxTr(x, y, 'scale(1.12)'), opacity: 0, offset: 1 }
  ], { duration: 500, delay: 50, fill: 'none' });
}

function fxReadMetrics(t) {
  if (!t._fxR) t._fxR = t.getBoundingClientRect();
  var z = (typeof pageZoom === 'function') ? pageZoom() : 1;
  if (!(z > 0)) z = 1;
  fxState.zoom = z;
  fxState.w = Math.max(1, t._fxR.width / z);
  fxState.h = Math.max(1, t._fxR.height / z);
  fxPositionPool(t);
}

function updateEQProbe(frame, x, y) {
  if (!ui.eqCross) return;
  var r = frame._fxR || (frame._fxR = frame.getBoundingClientRect());
  var z = pageZoom();
  var W = r.width / z, H = r.height / z;
  if (!(W > 1 && H > 1)) return;
  var lx = Math.max(0, Math.min(W, (x - r.left) / z));
  var ly = Math.max(0, Math.min(H, (y - r.top) / z));
  frame.style.setProperty('--cx', lx.toFixed(1) + 'px');
  frame.style.setProperty('--cy', ly.toFixed(1) + 'px');
  frame.style.setProperty('--chipx', (lx > W - 122 ? lx - 122 : lx + 10).toFixed(1) + 'px');
  frame.style.setProperty('--chipy', (ly > H - 30 ? ly - 28 : ly + 10).toFixed(1) + 'px');
  if (ui.eqChip && typeof fmtHz === 'function') {
    var ratio = Math.max(0, Math.min(1, lx / W));
    var f = 20 * Math.pow(1000, ratio);
    var db = ui.eqTotalDb ? ui.eqTotalDb(f) : 0;
    var txt = fmtHz(f) + ' · ' + (db >= 0 ? '+' : '') + db.toFixed(1) + ' dB';
    if (ui.eqChip.textContent !== txt) ui.eqChip.textContent = txt;
  }
}

// 按真实入射线或转向方向，从当前点一路走到玻璃边缘；快进更细更亮，慢进更宽更柔
function fxFlare(t, lx, ly, vx, vy, sp, isEnter) {
  var L = fxPool;
  if (!L || !L.shi || !L.shi.animate) return false;
  var dx = vx, dy = vy, len = Math.sqrt(dx * dx + dy * dy);
  if (len < 1) {
    dx = fxState.w / 2 - lx; dy = fxState.h / 2 - ly; len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1) { dx = 1; dy = 0; len = 1; }
  }
  dx /= len; dy /= len;
  var w = fxState.w, h = fxState.h;
  var tx = 1e9, ty = 1e9;
  if (dx > 1e-4) tx = (w - lx) / dx; else if (dx < -1e-4) tx = -lx / dx;
  if (dy > 1e-4) ty = (h - ly) / dy; else if (dy < -1e-4) ty = -ly / dy;
  var travel = Math.max(0, Math.min(tx, ty));
  if (!(travel > 8)) travel = Math.max(w, h) * 0.5;
  var diag = Math.sqrt(w * w + h * h);
  var speedN = fxClamp(sp / 1600, 0, 1);
  var bw = Math.max(20, Math.min(108, diag * 0.22 * (1 - speedN * 0.22) + 5));
  var bh = diag * 2.1;
  var deg = Math.atan2(dy, dx) * 180 / Math.PI;
  L.shi.style.width = bw.toFixed(1) + 'px';
  L.shi.style.height = bh.toFixed(1) + 'px';
  L.shi.style.marginLeft = (-bw / 2).toFixed(1) + 'px';
  L.shi.style.marginTop = (-bh / 2).toFixed(1) + 'px';
  var x0 = lx - w / 2, y0 = ly - h / 2;
  var x1 = x0 + dx * travel, y1 = y0 + dy * travel;
  var peak = isEnter ? (0.46 + speedN * 0.44) : (0.40 + speedN * 0.44);
  // 5.0 折射光刃拉长到接近一秒到一秒半：掠过前段、中段停留显影、尾段收束，避免一闪即逝
  var dur = Math.max(920, Math.min(1500, 1060 + diag * 0.55 - speedN * 140));
  if (L.anim) { try { L.anim.cancel(); } catch (er) {} L.anim = null; }
  try {
    var tfr = function (k) { return 'translate3d(' + (x0 + dx * travel * k).toFixed(1) + 'px,' + (y0 + dy * travel * k).toFixed(1) + 'px,0) rotate(' + deg.toFixed(1) + 'deg) scaleX('; };
    var a = L.shi.animate([
      { transform: tfr(0) + '.54)', opacity: 0, easing: 'cubic-bezier(.25,.62,.28,1)' },
      { transform: tfr(.22) + '.86)', opacity: peak * .86, offset: .20, easing: 'cubic-bezier(.3,.6,.3,1)' },
      { transform: tfr(.55) + '1.04)', opacity: peak, offset: .48, easing: 'cubic-bezier(.34,.55,.34,1)' },
      { transform: tfr(.82) + '.96)', opacity: peak * .62, offset: .74, easing: 'cubic-bezier(.34,.52,.36,1)' },
      { transform: tfr(1) + '1.10)', opacity: 0 }
    ], { duration: dur });
    L.anim = a;
    a.onfinish = function () { if (L.anim === a) L.anim = null; };
  } catch (er) {}
  ui._sheens = (ui._sheens || 0) + 1;
  ui._flares = (ui._flares || 0) + 1;
  return true;
}

function enterFx(t, e) {
  // 十三轮：每个控件只在指针进入时化开一枚很小很淡的波纹，不常驻、不追指针、不铺大片水光，安静看界面不受打扰
  var enterNow = performance.now();
  var enterGap = fxState._lastEnter ? enterNow - fxState._lastEnter : 9999;
  fxState._lastEnter = enterNow;
  if (fxState.active && fxState.active !== t) leaveFx(fxState.active, enterGap);
  fxState.active = t;
  fxState.kind = fxKindOf(t);
  t._fxR = t.getBoundingClientRect();
  ensureFxPool();
  if (!fxHasFlare(fxState.kind) && fxPool && fxPool.anim) {
    try { fxPool.anim.cancel(); } catch (er) {}
    fxPool.anim = null;
  }
  fxReadMetrics(t);
  if (fxPool && fxPool.root) {
    fxPool.root.classList.add('ss-hov');
    fxState.poolSeen = true;
  }
  var r = t._fxR, z = fxState.zoom, w = fxState.w, h = fxState.h;
  var ex = (e && typeof e.clientX === 'number') ? e.clientX : (r.left + r.width / 2);
  var ey = (e && typeof e.clientY === 'number') ? e.clientY : (r.top + r.height / 2);
  var lx = fxClamp((ex - r.left) / z, 0, w);
  var ly = fxClamp((ey - r.top) / z, 0, h);
  fxState.mx = ex; fxState.my = ey;
  fxState.ax = lx; fxState.ay = ly;
  fxState.ripAnims = null;
  fxHoverKind(fxPool, fxState.kind, lx, ly, w, h);
  if (t === ui.eqFrame) updateEQProbe(t, ex, ey);
}

function leaveFx(t, gap) {
  if (fxState.active === t) {
    var L = fxPool;
    var kd = fxState.kind;
    fxPool = null;
    fxState.active = null;
    fxState.poolRect = null;
    fxState.poolSeen = false;
    fxState.arriveAt = 0;
    fxState.ripAnims = null;
    if (fxState.raf) { cancelAnimationFrame(fxState.raf); fxState.raf = 0; }
    fxState.lastTick = 0; fxState.idleAt = 0; fxState.energy = 0;
    if (L && L.root) {
      var root = L.root, gl = L.gl;
      root.classList.remove('ss-fx-live'); root.classList.remove('ss-fx-glide');
      var released = false;
      var release = function () {
        if (released) return; released = true;
        try { if (L.anim) { L.anim.cancel(); L.anim = null; } } catch (er) {}
        try { var ga = gl.getAnimations ? gl.getAnimations() : []; for (var gi = 0; gi < ga.length; gi++) ga[gi].cancel(); } catch (er) {}
        try { if (L.orb && L.orb.getAnimations) L.orb.getAnimations().forEach(function (a) { a.cancel(); }); if (L.orb) L.orb._ha = null; } catch (er) {}
        try { var la = L.root.getAnimations ? L.root.getAnimations({ subtree: true }) : []; for (var li = 0; li < la.length; li++) la[li].cancel(); } catch (er) {}
        root.className = 'ss-fx-pool'; root.removeAttribute('data-fx-kind');
        gl.style.opacity = ''; gl.style.transform = '';
        if (fxFree.indexOf(L) < 0) fxFree.push(L);
      };
      if (gl) {
        // 快速扫过时被掠过的旧光池用更短但仍平滑的渐隐；停稳后再离开则走完整的舒展渐隐
        var fastSweep = typeof gap === 'number' && gap < 75;
        var dur = fastSweep ? 140 : ((kd === 'liquid' || kd === 'pane') ? 240 : 200);
        var finished = false, ghostTimer = 0;
        var ghost = { kill: null };
        var done = function () {
          if (finished) return; finished = true;
          clearTimeout(ghostTimer);
          var gidx = fxGhosts.indexOf(ghost); if (gidx >= 0) fxGhosts.splice(gidx, 1);
          release();
        };
        ghost.kill = done;
        // 离场只让这一个控件自己的光池在原地独立渐淡，不搬运不复用给下一个控件。
        // 常态保留上一控件的一个独立渐隐池；若不到 250ms 又连续掠过第三个控件，收掉两步前的旧池，避免多层重渐变同时拖慢高刷。
        while (fxGhosts.length) {
          var oldGhost = fxGhosts.pop();
          try { if (oldGhost && oldGhost.kill) oldGhost.kill(); } catch (er) {}
        }
        fxGhosts.push(ghost);
        var curOp = 1;
        try { curOp = parseFloat(getComputedStyle(gl).opacity); if (!(curOp >= 0)) curOp = 1; } catch (er) {}
        try {
          var a = gl.animate([
            { opacity: curOp, transform: 'scale(1)' },
            { opacity: 0, transform: 'scale(.982)' }
          ], { duration: dur, easing: 'cubic-bezier(.25,.46,.45,.94)', fill: 'forwards' });
          a.onfinish = done;
        } catch (er) { done(); }
        ghostTimer = setTimeout(done, dur + 420);
      } else release();
    }
  }
  if (!t) return;
  t.classList.remove('ss-hov'); t.classList.remove('ss-tilt'); t.classList.remove('ss-fx-live');
  t.style.removeProperty('--fx-x'); t.style.removeProperty('--fx-y');
  t.style.removeProperty('--fx-rx'); t.style.removeProperty('--fx-ry'); t.style.removeProperty('--fx-my');
  if (t === ui.eqFrame) { t.style.removeProperty('--cx'); t.style.removeProperty('--cy'); }
  t._fxR = null;
}

function fxPut(node, key, prop, val) {
  var c = node._fxC || (node._fxC = {});
  if (c[key] === val) return;
  c[key] = val;
  node.style[prop] = val;
}
// 透明度按 2% 台阶写，速度微变时不再每帧重写 7 个 opacity
function fxOp(v) { var q = Math.round(Math.max(0, Math.min(1, v)) * 50) / 50; return q.toFixed(2); }

function fxApply() { return null; }
function fxMove() {}
function moveActPill(btn) {
  var p = ui.actPill;
  if (!p) return;
  p.style.width = btn.offsetWidth + 'px';
  p.style.height = btn.offsetHeight + 'px';
  p.style.transform = 'translate3d(' + btn.offsetLeft + 'px,' + btn.offsetTop + 'px,0)';
  p.classList.add('ss-on');
}
function clearActPill() { if (ui.actPill) ui.actPill.classList.remove('ss-on'); }

// 焦点治理：点完按钮/滑块立刻把焦点还给页面，空格永远归播放器暂停/播放。
// 下拉框展开时保留焦点，选中后失焦；文本输入框要打字，不在这里收焦点。
function installFocusGuard() {
  if (installFocusGuard._done) return;
  installFocusGuard._done = true;
  function isTextTarget(t) {
    if (!t || !t.tagName) return false;
    var tag = t.tagName.toLowerCase();
    if (tag === 'textarea') return true;
    if (tag === 'input') { var ty = (t.type || 'text').toLowerCase(); return ty === 'text' || ty === 'number' || ty === 'search'; }
    return false;
  }
  // 滑块/复选框松开后可以立刻失焦；按钮不在按住时 blur，
  // 否则浏览器会先给按钮加聚焦高亮再瞬间抹掉，看起来像「闪一下」。
  // 按钮的焦点由 pointerleave / 空格 keydown 兜底收走，不会挡住歌曲播放暂停。
  document.addEventListener('pointerup', function (e) {
    if (!state.open) return;
    var t = e.target;
    if (!t || !t.closest || !t.closest('#ss-panel')) return;
    var ctl = t.closest('input[type=range], input[type=checkbox]');
    if (ctl) setTimeout(function () { try { ctl.blur(); } catch (er) {} }, 0);
  }, true);
  function inSS(el) { return !!(el && el.closest && (el.closest('#ss-panel') || el.id === 'ss-toggle')); }
  document.addEventListener('mouseout', function (e) {
    if (!state.open) return;
    // 鼠标真的离开面板/播放栏开关时才清焦点；元素内部移动不算
    if (e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('#ss-panel, #ss-toggle')) return;
    var ae = document.activeElement;
    if (inSS(ae) && !isTextTarget(ae) && ae.tagName.toLowerCase() !== 'select') {
      try { ae.blur(); } catch (er) {}
    }
  }, true);
  // 下拉框在选中某一项后（change）自己失焦；点面板外别处时顺手收掉焦点
  document.addEventListener('pointerdown', function (e) {
    if (!state.open) return;
    var ae = document.activeElement;
    if (!ae || ae.tagName.toLowerCase() !== 'select') return;
    if (!ae.closest || !ae.closest('#ss-panel')) return;
    if (e.target === ae || (e.target && e.target.closest && e.target.closest('select') === ae)) return;
    try { ae.blur(); } catch (er) {}
  }, true);
  // 空格键：如果焦点意外留在按钮/下拉/滑块/复选框上，先失焦再放行，
  // 让事件继续冒泡到宿主播放器的全局空格快捷键；文本输入框里的空格照常输入。
  document.addEventListener('keydown', function (e) {
    if (!state.open) return;
    if (e.key !== ' ' && e.code !== 'Space') return;
    var ae = document.activeElement;
    if (!inSS(ae)) return;
    if (isTextTarget(ae)) return;
    try { ae.blur(); } catch (er) {}
    // 不 preventDefault、不 stopPropagation，宿主收到同一个事件后切换播放/暂停
  }, true);
  // 面板里的按钮/复选框在 keyup 时不再被空格触发
  document.addEventListener('keyup', function (e) {
    if (!state.open) return;
    if (e.key !== ' ' && e.code !== 'Space') return;
    var ae = document.activeElement;
    if (inSS(ae) && !isTextTarget(ae)) { try { ae.blur(); } catch (er) {} }
  }, true);
}

// 全局悬浮提示：鼠标停在任意带 data-tip 的控件上 260ms 后，在鼠标附近出现一个小浮层；
// 跟随鼠标但会避开窗口边缘，不拦截任何点击。
function installTooltip() {
  if (installTooltip._done) return;
  installTooltip._done = true;
  var tip = el('div', 'ss-tip'); tip.id = 'ss-tip'; document.body.appendChild(tip);
  var cur = null, showT = null;
  var moveAttached = false, lastX = 0, lastY = 0, tipRaf = 0;
  ui.hideTip = function () { hide(); };
  // 宿主页面给 html 设了 zoom（1.05），视觉坐标和固定元素写入的布局坐标差一个缩放倍数，
  // 这里统一换算后再定位，否则浮层会随高度/位置越偏越远。
  // 跟着鼠标指针走的标准悬浮提示：出现在指针右下 14px，靠近边缘自动翻到左侧/上方。
  // 只挂在标签文字上，按钮、下拉、滑块、输入框一律不弹，不会挡住操作。
  // 浮层宽高只在文字变化时量一次，指针移动时不再读取布局，避免每次 mousemove 强制重排
  function place(mx, my) {
    var z = pageZoom();
    var w = tip._w || 0, h = tip._h || 0;
    var vw = window.innerWidth / z, vh = window.innerHeight / z, pad = 8 / z;
    var x = mx / z, y = my / z;
    var left = x + 14 / z, top = y + 18 / z;
    if (left + w > vw - pad) left = x - w - 14 / z;
    if (top + h > vh - pad) top = y - h - 12 / z;
    if (left < pad) left = pad;
    if (top < pad) top = pad;
    tip.style.left = left.toFixed(1) + 'px'; tip.style.top = top.toFixed(1) + 'px';
  }
  function onMove(e) {
    lastX = e.clientX; lastY = e.clientY;
    if (installTooltip.clickLock) {
      var curT = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
      // 移到别的控件，或移到没提示的空白处，都解除锁定
      if (curT !== installTooltip.clickLock) installTooltip.clickLock = null;
      if (!cur) { detachMove(); return; }
      return;
    }
    if (!cur) { detachMove(); return; }
    var tipOver = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
    if (tipOver !== cur) { hide(); return; }
    // 同一帧内只写一次浮层坐标，高回报率鼠标也不会每事件都触发布局读取
    if (!tipRaf) tipRaf = requestAnimationFrame(function () {
      tipRaf = 0;
      if (cur) place(lastX, lastY);
    });
  }
  function attachMove() { if (!moveAttached) { moveAttached = true; document.addEventListener('mousemove', onMove, true); } }
  function detachMove() { if (moveAttached && !cur && !installTooltip.clickLock) { moveAttached = false; document.removeEventListener('mousemove', onMove, true); } }
  function hide() {
    cur = null; tip._w = 0; tip._h = 0; if (showT) { clearTimeout(showT); showT = null; }
    tip.classList.remove('ss-show');
    detachMove();
  }
  function show(t) {
    var txt = t.getAttribute('data-tip');
    if (!txt) return;
    cur = t; tip.textContent = txt; tip.classList.add('ss-show');
    tip._w = tip.offsetWidth; tip._h = tip.offsetHeight;
    place(lastX || window.innerWidth / 2, lastY || window.innerHeight / 2);
    attachMove();
  }
  document.addEventListener('mouseover', function (e) {
    lastX = e.clientX; lastY = e.clientY;
    var t = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
    // 刚点完按钮时鼠标还停在按钮上，不弹提示；要移开再移回来才重新计时
    if (installTooltip.clickLock && t && t.closest && t.closest('#ss-panel')) return;
    if (t === cur) return;
    if (showT) clearTimeout(showT);
    if (!t) { hide(); return; }
    var txt = t.getAttribute('data-tip');
    if (!txt) { hide(); return; }
    showT = setTimeout(function () { showT = null; show(t); }, 260);
  }, true);
  document.addEventListener('mousedown', function (e) {
    hide();
    var t = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
    // 点下按钮就锁住提示，直到鼠标移到别的元素上
    installTooltip.clickLock = t || true;
    attachMove();
  }, true);
  document.addEventListener('scroll', function () { if (cur || installTooltip.clickLock) hide(); }, true);
  window.addEventListener('blur', function () { installTooltip.clickLock = null; hide(); });
}

function togglePanel() {
  state.open = !state.open; saveState();
  if (ui.panel) {
    clearTimeout(togglePanel._outT);
    clearTimeout(togglePanel._t);
    clearTimeout(togglePanel._rt);
    // 面板开关瞬时完成：不做整屏透明度或缩放过场，避免刷新大块模糊面时闪白或掉帧
    ui.panel.classList.remove('ss-in', 'ss-reveal', 'ss-out');
    if (!state.open) {
      ui.panel.classList.add('ss-hidden');
      ui.panel.classList.add('ss-paused');
    } else {
      ui.panel.classList.remove('ss-hidden');
      if (ui.syncTabPill) ui.syncTabPill(false);
    }
  }
  if (state.open) { fitPlayerGap(); if (ui.fitEQCanvas) ui.fitEQCanvas(); startLoop(); sampleLevels(); updateDiag(); drawEQCurve(); }
  else {
    stopLoop();
    if (typeof fxState !== 'undefined' && fxState.active) leaveFx(fxState.active);
    if (ui.hideTip) ui.hideTip();
    var ae = document.activeElement;
    if (ae && ae.closest && ae.closest('#ss-panel')) { try { ae.blur(); } catch (e) {} }
  }
  updateUI();
}

// 宿主页面全局缩放（默认 1），浮层写坐标前要按它换算
function pageZoom() {
  try {
    var z = parseFloat(getComputedStyle(document.documentElement).zoom);
    return (isFinite(z) && z > 0.1) ? z : 1;
  } catch (e) { return 1; }
}

// 按宿主播放栏实际高度留出底部空间
var playerBarHeight = 88;
function fitPlayerGap() {
  if (!ui.panel) return;
  ui.panel.style.bottom = (Math.max(0, Math.min(200, playerBarHeight)) / pageZoom()).toFixed(1) + 'px';
  // 播放栏高度基本固定，只在窗口尺寸变化时量一次，避免每帧读布局
  if (fitPlayerGap._ro || !window.ResizeObserver) return;
  var bar = document.querySelector('.player-container, #player-container');
  if (!bar) return;
  fitPlayerGap._ro = new ResizeObserver(function () {
    playerBarHeight = Math.round(bar.getBoundingClientRect().height) || 88;
    fitPlayerGap();
  });
  fitPlayerGap._ro.observe(bar);
}

function updateUI() {
  if (!ui.panel) return;
  if (typeof syncUI === 'function') syncUI();
}

// ---------------- 渲染循环（面板打开且音频在播时才全速跑） ----------------
// 面板打开且音频在播时每帧画电平与背景频谱；曲线按需 30fps 重画；诊断文字 2Hz。
// 暂停、静音停止或没有音频时，先留 900ms 让峰值与频谱自然落回去，然后彻底停掉 rAF 进入 260ms 一次的轻量巡检，空闲零帧耗。
var lastFrameT = 0, lastDiag = 0, lastMeterT = 0, loopWakeT = 0;
function isAudioLive() {
  var el = (typeof claimed !== 'undefined') ? claimed : null;
  if (!el) el = window.__ss_el || null;
  return !!(el && !el.paused && !el.ended && (el.currentSrc || el.src));
}
function kickLoop() {
  if (!state.open) return;
  if (ui.raf) return;
  if (loopWakeT) { clearTimeout(loopWakeT); loopWakeT = 0; }
  startLoop();
}
function startLoop() {
  if (ui.panel) ui.panel.classList.remove('ss-paused');
  if (ui.raf) return;
  if (loopWakeT) { clearTimeout(loopWakeT); loopWakeT = 0; }
  lastFrameT = 0; lastMeterT = 0;
  var idleSince = 0;
  var tick = function (t) {
    if (!state.open) { ui.raf = null; return; }
    var live = isAudioLive();
    if (live) idleSince = 0; else if (!idleSince) idleSince = t;
    var tail = !!idleSince && (t - idleSince) < 900;
    // 悬停只靠 pointermove 自己的 rAF 更新反光，不再占着主循环；暂停时无论鼠标停在哪都能真正休眠
    if (!live && !tail && !ui.eqDirty) {
      // 进入空闲：停掉 rAF，只保留低频巡检；任何交互（kickLoop）会立刻恢复全速
      ui.raf = null;
      if (ui.panel) ui.panel.classList.add('ss-paused');
      if (!loopWakeT) loopWakeT = setTimeout(function () {
        loopWakeT = 0;
        if (state.open && (isAudioLive() || ui.eqDirty)) kickLoop();
      }, 260);
      return;
    }
    var dt = lastFrameT ? Math.min(50, t - lastFrameT) : 16.7;
    lastFrameT = t;
    if (t - lastMeterT > 12) { lastMeterT = t; sampleLevels(dt); }
    if (ui.svg && state.modules.eq && ui.specCanvas) {
      // 暂停后只让频谱自然衰减，不持续读分析器
      if (live || tail) drawEQSpec(dt);
    }
    if (ui.eqDirty && (t - (ui._curveDrawT || 0) >= 28 || !ui._curveDrawT)) {
      ui._curveDrawT = t;
      drawEQCurve(dt);
    }
    if (t - lastDiag > 500) { lastDiag = t; updateDiag(); }
    ui.raf = requestAnimationFrame(tick);
  };
  ui.raf = requestAnimationFrame(tick);
  fitPlayerGap();
}
function stopLoop() {
  if (ui.raf) { cancelAnimationFrame(ui.raf); ui.raf = null; }
  if (loopWakeT) { clearTimeout(loopWakeT); loopWakeT = 0; }
  // 面板隐藏时暂停循环动画与过渡，避免离屏空转；关闭淡出期间不加，等隐藏后再暂停
  if (ui.panel && !ui.panel.classList.contains('ss-out')) ui.panel.classList.add('ss-paused');
}

// RBJ cookbook 系数，用于把 EQ 曲线画准（Web Audio shelf 固定 S=1，Q 不参与）
function eqCoefs(b, fs) {
  var type = b.type || 'peaking';
  var f0 = clamp(b.freq || 1000, 10, fs * 0.49);
  var gainDb = b.gain || 0;
  var Q = clamp(b.q || 1, 0.1, 20);
  var A = Math.pow(10, gainDb / 40);
  var w0 = 2 * Math.PI * f0 / fs, cw = Math.cos(w0), sw = Math.sin(w0);
  var alpha, b0, b1, b2, a0, a1, a2;
  if (type === 'lowshelf' || type === 'highshelf') {
    alpha = sw / 2 * Math.SQRT2;
    var sA = Math.sqrt(A);
    if (type === 'lowshelf') {
      b0 = A * ((A + 1) - (A - 1) * cw + 2 * sA * alpha);
      b1 = 2 * A * ((A - 1) - (A + 1) * cw);
      b2 = A * ((A + 1) - (A - 1) * cw - 2 * sA * alpha);
      a0 = (A + 1) + (A - 1) * cw + 2 * sA * alpha;
      a1 = -2 * ((A - 1) + (A + 1) * cw);
      a2 = (A + 1) + (A - 1) * cw - 2 * sA * alpha;
    } else {
      b0 = A * ((A + 1) + (A - 1) * cw + 2 * sA * alpha);
      b1 = -2 * A * ((A - 1) + (A + 1) * cw);
      b2 = A * ((A + 1) + (A - 1) * cw - 2 * sA * alpha);
      a0 = (A + 1) - (A - 1) * cw + 2 * sA * alpha;
      a1 = 2 * ((A - 1) - (A + 1) * cw);
      a2 = (A + 1) - (A - 1) * cw - 2 * sA * alpha;
    }
  } else if (type === 'lowpass' || type === 'highpass') {
    alpha = sw / (2 * Q);
    if (type === 'lowpass') { b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; }
    else { b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; }
    a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
  } else {
    alpha = sw / (2 * Q);
    b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A;
    a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A;
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}
function coefMagDb(cf, f, fs) {
  var w = 2 * Math.PI * f / fs, c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
  var nr = cf.b0 + cf.b1 * c1 + cf.b2 * c2, ni = -(cf.b1 * s1 + cf.b2 * s2);
  var dr = 1 + cf.a1 * c1 + cf.a2 * c2, di = -(cf.a1 * s1 + cf.a2 * s2);
  var num = nr * nr + ni * ni, den = dr * dr + di * di;
  if (!(den > 1e-14)) return 0;
  return 10 * Math.log10(Math.max(1e-12, num / den));
}

function diagText() {
  // 面向用户的精简状态行：音效开关、预设、实时电平；开发调试字段只在出错时露出
  var nm = state.enabled ? presetLabel() : '原音';
  var parts = [state.enabled ? '音效开启' : '原音直通', nm];
  if (state.enabled) parts.push('电平 ' + dbVal() + ' dB');
  if (diag.err && diag.err !== '-') parts.push('异常：' + diag.err);
  return parts.join(' · ');
}
function updateDiag() {
  if (!ui.diag) return;
  var t = diagText();
  if (ui.diag._t !== t) { ui.diag._t = t; ui.diag.textContent = t; }
}
// ---------------- 调试句柄 ----------------
window.__ss = {
  diag: function () {
    // 诊断直接读输出分析器，不依赖面板打开时的 rAF 采样
    if (nodes && nodes.analyser && rmsBuf) {
      try {
        nodes.analyser.getFloatTimeDomainData(rmsBuf);
        var s = 0, p = 0;
        for (var i = 0; i < rmsBuf.length; i++) { s += rmsBuf[i] * rmsBuf[i]; var av = Math.abs(rmsBuf[i]); if (av > p) p = av; }
        rms = Math.sqrt(s / rmsBuf.length); peak = p;
      } catch (e) {}
    }
    return { installed: true, audio: claimed ? 'captured' : 'none', src: diag.src, ctx: ctx ? ctx.state : 'none',
      chain: diag.chain, rms: +rms.toFixed(4), peak: +peak.toFixed(4), preset: state.preset, intensity: state.intensity,
      enabled: state.enabled, smart: state.smart, ab: !!state.ab, tab: state.tab, err: diag.err, open: state.open,
      lastSmart: window.__ss_lastSmart || null };
  },
  params: function () {
    if (!nodes) return null;
    return { eq: nodes.eq.map(function (f) { return +f.gain.value.toFixed(2); }), eqTypes: nodes.eq.map(function (f) { return f.type; }),
      excitationWet: +nodes.exciteWet.gain.value.toFixed(3),
      knobs: { bassDb: +nodes.knobBass.gain.value.toFixed(2), dynDb: +nodes.dynBass.gain.value.toFixed(2), airDb: +nodes.knobAir.gain.value.toFixed(2), contourDb: +nodes.contour.gain.value.toFixed(2), deessDb: +nodes.deess.gain.value.toFixed(2), trimDb: +(20 * Math.log10(nodes.knobTrim.gain.value)).toFixed(2), bass: state.knobs.bass, air: state.knobs.air },
      bassOn: +nodes.bassGain.gain.value.toFixed(3), exciteWet: +nodes.exciteWet.gain.value.toFixed(3),
      exciteType: state.modules.excite.type, air: +nodes.air.gain.value.toFixed(2),
      comp: { th: nodes.comp.threshold.value, ratio: nodes.comp.ratio.value, trim: +nodes.compTrim.gain.value.toFixed(3), limTrim: nodes.limiterTrim ? +nodes.limiterTrim.gain.value.toFixed(3) : null },
      reverb: { wet: +nodes.revSend.gain.value.toFixed(3), ir: state.modules.reverb.ir },
      stereo: { width: state.modules.stereo.width, mid: +nodes.mid.gain.value.toFixed(3), side: +nodes.side.gain.value.toFixed(3) },
      crossfeed: { on: !!state.modules.crossfeed.on, preset: state.modules.crossfeed.preset, l: +nodes.xfGl.gain.value.toFixed(3), r: +nodes.xfGr.gain.value.toFixed(3) },
      input: +nodes.input.gain.value.toFixed(3), output: +nodes.output.gain.value.toFixed(3), vol: +nodes.vol.gain.value.toFixed(3) };
  },
  state: function () { return deepClone(state.modules); },
  wire: function () {
    var d = { claimed: !!claimed, how: diag.how, enabled: state.enabled, enabledApplied: enabledApplied,
      wired: !nodes ? 'no-nodes' : (wiredTo === nodes.input ? 'chain' : (wiredTo === nodes.bypass ? 'bypass' : String(wiredTo))),
      src: diag.src, ctx: ctx ? ctx.state : 'none', err: diag.err };
    try { srcNode.disconnect(); } catch (e) {}
    wiredTo = null; enabledApplied = null;
    applyEnabled();
    d.after = !nodes ? 'no-nodes' : (wiredTo === nodes.input ? 'chain' : (wiredTo === nodes.bypass ? 'bypass' : String(wiredTo)));
    return d;
  },
  disconnectOnly: function () { try { srcNode.disconnect(); } catch (e) { return String(e); } wiredTo = null; return 'disconnected'; },
  rmsRaw: function () { try { const b = new Float32Array(nodes.analyser.fftSize); nodes.analyser.getFloatTimeDomainData(b); let s = 0; for (let i = 0; i < b.length; i++) s += b[i] * b[i]; return { rms: +Math.sqrt(s / b.length).toFixed(5), cur: window.__ss_el ? window.__ss_el.currentTime : null }; } catch (e) { return String(e); } },
  apply: function (id) { applyPreset(id); return window.__ss.diag(); },
  set: function (mod, key, val) { if (!state.modules[mod]) return null; state.modules[mod][key] = val; applyAll(); return window.__ss.params(); },
  setEQ: function (i, obj) { if (!state.modules.eq.bands[i]) return null; for (var k in obj) state.modules.eq.bands[i][k] = obj[k]; applyEQ(); syncBands(); ui.eqDirty = true; drawEQCurve(); return window.__ss.params().eq; },
  setIntensity: function (v) { state.intensity = clamp(v, 0, 100) | 0; saveState(); applyEQ(); applyKnobs(); applyExcite(); ui.eqDirty = true; return window.__ss.params().eq; },
  setKnobs: function (b, a) { if (!state.knobs) state.knobs = { bass: 0, air: 0 }; state.knobs.bass = clamp(b || 0, 0, 100); state.knobs.air = clamp(a || 0, 0, 100); saveState(); applyKnobs(); renderSimple(); return window.__ss.params().knobs; },
  setNode: function (name, param, val) { if (!nodes || !nodes[name]) return null; try { nodes[name][param].value = val; } catch (e) { return null; } return +nodes[name][param].value.toFixed(3); },
  smart: function (on) { toggleSmart(on !== false); return window.__ss.diag(); },
  ab: function () { toggleAB(); return window.__ss.diag(); },
  enabled: function () { toggleEnabled(); return window.__ss.diag(); },
  open: function () { if (!state.open) togglePanel(); return window.__ss.diag(); },
  close: function () { if (state.open) togglePanel(); return window.__ss.diag(); },
  tab: function (k) { switchTab(k); return window.__ss.diag().tab; },
  exportCfg: function () { return JSON.stringify(currentConfig()); },
  importCfg: function (txt) { if (ui.codeBox) ui.codeBox.value = txt; importPreset(); return window.__ss.state(); },
  spectrum: function () { var s = readSpectrum(); return s ? Array.from(s) : null; },
  lufs: function () { return { on: !!state.modules.input.autoLoud, now: currentLufs(), autoDb: +autoDb.toFixed(2), gainDb: +(20 * Math.log10(nodes ? nodes.input.gain.value : 1)).toFixed(2) }; },
  kwRaw: function () {
    if (!nodes || !nodes.kwAn) return null;
    var b = nodes.kwBuf;
    try { nodes.kwAn.getFloatTimeDomainData(b); } catch (e) { return null; }
    var s = 0; for (var i = 0; i < b.length; i++) s += b[i] * b[i];
    return { kwRms: +Math.sqrt(s / b.length).toFixed(5), inGain: +nodes.input.gain.value.toFixed(3), kwMs: +kwMs.toExponential(3) };
  },
  lr: function (fA, fB) {
    if (!nodes || !nodes.lrAnL) return null;
    fA = fA || 200; fB = fB || 3000;
    try { nodes.lrAnL.getFloatFrequencyData(nodes.lrBufL); nodes.lrAnR.getFloatFrequencyData(nodes.lrBufR); }
    catch (e) { return null; }
    function pk(buf, f, an) { return +bandMaxDb(buf, f * 0.9, f * 1.1, an).toFixed(1); }
    return { L: { a: pk(nodes.lrBufL, fA, nodes.lrAnL), b: pk(nodes.lrBufL, fB, nodes.lrAnL) },
             R: { a: pk(nodes.lrBufR, fA, nodes.lrAnR), b: pk(nodes.lrBufR, fB, nodes.lrAnR) } };
  },
  presets: function () { return PRESETS.map(function (p) { return p.id + ':' + p.group + ':' + p.name; }); },
  specInfo: function () {
    return { bars: 72, frames: ui._specFrames || 0, lastT: ui._specLastT || 0,
      heights: ui._specHeights ? Array.from(ui._specHeights) : [],
      xs: ui._specX ? Array.from(ui._specX) : [], width: ui._specMap ? ui._specMap.bw : 0,
      slot: ui._specMap ? ui._specMap.slot : 0, peaks: ui._specPeak ? Array.from(ui._specPeak) : [] };
  },
  userPresets: function () { return Object.keys(USER_PRESETS); },
  saveUserPreset: function (n) { saveUserPreset(n); return Object.keys(USER_PRESETS); },
  applyUserPreset: function (n) { applyUserPreset(n); return window.__ss.diag(); },
  fx: function () {
    var p = ui.panel;
    return {
      active: fxState.active ? String(fxState.active.className || '') : '',
      waves: p ? p.querySelectorAll('.ss-wave').length : 0,
      touches: p ? p.querySelectorAll('.ss-touch').length : 0,
      sheens: p ? p.querySelectorAll('.ss-fx-sheen').length : 0,
      glints: p ? p.querySelectorAll('.ss-fx-glint').length : 0,
      rims: p ? p.querySelectorAll('.ss-fx-rim').length : 0,
      sheenCount: ui._sheens || 0,
      flareCount: ui._flares || 0,
      light: fxState.active ? {
        raf: fxState.raf ? 1 : 0, w: +fxState.w.toFixed(1), h: +fxState.h.toFixed(1),
        ax: +fxState.ax.toFixed(1), ay: +fxState.ay.toFixed(1),
        bx: +fxState.bx.toFixed(1), by: +fxState.by.toFixed(1),
        stretch: +(1 + Math.min(1.85, Math.sqrt((fxState.ax - fxState.bx) * (fxState.ax - fxState.bx) + (fxState.ay - fxState.by) * (fxState.ay - fxState.by)) / 30 + fxClamp(fxState.speed, 0, 1) * 0.42)).toFixed(3),
        speed: +fxState.speed.toFixed(3), dir: +fxState.dir.toFixed(1),
        rim: +fxState.rim.toFixed(1), energy: +fxState.energy.toFixed(2)
      } : null,
      waveCount: ui._waves || 0,
      actPill: ui.actPill && ui.actPill.classList.contains('ss-on') ? { w: ui.actPill.offsetWidth, h: ui.actPill.offsetHeight, tf: ui.actPill.style.transform, cls: ui.actPill.className } : null,
      eqChip: ui.eqChip ? ui.eqChip.textContent : '',
      eqVars: ui.eqFrame ? { cx: ui.eqFrame.style.getPropertyValue('--cx'), cy: ui.eqFrame.style.getPropertyValue('--cy') } : null,
      overflowX: ui.pages ? getComputedStyle(ui.pages).overflowX : '',
      scrollW: ui.pages ? ui.pages.scrollWidth : 0,
      clientW: ui.pages ? ui.pages.clientWidth : 0
    };
  },
  // 调试/性能分析用（只暴露函数引用，不改状态）
  _fn: { applyPreset: function (id) { applyPreset(id); }, applyEQ: function () { applyEQ(); }, applyBass: function () { applyBass(); },
    applyExcite: function () { applyExcite(); }, applyKnobs: function () { applyKnobs(); }, applyComp: function () { applyComp(); }, applyReverb: function () { applyReverb(); },
    applyStereo: function () { applyStereo(); }, applyCrossfeed: function () { applyCrossfeed(); }, updateUI: function () { updateUI(); }, syncBands: function () { syncBands(); },
    renderSimple: function () { renderSimple(); }, makeIR: function (ir, s) { return makeIR(IR_DEFS[ir] || IR_DEFS.room, s); },
    bassCurve: function (a) { return bassCurve(a); }, makeCurve: function (k, d) { return makeCurve(k, d); },
    eqTotalDb: function (f) { return ui.eqTotalDb ? ui.eqTotalDb(f) : 0; },
    drawEQCurve: function () { drawEQCurve(); } }
};

// ---------------- 启动 ----------------
bindShortcuts();
if (document.body) ensureUI();
else document.addEventListener('DOMContentLoaded', function () { ensureUI(); });
// 主界面挂载检测：只在尚未建面板时低频检查，最多 40 秒；离开歌词页或用不到就停，不永久空转
var _iv = null, _ivTries = 0;
function watchMount() {
  if (ui.panel && ui.panel.parentNode) { if (_iv) { clearInterval(_iv); _iv = null; } return; }
  _ivTries++;
  if (isMainUI() && !ui.panel) ensureUI();
  if ((ui.panel && ui.panel.parentNode) || _ivTries > 100) { if (_iv) { clearInterval(_iv); _iv = null; } }
}
if (!ui.panel) _iv = setInterval(watchMount, 400);
window.addEventListener('hashchange', function () {
  if (!isMainUI()) { if (state.open) { state.open = false; saveState(); if (ui.panel) ui.panel.classList.add('ss-hidden'); stopLoop(); if (typeof fxState !== 'undefined' && fxState.active) leaveFx(fxState.active); if (ui.hideTip) ui.hideTip(); } }
  else if (!ui.panel) ensureUI();
});
document.addEventListener('keydown', function (e) {
  if (e.key !== 'Escape' || !state.open) return;
  var ae = document.activeElement;
  if (ae && ae.closest && ae.closest('#ss-panel') && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT')) return;
  e.preventDefault(); togglePanel();
}, true);
window.addEventListener('resize', function () { if (state.open) fitPlayerGap(); if (!window.ResizeObserver && ui.fitEQCanvas) ui.fitEQCanvas(); if (ui.syncTabPill) ui.syncTabPill(false); });
if (console && console.log) console.log(LOG + ' SonicScape 已加载');
})();
