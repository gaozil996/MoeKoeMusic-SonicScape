/* ==========================================================================
   声境音效 SonicScape — 独立 UI 构建与渲染
   所有 DOM 结构、矢量曲线、交互回读集中在此，音频引擎不碰界面。
   ========================================================================== */

var ui = { btn: null, panel: null, diag: null, eqCanvas: null, eqc: null,
  raf: null, tab: 'hero', bandCtl: [], binds: [], eqDirty: true,
  selBand: 0, presetFilter: '', undo: [], redo: [], syncing: false,
  fitEQCanvas: null, eqScale: null };

function el(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
function num(v, d) { return (+v).toFixed(d == null ? 2 : d); }
function fmtHz(f) { return f >= 1000 ? (f / 1000).toFixed(f >= 10000 ? 0 : 1).replace(/\.0$/, '') + 'k' : String(Math.round(f)); }
function fmtDb(v) { return (v > 0 ? '+' : '') + num(v, 1); }

function snapState() { return JSON.stringify({ modules: state.modules, knobs: state.knobs, intensity: state.intensity, preset: state.preset }); }
function pushUndo() { try { ui.undo.push(snapState()); if (ui.undo.length > 40) ui.undo.shift(); ui.redo.length = 0; } catch (e) {} }
function pushUndoInto(arr) { try { arr.push(snapState()); } catch (e) {} }
function applySnap(s) {
  try {
    var o = JSON.parse(s);
    state.modules = o.modules; state.knobs = o.knobs; state.intensity = o.intensity; state.preset = o.preset;
    saveStateNow(); applyAll(); syncBands(); syncUI(); drawEQCurve();
  } catch (e) {}
}
function undoStep() { if (!ui.undo.length) return; pushUndoInto(ui.redo); applySnap(ui.undo.pop()); toast('已撤销', 'ok'); }
function redoStep() { if (!ui.redo.length) return; pushUndoInto(ui.undo); applySnap(ui.redo.pop()); toast('已重做', 'ok'); }

/* ── 基础控件 ─────────────────────────────────────────────────────────── */
function group(title) {
  var g = el('div', 'ss-group');
  if (title) g.appendChild(el('div', 'ss-group-h', title));
  return g;
}
function row(label, ctrl, valEl) {
  var r = el('div', 'ss-row2');
  if (label) r.appendChild(el('label', 'ss-lab', label));
  r.appendChild(ctrl);
  if (valEl) r.appendChild(valEl);
  return r;
}
function slider(min, max, step, val, onInput, fmt) {
  var s = el('input', 'ss-rng'); s.type = 'range'; s.min = min; s.max = max; s.step = step; s.value = val;
  var v = el('span', 'ss-val', '');
  var f = fmt || function (x) { return num(x); };
  v.textContent = f(val);
  s.addEventListener('pointerdown', pushUndo);
  s.addEventListener('input', function () {
    var x = parseFloat(s.value); v.textContent = f(x); onInput(x);
    syncUI(); saveState();
    s.classList.add('ss-flash'); setTimeout(function () { s.classList.remove('ss-flash'); }, 160);
  });
  s.addEventListener('change', saveState);
  s.addEventListener('dblclick', function () {
    var d = parseFloat(s.getAttribute('data-def'));
    if (isFinite(d)) { pushUndo(); s.value = d; v.textContent = f(d); onInput(d); syncUI(); saveStateNow(); toast('已复位'); }
  });
  s.setAttribute('data-def', val);
  return { s: s, v: v, wrap: row('', s, v), set: function (x) { s.value = x; v.textContent = f(x); }, fmt: f };
}
function select(options, val, onChange) {
  var s = el('select', 'ss-sel');
  for (var i = 0; i < options.length; i++) { var o = el('option', null, options[i].label); o.value = options[i].value; s.appendChild(o); }
  s.value = val;
  s.addEventListener('change', function () { pushUndo(); onChange(s.value); syncUI(); saveState(); });
  return s;
}
function check(label, checked, onChange) {
  var w = el('label', 'ss-check');
  var c = el('input'); c.type = 'checkbox'; c.checked = !!checked;
  c.addEventListener('change', function () { pushUndo(); onChange(c.checked); syncUI(); saveState(); });
  w.appendChild(c); w.appendChild(document.createTextNode(' ' + label));
  return { wrap: w, set: function (x) { c.checked = !!x; } };
}

/* ── 面板骨架 ─────────────────────────────────────────────────────────── */
function buildPanel() {
  var panel = el('div', 'ss-panel' + (state.open ? '' : ' ss-hidden'));
  panel.id = 'ss-panel';

  // 顶栏
  var top = el('div', 'ss-top');
  var brand = el('div', 'ss-brand');
  brand.appendChild(el('span', 'ss-brand-mark'));
  brand.appendChild(document.createTextNode('声境音效'));
  brand.appendChild(el('span', 'ss-brand-sub', 'SONICSCAPE'));
  top.appendChild(brand);
  top.appendChild(el('div', 'ss-div'));

  var pw = el('button', 'ss-btn ss-power', '');
  pw.appendChild(el('span', 'ss-pip'));
  pw.appendChild(el('span', null, ''));
  pw.title = '总开关 (Alt+Shift+S)';
  pw.addEventListener('click', function (e) { e.preventDefault(); toggleEnabled(); });
  ui.pw = pw; top.appendChild(pw);

  var presetSel = el('select', 'ss-sel ss-preset-sel');
  ['基础'].concat(GROUPS.filter(function (g) { return g !== '基础'; })).forEach(function (g) {
    var og = el('optgroup'); og.label = g;
    PRESETS.filter(function (x) { return x.group === g; }).forEach(function (x) {
      var o = el('option', null, x.name); o.value = x.id; og.appendChild(o);
    });
    if (og.children.length) presetSel.appendChild(og);
  });
  presetSel.addEventListener('change', function () { pushUndo(); applyPreset(presetSel.value); });
  ui.presetSel = presetSel; top.appendChild(presetSel);

  var strengthWrap = el('div', 'ss-top-strength');
  strengthWrap.appendChild(el('label', 'ss-lab', '强度'));
  var st = el('input', 'ss-rng'); st.type = 'range'; st.min = 0; st.max = 100; st.step = 1; st.value = state.intensity;
  var stv = el('span', 'ss-val', state.intensity + '%');
  st.addEventListener('pointerdown', pushUndo);
  st.addEventListener('input', function () {
    state.intensity = parseFloat(st.value); stv.textContent = st.value + '%';
    applyEQ(); applyKnobs(); applyExcite(); ui.eqDirty = true; drawEQCurve(); saveState();
  });
  st.addEventListener('change', syncUI);
  strengthWrap.appendChild(st); strengthWrap.appendChild(stv);
  ui.strength = st; ui.strengthV = stv; top.appendChild(strengthWrap);

  var meter = el('div', 'ss-top-meter');
  meter.appendChild(el('span', 'ss-lab', 'OUT'));
  var mbar = el('div', 'ss-meter'); var mfill = el('div', 'ss-meter-bar'); mbar.appendChild(mfill);
  meter.appendChild(mbar); ui.meterBar = mfill; top.appendChild(meter);
  top.appendChild(el('div', 'ss-div'));
  ui.status = el('div', 'ss-status', ''); top.appendChild(ui.status);

  var acts = el('div', 'ss-acts');
  function actBtn(txt, title, fn, cls) {
    var b = el('button', 'ss-btn ss-btn-sm' + (cls ? ' ' + cls : ''), txt); b.title = title;
    b.addEventListener('click', function (e) { e.preventDefault(); fn(); });
    acts.appendChild(b); return b;
  }
  actBtn('↶', '撤销', undoStep, 'ss-btn-icon');
  actBtn('↷', '重做', redoStep, 'ss-btn-icon');
  actBtn('A/B', '原音对照', toggleAB);
  actBtn('智能', '智能分析当前曲目', function () { toggleSmart(!state.smart); }, 'ss-smart');
  actBtn('×', '关闭 (Esc)', togglePanel, 'ss-close');
  top.appendChild(acts);
  panel.appendChild(top);

  // 主体
  var body = el('div', 'ss-body');
  var main = el('div', 'ss-main'); ui.main = main;
  var side = el('div', 'ss-side'); ui.side = side;

  // EQ 主区
  var eqWrap = el('div', 'ss-eqwrap');
  var eqHead = el('div', 'ss-eqhead');
  eqHead.appendChild(el('span', 'ss-lane-t', '均衡 EQ'));
  var eqMeta = el('div', 'ss-eqmeta', '20 Hz — 20 kHz · ±15 dB'); ui.eqMeta = eqMeta;
  eqHead.appendChild(eqMeta);
  var eqActions = el('div', 'ss-eqacts');
  var flat = el('button', 'ss-btn ss-btn-sm', '全部归零');
  flat.addEventListener('click', function (e) {
    e.preventDefault(); pushUndo();
    state.modules.eq = { bands: defaultBands() };
    syncBands(); renderSimple(); applyEQ(); updateUI(); drawEQCurve(); saveStateNow();
    toast('EQ 已归零', 'ok');
  });
  eqActions.appendChild(flat); eqHead.appendChild(eqActions);
  eqWrap.appendChild(eqHead);

  // 矢量 SVG 曲线（viewBox 跟随容器尺寸，任何缩放下线宽和文字都锐利）
  var frame = el('div', 'ss-eqframe');
  var NS = 'http://www.w3.org/2000/svg';
  var svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'ss-eqcurve'); svg.setAttribute('preserveAspectRatio', 'none');
  frame.appendChild(svg);
  eqWrap.appendChild(frame);
  ui.eqCanvas = svg;
  ui.svg = svg;
  ui.svgNS = NS;
  ui.canvas = svg; ui.cctx = null;
  function svgEl(name, attrs) { var n = document.createElementNS(NS, name); for (var k in attrs) n.setAttribute(k, attrs[k]); return n; }
  ui.svgEl = svgEl;
  ui.svgGrid = svgEl('g', {}); ui.svgSpectrum = svgEl('g', {}); ui.svgSel = svgEl('g', {});
  ui.svgCurve = svgEl('path', { fill: 'none', stroke: '#4fd1c5', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  ui.svgDots = svgEl('g', {});
  svg.appendChild(ui.svgSpectrum); svg.appendChild(ui.svgGrid);
  svg.appendChild(ui.svgSel); svg.appendChild(ui.svgCurve); svg.appendChild(ui.svgDots);
  // SVG 尺寸跟随 CSS，viewBox 用真实 CSS 像素
  function fitEQCanvas() {
    var r = svg.getBoundingClientRect();
    var w = Math.max(100, Math.round(r.width)), h = Math.max(80, Math.round(r.height));
    if (svg.getAttribute('viewBox') !== '0 0 ' + w + ' ' + h) {
      svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
      ui.eqDirty = true; drawEQCurve();
    }
  }
  ui.fitEQCanvas = fitEQCanvas;
  if (window.ResizeObserver) new ResizeObserver(fitEQCanvas).observe(svg);
  window.addEventListener('resize', fitEQCanvas);
  setTimeout(fitEQCanvas, 60); setTimeout(fitEQCanvas, 300);
  bindEQDrag();

  // 10 段竖推子
  var bandsBar = el('div', 'ss-bands'); eqWrap.appendChild(bandsBar); ui.bandsBox = bandsBar;
  ui.bandCtl = [];
  state.modules.eq.bands.forEach(function (b0, i) {
    function band() {
      var bands = state.modules.eq && state.modules.eq.bands;
      if (!bands || !bands[i]) { state.modules.eq = { bands: defaultBands() }; bands = state.modules.eq.bands; }
      return bands[i];
    }
    var col = el('div', 'ss-band'); col.setAttribute('data-idx', i);
    col.appendChild(el('div', 'ss-band-n', 'B' + (i + 1)));
    var dot = el('button', 'ss-band-dot'); dot.title = '单击旁路/启用该段';
    dot.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      pushUndo(); band().bypass = !band().bypass; applyEQ(); syncBands(); drawEQCurve(); saveStateNow();
      toast(band().bypass ? ('B' + (i+1) + ' 已旁路') : ('B' + (i+1) + ' 已启用'), 'ok');
    });
    var hz = el('div', 'ss-band-hz', fmtHz(b0.freq));
    var hzInp = el('input', 'ss-band-hzi'); hzInp.type = 'text'; hzInp.value = Math.round(b0.freq); hzInp.style.display = 'none';
    hzInp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { var v = Math.max(20, Math.min(20000, parseFloat(hzInp.value) || b0.freq)); pushUndo(); band().freq = v; hz.textContent = fmtHz(v); applyEQ(); syncUI(); saveStateNow(); hzInp.blur(); }
      if (e.key === 'Escape') hzInp.blur();
    });
    hz.addEventListener('dblclick', function () { hz.style.display = 'none'; hzInp.style.display = 'block'; hzInp.focus(); hzInp.select(); });
    hzInp.addEventListener('blur', function () { hzInp.style.display = 'none'; hz.style.display = 'block'; });
    var sliderWrap = el('div', 'ss-band-v');
    var gs = el('input', 'ss-rng ss-band-rng'); gs.type = 'range'; gs.min = -15; gs.max = 15; gs.step = 0.1; gs.value = b0.gain;
    gs.setAttribute('data-def', 0);
    gs.addEventListener('pointerdown', function () { selectBand(i); pushUndo(); });
    gs.addEventListener('input', function () {
      var b = band(); b.gain = parseFloat(gs.value); gv.textContent = fmtDb(b.gain) + 'dB';
      if (ui.selBand === i && ui.bb) ui.bb.gain.set(b.gain);
      applyEQ(); ui.eqDirty = true;
    });
    gs.addEventListener('change', saveState);
    gs.addEventListener('dblclick', function () { pushUndo(); band().gain = 0; gs.value = 0; gv.textContent = '0.0dB'; applyEQ(); saveStateNow(); });
    sliderWrap.appendChild(gs);
    var gv = el('div', 'ss-band-vl', fmtDb(b0.gain) + 'dB');
    var qv = el('div', 'ss-band-q', 'Q ' + num(b0.q, 1));
    col.appendChild(dot); col.appendChild(hz); col.appendChild(hzInp);
    col.appendChild(sliderWrap); col.appendChild(gv); col.appendChild(qv);
    col.addEventListener('click', function (e) { if (e.target !== dot && e.target !== hzInp) selectBand(i); });
    bandsBar.appendChild(col);
    ui.bandCtl.push({ col: col, gain: gs, gv: gv, hz: hz, hzInp: hzInp, qv: qv, dot: dot, idx: i });
  });
  main.appendChild(eqWrap);

  // 选中频段控制条
  var bandBar = el('div', 'ss-bandbar'); ui.bandBar = bandBar;
  ui.bbTitle = el('span', 'ss-bandbar-t', 'B1'); bandBar.appendChild(ui.bbTitle);
  function syncBandFromBar() {
    var b = curBand(), c = ui.bandCtl[ui.selBand];
    if (c) {
      c.gain.value = b.gain; c.gv.textContent = fmtDb(b.gain) + 'dB';
      c.hz.textContent = fmtHz(b.freq); c.hzInp.value = Math.round(b.freq);
      c.qv.textContent = 'Q ' + num(b.q, 1);
      c.col.classList.toggle('ss-bypass', !!b.bypass);
    }
    ui.eqDirty = true; drawEQCurve();
  }
  var bbType = select([
    { value: 'peaking', label: '峰值' }, { value: 'lowshelf', label: '低架' }, { value: 'highshelf', label: '高架' },
    { value: 'lowpass', label: '低通' }, { value: 'highpass', label: '高通' }
  ], 'peaking', function (v) { curBand().type = v; syncBandFromBar(); applyEQ(); });
  ui.bbType = bbType; bandBar.appendChild(bbType);
  var bbFreq = slider(20, 20000, 1, 1000, function (v) { curBand().freq = v; syncBandFromBar(); applyEQ(); }, function (x) { return fmtHz(x); });
  var bbGain = slider(-15, 15, 0.5, 0, function (v) { curBand().gain = v; syncBandFromBar(); applyEQ(); }, function (x) { return fmtDb(x) + 'dB'; });
  var bbQ = slider(0.1, 10, 0.1, 1, function (v) { curBand().q = v; syncBandFromBar(); applyEQ(); }, function (x) { return num(x, 1); });
  [['频率', bbFreq], ['增益', bbGain], ['Q', bbQ]].forEach(function (x) {
    var w = el('div', 'ss-bandbar-c'); w.appendChild(el('span', 'ss-bandbar-l', x[0])); w.appendChild(x[1].s); w.appendChild(x[1].v);
    bandBar.appendChild(w);
  });
  ui.bb = { type: bbType, freq: bbFreq, gain: bbGain, q: bbQ };
  main.appendChild(bandBar);

  // 右栏：纯标签页，预设库归入「预设库」标签，顶栏下拉随时切换
  var adv = el('div', 'ss-advanced'); ui.advanced = adv; side.appendChild(adv);
  var tabs = el('div', 'ss-tabs');
  [['hero', '快捷'], ['dyn', '动态'], ['space', '混响'], ['stereo', '声场'], ['io', '输入输出'], ['lib', '预设库']].forEach(function (t) {
    var b = el('button', 'ss-tab', t[1]); b.setAttribute('data-tab', t[0]);
    b.addEventListener('click', function (e) { e.preventDefault(); switchTab(t[0]); });
    tabs.appendChild(b);
  });
  adv.appendChild(tabs);
  var pages = el('div', 'ss-pages'); ui.pages = pages; adv.appendChild(pages);

  body.appendChild(main); body.appendChild(side);
  panel.appendChild(body);
  ui.diag = el('div', 'ss-foot', ''); panel.appendChild(ui.diag);
  return panel;
}

function curBand() {
  var bands = state.modules.eq && state.modules.eq.bands;
  if (!bands || !Array.isArray(bands) || bands.length !== 10) { state.modules.eq = { bands: defaultBands() }; bands = state.modules.eq.bands; }
  return bands[ui.selBand || 0];
}
function selectBand(i) {
  ui.selBand = Math.max(0, Math.min(9, i | 0));
  var b = curBand();
  for (var j = 0; j < ui.bandCtl.length; j++) ui.bandCtl[j].col.classList.toggle('ss-sel-band', j === ui.selBand);
  if (ui.bbTitle) ui.bbTitle.textContent = 'B' + (ui.selBand + 1);
  if (ui.bb) { ui.bb.type.value = b.type || 'peaking'; ui.bb.freq.set(b.freq); ui.bb.gain.set(b.gain); ui.bb.q.set(b.q); }
  ui.eqDirty = true; drawEQCurve();
}
function switchTab(k) {
  ui.tab = k; state.tab = k; saveState();
  var tabs = ui.panel.querySelectorAll('.ss-tab');
  for (var i = 0; i < tabs.length; i++) tabs[i].classList.toggle('ss-on', tabs[i].getAttribute('data-tab') === k);
  var pg = ui.panel.querySelectorAll('.ss-page');
  for (var j = 0; j < pg.length; j++) pg[j].style.display = (pg[j].getAttribute('data-page') === k) ? 'block' : 'none';
  if (k === 'eq') { ui.eqDirty = true; drawEQCurve(); }
}
function page(parent, key) { var p = el('div', 'ss-page'); p.setAttribute('data-page', key); p.style.display = 'none'; parent.appendChild(p); return p; }

function bindCtl(getFn, setFn) { ui.binds.push({ g: getFn, s: setFn }); return setFn; }
function syncUI() {
  if (ui.syncing) return;
  ui.syncing = true;
  try {
    for (var i = 0; i < ui.binds.length; i++) { try { var b = ui.binds[i]; b.s(b.g()); } catch (e) {} }
    if (ui.presetSel) ui.presetSel.value = state.preset;
    if (ui.strength) { ui.strength.value = state.intensity; if (ui.strengthV) ui.strengthV.textContent = state.intensity + '%'; }
    if (ui.bb) selectBand(ui.selBand);
    renderSimple();
    refreshPresetList();
    if (ui.status) {
      var nm = state.preset === 'smart' ? '智能调音' : (state.preset.indexOf('user:') === 0 ? state.preset.slice(5) : (state.preset === 'imported' ? '导入配置' : findPreset(state.preset).name));
      ui.status.textContent = (state.enabled ? '● 开启' : '○ 已关闭 · 调参自动开启') + ' · ' + nm + ' · 强度 ' + state.intensity + '%' + (state.smart ? ' · 智能' : '') + (state.ab ? ' · B' : '');
    }
    if (ui.pw) {
      ui.pw.textContent = '';
      ui.pw.appendChild(el('span', 'ss-pip'));
      ui.pw.appendChild(document.createTextNode(state.enabled ? ' 已启用' : ' 已停用'));
      ui.pw.classList.toggle('ss-on', state.enabled); ui.pw.classList.toggle('ss-off', !state.enabled);
    }
    if (ui.btn) ui.btn.classList.toggle('ss-on', state.enabled);
  } finally { ui.syncing = false; }
}
function syncCtrls() { syncUI(); }

/* ── 矢量 EQ 曲线 ─────────────────────────────────────────────────────── */
function drawEQCurve() {
  if (!ui.svg || !ui.svgCurve) return;
  if (!state.modules.eq || !Array.isArray(state.modules.eq.bands)) state.modules.eq = { bands: defaultBands() };
  var vb = (ui.svg.getAttribute('viewBox') || '0 0 800 300').split(' ').map(Number);
  var W = vb[2], H = vb[3], mid = H / 2, amp = H / 2 - 14;
  var S = ui.svgNS, mk = ui.svgEl;
  if (ui.fitEQCanvas) ui.fitEQCanvas();
  // 频谱背景
  ui.svgSpectrum.innerHTML = '';
  var spec = typeof readSpectrum === 'function' ? readSpectrum() : null;
  if (spec) {
    var sr = (ctx && ctx.sampleRate) || 44100, n = spec.length;
    for (var sx = 0; sx < W; sx += 3) {
      var f0 = 20 * Math.pow(1000, sx / W);
      var idx = Math.min(n - 1, Math.max(0, Math.round(f0 / (sr / 2) * n)));
      var db = spec[idx];
      if (db > -100) {
        var sh = Math.max(0, Math.min(1, (db + 100) / 100)) * H * 0.72;
        ui.svgSpectrum.appendChild(mk('rect', { x: sx, y: H - sh, width: 2, height: sh, fill: 'rgba(79,209,197,.13)' }));
      }
    }
  }
  // 网格与文字
  ui.svgGrid.innerHTML = '';
  // 先算自适应量程，再画网格
  var bandsPre = state.modules.eq.bands, kPre = Math.max(0, Math.min(100, state.intensity)) / 100;
  var fsPre = (ctx && ctx.sampleRate) || 44100;
  var coefsPre = bandsPre.map(function (b, i) {
    return eqCoefs({ type: b.type, freq: b.freq || EQ_FREQS[i], gain: b.bypass ? 0 : (b.gain || 0) * kPre, q: b.q || 1 }, fsPre);
  });
  var pPos = 0, pNeg = 0;
  for (var gx = 0; gx <= W; gx += 8) {
    var gf = 20 * Math.pow(1000, gx / W), gv = knobDbAt(gf);
    for (var gi = 0; gi < coefsPre.length; gi++) gv += coefMagDb(coefsPre[gi], gf, fsPre);
    if (gv > pPos) pPos = gv;
    if (gv < pNeg) pNeg = gv;
  }
  var axisMax = Math.max(12, Math.ceil(Math.max(pPos, -pNeg) / 12) * 12);
  var autoScale = axisMax > 12;
  if (ui.eqMeta) ui.eqMeta.textContent = '20 Hz — 20 kHz · ±' + axisMax + ' dB' + (autoScale ? ' · 自动量程' : '');
  [-axisMax, -axisMax / 2, 0, axisMax / 2, axisMax].forEach(function (g) {
    var gy = mid - g / axisMax * amp;
    ui.svgGrid.appendChild(mk('line', { x1: 0, y1: gy, x2: W, y2: gy, stroke: g === 0 ? 'rgba(124,146,152,.30)' : 'rgba(124,146,152,.12)', 'stroke-width': 1 }));
    var t = mk('text', { x: 8, y: gy - 4, fill: 'rgba(124,146,152,.8)', 'font-size': 10 });
    t.textContent = (g > 0 ? '+' : '') + g + ' dB';
    ui.svgGrid.appendChild(t);
  });
  [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000].forEach(function (f) {
    var gx = Math.log(f / 20) / Math.log(1000) * W;
    ui.svgGrid.appendChild(mk('line', { x1: gx, y1: 0, x2: gx, y2: H, stroke: 'rgba(124,146,152,.10)', 'stroke-width': 1 }));
    var t = mk('text', { x: gx + 4, y: H - 6, fill: 'rgba(124,146,152,.75)', 'font-size': 10 });
    t.textContent = fmtHz(f);
    ui.svgGrid.appendChild(t);
  });
  var bands = bandsPre, k = kPre, fs = fsPre, coefs = coefsPre;
  function bandDb(i, f) { return coefs[i] ? coefMagDb(coefs[i], f, fs) : 0; }
  function totalDb(f) {
    var sum = knobDbAt(f);
    for (var i = 0; i < coefs.length; i++) sum += bandDb(i, f);
    return Math.max(-axisMax, Math.min(axisMax, sum));
  }
  ui.eqTotalDb = totalDb;
  ui.eqAxisMax = axisMax;
  // 选中单段虚线
  ui.svgSel.innerHTML = '';
  var sel = ui.selBand || 0;
  if (bands[sel] && !bands[sel].bypass) {
    var dSel = '';
    for (var x0 = 0; x0 <= W; x0 += 4) {
      var f0 = 20 * Math.pow(1000, x0 / W), y0 = mid - Math.max(-16, Math.min(16, bandDb(sel, f0))) / 15 * amp;
      var yv = Math.max(-axisMax, Math.min(axisMax, bandDb(sel, f0)));
      var y0 = mid - yv / axisMax * amp;
      dSel += (x0 === 0 ? 'M' : 'L') + x0.toFixed(1) + ' ' + y0.toFixed(1) + ' ';
    }
    ui.svgSel.appendChild(mk('path', { d: dSel, fill: 'none', stroke: 'rgba(34,211,238,.55)', 'stroke-width': 1.5, 'stroke-dasharray': '4 4' }));
  }
  // 总曲线
  var d = '';
  for (var x = 0; x <= W; x += 2) {
    var f = 20 * Math.pow(1000, x / W), y = mid - totalDb(f) / axisMax * amp;
    d += (x === 0 ? 'M' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1) + ' ';
  }
  ui.svgCurve.setAttribute('d', d);
  ui.svgCurve.setAttribute('stroke', state.enabled ? '#4fd1c5' : '#7c9298');
  ui.svgCurve.setAttribute('stroke-width', '2');
  // 圆点
  ui.svgDots.innerHTML = '';
  for (var j = 0; j < bands.length; j++) {
    var b = bands[j], bf = Math.max(20, Math.min(20000, b.freq || EQ_FREQS[j]));
    var px = Math.log(bf / 20) / Math.log(1000) * W, py = mid - totalDb(bf) / axisMax * amp;
    var isSel = j === sel, byp = !!b.bypass;
    if (isSel) ui.svgDots.appendChild(mk('circle', { cx: px, cy: py, r: 10, fill: 'rgba(79,209,197,.16)' }));
    ui.svgDots.appendChild(mk('circle', {
      cx: px, cy: py, r: isSel ? 6 : 4.5,
      fill: byp ? '#f28080' : '#131b20',
      stroke: byp ? '#f28080' : (isSel ? '#7be3d8' : '#4fd1c5'),
      'stroke-width': isSel ? 2 : 1.8
    }));
  }
  ui.eqDirty = false;
}
