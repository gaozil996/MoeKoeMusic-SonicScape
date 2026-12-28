
// ---------------- 模块应用 ----------------
var kwMs = 0, autoDb = 0;
function applyInput() {
  if (!nodes) return;
  var m = state.modules.input;
  var g = clamp(m.gain || 0, -24, 24);
  var extra = m.autoLoud ? clamp(autoDb, -12, 12) : ((m.autoLoud && typeof m.autoGainDb === 'number') ? clamp(m.autoGainDb, -12, 12) : 0);
  try { nodes.input.gain.setTargetAtTime(dbToGain(g + extra), ctx.currentTime, 0.05); } catch (e) {}
  // K 加权响度，目标 -14 LUFS，替代原来的简单 RMS
}
function lufsTick() {
  if (!nodes || !nodes.kwAn) return;
  if (!state.modules.input.autoLoud) { autoDb = 0; return; }
  var b = nodes.kwBuf;
  try { nodes.kwAn.getFloatTimeDomainData(b); } catch (e) { return; }
  var s = 0;
  for (var i = 0; i < b.length; i++) s += b[i] * b[i];
  var msNow = s / b.length;
  kwMs = kwMs > 0 ? kwMs * 0.92 + msNow * 0.08 : msNow;
  if (!(kwMs > 1e-9)) return;
  var lufs = -0.691 + 10 * Math.log10(kwMs);
  // 减掉已应用的补偿，得到补偿前的节目响度，否则会形成闭环只补偿一半
  var raw = lufs - autoDb;
  var want = clamp(-14 - raw, -12, 12);
  autoDb += (want - autoDb) * 0.12;
  try { nodes.input.gain.setTargetAtTime(dbToGain(clamp((state.modules.input.gain || 0) + autoDb, -30, 24)), ctx.currentTime, 0.25); } catch (e) {}
}
function currentLufs() {
  if (!(kwMs > 1e-9)) return null;
  return +(-0.691 + 10 * Math.log10(kwMs)).toFixed(1);
}
function applyBass() {
  if (!nodes) return;
  var m = state.modules.bass, amt = clamp(m.amount || 0, 0, 1);
  try {
    nodes.bassLP.frequency.setTargetAtTime(clamp(m.freq || 90, 40, 160), ctx.currentTime, 0.05);
    nodes.bassBP.frequency.setTargetAtTime(clamp((m.freq || 90) * 1.7, 90, 400), ctx.currentTime, 0.05);
    nodes.bassDrive.gain.setTargetAtTime(1.2 + amt * 2.2, ctx.currentTime, 0.05);
    if (nodes.bassWS.__amt !== amt) { nodes.bassWS.curve = harmCurve(amt); nodes.bassWS.__amt = amt; }
    // 谐波最多混入 30%，量小才不脏
    nodes.bassGain.gain.setTargetAtTime(m.on ? amt * 0.3 : 0, ctx.currentTime, 0.05);
  } catch (e) {}
}
function applyEQ() {
  if (!nodes) return;
  if (!state.modules.eq || !Array.isArray(state.modules.eq.bands)) state.modules.eq = { bands: defaultBands() };
  var bands = state.modules.eq.bands, k = clamp(state.intensity, 0, 100) / 100;
  for (var i = 0; i < nodes.eq.length && i < bands.length; i++) {
    var b = bands[i], f = nodes.eq[i];
    try {
      f.type = b.type || 'peaking';
      f.frequency.value = clamp(b.freq || EQ_FREQS[i], 20, 20000);
      f.Q.value = clamp(b.q || 1, 0.1, 10);
      f.gain.value = b.bypass ? 0 : (b.gain || 0) * k;
    } catch (e) {}
  }
  // 任何 EQ 改动都立即重绘曲线并持久化，不依赖面板 rAF 是否启动
  ui.eqDirty = true;
  if (ui.tab === 'eq' && typeof drawEQCurve === 'function') drawEQCurve();
  saveState();
}
var lastCurveKey = '';
function applyExcite() {
  if (!nodes) return;
  var m = state.modules.excite, k = clamp(state.intensity, 0, 100) / 100;
  var type = m.type || 'off';
  try {
    var ck = type + ':' + (m.drive || 0).toFixed(2);
    if (ck !== lastCurveKey) { nodes.exciteWS.curve = makeCurve(type, m.drive || 0); lastCurveKey = ck; }
    var wet = (type === 'off') ? 0 : clamp(0.2 + (m.drive || 0) * 0.9, 0, 1) * k;
    nodes.exciteDry.gain.value = 1 - wet * 0.45;             // 互补，电平不翻倍
    nodes.exciteWet.gain.value = wet;
    nodes.exciteDrive.gain.value = 2 + (m.drive || 0) * 7;  // 前置增益，小信号也能出谐波
    nodes.air.gain.value = clamp(m.air || 0, 0, 24) * k;
  } catch (e) {}
}
function applyComp() {
  if (!nodes) return;
  var m = state.modules.comp;
  try {
    nodes.comp.threshold.value = clamp(m.th != null ? m.th : -24, -45, 0);
    nodes.comp.knee.value = clamp(m.knee != null ? m.knee : 4, 0, 60);
    nodes.comp.ratio.value = clamp(m.ratio != null ? m.ratio : 4, 1, 20);
    nodes.comp.attack.value = clamp(m.at != null ? m.at : 0.003, 0, 1);
    nodes.comp.release.value = clamp(m.rel != null ? m.rel : 0.18, 0, 1);
    // 压缩前预增益：把信号顶进阈值，压缩才真正发生；补偿只补回一部分，避免抬峰值
    // 阈值拉得越低，自动补回越多音量，用户听到的是「压平」而不是「变小声」
    var auto = clamp((-28 - (m.th != null ? m.th : -24)) * 0.7, 0, 18);
    var mk = clamp((m.makeup || 0) + auto, -24, 24);
    nodes.compPre.gain.value = dbToGain(clamp(mk * 0.6, -16, 16));
    nodes.makeup.gain.value = dbToGain(clamp(mk * 0.4, -10, 10));
    // 限幅兜住压缩后峰值
    nodes.limiter.threshold.value = m.limiter ? clamp(m.ceiling != null ? m.ceiling : -1, -12, 0) : 0;
    nodes.limiter.ratio.value = m.limiter ? 20 : 1;
    nodes.limiter.attack.value = m.limiter ? 0.001 : 0.01;
    nodes.limiter.release.value = m.limiter ? 0.12 : 0.25;
  } catch (e) {}
}
function applyReverb() {
  if (!nodes) return;
  var m = state.modules.reverb;
  try {
    nodes.revSend.gain.value = (m.ir === 'none') ? 0 : clamp(m.wet != null ? m.wet : 0.2, 0, 1.2);
    nodes.predelay.delayTime.value = clamp((m.predelay || 0) / 1000, 0, 0.3);
    // 目标 IR：按「空间+尺寸」缓存，同一个只生成一次
    var targetIR = null;
    if (m.ir === 'custom' && CUSTOM_IR) targetIR = CUSTOM_IR;
    else if (m.ir !== 'none') {
      var sz = Math.round(clamp(m.size || 2, 0.5, 6) * 2) / 2;
      var key = (m.ir || 'room') + ':' + sz;
      if (!irCache[key]) irCache[key] = makeIR(IR_DEFS[m.ir] || IR_DEFS.room, sz);
      targetIR = irCache[key];
    }
    // 换 Convolver buffer 会阻塞主线程几十毫秒，放到稍后执行，点击不卡
    if (targetIR && nodes.conv.buffer !== targetIR) scheduleIR(targetIR);
  } catch (e) {}
}
var _irTimer = null, _pendingIR = null;
function scheduleIR(buf) {
  _pendingIR = buf;
  if (_irTimer) return;
  _irTimer = setTimeout(function () {
    _irTimer = null;
    var b = _pendingIR; _pendingIR = null;
    if (b && nodes && nodes.conv && nodes.conv.buffer !== b) { try { nodes.conv.buffer = b; } catch (e) {} }
  }, 220);
}
function applyStereo() {
  if (!nodes) return;
  var m = state.modules.stereo;
  try {
    var w = clamp(m.width || 0, -1, 1);
    var sideDb = clamp(m.side || 0, -18, 18);
    var sideGain = clamp(dbToGain(sideDb) * (1 + w * 1.8), 0, 8);  // 上限钳位，防过载
    nodes.side.gain.value = sideGain;
    nodes.mid.gain.value = dbToGain(clamp(m.mid || 0, -18, 18));
    nodes.sideHP.frequency.value = (m.sideLowcut && m.sideLowcut > 0) ? clamp(m.sideLowcut, 20, 1000) : 20;
  } catch (e) {}
}
function applyOutput() {
  if (!nodes) return;
  try { nodes.output.gain.value = dbToGain(clamp(state.modules.output.gain || 0, -24, 12)); } catch (e) {}
}
var enabledApplied = null, wiredTo = null;
function applyEnabled() {
  if (!nodes || !claimed) return;
  syncDyn();
  // 关闭时走原音直通，只经过音量与电平表，不进任何音效节点
  var want;
  if (state.enabled) {
    want = nodes.input;
    if (nodes.bypass) { try { nodes.bypass.disconnect(); } catch (e) {} nodes.bypass = null; }
  } else {
    if (!nodes.bypass) {
      nodes.bypass = ctx.createGain(); nodes.bypass.gain.value = 1;
      nodes.bypassVol = ctx.createGain();
      nodes.bypass.connect(nodes.bypassVol);
      nodes.bypassVol.connect(nodes.analyser);
    }
    want = nodes.bypass;
  }
  if (enabledApplied === state.enabled && wiredTo === want) return;
  try {
    srcNode.disconnect();
    srcNode.connect(want);
    enabledApplied = state.enabled;
    wiredTo = want;
    syncVolume();
  } catch (e) {}
  // 周期性核对实际接线，任何路径把 srcNode 断开都能自愈，不必用户重开一次开关
  if (!applyEnabled.guard) applyEnabled.guard = setInterval(function () {
    if (!claimed || !nodes || !srcNode || ctx.state === 'closed') return;
    var want = state.enabled ? nodes.input : nodes.bypass;
    if (wiredTo !== want) { enabledApplied = null; applyEnabled(); }
  }, 1500);
}
function applyAll() {
  applyInput(); applyBass(); applyEQ(); applyKnobs(); applyExcite(); applyComp(); applyReverb(); applyStereo(); applyCrossfeed(); applyOutput();
  applyEnabled(); syncVolume();
  updateUI(); if (typeof syncBands === 'function') syncBands(); if (typeof syncCtrls === 'function') syncCtrls(); ui.eqDirty = true;
}

// 顶部旋钮：低音 = 静态低架 + 动态低架 + 可选谐波；亮度 = 高架 + 中高轮廓
function applyKnobs() {
  if (!state.knobs) state.knobs = { bass: 0, air: 0 };
  if (!nodes || !nodes.knobBass) return;
  var k = clamp(state.intensity, 0, 100) / 100;
  var kn = state.knobs || { bass: 0, air: 0 };
  var bassDb = clamp(kn.bass || 0, 0, 100) / 100 * 15 * k;    // 0..+15dB @88Hz 静态低架
  var airDb = clamp(kn.air || 0, 0, 100) / 100 * 18 * k;     // 0..+18dB @6.5kHz 高架
  var contourDb = clamp(kn.air || 0, 0, 100) / 100 * 8 * k;  // 0..+8dB @2.8kHz 轮廓
  try {
    nodes.knobBass.gain.setTargetAtTime(bassDb, ctx.currentTime, 0.03);
    nodes.knobAir.gain.setTargetAtTime(airDb, ctx.currentTime, 0.03);
    nodes.contour.gain.setTargetAtTime(contourDb, ctx.currentTime, 0.03);
    // 等响补偿：提升多的部分预先让出余量，限幅器不猛压，整体音量不跳
    var trimDb = -(bassDb * 0.22 + airDb * 0.12 + contourDb * 0.08);
    nodes.knobTrim.gain.setTargetAtTime(Math.pow(10, trimDb / 20), ctx.currentTime, 0.03);
  } catch (e) {}
  dynWant = bassDb * 0.8;   // 动态低音最多再补 80% 的静态量
  syncDyn();
  applyDeess();
}

// ---------------- 动态低音 + 齿音保护 ----------------
var dynTimer = null, dynCur = 0, dynWant = 0;
function syncDyn() {
  if (state.enabled && nodes && ctx) {
    if (!dynTimer) dynTimer = setInterval(dynTick, 60);
  } else {
    if (dynTimer) { clearInterval(dynTimer); dynTimer = null; }
    if (nodes && nodes.dynBass && ctx) { try { nodes.dynBass.gain.setTargetAtTime(0, ctx.currentTime, 0.08); } catch (e) {} }
    if (nodes && nodes.deess && ctx) { try { nodes.deess.gain.setTargetAtTime(0, ctx.currentTime, 0.08); } catch (e) {} }
    dynCur = 0;
  }
}
function bandAvgDb(buf, fLow, fHigh, an) {
  try {
    var binHz = ctx.sampleRate / an.fftSize;
    var a = Math.max(1, Math.floor(fLow / binHz)), b = Math.min(buf.length - 1, Math.ceil(fHigh / binHz));
    var s = 0, n = 0;
    for (var i = a; i <= b; i++) { var v = buf[i]; if (isFinite(v)) { s += v; n++; } }
    return n ? s / n : -140;
  } catch (e) { return -140; }
}
function dynTick() {
  if (!nodes || !ctx || !nodes.dynAn) return;
  var db = -140;
  try { nodes.dynAn.getFloatFrequencyData(nodes.dynBuf); db = bandAvgDb(nodes.dynBuf, 40, 160, nodes.dynAn); } catch (e) { return; }
  // 低频弱就多补，低频本身很足时只补 35%，避免糊
  var t = clamp((db + 58) / 38, 0, 1);
  var target = dynWant * (0.35 + 0.65 * (1 - t));
  var coef = target > dynCur ? 0.28 : 0.07;   // attack 约 120ms，release 约 500ms
  dynCur += (target - dynCur) * coef;
  try { nodes.dynBass.gain.setTargetAtTime(dynCur, ctx.currentTime, 0.05); } catch (e) {}
  applyDeess();
  lufsTick();
}
function bandMaxDb(buf, fLow, fHigh, an) {
  try {
    var binHz = ctx.sampleRate / an.fftSize;
    var a = Math.max(1, Math.floor(fLow / binHz)), b = Math.min(buf.length - 1, Math.ceil(fHigh / binHz));
    var peak = -140;
    for (var i = a; i <= b; i++) { var v = buf[i]; if (isFinite(v) && v > peak) peak = v; }
    return peak;
  } catch (e) { return -140; }
}
function applyDeess() {
  if (!nodes || !nodes.deess) return;
  if (!dynTimer) { try { nodes.deess.gain.setTargetAtTime(0, ctx.currentTime, 0.05); } catch (e) {} return; }
  var db = -140;
  try { nodes.deessAn.getFloatFrequencyData(nodes.deessBuf); db = bandMaxDb(nodes.deessBuf, 5000, 9000, nodes.deessAn); } catch (e) {}
  // 齿音是尖峰，看峰值。超过 -42dB 开始压，最多 -3.5dB
  var over = clamp((db + 42) / 20, 0, 1);
  try { nodes.deess.gain.setTargetAtTime(-6 * over, ctx.currentTime, 0.06); } catch (e) {}
}

function applyCrossfeed() {
  if (!nodes || !nodes.xfGl) return;
  var m = state.modules.crossfeed || { on: false, preset: 'mid', level: 0.35 };
  var pres = { low: { fc: 360, feed: 0.6 }, mid: { fc: 500, feed: 0.7 }, high: { fc: 700, feed: 0.8 } }[m.preset] || { fc: 500, feed: 0.7 };
  var lv = clamp(m.level == null ? 0.35 : m.level, 0, 1.2);
  try {
    nodes.xfLPl.frequency.setTargetAtTime(pres.fc, ctx.currentTime, 0.04);
    nodes.xfLPr.frequency.setTargetAtTime(pres.fc, ctx.currentTime, 0.04);
    nodes.xfGl.gain.setTargetAtTime(m.on ? pres.feed * lv : 0, ctx.currentTime, 0.04);
    nodes.xfGr.gain.setTargetAtTime(m.on ? pres.feed * lv : 0, ctx.currentTime, 0.04);
    var dry = m.on ? (1 - 0.22 * lv) : 1;
    nodes.xfDryL.gain.setTargetAtTime(dry, ctx.currentTime, 0.04);
    nodes.xfDryR.gain.setTargetAtTime(dry, ctx.currentTime, 0.04);
  } catch (e) {}
}

// ---------------- 预设应用 ----------------
function applyPreset(id) {
  var p = findPreset(id);
  state.preset = p.id;
  var base = defaultState();
  if (p.modules) {
    for (var mk in p.modules) if (p.modules.hasOwnProperty(mk) && base.modules[mk]) {
      var ov = p.modules[mk], dst = base.modules[mk];
      for (var j in ov) if (ov.hasOwnProperty(j)) dst[j] = deepClone(ov[j]);
    }
  }
  if (!Array.isArray(base.modules.eq.bands) || base.modules.eq.bands.length !== 10) base.modules.eq = { bands: defaultBands() };
  // 预设总带自己的旋钮值；没写就归零，不继承上一个预设的旋钮
  var pk = p.knobs || (p.modules && p.modules.knobs) || { bass: 0, air: 0 };
  state.knobs = {
    bass: clamp(+(pk.bass || 0), 0, 100),
    air: clamp(+(pk.air || 0), 0, 100)
  };
  base.knobs = state.knobs;
  base.intensity = state.intensity; base.open = state.open; base.tab = state.tab; base.enabled = state.enabled;
  state.modules = base.modules;
  state.smart = false; state.ab = null;
  saveStateNow(); applyAll(); syncUI();
  toast('已切换：' + p.name);
}

// ---------------- 接管 audio ----------------
function resume() { if (ctx && ctx.state !== 'running') { try { ctx.resume().catch(function () {}); } catch (e) {} } }
function onPlay() { claimedPlayed = true; resume(); if (state.smart) startSmart(); }
// 冷启动时 AudioContext 常在用户手势前创建而被浏览器挂起；任何点击/按键都顺手恢复一次
document.addEventListener('pointerdown', resume, true);
document.addEventListener('keydown', resume, true);
document.addEventListener('visibilitychange', function () { if (!document.hidden) resume(); });
setInterval(function () { if (ctx && ctx.state !== 'running') resume(); }, 1500);
function claim(el) {
  if (claimed === el) return;
  // 主世界可能先接管过这个 audio，不能重复 createMediaElementSource（会静音/抛 InvalidStateError）
  if (window.__ss_claimed && window.__ss_claimed !== el) {
    try { window.__ss_claimed.dispatchEvent(new Event('ss-reclaim')); } catch (e) {}
  }
  if (claimed) { try { if (srcNode) srcNode.disconnect(); } catch (e) {} }
  claimed = el; window.__ss_el = el; window.__ss_claimed = el; diag.how = 'ctor';
  try { ctx = new (window.AudioContext || window.webkitAudioContext)(); }
  catch (e) { diag.err = 'AudioContext: ' + e.message; return; }
  try { ctx.onstatechange = function () { updateDiag(); }; } catch (e) {}
  buildChain();
  try { srcNode = ctx.createMediaElementSource(el); srcNode.connect(nodes.input); diag.src = 'ok'; }
  catch (e) { diag.src = 'fail'; diag.err = 'capture: ' + e.message; return; }
  hookProp(el, 'volume', function () { syncVolume(); });
  hookProp(el, 'muted', function () { syncVolume(); });
  installSetSinkHook(el);
  el.addEventListener('play', onPlay, true);
  resume(); setTimeout(resume, 300); setTimeout(resume, 1000);
  // 保留用户上次的总开关选择；首次默认开。不强制打开，否则关了重启又自己开
  if (typeof state.enabled !== 'boolean') state.enabled = true;
  enabledApplied = null; wiredTo = null;   // 让 applyEnabled 按当前状态接线
  applyAll();
  // 音频元素可能还没设置 src，此时又一次 claim 会复用同一个 AudioContext 和链
  el.addEventListener('loadstart', function () {
    if (claimed !== el) return;
    resume();
    enabledApplied = null; wiredTo = null;
    applyEnabled(); syncVolume();
  }, true);
}
function installSetSinkHook(el) {
  var orig = el.setSinkId;
  if (typeof orig !== 'function') return;
  el.setSinkId = function () { var r = orig.apply(this, arguments); if (ctx && typeof ctx.setSinkId === 'function') { try { ctx.setSinkId(arguments[0]); } catch (e) {} } return r; };
}
function maybeClaim(el) { if (!claimed && el.preload !== 'metadata') claim(el); }
var origPlay = HTMLMediaElement.prototype.play;
HTMLMediaElement.prototype.play = function () {
  if (this.tagName === 'AUDIO' && this.crossOrigin === 'anonymous' && this !== claimed && !claimedPlayed) claim(this);
  return origPlay.apply(this, arguments);
};
(function hookAudioCtor() {
  var OrigAudio = window.Audio;
  if (typeof OrigAudio !== 'function') return;
  window.Audio = function Audio() {
    var el = new OrigAudio();
    try {
      hookProp(el, 'crossOrigin', function (v) { if (v === 'anonymous') maybeClaim(el); });
      hookProp(el, 'preload', function (v) {
        if (v === 'metadata' && claimed === el) {
          // 宿主偶尔会先建一个 preload=metadata 的探测 audio；它若已开始播放就不能丢
          if (el.paused && !el.src) {
            try { if (srcNode) srcNode.disconnect(); } catch (e) {}
            claimed = null; srcNode = null; claimedPlayed = false; enabledApplied = null; wiredTo = null;
            diag.src = 'skip:probe'; diag.chain = '-';
          } else {
            el.preload = 'auto';
          }
        }
      });
    } catch (e) {}
    return el;
  };
  window.Audio.prototype = OrigAudio.prototype;
  try { Object.setPrototypeOf(window.Audio, OrigAudio); } catch (e) {}
})();
