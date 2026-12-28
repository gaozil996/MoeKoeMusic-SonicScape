
// ---------------- 反馈：toast ----------------
function toast(msg, kind) {
  var t = document.getElementById('ss-toast');
  if (!t) { t = document.createElement('div'); t.id = 'ss-toast'; t.className = 'ss-toast'; document.body.appendChild(t); }
  t.textContent = msg;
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
function sampleLevels() {
  if (nodes && nodes.analyser) {
    try {
      nodes.analyser.getFloatTimeDomainData(rmsBuf);
      var s = 0, p = 0;
      for (var i = 0; i < rmsBuf.length; i++) { s += rmsBuf[i] * rmsBuf[i]; var av = Math.abs(rmsBuf[i]); if (av > p) p = av; }
      rms = Math.sqrt(s / rmsBuf.length); peak = p;
    } catch (e) { rms = 0; peak = 0; }
  }
  // 面板关闭或 rAF 被节流时，定时器兜底采样，保证电平和诊断始终真实
  if (!sampleLevels.timer) sampleLevels.timer = setInterval(function () {
    if (!nodes || !nodes.analyser) return;
    try {
      nodes.analyser.getFloatTimeDomainData(rmsBuf);
      var s = 0, p = 0;
      for (var i = 0; i < rmsBuf.length; i++) { s += rmsBuf[i] * rmsBuf[i]; var av = Math.abs(rmsBuf[i]); if (av > p) p = av; }
      rms = Math.sqrt(s / rmsBuf.length); peak = p;
    } catch (e) {}
  }, 200);
}
function dbVal() { return rms > 0 ? (20 * Math.log10(rms + 1e-9)).toFixed(1) : '-∞'; }

// ---------------- 智能引擎 ----------------
function startSmart() {
  smartAccum = { low: 0, mid: 0, high: 0, vocal: 0, n: 0, loud: 0 }; smartFrames = 0;
  if (smartTimer) clearInterval(smartTimer);
  smartTimer = setInterval(function () {
    var spec = readSpectrum();
    if (!spec) return;
    var lo = bandDb(spec, 30, 160), mid = bandDb(spec, 300, 2000), hi = bandDb(spec, 6000, 16000), voc = bandDb(spec, 800, 3500);
    smartAccum.low += Math.pow(10, lo / 20); smartAccum.mid += Math.pow(10, mid / 20);
    smartAccum.high += Math.pow(10, hi / 20); smartAccum.vocal += Math.pow(10, voc / 20);
    smartAccum.loud += rms; smartAccum.n++; smartFrames++;
    if (smartFrames >= 20) finishSmart();
  }, 150);
}
function finishSmart() {
  if (smartTimer) { clearInterval(smartTimer); smartTimer = null; }
  var a = smartAccum, n = Math.max(1, a.n);
  function lin(v) { return 20 * Math.log10(v / n + 1e-9); }
  var L = lin(a.low), M = lin(a.mid), H = lin(a.high), V = lin(a.vocal), overall = (L + M + H) / 3;
  var bL = clamp((L - overall) / 12, -1, 1), bH = clamp((H - overall) / 12, -1, 1), bV = clamp((V - M) / 10, -1, 1);
  var bands = defaultBands();
  bands[0].gain += -bL * 4; bands[1].gain += -bL * 3;
  bands[8].gain += -bH * 3; bands[9].gain += -bH * 2;
  if (bV < -0.1) { bands[6].gain += 2.5 * Math.abs(bV); bands[7].gain += 3 * Math.abs(bV); }
  state.modules.eq = { bands: bands };
  state.modules.excite = { type: 'off', drive: 0, air: 0 };
  state.modules.stereo.width = clamp((bL + bH) * 0.15, -0.2, 0.35);
  state.modules.bass = { on: false, freq: 90, amount: 0.6 };
  if (!state.knobs) state.knobs = { bass: 0, air: 0 };
  state.knobs.bass = clamp(Math.round(-bL * 40), 0, 55);
  state.knobs.air = clamp(Math.round(-bH * 35), 0, 45);
  var target = 0.126, meas = a.loud / n;
  if (meas > 0.0001) { state.modules.input.autoLoud = true; state.modules.input.autoGainDb = +clamp(20 * Math.log10(target / meas), -12, 12).toFixed(2); }
  state.preset = 'smart'; state.smart = true;
  saveStateNow(); applyAll(); syncUI();
  window.__ss_lastSmart = { L: +L.toFixed(1), M: +M.toFixed(1), H: +H.toFixed(1), V: +V.toFixed(1), autoGainDb: state.modules.input.autoGainDb };
  toast('智能调音完成', 'ok');
}
function toggleSmart(on) {
  state.smart = !!on;
  if (!state.smart) { if (smartTimer) { clearInterval(smartTimer); smartTimer = null; } state.modules.input.autoLoud = false; toast('智能调音已关'); }
  else { if (!claimed) { toast('先播放一首歌再开智能'); state.smart = false; return; } startSmart(); toast('智能分析中…'); }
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
    (t.closest && t.closest('.ss-item[data-id]'));
  if (!hit) return;
  // 强度被拖到 0 时调参同样没声音，恢复到 100 再动参数
  if (state.intensity < 5) {
    state.intensity = 100;
    if (ui.strength) ui.strength.value = 100;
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
  if (ui.pw) { ui.pw.textContent = '● 开'; ui.pw.classList.add('ss-on'); ui.pw.classList.remove('ss-off'); }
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
