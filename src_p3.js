
// ---------------- 模块应用 ----------------
var kwMs = 0, autoDb = 0, lastLufsT = 0;
function applyInput() {
  if (!nodes) return;
  var m = state.modules.input;
  var g = clamp(m.gain || 0, -24, 24);
  // 关闭自动响度时清掉旧补偿，避免下次一开就带着上一次的增益跳变
  if (!m.autoLoud) { autoDb = 0; kwMs = 0; }
  var extra = m.autoLoud ? clamp(autoDb, -12, 12) : 0;
  rampP(nodes.input.gain, dbToGain(g + extra), 0.05);
  if (nodes._f) nodes._f.autoLoud = !!m.autoLoud;
  // 自动响度/动态低音都靠定时分析驱动，这里按需启停；关闭后整条 K 加权支路直接断开
  if (typeof syncDyn === 'function') syncDyn();
  rewireChain();
}
function lufsTick() {
  if (!nodes || !nodes.kwAn) return;
  if (!state.modules.input.autoLoud) { autoDb = 0; kwMs = 0; return; }
  // 动态低音与自动响度共用 60ms 节拍时，响度每 110ms 采一次就够，减少一半分析器读取
  var nowL = performance.now();
  if (lastLufsT && nowL - lastLufsT < 105) return;
  lastLufsT = nowL;
  var b = nodes.kwBuf;
  try { nodes.kwAn.getFloatTimeDomainData(b); } catch (e) { return; }
  var s = 0;
  for (var i = 0; i < b.length; i++) s += b[i] * b[i];
  var msNow = s / b.length;
  kwMs = kwMs > 0 ? kwMs * 0.90 + msNow * 0.10 : msNow;
  if (!(kwMs > 1e-9)) return;
  var lufs = -0.691 + 10 * Math.log10(kwMs);
  // 减掉已应用的补偿，得到补偿前的节目响度，否则会形成闭环只补偿一半
  var raw = lufs - autoDb;
  var want = clamp(-14 - raw, -12, 12);
  // 死区 0.25dB 内不动，避免持续微抖；每 tick 最多走 0.35dB，既快又不抽气
  var diff = want - autoDb;
  if (Math.abs(diff) > 0.25) autoDb += clamp(diff * 0.22, -0.35, 0.35);
  rampP(nodes.input.gain, dbToGain(clamp((state.modules.input.gain || 0) + autoDb, -30, 24)), 0.25);
}
function currentLufs() {
  if (!(kwMs > 1e-9)) return null;
  return +(-0.691 + 10 * Math.log10(kwMs)).toFixed(1);
}
function applyBass() {
  if (!nodes) return;
  var m = state.modules.bass, amt = clamp(m.amount || 0, 0, 1);
  try {
    rampP(nodes.bassLP.frequency, clamp(m.freq || 90, 40, 160), 0.05);
    rampP(nodes.bassBP.frequency, clamp((m.freq || 90) * 1.7, 90, 400), 0.05);
    rampP(nodes.bassDrive.gain, 1.2 + amt * 2.2, 0.05);
    if (nodes.bassWS.__amt !== amt) { nodes.bassWS.curve = harmCurve(amt); nodes.bassWS.__amt = amt; }
    // 谐波最多混入 30%，量小才不脏
    var out = m.on ? amt * 0.3 : 0;
    rampP(nodes.bassGain.gain, out, 0.05);
    if (nodes._f) nodes._f.bass = !!m.on && out > 0.0005;
    rewireChain();
  } catch (e) {}
}
function applyEQ() {
  if (!nodes) return;
  if (!state.modules.eq || !Array.isArray(state.modules.eq.bands)) state.modules.eq = { bands: defaultBands() };
  var bands = state.modules.eq.bands, k = clamp(state.intensity, 0, 100) / 100, active = false;
  for (var i = 0; i < nodes.eq.length && i < bands.length; i++) {
    var b = bands[i], f = nodes.eq[i];
    try {
      // 旁路一律变平直 peaking 增益 0，低通/高通旁路后也真正直通
      var byp = !!b.bypass;
      var type = byp ? 'peaking' : (b.type || 'peaking');
      var gainDb = byp ? 0 : (b.gain || 0) * k;
      if (f.type !== type) f.type = type;
      setP(f.frequency, clamp(b.freq || EQ_FREQS[i], 20, 20000));
      setP(f.Q, clamp(b.q || 1, 0.1, 10));
      setP(f.gain, gainDb);
      if (!byp && (type === 'lowpass' || type === 'highpass' || Math.abs(gainDb) > 0.005)) active = true;
    } catch (e) {}
  }
  if (nodes._f) nodes._f.eq = active;
  rewireChain();
  // 任何 EQ 改动都标记曲线重绘并持久化，由渲染循环合并到下一帧
  ui.eqDirty = true;
  if (typeof kickLoop === 'function') kickLoop();
  saveState();
}
var lastCurveKey = '';
// 激励/饱和：驱动 0–0.3、空气感 0–7.2，wet 上限 0.3（原版上限的 30%）。
// 低音量下也能听出厚度，但不会一开就糊、刺、破。
function applyExcite() {
  if (!nodes) return;
  var m = state.modules.excite, k = clamp(state.intensity, 0, 100) / 100;
  var type = m.type || 'off';
  try {
    var drive = clamp(m.drive || 0, 0, EXCITE_DRIVE_MAX);
    var wet = (type === 'off') ? 0 : clamp(0.02 + drive * 0.9, 0, EXCITE_WET_MAX) * k;
    // 关闭时不再生成查表曲线，也不重复写常量参数
    if (wet > 0.0001) {
      var ck = type + ':' + drive.toFixed(2);
      if (ck !== lastCurveKey) { nodes.exciteWS.curve = makeCurve(type, drive); lastCurveKey = ck; }
    }
    setP(nodes.exciteDry.gain, 1 - wet * 0.55);              // 干湿互补，电平不翻倍
    setP(nodes.exciteWet.gain, wet);
    setP(nodes.exciteDrive.gain, 1.15 + drive * (EXCITE_DRIVE_GAIN_MAX - 1.15));  // 0.3 驱动对应 2.25 倍前置增益，足够出谐波
    if (nodes.exciteHP) setP(nodes.exciteHP.frequency, type === 'tape' ? 180 : 130);
    if (nodes.exciteTone) setP(nodes.exciteTone.frequency, type === 'tube' ? 6000 : (type === 'tape' ? 5200 : 7500));
    var airGain = clamp(m.air || 0, 0, EXCITE_AIR_MAX) * k;
    setP(nodes.air.gain, airGain);
    if (nodes._f) {
      nodes._f.excite = type !== 'off' && wet > 0.0001;
      nodes._f.air = Math.abs(airGain) > 0.005;
    }
    rewireChain();
  } catch (e) {}
}
function applyComp() {
  if (!nodes) return;
  var m = state.modules.comp;
  try {
    var th = clamp(m.th != null ? m.th : -24, -45, 0);
    var ratio = clamp(m.ratio != null ? m.ratio : 4, 1, 20);
    setP(nodes.comp.threshold, th);
    setP(nodes.comp.knee, clamp(m.knee != null ? m.knee : 4, 0, 60));
    setP(nodes.comp.ratio, ratio);
    setP(nodes.comp.attack, clamp(m.at != null ? m.at : 0.003, 0, 1));
    setP(nodes.comp.release, clamp(m.rel != null ? m.rel : 0.18, 0, 1));
    // 压缩前预增益：把信号顶进阈值，压缩才真正发生；补偿只补回一部分，避免抬峰值
    // 阈值拉得越低，自动补回越多音量，用户听到的是「压平」而不是「变小声」
    var auto = clamp((-28 - (m.th != null ? m.th : -24)) * 0.15, 0, 4);
    var mk = clamp((m.makeup || 0) + auto, -24, 24);
    setP(nodes.compPre.gain, dbToGain(clamp(mk * 0.6, -16, 16)));
    setP(nodes.makeup.gain, dbToGain(clamp(mk * 0.4, -10, 10)));
    // 限幅兜住压缩后峰值
    var lim = !!m.limiter;
    setP(nodes.limiter.threshold, lim ? clamp(m.ceiling != null ? m.ceiling : -1, -12, 0) : 0);
    setP(nodes.limiter.ratio, lim ? 20 : 1);
    setP(nodes.limiter.attack, lim ? 0.001 : 0.01);
    setP(nodes.limiter.release, lim ? 0.12 : 0.25);
    // Chromium 的 DynamicsCompressor 自带 makeup = -th*(1-1/ratio) dB 的内部增益，
    // 这里反向抵消，只保留用户自己设的补偿，预设才不会被悄悄抬响十几 dB。
    var hiddenDb = ratio > 1 ? (-th * (1 - 1 / ratio)) : 0;
    rampP(nodes.compTrim.gain, dbToGain(-clamp(hiddenDb, 0, 24)), 0.03);
    if (nodes.limiterTrim) {
      var limHidden = lim ? (-nodes.limiter.threshold.value * (1 - 1 / 20)) : 0;
      rampP(nodes.limiterTrim.gain, dbToGain(-clamp(limHidden, 0, 24)), 0.03);
    }
    if (nodes._f) {
      nodes._f.comp = ratio > 1.0001;
      nodes._f.limiter = lim;
    }
    rewireChain();
  } catch (e) {}
}
function applyReverb() {
  if (!nodes) return;
  var m = state.modules.reverb;
  try {
    // 每个空间给一点基础湿度偏置（教堂/音乐厅更湿，房间/舞台更干），
    // 用户滑到 0 仍然全干，不会抢走手动控制。
    var def = IR_DEFS[m.ir] || IR_DEFS.room;
    var bias = (m.ir === 'church') ? 0.10 : (m.ir === 'hall') ? 0.06 : (m.ir === 'plate') ? 0.04 : 0;
    var wet0 = (m.wet != null ? m.wet : 0.2);
    var wetSend = wet0 > 0 ? clamp(wet0 + bias, 0, 1.2) : 0;   // 滑到 0 就是全干，不再被偏置偷偷加湿
    var valid = m.ir === 'custom' ? !!CUSTOM_IR : m.ir !== 'none';
    var active = !!(valid && wetSend > 0);
    setP(nodes.revSend.gain, active ? wetSend : 0);
    setP(nodes.predelay.delayTime, clamp((m.predelay || 0) / 1000, 0, 0.3));
    if (active) {
      // 目标 IR：按「空间+尺寸」缓存，同一个只生成一次；全干时一个卷积核都不生成
      var targetIR = null;
      if (m.ir === 'custom' && CUSTOM_IR) targetIR = CUSTOM_IR;
      else {
        var sz = Math.round(clamp(m.size || 2, 0.5, 6) * 2) / 2;
        var key = (m.ir || 'room') + ':' + sz;
        if (!irCache[key]) irCache[key] = makeIR(IR_DEFS[m.ir] || IR_DEFS.room, sz);
        targetIR = irCache[key];
      }
      // 换 Convolver buffer 会阻塞主线程几十毫秒，放到稍后执行，点击不卡
      if (targetIR && nodes.conv.buffer !== targetIR) scheduleIR(targetIR);
    }
    if (nodes._f) nodes._f.reverb = active;
    rewireChain();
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
    var midDb = clamp(m.mid || 0, -18, 18);
    var sideGain = clamp(dbToGain(sideDb) * (1 + w * 1.8), 0, 8);  // 上限钳位，防过载
    setP(nodes.side.gain, sideGain);
    setP(nodes.mid.gain, dbToGain(midDb));
    var lowcut = (m.sideLowcut && m.sideLowcut > 0) ? clamp(m.sideLowcut, 20, 1000) : 20;
    setP(nodes.sideHP.frequency, lowcut);
    if (nodes._f) nodes._f.ms = Math.abs(w) > 0.001 || Math.abs(midDb) > 0.01 || Math.abs(sideDb) > 0.01 || (m.sideLowcut || 0) > 0;
    rewireChain();
  } catch (e) {}
}
function applyOutput() {
  if (!nodes) return;
  try { setP(nodes.output.gain, dbToGain(clamp(state.modules.output.gain || 0, -24, 12))); } catch (e) {}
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
  if (enabledApplied === state.enabled && wiredTo === want) { if (nodes._f) nodes._f.enabled = !!state.enabled; rewireChain(); return; }
  try {
    srcNode.disconnect();
    srcNode.connect(want);
    enabledApplied = state.enabled;
    wiredTo = want;
    syncVolume();
  } catch (e) {}
  // 开关决定整条音效链末端是否挂到分析器，关闭时该链不再被时钟拉动
  rewireChain();
  // 周期性核对实际接线，任何路径把 srcNode 断开都能自愈，不必用户重开一次开关
  if (!applyEnabled.guard) applyEnabled.guard = setInterval(function () {
    if (!claimed || !nodes || !srcNode || ctx.state === 'closed') return;
    var want = state.enabled ? nodes.input : nodes.bypass;
    if (wiredTo !== want) { enabledApplied = null; applyEnabled(); }
  }, 2500);
}
function applyAll() {
  // 切预设/导入/对照时十个模块一起改，先暂缓重连，全部算完只重组一次音频图
  _rewireDefer++;
  try {
    applyInput(); applyBass(); applyEQ(); applyKnobs(); applyExcite(); applyComp(); applyReverb(); applyStereo(); applyCrossfeed(); applyOutput();
    applyEnabled(); syncVolume();
  } finally { _rewireDefer--; rewireChain(); }
  if (typeof syncBands === 'function') syncBands();
  updateUI();
  ui.eqDirty = true;
  if (typeof kickLoop === 'function') kickLoop();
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
    rampP(nodes.knobBass.gain, bassDb, 0.03);
    rampP(nodes.knobAir.gain, airDb, 0.03);
    rampP(nodes.contour.gain, contourDb, 0.03);
    // 等响补偿：提升多的部分预先让出余量，限幅器不猛压，整体音量不跳
    var trimDb = -(bassDb * 0.22 + airDb * 0.12 + contourDb * 0.08);
    rampP(nodes.knobTrim.gain, Math.pow(10, trimDb / 20), 0.03);
    if (nodes._f) nodes._f.tone = Math.abs(bassDb) > 0.01 || Math.abs(airDb) > 0.01 || Math.abs(contourDb) > 0.01;
  } catch (e) {}
  dynWant = bassDb * 0.8;   // 动态低音最多再补 80% 的静态量
  syncDyn();
  rewireChain();
}

// ---------------- 动态低音 + 齿音保护 ----------------
var dynTimer = null, dynCur = 0, dynWant = 0, dynCalm = 0, dynLastT = 0;
function syncDyn() {
  var en = !!(state.enabled && nodes && ctx);
  var needDyn = en && dynWant > 0.05;
  var needLoud = en && !!state.modules.input.autoLoud;
  if (nodes && nodes._f) { nodes._f.dyn = needDyn; nodes._f.autoLoud = needLoud; }
  if (needDyn) {
    if (!dynTimer || syncDyn._mode !== 60) {
      if (dynTimer) clearInterval(dynTimer);
      dynTimer = setInterval(dynTick, 60); syncDyn._mode = 60;
    }
  } else {
    // 动态低音/齿音停用时把这两个滤波器增益真正归零，不能只停定时器把旧值留在链里
    if (nodes && nodes.dynBass && ctx) rampP(nodes.dynBass.gain, 0, 0.08);
    if (nodes && nodes.deess && ctx) rampP(nodes.deess.gain, 0, 0.08);
    dynCur = 0; dynCalm = 0;
    if (needLoud) {
      if (!dynTimer || syncDyn._mode !== 120) {
        if (dynTimer) clearInterval(dynTimer);
        dynTimer = setInterval(lufsTick, 120); syncDyn._mode = 120;
      }
    } else if (dynTimer) { clearInterval(dynTimer); dynTimer = null; syncDyn._mode = 0; }
  }
  if (typeof rewireChain === 'function') rewireChain();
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
  if (!nodes._f || !nodes._f.dyn) return;
  // 平静时降频：动态低音与齿音都稳定后每 3 个 tick 才采样一次，节省分析器调用
  if (dynCalm > 6 && (dynTick.n = (dynTick.n || 0) + 1) % 3 !== 0) { lufsTick(); return; }
  var db = -140;
  try { nodes.dynAn.getFloatFrequencyData(nodes.dynBuf); db = bandAvgDb(nodes.dynBuf, 40, 160, nodes.dynAn); } catch (e) { return; }
  // 低频弱就多补，低频本身很足时只补 35%，避免糊
  var t = clamp((db + 58) / 38, 0, 1);
  var target = dynWant * (0.35 + 0.65 * (1 - t));
  var coef = target > dynCur ? 0.28 : 0.07;   // attack 约 120ms，release 约 500ms
  var before = dynCur;
  dynCur += (target - dynCur) * coef;
  if (Math.abs(dynCur - before) < 0.02 && Math.abs(target - dynCur) < 0.05) dynCalm++; else dynCalm = 0;
  rampP(nodes.dynBass.gain, dynCur, 0.05);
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
  if (!dynTimer || !nodes._f || !nodes._f.dyn) { rampP(nodes.deess.gain, 0, 0.05); return; }
  var db = -140;
  try { nodes.deessAn.getFloatFrequencyData(nodes.deessBuf); db = bandMaxDb(nodes.deessBuf, 5000, 9000, nodes.deessAn); } catch (e) {}
  // 齿音是尖峰，看峰值。超过 -42dB 开始压，最多 -3.5dB
  var over = clamp((db + 42) / 20, 0, 1);
  rampP(nodes.deess.gain, -6 * over, 0.06);
}

function applyCrossfeed() {
  if (!nodes || !nodes.xfGl) return;
  var m = state.modules.crossfeed || { on: false, preset: 'mid', level: 0.35 };
  var pres = { low: { fc: 360, feed: 0.6 }, mid: { fc: 500, feed: 0.7 }, high: { fc: 700, feed: 0.8 } }[m.preset] || { fc: 500, feed: 0.7 };
  var lv = clamp(m.level == null ? 0.35 : m.level, 0, 1.2);
  try {
    rampP(nodes.xfLPl.frequency, pres.fc, 0.04);
    rampP(nodes.xfLPr.frequency, pres.fc, 0.04);
    rampP(nodes.xfGl.gain, m.on ? pres.feed * lv : 0, 0.04);
    rampP(nodes.xfGr.gain, m.on ? pres.feed * lv : 0, 0.04);
    var dry = m.on ? (1 - 0.22 * lv) : 1;
    rampP(nodes.xfDryL.gain, dry, 0.04);
    rampP(nodes.xfDryR.gain, dry, 0.04);
    if (nodes._f) nodes._f.cf = !!m.on && lv > 0.001;
    rewireChain();
  } catch (e) {}
}

// ---------------- 预设应用 ----------------
function applyPreset(id) {
  var p = findPreset(id);
  state.preset = p.id;
  var base = defaultState();
  // 预设从「关闭(原音)」的中性参数起步，而不是从带压缩和 30% 混响的默认值起步。
  // 否则没写混响/压缩的预设会偷偷带上房间混响和自动补偿，音量比原音高出一大截。
  var offPreset = findPreset('off');
  if (offPreset && offPreset.modules) {
    for (var ok in offPreset.modules) if (offPreset.modules.hasOwnProperty(ok) && base.modules[ok]) {
      var od = offPreset.modules[ok];
      for (var oj in od) if (od.hasOwnProperty(oj)) base.modules[ok][oj] = deepClone(od[oj]);
    }
  }
  if (p.modules) {
    for (var mk in p.modules) if (p.modules.hasOwnProperty(mk) && base.modules[mk]) {
      var ov = p.modules[mk], dst = base.modules[mk];
      for (var j in ov) if (ov.hasOwnProperty(j)) dst[j] = deepClone(ov[j]);
    }
  }
  if (!Array.isArray(base.modules.eq.bands) || base.modules.eq.bands.length !== 10) base.modules.eq = { bands: defaultBands() };
  // 预设里的激励数值直接夹到新上限：drive ≤ 0.3，air ≤ 7.2（原版上限的 30%）
  if (base.modules.excite) {
    base.modules.excite.drive = clamp(base.modules.excite.drive || 0, 0, EXCITE_DRIVE_MAX);
    base.modules.excite.air = clamp(base.modules.excite.air || 0, 0, EXCITE_AIR_MAX);
  }
  // 预设总带自己的旋钮值；没写就归零，不继承上一个预设的旋钮
  var pk = p.knobs || (p.modules && p.modules.knobs) || { bass: 0, air: 0 };
  state.knobs = {
    bass: clamp(+(pk.bass || 0), 0, 100),
    air: clamp(+(pk.air || 0), 0, 100)
  };
  base.knobs = state.knobs;
  base.intensity = state.intensity; base.open = state.open; base.tab = state.tab; base.enabled = state.enabled;
  // 切预设时停止还在跑的智能分析，否则 3 秒后它会把刚选的预设覆盖掉
  if (typeof cancelSmart === 'function') cancelSmart();
  state.modules = base.modules;
  state.smart = false; state.ab = null;
  state.modules.input.autoGainDb = 0;
  autoDb = 0; kwMs = 0;
  sanitizeState();
  saveStateNow(); applyAll();
  toast('已切换：' + p.name);
}

// ---------------- 接管 audio ----------------
function resume() { if (ctx && ctx.state !== 'running') { try { ctx.resume().catch(function () {}); } catch (e) {} } }
function onPlay() { claimedPlayed = true; resume(); if (typeof kickLoop === 'function' && state.open) kickLoop(); if (state.smart && claimed && (claimed.currentSrc || '') !== lastSmartSrc) startSmart(); }
// 冷启动时 AudioContext 常在用户手势前创建而被浏览器挂起；任何点击/按键都顺手恢复一次
document.addEventListener('pointerdown', resume, true);
document.addEventListener('keydown', resume, true);
document.addEventListener('visibilitychange', function () { if (!document.hidden) resume(); });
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
  try { ctx.onstatechange = function () { updateDiag(); if (state.open && ctx.state === 'running' && typeof kickLoop === 'function') kickLoop(); }; } catch (e) {}
  buildChain();
  try { srcNode = ctx.createMediaElementSource(el); srcNode.connect(nodes.input); diag.src = 'ok'; }
  catch (e) { diag.src = 'fail'; diag.err = 'capture: ' + e.message; return; }
  hookProp(el, 'volume', function () { syncVolume(); });
  hookProp(el, 'muted', function () { syncVolume(); });
  installSetSinkHook(el);
  el.addEventListener('play', onPlay, true);
  el.addEventListener('playing', function () { if (state.open && typeof kickLoop === 'function') kickLoop(); }, true);
  el.addEventListener('seeked', function () { if (state.open && typeof kickLoop === 'function') kickLoop(); }, true);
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
