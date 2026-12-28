// ---------------- UI 基础 ----------------
var ui = { btn: null, panel: null, diag: null, canvas: null, cctx: null, eqCanvas: null, eqc: null,
  raf: null, tab: 'eq', knobs: null, bandCtl: [], binds: [], built: false, eqDirty: true, vizOn: false,
  selBand: 0, presetFilter: '', undo: [], redo: [] };

function el(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
function num(v, d) { return (+v).toFixed(d == null ? 2 : d); }
function fmtHz(f) { return f >= 1000 ? (f / 1000).toFixed(f >= 10000 ? 0 : 1).replace(/\.0$/, '') + 'k' : String(Math.round(f)); }
function fmtDb(v) { return (v > 0 ? '+' : '') + num(v, 1); }
function snapState() { return JSON.stringify({ modules: state.modules, knobs: state.knobs, intensity: state.intensity, preset: state.preset }); }
function pushUndo() { try { ui.undo.push(snapState()); if (ui.undo.length > 40) ui.undo.shift(); ui.redo.length = 0; } catch (e) {} }
function applySnap(s) { try { var o = JSON.parse(s); state.modules = o.modules; state.knobs = o.knobs; state.intensity = o.intensity; state.preset = o.preset; saveStateNow(); applyAll(); syncBands(); syncCtrls(); renderSimple(); updateUI(); drawEQCurve(); } catch (e) {} }
function undoStep() { if (!ui.undo.length) return; pushUndoInto(ui.redo); applySnap(ui.undo.pop()); toast('已撤销', 'ok'); }
function redoStep() { if (!ui.redo.length) return; pushUndoInto(ui.undo); applySnap(ui.redo.pop()); toast('已重做', 'ok'); }
function pushUndoInto(arr) { try { arr.push(snapState()); } catch (e) {} }

// 小标题分组
function group(title) {
  var g = el('div', 'ss-group');
  if (title) g.appendChild(el('div', 'ss-group-h', title));
  return g;
}
// 一行：标签 + 控件 + 数值
function row(label, ctrl, valEl) {
  var r = el('div', 'ss-row2');
  if (label) r.appendChild(el('label', 'ss-lab', label));
  r.appendChild(ctrl);
  if (valEl) r.appendChild(valEl);
  return r;
}
// 滑块（返回 {s,v,set,fmt}）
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
  // 双击复位到默认值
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

// ---------------- 面板骨架 ----------------
function buildPanel() {
  var panel = el('div', 'ss-panel' + (state.open ? '' : ' ss-hidden'));
  panel.id = 'ss-panel';

  // 顶栏：总开关 + 当前预设 + 强度 + 电平 + A/B/撤销/重做/关闭
  var top = el('div', 'ss-top');
  var brand = el('div', 'ss-brand', '声境音效');
  brand.appendChild(el('span', 'ss-brand-sub', 'SONICSCAPE'));
  top.appendChild(brand);

  var pw = el('button', 'ss-btn ss-power', '');
  pw.title = '总开关 (Alt+Shift+S)';
  pw.addEventListener('click', function (e) { e.preventDefault(); toggleEnabled(); });
  ui.pw = pw; top.appendChild(pw);

  var presetSel = el('select', 'ss-sel ss-preset-sel');
  var groups = ['基础'].concat(GROUPS.filter(function (g) { return g !== '基础'; }));
  groups.forEach(function (g) {
    var og = el('optgroup'); og.label = g;
    PRESETS.filter(function (x) { return x.group === g; }).forEach(function (x) {
      var o = el('option', null, x.name); o.value = x.id; og.appendChild(o);
    });
    if (og.children.length) presetSel.appendChild(og);
  });
  presetSel.addEventListener('change', function () { pushUndo(); applyPreset(presetSel.value); });
  ui.presetSel = presetSel; top.appendChild(presetSel);

  var strengthWrap = el('div', 'ss-top-strength');
  strengthWrap.appendChild(el('span', 'ss-lab', '强度'));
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
  meter.appendChild(mbar);
  ui.meterBar = mfill; top.appendChild(meter);
  ui.status = el('div', 'ss-status', ''); top.appendChild(ui.status);

  var acts = el('div', 'ss-acts');
  var undo = el('button', 'ss-btn ss-btn-sm', '↶'); undo.title = '撤销';
  undo.addEventListener('click', function (e) { e.preventDefault(); undoStep(); });
  var redo = el('button', 'ss-btn ss-btn-sm', '↷'); redo.title = '重做';
  redo.addEventListener('click', function (e) { e.preventDefault(); redoStep(); });
  var ab = el('button', 'ss-btn ss-btn-sm', 'A/B'); ab.title = '原音对照';
  ab.addEventListener('click', function (e) { e.preventDefault(); toggleAB(); });
  var smart = el('button', 'ss-btn ss-btn-sm ss-smart', '智能'); smart.title = '智能分析当前曲目并自动配 EQ';
  smart.addEventListener('click', function (e) { e.preventDefault(); toggleSmart(!state.smart); });
  var close = el('button', 'ss-btn ss-close', '×'); close.title = '关闭 (Esc)';
  close.addEventListener('click', function (e) { e.preventDefault(); togglePanel(); });
  acts.appendChild(undo); acts.appendChild(redo); acts.appendChild(ab); acts.appendChild(smart); acts.appendChild(close);
  top.appendChild(acts);
  panel.appendChild(top);

  // 主体：左侧 EQ 主视图常驻，右侧模块标签页
  var body = el('div', 'ss-body');
  var main = el('div', 'ss-main'); ui.main = main;
  var side = el('div', 'ss-side'); ui.side = side;
  var sideTop = el('div', 'ss-side-top'); side.appendChild(sideTop); ui.sideTop = sideTop;

  var eqWrap = el('div', 'ss-eqwrap');
  var eqHead = el('div', 'ss-eqhead');
  eqHead.appendChild(el('span', 'ss-lane-t', '均衡 EQ'));
  var eqScale = el('div', 'ss-eqscale'); ui.eqScale = eqScale;
  eqHead.appendChild(eqScale);
  var eqActions = el('div', 'ss-eqacts');
  var flat = el('button', 'ss-btn ss-btn-sm', '全部归零');
  flat.addEventListener('click', function (e) {
    e.preventDefault(); pushUndo();
    state.modules.eq = { bands: defaultBands() };
    syncBands(); renderSimple(); applyEQ(); updateUI(); drawEQCurve(); saveStateNow();
    toast('EQ 已归零', 'ok');
  });
  eqActions.appendChild(flat);
  eqHead.appendChild(eqActions);
  eqWrap.appendChild(eqHead);

  ui.eqCanvas = el('canvas', 'ss-eqcurve'); ui.eqCanvas.width = 1040; ui.eqCanvas.height = 220;
  eqWrap.appendChild(ui.eqCanvas); ui.eqc = ui.eqCanvas.getContext('2d');
  // Canvas 内部分辨率跟随 CSS 尺寸 × DPR，永远 1:1 不拉伸
  function fitEQCanvas() {
    var r = ui.eqCanvas.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
    if (ui.eqCanvas.width !== w || ui.eqCanvas.height !== h) {
      ui.eqCanvas.width = w; ui.eqCanvas.height = h;
      ui.eqDirty = true; drawEQCurve();
    }
  }
  ui.fitEQCanvas = fitEQCanvas;
  if (window.ResizeObserver) new ResizeObserver(fitEQCanvas).observe(ui.eqCanvas);
  window.addEventListener('resize', fitEQCanvas);
  setTimeout(fitEQCanvas, 100); setTimeout(fitEQCanvas, 500);
  bindEQDrag();

  var bandsBar = el('div', 'ss-bands'); eqWrap.appendChild(bandsBar); ui.bandsBox = bandsBar;
  ui.bandCtl = [];
  state.modules.eq.bands.forEach(function (b0, i) {
    function band() {
      var bands = state.modules.eq && state.modules.eq.bands;
      if (!bands || !bands[i]) { state.modules.eq = { bands: defaultBands() }; bands = state.modules.eq.bands; }
      return bands[i];
    }
    var col = el('div', 'ss-band');
    col.setAttribute('data-idx', i);
    var numEl = el('div', 'ss-band-n', 'B' + (i + 1));
    var hz = el('div', 'ss-band-hz', fmtHz(b0.freq));
    var hzInp = el('input', 'ss-band-hzi'); hzInp.type = 'text'; hzInp.value = Math.round(b0.freq);
    hzInp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { var v = clamp(parseFloat(hzInp.value) || b0.freq, 20, 20000); pushUndo(); band().freq = v; hz.textContent = fmtHz(v); applyEQ(); hzInp.blur(); }
      if (e.key === 'Escape') hzInp.blur();
    });
    hz.addEventListener('dblclick', function () { hz.style.display = 'none'; hzInp.style.display = 'block'; hzInp.focus(); hzInp.select(); });
    hzInp.addEventListener('blur', function () { hzInp.style.display = 'none'; hz.style.display = 'block'; });
    hzInp.style.display = 'none';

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
    var dot = el('button', 'ss-band-dot'); dot.title = '单击旁路/启用该段';
    dot.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      pushUndo(); band().bypass = !band().bypass; applyEQ(); syncBands(); drawEQCurve(); saveStateNow();
      toast(band().bypass ? ('B' + (i+1) + ' 已旁路') : ('B' + (i+1) + ' 已启用'), 'ok');
    });
    col.appendChild(numEl); col.appendChild(dot); col.appendChild(hz); col.appendChild(hzInp);
    col.appendChild(sliderWrap); col.appendChild(gv); col.appendChild(qv);
    col.addEventListener('click', function (e) { if (e.target !== dot && e.target !== hzInp) selectBand(i); });
    bandsBar.appendChild(col);
    ui.bandCtl.push({ col: col, gain: gs, gv: gv, hz: hz, hzInp: hzInp, qv: qv, dot: dot, idx: i });
  });
  main.appendChild(eqWrap);

  // 选中频段控制条
  var bandBar = el('div', 'ss-bandbar'); ui.bandBar = bandBar;
  var bbTitle = el('span', 'ss-bandbar-t', '选中频段'); ui.bbTitle = bbTitle; bandBar.appendChild(bbTitle);
  var bbType = select([
    { value: 'peaking', label: '峰值' }, { value: 'lowshelf', label: '低架' }, { value: 'highshelf', label: '高架' },
    { value: 'lowpass', label: '低通' }, { value: 'highpass', label: '高通' }
  ], 'peaking', function (v) { var b = curBand(); b.type = v; applyEQ(); });
  bbType.addEventListener('change', function () { syncBandFromBar(); applyEQ(); });
  ui.bbType = bbType; bandBar.appendChild(bbType);
  function syncBandFromBar() {
    var b = curBand();
    var c = ui.bandCtl[ui.selBand];
    if (c) {
      c.gain.value = b.gain; c.gv.textContent = fmtDb(b.gain) + 'dB';
      c.hz.textContent = fmtHz(b.freq); c.hzInp.value = Math.round(b.freq);
      c.qv.textContent = 'Q ' + num(b.q, 1);
    }
    ui.eqDirty = true; drawEQCurve();
  }
  var bbFreq = slider(20, 20000, 1, 1000, function (v) { curBand().freq = v; syncBandFromBar(); applyEQ(); }, function (x) { return fmtHz(x); });
  var bbGain = slider(-15, 15, 0.5, 0, function (v) { curBand().gain = v; syncBandFromBar(); applyEQ(); }, function (x) { return fmtDb(x) + 'dB'; });
  var bbQ = slider(0.1, 10, 0.1, 1, function (v) { curBand().q = v; syncBandFromBar(); applyEQ(); }, function (x) { return num(x, 1); });
  [['频率', bbFreq], ['增益', bbGain], ['Q', bbQ]].forEach(function (x) {
    var w = el('div', 'ss-bandbar-c'); w.appendChild(el('span', 'ss-bandbar-l', x[0])); w.appendChild(x[1].s); w.appendChild(x[1].v);
    bandBar.appendChild(w);
  });
  ui.bb = { type: bbType, freq: bbFreq, gain: bbGain, q: bbQ };
  main.appendChild(bandBar);

  // 右栏：标签 + 页面
  var adv = el('div', 'ss-advanced'); ui.advanced = adv;
  var tabs = el('div', 'ss-tabs');
  [['hero', '快捷'], ['dyn', '动态'], ['space', '混响'], ['stereo', '声场'], ['io', '输入输出'], ['lib', '预设库']].forEach(function (t) {
    var b = el('button', 'ss-tab', t[1]); b.setAttribute('data-tab', t[0]);
    b.addEventListener('click', function (e) { e.preventDefault(); switchTab(t[0]); });
    tabs.appendChild(b);
  });
  adv.appendChild(tabs);
  var pages = el('div', 'ss-pages'); ui.pages = pages; adv.appendChild(pages);
  side.appendChild(adv);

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
  ui.selBand = clamp(i | 0, 0, 9);
  var b = curBand();
  for (var j = 0; j < ui.bandCtl.length; j++) ui.bandCtl[j].col.classList.toggle('ss-sel', j === ui.selBand);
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

// 控件回读：任何改动后把所有界面数值同步成 state 里的真实值
function bindCtl(getFn, setFn) { ui.binds.push({ g: getFn, s: setFn }); return setFn; }
function syncUI() {
  if (ui.syncing) return;
  ui.syncing = true;
  try {
    for (var i = 0; i < ui.binds.length; i++) {
      try { var b = ui.binds[i]; b.s(b.g()); } catch (e) {}
    }
    if (ui.presetSel) ui.presetSel.value = state.preset;
    if (ui.strength) { ui.strength.value = state.intensity; if (ui.strengthV) ui.strengthV.textContent = state.intensity + '%'; }
    if (ui.bb) selectBand(ui.selBand);
    renderSimple();
    refreshPresetList();
    if (ui.status) {
      var nm = state.preset === 'smart' ? '智能调音' : (state.preset.indexOf('user:') === 0 ? state.preset.slice(5) : (state.preset === 'imported' ? '导入配置' : findPreset(state.preset).name));
      ui.status.textContent = (state.enabled ? '● 开启' : '○ 已关闭 · 调参自动开启') + ' · ' + nm + ' · 强度 ' + state.intensity + '%' + (state.smart ? ' · 智能' : '') + (state.ab ? ' · B' : '');
    }
    if (ui.pw) { ui.pw.textContent = state.enabled ? '● 已启用' : '○ 已停用'; ui.pw.classList.toggle('ss-on', state.enabled); ui.pw.classList.toggle('ss-off', !state.enabled); }
    if (ui.btn) ui.btn.classList.toggle('ss-on', state.enabled);
  } finally { ui.syncing = false; }
}
function syncCtrls() { syncUI(); }
