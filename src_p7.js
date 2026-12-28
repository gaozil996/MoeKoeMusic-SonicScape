
// ---------------- A/B ----------------
function toggleAB() {
  // 连同顶部快捷旋钮一起对照，否则 A/B 只切了一半
  var cur = { modules: deepClone(state.modules), knobs: deepClone(state.knobs || { bass: 0, air: 0 }) };
  if (state.ab) { state.modules = state.ab.modules; state.knobs = state.ab.knobs; state.ab = null; }
  else { state.ab = cur; state.modules = defaultState().modules; state.knobs = { bass: 0, air: 0 }; }
  if (!Array.isArray(state.modules.eq.bands) || state.modules.eq.bands.length !== 10) state.modules.eq = { bands: defaultBands() };
  state.smart = false; saveStateNow(); applyAll(); syncUI();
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
    btn.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); togglePanel(); });
    var ref = host.querySelector('.playback-speed');
    if (ref) host.insertBefore(btn, ref.nextSibling); else host.appendChild(btn);
    ui.btn = btn;
  }
  // 没有播放栏控件区（某些布局）就不放按钮，但面板照建，快捷键仍能打开

  ui.panel = buildPanel();
  document.body.appendChild(ui.panel);
  buildPresetSide(page(ui.pages, 'lib'));
  buildHero(page(ui.pages, 'hero'));
  buildDynPage(page(ui.pages, 'dyn'));
  buildSpacePage(page(ui.pages, 'space'));
  buildStereoPage(page(ui.pages, 'stereo'));
  buildIOPage(page(ui.pages, 'io'));
  buildLibPage(page(ui.pages, 'lib'));
  switchTab(state.tab === 'presets' || state.tab === 'eq' ? 'hero' : (state.tab || 'hero'));
  syncBands(); syncCtrls(); renderUserPresets(); renderSimple(); syncCtrls(); updateUI(); ui.eqDirty = true;
  drawEQCurve();
  // 上次状态是打开面板时，启动后就要把渲染循环跑起来，否则曲线/电平不刷新
  if (state.open) { fitPlayerGap(); if (ui.fitEQCanvas) ui.fitEQCanvas(); startLoop(); sampleLevels(); updateDiag(); }
  // 任何调参动作自动开总开关，避免「关了以后调半天没反应」
  ['input', 'change', 'click'].forEach(function (ev) { ui.panel.addEventListener(ev, autoEnable, true); });
}

function togglePanel() {
  state.open = !state.open; saveState();
  if (ui.panel) ui.panel.classList.toggle('ss-hidden', !state.open);
  if (state.open) { fitPlayerGap(); if (ui.fitEQCanvas) ui.fitEQCanvas(); startLoop(); sampleLevels(); updateDiag(); drawEQCurve(); } else { stopLoop(); }
  updateUI();
}

// 按宿主播放栏实际高度留出底部空间
function fitPlayerGap() {
  if (!ui.panel) return;
  try {
    var bar = document.querySelector('.player-container, #player-container');
    var h = bar ? Math.round(bar.getBoundingClientRect().height) : 88;
    ui.panel.style.bottom = Math.max(0, Math.min(200, h)) + 'px';
  } catch (e) { ui.panel.style.bottom = '88px'; }
}

function updateUI() {
  if (!ui.panel) return;
  var btns = ui.panel.querySelectorAll('.ss-item[data-id]');
  for (var i = 0; i < btns.length; i++) btns[i].classList.toggle('ss-on', btns[i].getAttribute('data-id') === state.preset);
  var sb = ui.panel.querySelector('.ss-smart'); if (sb) sb.classList.toggle('ss-on', state.smart);
  renderSimple();
  if (ui.pw) { ui.pw.textContent = state.enabled ? '● 已启用' : '○ 已停用'; ui.pw.classList.toggle('ss-on', state.enabled); ui.pw.classList.toggle('ss-off', !state.enabled); }
  if (ui.btn) ui.btn.classList.toggle('ss-on', state.enabled);
  if (ui.presetSel) ui.presetSel.value = state.preset;
  if (ui.btn) ui.btn.classList.toggle('ss-on', state.enabled);
  if (ui.status) {
    var nm = state.preset === 'smart' ? '智能调音' : (state.preset.indexOf('user:') === 0 ? state.preset.slice(5) : (state.preset === 'imported' ? '导入配置' : findPreset(state.preset).name));
    ui.status.textContent = (state.enabled ? '● 开启' : '○ 已关闭 · 调参自动开启') + ' · ' + nm + ' · 强度 ' + state.intensity + '%' + (state.smart ? ' · 智能' : '') + (state.ab ? ' · B' : '');
  }
  if (typeof syncUI === 'function') syncUI();
}

// ---------------- 渲染循环（只在面板打开时跑） ----------------
var lastDiag = 0;
function startLoop() {
  if (ui.raf) return;
  var tick = function (t) {
    if (!state.open) { ui.raf = null; return; }
    sampleLevels();
    drawViz();
    if (ui.eqDirty || ui.svg) drawEQCurve();
    if (t - lastDiag > 500) { lastDiag = t; updateDiag(); }
    ui.raf = requestAnimationFrame(tick);
  };
  ui.raf = requestAnimationFrame(tick);
  fitPlayerGap();
}
function stopLoop() { if (ui.raf) { cancelAnimationFrame(ui.raf); ui.raf = null; } }

// 空闲时预生成常用混响 IR，避免第一次切到某空间时卡一下
var IR_WARM = ['room', 'hall', 'stage', 'plate', 'church', 'spring'];
function warmIR(i) {
  i = i || 0;
  if (i >= IR_WARM.length) return;
  if (!ctx) { setTimeout(function () { warmIR(i); }, 400); return; }
  var k = IR_WARM[i], key = k + ':2';
  try { if (!irCache[key]) irCache[key] = makeIR(IR_DEFS[k], 2); } catch (e) {}
  setTimeout(function () { warmIR(i + 1); }, 160);
}

function drawViz() {
  if (!ui.cctx || !nodes) return;
  var c = ui.cctx, W = ui.canvas.width, H = ui.canvas.height;
  c.clearRect(0, 0, W, H);
  var spec = readSpectrum();
  if (spec) {
    var bars = 96, step = Math.max(1, Math.floor(spec.length / bars)), bw = W / bars;
    for (var x = 0; x < bars; x++) {
      var v = 0, cc = 0;
      for (var k = 0; k < step; k++) { var idx = x * step + k; if (idx < spec.length && spec[idx] > -100) { v += (spec[idx] + 100); cc++; } }
      var mag = cc ? (v / cc) / 100 : 0, h = Math.max(1, mag * H);
      var g = c.createLinearGradient(0, H - h, 0, H);
      g.addColorStop(0, 'rgba(94,234,212,.95)'); g.addColorStop(1, 'rgba(59,130,246,.35)');
      c.fillStyle = g; c.fillRect(x * bw + 0.5, H - h, bw - 1.2, h);
    }
  }
  if (ui.meterBar) ui.meterBar.style.width = Math.min(100, rms * 260).toFixed(0) + '%';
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
  return (claimed ? '已接管' : '等待播放') + ' · ' + (ctx ? ctx.state : '-') + ' · 链' + diag.chain +
    ' · ' + dbVal() + 'dB · ' + state.preset + (diag.err !== '-' ? ' · ' + diag.err : '');
}
function updateDiag() { if (ui.diag) ui.diag.textContent = diagText(); }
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
      comp: { th: nodes.comp.threshold.value, ratio: nodes.comp.ratio.value },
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
  userPresets: function () { return Object.keys(USER_PRESETS); },
  saveUserPreset: function (n) { saveUserPreset(n); return Object.keys(USER_PRESETS); },
  applyUserPreset: function (n) { applyUserPreset(n); return window.__ss.diag(); },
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
setTimeout(function () { warmIR(0); }, 800);
var _iv = setInterval(function () {
  if (!document.body) return;
  if (isMainUI() && !ui.panel) ensureUI();
  if (ui.panel) clearInterval(_iv);
}, 400);
window.addEventListener('hashchange', function () {
  if (!isMainUI()) { if (state.open) { state.open = false; saveState(); if (ui.panel) ui.panel.classList.add('ss-hidden'); stopLoop(); } }
  else if (!ui.panel) ensureUI();
});
document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && state.open) { e.preventDefault(); togglePanel(); } }, true);
window.addEventListener('resize', function () { if (state.open) fitPlayerGap(); if (ui.fitEQCanvas) ui.fitEQCanvas(); });
if (console && console.log) console.log(LOG + ' SonicScape 已加载');
})();
