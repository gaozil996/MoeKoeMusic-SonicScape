
// ---------------- 反馈：toast ----------------
function toast(msg, kind) {
  var t = document.getElementById('ss-toast');
  if (!t) { t = document.createElement('div'); t.id = 'ss-toast'; t.className = 'ss-toast'; document.body.appendChild(t); }
  if (t.textContent !== msg) t.textContent = msg;
  // 先摘掉 ss-show 强制重排再戴回去，连续弹同一句时入场动画和底部计时线也能重新播
  t.className = 'ss-toast';
  void t.offsetWidth;
  t.className = 'ss-toast ss-show' + (kind ? ' ss-' + kind : '');
  if (toast._t) clearTimeout(toast._t);
  toast._t = setTimeout(function () { t.className = 'ss-toast'; }, 1500);
}

// ---------------- 实时分析 ----------------
function readSpectrum() {
  if (!nodes) return null;
  try { nodes.analyser.getFloatFrequencyData(freqBuf); } catch (e) { return null; }
  return freqBuf;
}
function bandDb(spec, lo, hi) {
  if (!spec) return -90;
  var sr = ctx.sampleRate, n = spec.length;
  var a = Math.max(0, Math.floor(lo / (sr / 2) * n)), b = Math.min(n - 1, Math.ceil(hi / (sr / 2) * n));
  var s = 0, c = 0;
  for (var i = a; i <= b; i++) if (spec[i] > -120) { s += Math.pow(10, spec[i] / 10); c++; }
  return c ? 10 * Math.log10(s / c + 1e-12) : -90;
}
var meterPeakPct = 0;
function paintMeter(mp, dt) {
  var bar = ui.meterBar;
  if (!bar) return;
  // 只动合成器友好的 scaleX，不写 width，不再触发整条顶栏重排与重绘；平滑在 JS 里算，不用 CSS 过渡
  var shown = bar._w || 0;
  var diff = mp - shown;
  shown = Math.abs(diff) < 0.08 ? mp : shown + diff * 0.36;
  if (bar._w !== shown) { bar._w = shown; bar.style.transform = 'scaleX(' + (shown / 100).toFixed(3) + ')'; }
  // 峰值保持线：跟着最高点走，停住一小会儿再回落，同样只动 transform
  var pk = meterPeakPct;
  if (mp >= pk) pk = mp;
  else pk = Math.max(mp, pk - (dt || 50) * 0.045);
  meterPeakPct = pk;
  if (ui.meterPeak) {
    var t = Math.round((pk - 100) * 10) / 10;
    if (ui.meterPeak._t !== t) {
      ui.meterPeak._t = t;
      ui.meterPeak.style.transform = 'translateX(' + t + '%)';
      var on = pk > 0.6;
      if (ui.meterPeak._on !== on) { ui.meterPeak._on = on; ui.meterPeak.classList.toggle('ss-on', on); }
    }
  }
}
function sampleLevels(dt) {
  if (nodes && nodes.analyser) {
    try {
      nodes.analyser.getFloatTimeDomainData(rmsBuf);
      var s = 0, p = 0, b = rmsBuf, len = b.length;
      for (var i = 0; i < len; i++) { var v = b[i]; s += v * v; var av = v < 0 ? -v : v; if (av > p) p = av; }
      rms = Math.sqrt(s / len); peak = p;
    } catch (e) { rms = 0; peak = 0; }
  }
  // 只在面板打开且渲染循环运行时更新表头电平；不再挂 200ms 全局定时器空转
  if (state.open && ui.meterBar) paintMeter(meterPct(rms), dt || 20);
}
function dbVal() { return rms > 0 ? (20 * Math.log10(rms + 1e-9)).toFixed(1) : '-∞'; }
function meterPct(v) { var d = v > 1e-5 ? 20 * Math.log10(v) : -100; return Math.round(clamp((d + 60) / 48 * 100, 0, 100)); }

// ---------------- 智能引擎 ----------------
// 智能调音：分三段看音乐，而不是只算一次平均值。
// 1) 频谱倾斜：低频/中频/高频/人声相对能量，决定 EQ 与旋钮；
// 2) 动态：峰值与 RMS 之比（峰均比）决定压缩阈值与比率，瞬态越多压得越轻；
// 3) 节拍与噪声底：低频能量的起伏和噪声底决定动态低音与噪声门判断。
// 分析窗口 3 秒、每 120ms 一帧（25 帧），完成后自动停表；智能开着时每 45 秒低频复检一次。
var SMART_FRAMES = 25, SMART_REFRESH_MS = 45000;
var lastSmartSrc = '';
function cancelSmart() {
  if (smartTimer) { clearInterval(smartTimer); smartTimer = null; }
  if (finishSmart._re) { clearTimeout(finishSmart._re); finishSmart._re = null; }
  smartAccum = null; smartFrames = 0;
  if (ui.panel) { var sb1 = ui.panel.querySelector('.ss-smart'); if (sb1) sb1.classList.remove('ss-busy'); }
}
function startSmart() {
  smartAccum = { low: 0, mid: 0, high: 0, vocal: 0, sub: 0, pres: 0, crest: 0, noise: 1, lowVar: 0, n: 0, loud: 0, peaks: [], prevLow: 0, lowDiff: 0, beats: 0 };
  smartFrames = 0;
  // 智能分析中按钮外圈转细进度环
  if (ui.panel) { var sb0 = ui.panel.querySelector('.ss-smart'); if (sb0) sb0.classList.add('ss-busy'); }
  lastSmartSrc = claimed ? (claimed.currentSrc || '') : '';
  if (smartTimer) clearInterval(smartTimer);
  smartTimer = setInterval(function () {
    var spec = readSpectrum();
    if (!spec) return;
    var lo = bandDb(spec, 30, 160), sub = bandDb(spec, 25, 80), mid = bandDb(spec, 300, 2000), hi = bandDb(spec, 6000, 16000), voc = bandDb(spec, 800, 3500);
    var p = Math.pow(10, lo / 20);
    smartAccum.low += p; smartAccum.sub += Math.pow(10, sub / 20);
    smartAccum.mid += Math.pow(10, mid / 20);
    smartAccum.high += Math.pow(10, hi / 20); smartAccum.vocal += Math.pow(10, voc / 20);
    smartAccum.loud += rms; smartAccum.pres += peak;
    smartAccum.peaks.push(peak);
    smartAccum.crest += (peak > 1e-6 && rms > 1e-6) ? 20 * Math.log10(peak / rms) : 12;
    smartAccum.noise = Math.min(smartAccum.noise, Math.max(0.00002, rms));
    // 低频能量的短时变化：大起大落说明有鼓/节拍，决定动态低音是否要保守
    var d = p - (smartAccum.prevLow || p); smartAccum.lowVar += Math.abs(d); smartAccum.prevLow = p;
    if (d > 0.08 && smartAccum.lowDiff < 0.3) { smartAccum.lowDiff = 0.3; smartAccum.beats++; } else if (smartAccum.lowDiff > 0) smartAccum.lowDiff -= 0.02;
    smartAccum.n++; smartFrames++;
    if (smartFrames >= SMART_FRAMES) finishSmart();
  }, 120);
}
function finishSmart() {
  if (smartTimer) { clearInterval(smartTimer); smartTimer = null; }
  if (ui.panel) { var sb2 = ui.panel.querySelector('.ss-smart'); if (sb2) sb2.classList.remove('ss-busy'); }
  if (!smartAccum) return;
  var a = smartAccum, n = Math.max(1, a.n);
  pushUndo();   // 智能调音可以撤销回调之前的状态
  function lin(v) { return 20 * Math.log10(v / n + 1e-9); }
  var L = lin(a.low), S = lin(a.sub), M = lin(a.mid), H = lin(a.high), V = lin(a.vocal), overall = (L + M + H) / 3;
  var bL = clamp((L - overall) / 12, -1, 1), bH = clamp((H - overall) / 12, -1, 1), bV = clamp((V - M) / 10, -1, 1);
  var crest = clamp(a.crest / n, 3, 24);          // 峰均比，越大说明瞬态越强
  var loud = a.loud / n, pres = a.pres / n;
  var noiseFloor = 20 * Math.log10(a.noise + 1e-9);
  var beatDensity = clamp(a.beats / n, 0, 1);
  var isQuiet = (20 * Math.log10(loud + 1e-9)) < -30;
  var bands = defaultBands();
  // EQ：低频多的收一点，低频少的补一点；高频同理；中频凹的抬 1k-4k 保人声
  bands[0].gain += +clamp(-bL * 4, -4.5, 3.5).toFixed(1); bands[1].gain += +clamp(-bL * 3, -3.5, 3).toFixed(1);
  bands[2].gain += +clamp(-bL * 1.5, -2, 1.5).toFixed(1);
  bands[8].gain += +clamp(-bH * 3, -3, 2.5).toFixed(1); bands[9].gain += +clamp(-bH * 2, -2.5, 2).toFixed(1);
  bands[5].gain += +clamp((M - (L + H) / 2) * 0.25, -1.5, 2).toFixed(1);
  if (bV < -0.08) { bands[6].gain += +clamp(2.5 * Math.abs(bV), 0, 3).toFixed(1); bands[7].gain += +clamp(3 * Math.abs(bV), 0, 3.5).toFixed(1); }
  else if (bV > 0.25) { bands[6].gain += -1.2; bands[7].gain += -1.2; }
  // 每段限幅 ±5 dB，防止智能把声音调歪
  bands.forEach(function (b) { b.gain = clamp(b.gain, -5, 5); });
  state.modules.eq = { bands: bands };
  state.modules.excite = { type: (isQuiet || bV < -0.2) ? 'soft' : 'off', drive: isQuiet ? 0.1 : 0.04, air: isQuiet ? 1.5 : 0 };
  state.modules.stereo.width = clamp((bL + bH) * 0.12 + (bV > 0.2 ? -0.08 : 0), -0.2, 0.35);
  state.modules.bass = { on: false, freq: 90, amount: 0.6 };
  // 压缩：瞬态多（crest 高）→ 阈值高一点、比率低一点，保住鼓点；平坦响的 → 轻压
  var compOn = crest < 16 || isQuiet;
  state.modules.comp = compOn
    ? { th: +clamp(-16 - (16 - crest) * 0.8, -26, -14).toFixed(0), knee: 6, ratio: +clamp(1.8 + (16 - crest) * 0.25, 1.5, 4).toFixed(1), at: 0.006, rel: 0.22, makeup: 0, limiter: true, ceiling: -1 }
    : { th: 0, knee: 0, ratio: 1, at: 0.01, rel: 0.25, makeup: 0, limiter: true, ceiling: -1 };
  state.modules.reverb = { ir: 'none', wet: 0, predelay: 0, size: 1.0 };
  if (!state.knobs) state.knobs = { bass: 0, air: 0 };
  // 旋钮：只补缺的，不缺的不硬加
  state.knobs.bass = clamp(Math.round(-bL * 40 * (beatDensity > 0.4 ? 0.7 : 1)), 0, 45);
  state.knobs.air = clamp(Math.round(-bH * 35), 0, 40);
  // 智能响度：自动匹配到 -14 LUFS（低音量时给一点额外增益）
  var target = 0.126;
  if (loud > 0.0001) {
    state.modules.input.autoLoud = true;
    state.modules.input.autoGainDb = +clamp(20 * Math.log10(target / loud), -12, 12).toFixed(2);
    state.modules.input.gain = 0;
    // 立即按测得的增益起步，lufsTick 之后在它基础上微调，不再从 0 dB 慢慢爬
    autoDb = state.modules.input.autoGainDb; kwMs = 0;
  }
  state.preset = 'smart'; state.smart = true;
  sanitizeState();
  saveStateNow(); applyAll(); syncUI();
  window.__ss_lastSmart = {
    L: +L.toFixed(1), S: +S.toFixed(1), M: +M.toFixed(1), H: +H.toFixed(1), V: +V.toFixed(1),
    crest: +crest.toFixed(1), loud: +loud.toFixed(4), noiseFloor: +noiseFloor.toFixed(1),
    beatDensity: +beatDensity.toFixed(2), isQuiet: isQuiet, compOn: compOn,
    autoGainDb: state.modules.input.autoGainDb,
    eq: bands.map(function (b) { return b.gain; }),
    knobs: { bass: state.knobs.bass, air: state.knobs.air },
    confidence: +clamp((a.n / SMART_FRAMES) * (loud > 0.0002 ? 1 : 0.4), 0, 1).toFixed(2)
  };
  toast('智能调音完成' + (isQuiet ? '（音量偏小，已补增益）' : ''), 'ok');
  // 开着智能时低频复检：45 秒后如果歌变了再跑一轮（只跑一次，不常驻计时器）
  if (state.smart) {
    if (finishSmart._re) clearTimeout(finishSmart._re);
    finishSmart._re = setTimeout(function () {
      // 只在歌曲真的换了才重新分析，暂停恢复不重算，免得把用户后续手调覆盖掉
      if (state.smart && claimed && !claimed.paused && (claimed.currentSrc || '') !== lastSmartSrc) { try { startSmart(); } catch (e) {} }
    }, SMART_REFRESH_MS);
  }
}
function toggleSmart(on) {
  state.smart = !!on;
  if (!state.smart) {
    cancelSmart();
    state.modules.input.autoLoud = false; state.modules.input.autoGainDb = 0; autoDb = 0; kwMs = 0;
    applyInput(); toast('智能调音已关');
  }
  else { if (!claimed) { toast('先播放一首歌再开智能'); state.smart = false; return; } startSmart(); toast('智能分析中… 约 3 秒'); }
  saveState(); updateUI();
}

// ---------------- 快捷开关 ----------------
function toggleEnabled(force) {
  state.enabled = (typeof force === 'boolean') ? force : !state.enabled;
  applyEnabled(); saveState(); updateUI(); syncUI();
  toast(state.enabled ? '音效已开启' : '音效已关闭 · 原音直通', state.enabled ? 'ok' : 'off');
}
// 任何调参动作都把总开关打开，避免「关了以后调半天没反应」
function autoEnable(e) {
  var t = e.target;
  if (!t || !t.classList) return;
  // 强度滑块本身不参与兜底，否则拖到 0 会被弹回去
  if (ui.strength && t === ui.strength) return;
  var hit = t.classList.contains('ss-rng') || t.classList.contains('ss-sel') || t.classList.contains('ss-knob-r') ||
    (t.tagName === 'INPUT' && t.type === 'checkbox') || (t.closest && t.closest('.ss-item[data-id]'));
  if (!hit) return;
  // 强度被拖到 0 时调参同样没声音，恢复到 100 再动参数
  if (state.intensity < 5) {
    state.intensity = 100;
    if (ui.strength) { ui.strength.value = 100; paintFill(ui.strength); }
    if (ui.strengthV) ui.strengthV.textContent = '100%';
    applyEQ(); applyKnobs(); applyExcite();
    toast('强度已恢复到 100%', 'ok');
    saveState();
    if (state.enabled) return;
  }
  if (state.enabled) return;
  // 只接线和改按钮，不整屏刷新，否则正在拖的滑块会被重置
  state.enabled = true;
  applyEnabled(); saveState();
  if (typeof renderPower === 'function') renderPower();
  toast('已自动开启音效', 'ok');
}
function bindShortcuts() {
  // 桌面歌词窗/歌词页不绑快捷键，只在主界面生效
  if ((location.hash || '').toLowerCase().indexOf('lyrics') >= 0) return;
  // Alt+Shift+S 开关总音效，Alt+Shift+P 开面板，Alt+Shift+M 智能
  document.addEventListener('keydown', function (e) {
    if (!e.altKey || !e.shiftKey) return;
    var k = (e.key || '').toUpperCase();
    if (k === 'S') { e.preventDefault(); toggleEnabled(); }
    else if (k === 'P') { e.preventDefault(); togglePanel(); }
    else if (k === 'M') { e.preventDefault(); toggleSmart(!state.smart); }
  }, true);
}
