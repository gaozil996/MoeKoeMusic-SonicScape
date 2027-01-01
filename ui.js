/* ==========================================================================
   声境音效 SonicScape — 独立 UI 构建与渲染
   所有 DOM 结构、矢量曲线、交互回读集中在此，音频引擎不碰界面。
   ========================================================================== */

var ui = { btn: null, panel: null, diag: null, eqCanvas: null, eqc: null,
  raf: null, tab: 'hero', bandCtl: [], binds: [], eqDirty: true,
  selBand: 0, presetFilter: '', undo: [], redo: [], syncing: false,
  fitEQCanvas: null, eqScale: null, _drawT: 0, _specT: 0, _presetKey: '' };

function el(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
function num(v, d) { return (+v).toFixed(d == null ? 2 : d); }
function fmtHz(f) { return f >= 1000 ? (f / 1000).toFixed(f >= 10000 ? 0 : 1).replace(/\.0$/, '') + 'k' : String(Math.round(f)); }
function fmtDb(v) { return (v > 0 ? '+' : '') + num(v, 1); }

// 直接输入字符的解析：频率支持 2k / 2.5k / 20000，增益支持 +3 / -2.5 / 3dB，Q 支持小数
function parseHzText(raw) {
  var s = String(raw || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!s) return null;
  var m = s.match(/^([+-]?\d+(?:\.\d+)?)\s*(k|khz|hz)?$/);
  if (!m) return null;
  var v = parseFloat(m[1]);
  if (!isFinite(v)) return null;
  if (m[2] === 'k' || m[2] === 'khz') v *= 1000;
  if (v < 20 || v > 20000) return null;
  return Math.round(v * 100) / 100;
}
function parseDbText(raw) {
  var s = String(raw || '').trim().toLowerCase().replace(/db|分贝|\s+/g, '');
  if (!s || !/^[+-]?\d+(?:\.\d+)?$/.test(s)) return null;
  var v = parseFloat(s);
  if (!isFinite(v)) return null;
  if (v < -15 || v > 15) return null;
  return Math.round(v * 10) / 10;
}
function parseQText(raw) {
  var s = String(raw || '').trim().replace(/\s+/g, '');
  if (!s || !/^\d+(?:\.\d+)?$/.test(s)) return null;
  var v = parseFloat(s);
  if (!isFinite(v) || v < 0.1 || v > 10) return null;
  return Math.round(v * 100) / 100;
}

function snapState() { return JSON.stringify({ modules: state.modules, knobs: state.knobs, intensity: state.intensity, preset: state.preset }); }
function pushUndo() { try { ui.undo.push(snapState()); if (ui.undo.length > 40) ui.undo.shift(); ui.redo.length = 0; } catch (e) {} }
function pushUndoInto(arr) { try { arr.push(snapState()); } catch (e) {} }
function applySnap(s) {
  try {
    var o = JSON.parse(s);
    state.modules = o.modules; state.knobs = o.knobs; state.intensity = o.intensity; state.preset = o.preset;
    saveStateNow(); applyAll(); syncBands(); syncUI(); scheduleDraw();
  } catch (e) {}
}
function undoStep() { if (!ui.undo.length) return; pushUndoInto(ui.redo); applySnap(ui.undo.pop()); toast('已撤销', 'ok'); }
function redoStep() { if (!ui.redo.length) return; pushUndoInto(ui.undo); applySnap(ui.redo.pop()); toast('已重做', 'ok'); }

/* ── 基础控件 ─────────────────────────────────────────────────────────── */
function group(title, tip) {
  var g = el('div', 'ss-group');
  if (title) {
    var h = el('div', 'ss-group-h');
    // 锚点只包住标题文字，不占整条横线，提示才能精准落在文字旁边
    var ht = el('span', tip ? 'ss-tip-anchor' : '', title);
    if (tip) ht.setAttribute('data-tip', tip);
    h.appendChild(ht); g.appendChild(h);
  }
  return g;
}
function row(label, ctrl, valEl, tipText) {
  var r = el('div', 'ss-row2');
  if (label) {
    var l = el('label', 'ss-lab', label);
    var tip = tipText || (typeof TIPS !== 'undefined' && TIPS[label]) || '';
    if (tip) {
      // 行内提示挂在标签文字上，不覆盖同一行的滑块或下拉框
      var lw = el('span', 'ss-tip-anchor', label);
      lw.setAttribute('data-tip', tip);
      l.innerHTML = ''; l.appendChild(lw);
    }
    r.appendChild(l);
  }
  r.appendChild(ctrl);
  if (valEl) r.appendChild(valEl);
  return r;
}
// 液面填充：按当前值在轨道下画一段青色实体液面，配基准刻度线；两层都走内联 background，轨道本身保持半透明
function paintFill(s) {
  if (!s || s.type !== 'range') return;
  var min = parseFloat(s.min), max = parseFloat(s.max), v = parseFloat(s.value);
  if (!isFinite(min)) min = 0; if (!isFinite(max)) max = 100; if (!isFinite(v)) v = min;
  var p = max > min ? Math.max(0, Math.min(100, (v - min) / (max - min) * 100)) : 0;
  var ps = p.toFixed(2) + '%';
  var pct = s._pct || '50%';
  if (s._fillP === ps && s._fillB === pct) return;
  s._fillP = ps; s._fillB = pct;
  if (!s._paintStatic) {
    s._paintStatic = 1;
    s.style.backgroundSize = '100% 8px, 100% 5px';
    s.style.backgroundPosition = '0 center, 0 center';
    s.style.backgroundRepeat = 'no-repeat, no-repeat';
  }
  s.style.backgroundImage =
    'linear-gradient(90deg, transparent calc(' + pct + ' - 1px), rgba(228,255,251,.92) calc(' + pct + ' - 1px), rgba(228,255,251,.92) calc(' + pct + ' + 1px), transparent calc(' + pct + ' + 1px)),' +
    'linear-gradient(90deg, rgba(104,236,223,.96) 0, rgba(104,236,223,.96) ' + ps + ', rgba(255,255,255,.15) ' + ps + ', rgba(255,255,255,.15) 100%)';
}
// 基准刻度：Chromium 的 range 只认内联 background-image，样式表里的会被忽略，所以由这里补内联
function paintBase(s, pct) {
  if (s._basePct !== pct) { s._basePct = pct; s._pct = pct; s.style.setProperty('--base', pct); }
  // 宿主 html.dark input 会给所有输入框刷黑底和灰边，滑块自己透明掉；只需写一次
  if (!s._baseStyle) {
    s._baseStyle = 1;
    s.style.backgroundColor = 'transparent';
    s.style.border = '0';
  }
  paintFill(s);
}
// 滑块：自带基准线（--base 画在轨道上），双击回基准值
function slider(min, max, step, val, onInput, fmt, def, tip) {
  var s = el('input', 'ss-rng'); s.type = 'range'; s.min = min; s.max = max; s.step = step; s.value = val;
  var v = el('span', 'ss-val', '');
  var f = fmt || function (x) { return num(x); };
  v.textContent = f(val);
  var d = (def === undefined || def === null) ? (min <= 0 && max >= 0 ? 0 : min) : def;
  d = Math.max(min, Math.min(max, d));
  s.setAttribute('data-def', d);
  paintBase(s, ((d - min) / (max - min) * 100).toFixed(2) + '%');
  s.title = '基准 ' + f(d) + ' · 双击复位';
  var shownX = val, lastTextT = 0;
  s.addEventListener('pointerdown', pushUndo);
  s.addEventListener('pointerdown', function () { s.classList.add('ss-flash'); }, true);
  s.addEventListener('input', function () {
    paintFill(s);
    var x = parseFloat(s.value); shownX = x;
    // 数字读数限制在约 20Hz，拖动时仍然每帧填充轨道，但不让每帧改文字触发整页重排
    var nowT = performance.now();
    if (!v._hasText || nowT - lastTextT > 44) { lastTextT = nowT; v._hasText = 1; v.textContent = f(x); }
    else if (!v._trail) v._trail = setTimeout(function () { v._trail = 0; v.textContent = f(shownX); }, 48);
    onInput(x);
    scheduleSyncUI(); saveState();
  });
  s.addEventListener('change', function () {
    v.textContent = f(shownX);
    s.classList.remove('ss-flash');
    saveState(); if (s.blur) s.blur();
  });
  s.addEventListener('dblclick', function () {
    pushUndo(); s.value = d; shownX = d; paintFill(s); v.textContent = f(d); onInput(d); syncUI(); saveStateNow(); toast('已复位到基准');
    s.classList.remove('ss-pop'); void s.offsetWidth; s.classList.add('ss-pop');
    setTimeout(function () { s.classList.remove('ss-pop'); }, 900);
  });
  return { s: s, v: v, wrap: row('', s, v, tip), set: function (x) { if (parseFloat(s.value) !== x) { s.value = x; paintFill(s); var tx = f(x); if (v.textContent !== tx) v.textContent = tx; } else paintFill(s); }, fmt: f, refresh: function () { v.textContent = f(shownX); } };
}
// 行内数值输入：点一下数值即可打字，回车/失焦生效，Esc 取消
function inlineNum(display, input, parse, commit, fmtText) {
  var settled = true;
  function open() {
    input.value = fmtText();
    settled = false;
    display.style.display = 'none'; input.style.display = 'block';
    try { input.focus(); input.select(); } catch (e) {}
  }
  // settled=true 表示这次编辑已经提交或取消，随后隐藏输入框触发的 blur 不再重复提交
  function close(ok) {
    if (settled) return;
    settled = true;
    var raw = input.value;
    input.style.display = 'none'; display.style.display = '';
    if (ok) {
      var v = parse(raw);
      if (v != null) { pushUndo(); commit(v); }
      else toast('输入无效，范围要合规', 'off');
    }
  }
  display.addEventListener('click', function (e) { e.stopPropagation(); open(); });
  input.addEventListener('click', function (e) { e.stopPropagation(); });
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); close(true); input.blur(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); input.blur(); }
    e.stopPropagation();
  });
  input.addEventListener('blur', function () { close(true); });
  return { open: open };
}
function select(options, val, onChange, tip) {
  var s = el('select', 'ss-sel');
  for (var i = 0; i < options.length; i++) { var o = el('option', null, options[i].label); o.value = options[i].value; s.appendChild(o); }
  s.value = val;
  s.addEventListener('change', function () { pushUndo(); onChange(s.value); syncUI(); saveState(); if (s.blur) s.blur(); });
  return s;
}
function check(label, checked, onChange, tip) {
  var w = el('label', 'ss-check');
  var c = el('input'); c.type = 'checkbox'; c.checked = !!checked;
  c.addEventListener('change', function () { pushUndo(); onChange(c.checked); syncUI(); saveState(); if (c.blur) c.blur(); });
  w.appendChild(c); w.appendChild(document.createTextNode(' ' + label));
  return { wrap: w, set: function (x) { c.checked = !!x; } };
}
// 拖动滑块时把整套界面同步合并到下一帧，输入事件再密也只在 rAF 里刷一次
function scheduleSyncUI() {
  if (ui._syncRaf) return;
  ui._syncRaf = requestAnimationFrame(function () { ui._syncRaf = 0; syncUI(); });
}
// 快捷旋钮低音/亮度拖动只影响自身读数与量条，走轻量同步，不每帧扫全界面控件
function scheduleSimpleUI() {
  if (ui._simpleRaf) return;
  ui._simpleRaf = requestAnimationFrame(function () { ui._simpleRaf = 0; renderSimple(); });
}
// 让曲线重绘合并到下一帧，绘制由渲染循环按帧统一调度，拖动时不重复排队
function scheduleDraw() {
  ui.eqDirty = true;
  if (typeof kickLoop === 'function' && state.open) kickLoop();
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
  brand.classList.add('ss-tip-anchor');
  brand.setAttribute('data-tip', '声境音效 SonicScape · 实时音效链，点击右上角 × 或按 Esc 关闭面板');
  top.appendChild(brand);
  top.appendChild(el('div', 'ss-div'));

  var pw = el('button', 'ss-btn ss-power', '');
  pw.appendChild(el('span', 'ss-pip'));
  pw.appendChild(el('span', null, ''));
  pw.title = '总开关 (Alt+Shift+S)';
  pw.addEventListener('click', function (e) { e.preventDefault(); toggleEnabled(); });
  ui.pw = pw; top.appendChild(pw);

  var presetSel = el('select', 'ss-sel ss-preset-sel'); presetSel.setAttribute('aria-label', '预设');
  ['基础'].concat(GROUPS.filter(function (g) { return g !== '基础'; })).forEach(function (g) {
    var og = el('optgroup'); og.label = g;
    PRESETS.filter(function (x) { return x.group === g; }).forEach(function (x) {
      var o = el('option', null, x.name); o.value = x.id; og.appendChild(o);
    });
    if (og.children.length) presetSel.appendChild(og);
  });
  presetSel.addEventListener('change', function () { pushUndo(); applyPreset(presetSel.value); if (presetSel.blur) presetSel.blur(); });
  ui.presetSel = presetSel; top.appendChild(presetSel);

  var strengthWrap = el('div', 'ss-top-strength');
  var stLab = el('label', 'ss-lab ss-tip-anchor', '强度');
  stLab.setAttribute('data-tip', '强度：总效果量。100% 是预设设计值，调低整体变淡，调到 0 近似原音');
  strengthWrap.appendChild(stLab);
  var st = el('input', 'ss-rng'); st.type = 'range'; st.min = 0; st.max = 100; st.step = 1; st.value = state.intensity;
  st.setAttribute('data-def', 100);
  paintBase(st, '100%');
  st.title = '基准 100% · 双击复位';
  var stv = el('span', 'ss-val', state.intensity + '%');
  st.addEventListener('pointerdown', pushUndo);
  st.addEventListener('input', function () {
    state.intensity = parseFloat(st.value); stv.textContent = st.value + '%'; paintFill(st);
    applyEQ(); applyKnobs(); applyExcite(); ui.eqDirty = true; scheduleDraw(); saveState();
  });
  st.addEventListener('change', function () { syncUI(); if (st.blur) st.blur(); });
  st.addEventListener('dblclick', function () { pushUndo(); st.value = 100; paintFill(st); stv.textContent = '100%'; state.intensity = 100; applyEQ(); applyKnobs(); applyExcite(); scheduleDraw(); saveStateNow(); toast('强度已复位到 100%'); });
  strengthWrap.appendChild(st); strengthWrap.appendChild(stv);
  ui.strength = st; ui.strengthV = stv; top.appendChild(strengthWrap);

  var meter = el('div', 'ss-top-meter');
  meter.appendChild(el('span', 'ss-lab', '电平'));
  var mbar = el('div', 'ss-meter'); var mfill = el('div', 'ss-meter-bar'); mbar.appendChild(mfill);
  var mpeak = el('div', 'ss-meter-peak'); mbar.appendChild(mpeak); ui.meterPeak = mpeak;
  meter.appendChild(mbar); ui.meterBar = mfill; top.appendChild(meter);
  top.appendChild(el('div', 'ss-div'));
  ui.status = el('div', 'ss-status', '');
  top.appendChild(ui.status);

  var acts = el('div', 'ss-acts');
  var actPill = el('span', 'ss-act-pill'); acts.appendChild(actPill); ui.actPill = actPill;
  function actBtn(txt, title, fn, cls) {
    var b = el('button', 'ss-btn ss-btn-sm' + (cls ? ' ' + cls : ''), txt); b.title = title;
    b.addEventListener('click', function (e) { e.preventDefault(); fn(); });
    acts.appendChild(b); return b;
  }
  actBtn('↶', '撤销', undoStep, 'ss-btn-icon');
  actBtn('↷', '重做', redoStep, 'ss-btn-icon');
  actBtn('A/B', '原音对照', toggleAB, '');
  ui.smartBtn = actBtn('智能', '智能分析当前曲目', function () { toggleSmart(!state.smart); }, 'ss-smart');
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
  var eqTitle = el('span', 'ss-lane-t ss-tip-anchor', '均衡 EQ'); eqTitle.setAttribute('data-tip', '拖动圆点改频率与增益，点数字直接输入，双击滑块回基准线'); eqHead.appendChild(eqTitle);
  var eqMeta = el('div', 'ss-eqmeta', '20 Hz — 20 kHz · ±15 dB'); ui.eqMeta = eqMeta;
  eqHead.appendChild(eqMeta);
  var eqActions = el('div', 'ss-eqacts');
  var flat = el('button', 'ss-btn ss-btn-sm', '全部归零');
  flat.addEventListener('click', function (e) {
    e.preventDefault(); pushUndo();
    state.modules.eq = { bands: defaultBands() };
    syncBands(); renderSimple(); applyEQ(); updateUI(); scheduleDraw(); saveStateNow();
    toast('EQ 已归零', 'ok');
  });
  eqActions.appendChild(flat); eqHead.appendChild(eqActions);
  eqWrap.appendChild(eqHead);

  // 矢量 SVG 曲线（viewBox 跟随容器尺寸，任何缩放下线宽和文字都锐利）
  var frame = el('div', 'ss-eqframe'); ui.eqFrame = frame;
  var NS = 'http://www.w3.org/2000/svg';
  // 背景频谱改走 Canvas，每帧一次 clearRect 加 144 次 fillRect，比改 144 个 SVG 节点轻得多
  var specCv = el('canvas', 'ss-spec');
  specCv.width = 800; specCv.height = 300;
  frame.appendChild(specCv); ui.specCanvas = specCv; ui.specCtx = null;
  var svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'ss-eqcurve'); svg.setAttribute('preserveAspectRatio', 'none');
  frame.appendChild(svg);
  // EQ 画布十字准星与频率读数：只在鼠标悬停画布时出现，跟随指针显示当前频率与响应值
  var cross = el('span', 'ss-eqcross'); ui.eqCross = cross;
  cross.appendChild(el('i', 'ss-eqcross-v')); cross.appendChild(el('i', 'ss-eqcross-h'));
  var crossChip = el('span', 'ss-eqchip', ''); ui.eqChip = crossChip; cross.appendChild(crossChip);
  frame.appendChild(cross);
  eqWrap.appendChild(frame);
  ui.eqCanvas = svg;
  ui.svg = svg;
  ui.svgNS = NS;
  ui.canvas = svg; ui.cctx = null;
  function svgEl(name, attrs) { var n = document.createElementNS(NS, name); for (var k in attrs) n.setAttribute(k, attrs[k]); return n; }
  ui.svgEl = svgEl;
  ui.svgGrid = svgEl('g', {}); ui.svgSel = svgEl('g', {});
  ui.svgCurve = svgEl('path', { fill: 'none', stroke: '#6ee7db', 'stroke-width': '2.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  ui.svgDots = svgEl('g', {});
  // 曲线下方的柔光池、加宽的外发光描边、选中频段的竖直游标
  ui.svgArea = svgEl('path', { fill: 'rgba(90,216,204,.05)', stroke: 'none' });
  ui.svgGlow = svgEl('path', { fill: 'none', stroke: 'rgba(90,216,204,.20)', 'stroke-width': '7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  ui.svgGuide = svgEl('g', { class: 'ss-guide' });
  svg.appendChild(ui.svgGrid);
  svg.appendChild(ui.svgArea); svg.appendChild(ui.svgSel);
  svg.appendChild(ui.svgGlow); svg.appendChild(ui.svgGuide);
  svg.appendChild(ui.svgCurve); svg.appendChild(ui.svgDots);
  // SVG 尺寸跟随 CSS，viewBox 用真实 CSS 像素
  function fitEQCanvas() {
    var r = svg.getBoundingClientRect();
    var w = Math.max(100, Math.round(r.width)), h = Math.max(80, Math.round(r.height));
    if (w <= 0 || h <= 0) return;
    if (ui._vbW !== w || ui._vbH !== h) {
      ui._vbW = w; ui._vbH = h;
      svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
      ui.eqDirty = true; if (state.open) drawEQCurve();
    }
  }
  ui.fitEQCanvas = fitEQCanvas;
  if (window.ResizeObserver) new ResizeObserver(fitEQCanvas).observe(svg);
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
  col.appendChild(el('span', 'ss-topline'));
    col.appendChild(el('div', 'ss-band-n', 'B' + (i + 1)));
    var dot = el('button', 'ss-band-dot'); dot.title = '单击旁路/启用该段';
    dot.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      pushUndo(); band().bypass = !band().bypass; applyEQ(); syncBands(); scheduleDraw(); saveStateNow();
      toast(band().bypass ? ('B' + (i+1) + ' 已旁路') : ('B' + (i+1) + ' 已启用'), 'ok');
    });
    var hz = el('div', 'ss-band-hz', fmtHz(b0.freq)); hz.title = '点击直接输入频率 (20–20000 Hz，可用 2k)';
    var hzInp = el('input', 'ss-band-hzi'); hzInp.type = 'text'; hzInp.value = Math.round(b0.freq); hzInp.style.display = 'none';
    hzInp.spellcheck = false;
    var hzEdit = inlineNum(hz, hzInp, parseHzText, function (v) {
      var b = band(); b.freq = clamp(v, 20, 20000);
      applyEQ(); syncBands(); selectBand(i); saveStateNow();
    }, function () { return String(Math.round(band().freq)); });
    hzInp.addEventListener('keydown', function (e) { e.stopPropagation(); });

    var sliderWrap = el('div', 'ss-band-v');
    var gs = el('input', 'ss-rng ss-band-rng'); gs.type = 'range'; gs.min = -15; gs.max = 15; gs.step = 0.1; gs.value = b0.gain;
    gs.setAttribute('data-def', 0);
    gs.style.setProperty('--base', '50%');
    gs.title = '基准 0.0dB · 双击复位';
    var bandShownG = b0.gain, bandTextT = 0;
    gs.addEventListener('pointerdown', function () { selectBand(i); pushUndo(); gs.classList.add('ss-flash'); });
    function bandGainText(force) {
      var tx = fmtDb(bandShownG) + 'dB';
      if (!force && gv.textContent !== tx) {
        var nT = performance.now();
        if (nT - bandTextT <= 44) {
          if (!gv._trail) gv._trail = setTimeout(function () { gv._trail = 0; bandGainText(true); }, 48);
          return;
        }
        bandTextT = nT;
      }
      if (gv.textContent !== tx) gv.textContent = tx;
    }
    gs.addEventListener('input', function () {
      paintFill(gs);
      var b = band(); b.gain = parseFloat(gs.value); bandShownG = b.gain; bandGainText(false);
      if (ui.selBand === i && ui.bb) ui.bb.gain.set(b.gain);
      applyEQ(); scheduleDraw();
    });
    gs.addEventListener('change', function () { bandGainText(true); gs.classList.remove('ss-flash'); saveState(); if (gs.blur) gs.blur(); });
    gs.addEventListener('dblclick', function () { pushUndo(); band().gain = 0; gs.value = 0; gv.textContent = '0.0dB'; applyEQ(); syncBands(); saveStateNow(); });
    sliderWrap.appendChild(gs);
    var gv = el('div', 'ss-band-vl', fmtDb(b0.gain) + 'dB'); gv.title = '点击直接输入增益 (-15~+15 dB)';
    var gi = el('input', 'ss-band-hzi'); gi.type = 'text'; gi.style.display = 'none'; gi.spellcheck = false;
    inlineNum(gv, gi, parseDbText, function (v) {
      var b = band(); b.gain = clamp(v, -15, 15); gs.value = b.gain;
      applyEQ(); syncBands(); selectBand(i); saveStateNow();
    }, function () { return fmtDb(band().gain); });
    var qv = el('div', 'ss-band-q', 'Q ' + num(b0.q, 1)); qv.title = '点击直接输入 Q (0.1~10)';
    var qi = el('input', 'ss-band-hzi'); qi.type = 'text'; qi.style.display = 'none'; qi.spellcheck = false;
    inlineNum(qv, qi, parseQText, function (v) {
      var b = band(); b.q = clamp(v, 0.1, 10);
      applyEQ(); syncBands(); selectBand(i); saveStateNow();
    }, function () { return num(band().q, 1); });
    col.appendChild(dot); col.appendChild(hz); col.appendChild(hzInp);
    col.appendChild(sliderWrap); col.appendChild(gv); col.appendChild(gi); col.appendChild(qv); col.appendChild(qi);
    col.addEventListener('click', function (e) { if (e.target !== dot && e.target !== hzInp && e.target !== gi && e.target !== qi) selectBand(i); });
    bandsBar.appendChild(col);
    ui.bandCtl.push({ col: col, gain: gs, gv: gv, hz: hz, hzInp: hzInp, qv: qv, dot: dot, idx: i, gi: gi, qi: qi });
  });
  main.appendChild(eqWrap);

  // 选中频段控制条
  var bandBar = el('div', 'ss-bandbar'); ui.bandBar = bandBar; bandBar.appendChild(el('span', 'ss-topline'));
  ui.bbTitle = el('span', 'ss-bandbar-t ss-tip-anchor', 'B1'); bandBar.appendChild(ui.bbTitle);
  function syncBandFromBar() {
    var b = curBand(), c = ui.bandCtl[ui.selBand];
    if (c) {
      c.gain.value = b.gain; c.gv.textContent = fmtDb(b.gain) + 'dB';
      c.hz.textContent = fmtHz(b.freq); c.hzInp.value = Math.round(b.freq);
      c.qv.textContent = 'Q ' + num(b.q, 1);
      if (c.gi) c.gi.value = fmtDb(b.gain);
      if (c.qi) c.qi.value = num(b.q, 1);
      c.col.classList.toggle('ss-bypass', !!b.bypass);
    }
    ui.eqDirty = true; scheduleDraw();
  }
  var bbType = select([
    { value: 'peaking', label: '峰值' }, { value: 'lowshelf', label: '低架' }, { value: 'highshelf', label: '高架' },
    { value: 'lowpass', label: '低通' }, { value: 'highpass', label: '高通' }
  ], 'peaking', function (v) { curBand().type = v; syncBandFromBar(); applyEQ(); });
  ui.bbType = bbType; bandBar.appendChild(bbType);

  var bbFreq = slider(20, 20000, 1, 1000, function (v) { curBand().freq = v; syncBandFromBar(); applyEQ(); }, function (x) { return fmtHz(x); }, EQ_FREQS[0]);
  var bbGain = slider(-15, 15, 0.5, 0, function (v) { curBand().gain = v; syncBandFromBar(); applyEQ(); }, function (x) { return fmtDb(x) + 'dB'; }, 0);
  var bbQ = slider(0.1, 10, 0.1, 1, function (v) { curBand().q = v; syncBandFromBar(); applyEQ(); }, function (x) { return num(x, 1); }, 1);
  function numInp(initial, parse, commit, fmtText, tip, cls) {
    var inp = el('input', 'ss-numin' + (cls ? ' ' + cls : '')); inp.type = 'text'; inp.value = initial; inp.spellcheck = false;
    // settled=true 表示这次编辑已经提交或取消，随后的 blur 不再重复提交
    var settled = true;
    function apply() {
      if (settled) return;
      settled = true;
      var v = parse(inp.value);
      if (v == null) { inp.value = fmtText(); toast('输入无效，检查范围', 'off'); }
      else { pushUndo(); commit(v); }
      inp.classList.remove('ss-editing');
    }
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); apply(); inp.blur(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); settled = true; inp.value = fmtText(); inp.classList.remove('ss-editing'); inp.blur(); }
      e.stopPropagation();
    });
    inp.addEventListener('input', function () { settled = false; });
    inp.addEventListener('focus', function () { settled = false; inp.classList.add('ss-editing'); inp.select(); });
    inp.addEventListener('blur', function () { apply(); inp.classList.remove('ss-editing'); });
    return inp;
  }
  var bbFreqIn = numInp(fmtHz(1000), parseHzText, function (v) { curBand().freq = v; syncBandFromBar(); applyEQ(); syncBands(); saveStateNow(); }, function () { return fmtHz(curBand().freq); }, '频率输入框：输入 200、2.5k、16000 之类，回车生效', 'ss-numin-hz');
  var bbGainIn = numInp(fmtDb(0), parseDbText, function (v) { curBand().gain = v; syncBandFromBar(); applyEQ(); syncBands(); saveStateNow(); }, function () { return fmtDb(curBand().gain); }, '增益输入框：-15 到 +15 dB，回车生效', 'ss-numin-db');
  var bbQIn = numInp(num(1, 1), parseQText, function (v) { curBand().q = v; syncBandFromBar(); applyEQ(); syncBands(); saveStateNow(); }, function () { return num(curBand().q, 1); }, 'Q 输入框：0.1 到 10，回车生效', 'ss-numin-q');
  ui.bbFreqIn = bbFreqIn; ui.bbGainIn = bbGainIn; ui.bbQIn = bbQIn;
  [['频率', bbFreq, bbFreqIn], ['增益', bbGain, bbGainIn], ['Q', bbQ, bbQIn]].forEach(function (x) {
    var w = el('div', 'ss-bandbar-c'); w.appendChild(el('span', 'ss-bandbar-l', x[0])); w.appendChild(x[1].s); w.appendChild(x[1].v); w.appendChild(x[2]);
    bandBar.appendChild(w);
  });
  ui.bb = { type: bbType, freq: bbFreq, gain: bbGain, q: bbQ };
  main.appendChild(bandBar);

  // 右栏：纯标签页，预设库归入「预设库」标签，顶栏下拉随时切换
  var adv = el('div', 'ss-advanced'); ui.advanced = adv; side.appendChild(adv);
  var tabs = el('div', 'ss-tabs'); ui.tabsEl = tabs;
  // 选中标签背后那块会滑动的着色玻璃胶囊，切换标签时从旧位置滑到新位置
  var tabPill = el('span', 'ss-tab-pill'); tabs.appendChild(tabPill); ui.tabPill = tabPill;
  [['hero', '快捷', '快捷页：低音、亮度、声场、混响四个最常用旋钮，以及智能响度'], ['dyn', '动态', '动态页：激励/饱和与压缩器'], ['space', '混响', '混响页：卷积混响空间与湿度、预延时、尺寸'], ['stereo', '声场', '声场页：中侧宽度、低音谐波增强、耳机交叉馈送'], ['io', '输入输出', '输入输出页：响度自动匹配、输入增益、输出增益'], ['lib', '预设库', '预设库：31 套内置预设、我的预设、配置导入导出、AutoEQ 耳机校正']].forEach(function (t) {
    var b = el('button', 'ss-tab', t[1]); b.setAttribute('data-tab', t[0]); if (t[2]) b.title = t[2];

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
// 选中频段条的数值回读：只同步当前段的频率/增益/Q，不碰十张卡的选中态与全局重绘
function syncBandBar() {
  var b = curBand();
  var key = (ui.selBand | 0) + '|' + b.freq + '|' + b.gain + '|' + b.q + '|' + (b.type || 'peaking');
  if (ui._bbKey === key) return;
  ui._bbKey = key;
  if (ui.bbTitle) {
    var btTxt = 'B' + (ui.selBand + 1);
    if (ui.bbTitle.textContent !== btTxt) ui.bbTitle.textContent = btTxt;
    var btTip = '选中段 B' + (ui.selBand + 1) + ' 精细微调：频率、增益、Q 都能直接输入数字，回车生效，Esc 取消';
    if (ui.bbTitle.getAttribute('data-tip') !== btTip) ui.bbTitle.setAttribute('data-tip', btTip);
  }
  if (ui.bb) {
    var bt = b.type || 'peaking';
    if (ui.bb.type.value !== bt) ui.bb.type.value = bt;
    ui.bb.freq.set(b.freq); ui.bb.gain.set(b.gain); ui.bb.q.set(b.q);
    if (ui._bbBaseBand !== ui.selBand) {
      ui._bbBaseBand = ui.selBand;
      var defF = EQ_FREQS[ui.selBand] || 1000;
      paintBase(ui.bb.freq.s, ((Math.log(Math.max(20, defF) / 20) / Math.log(1000)) * 100).toFixed(2) + '%');
      ui.bb.freq.s.setAttribute('data-def', defF);
      ui.bb.freq.s.title = '基准 ' + fmtHz(defF) + ' · 双击复位';
    }
    if (ui.bbFreqIn) { var tf = fmtHz(b.freq); if (ui.bbFreqIn.value !== tf) ui.bbFreqIn.value = tf; }
    if (ui.bbGainIn) { var tg = fmtDb(b.gain); if (ui.bbGainIn.value !== tg) ui.bbGainIn.value = tg; }
    if (ui.bbQIn) { var tq = num(b.q, 1); if (ui.bbQIn.value !== tq) ui.bbQIn.value = tq; }
  }
}
function selectBand(i) {
  var next = Math.max(0, Math.min(9, i | 0));
  var changed = ui.selBand !== next;
  ui.selBand = next;
  if (changed) {
    ui._bbBaseBand = -1;
    // 只在真正换段时给新选中的圆点做一次 opacity 脉冲，不做常驻 SVG 变换动画（那会拖慢每帧布局）
    if (ui._dotEls && ui._dotEls[next] && ui._dotEls[next].halo && ui._dotEls[next].halo.animate) {
      try { ui._dotEls[next].halo.animate([{ opacity: .95 }, { opacity: .28 }], { duration: 680, easing: 'cubic-bezier(.2,.8,.2,1)' }); } catch (e) {}
    }
    // 换段时让频率游标从旧位置平滑滑到新频段
    ui._guideAnim = { from: (ui._guideX == null ? null : ui._guideX), t: performance.now() };
    for (var j = 0; j < ui.bandCtl.length; j++) {
      var on = j === next;
      var col = ui.bandCtl[j].col;
      if (col._sel !== on) { col._sel = on; col.classList.toggle('ss-sel-band', on); }
    }
  }
  syncBandBar();
  if (changed) scheduleDraw();
}
var TAB_KEYS = ['hero', 'dyn', 'space', 'stereo', 'io', 'lib'];
// 页签胶囊直接对齐当前选中标签，不做滑动、宽高过渡或扫光，切换零动画零闪烁
function syncTabPill() {
  var pill = ui.tabPill;
  if (!pill || !pill.parentNode) return;
  var on = pill.parentNode.querySelector('.ss-tab.ss-on');
  if (!on) return;
  var w = on.offsetWidth, h = on.offsetHeight;
  if (!w || !h) return;
  pill.style.width = w + 'px';
  pill.style.height = h + 'px';
  pill.style.transform = 'translate3d(' + on.offsetLeft + 'px,' + on.offsetTop + 'px,0)';
  pill.classList.add('ss-ready');
}
function switchTab(k) {
  if (ui.hideTip) ui.hideTip();
  ui.tab = k; state.tab = k; saveState();
  var tabs = ui.panel.querySelectorAll('.ss-tab');
  for (var i = 0; i < tabs.length; i++) tabs[i].classList.toggle('ss-on', tabs[i].getAttribute('data-tab') === k);
  var pg = ui.panel.querySelectorAll('.ss-page');
  for (var j = 0; j < pg.length; j++) {
    var on = pg[j].getAttribute('data-page') === k;
    pg[j].style.display = on ? 'block' : 'none';
    if (pg[j]._inT) { clearTimeout(pg[j]._inT); pg[j]._inT = 0; }
    pg[j].classList.remove('ss-in');
  }
  if (ui.pages) ui.pages.scrollTop = 0;
  syncTabPill(true);
}
function page(parent, key) { var p = el('div', 'ss-page'); p.setAttribute('data-page', key); p.style.display = 'none'; parent.appendChild(p); return p; }

function bindCtl(getFn, setFn) { ui.binds.push({ g: getFn, s: setFn }); return setFn; }
function presetLabel() {
  if (state.preset === 'smart') return '智能调音';
  if (state.preset === 'imported') return '导入配置';
  if (state.preset.indexOf('user:') === 0) return state.preset.slice(5);
  return findPreset(state.preset).name;
}
// 电源按钮只在开关变化时重建，避免拖动滑块时每次 syncUI 都重建 DOM 造成闪动
function renderPower() {
  if (!ui.pw) return;
  var on = !!state.enabled;
  if (ui.pw._on !== on || !ui.pw.querySelector('.ss-pip')) {
    ui.pw._on = on;
    ui.pw.textContent = '';
    ui.pw.appendChild(el('span', 'ss-pip'));
    ui.pw.appendChild(document.createTextNode(on ? ' 已启用' : ' 已停用'));
  }
  ui.pw.classList.toggle('ss-on', on); ui.pw.classList.toggle('ss-off', !on);
  if (ui.btn) ui.btn.classList.toggle('ss-on', on);
}
// 预设下拉在智能调音 / 导入配置 / 我的预设时没有对应 option，
// 临时补一个「当前」分组显示名字，不再变成空白框。
function syncPresetSelect() {
  var sel = ui.presetSel; if (!sel) return;
  var val = state.preset;
  if (sel._syncVal === val && sel._syncLabel === presetLabel()) return;
  sel._syncVal = val; sel._syncLabel = presetLabel();
  var cur = sel.querySelector('optgroup[data-cur="1"]');
  var found = false;
  for (var i = 0; i < sel.options.length; i++) {
    var o = sel.options[i];
    if (o.value === val && !(o.parentElement && o.parentElement.getAttribute && o.parentElement.getAttribute('data-cur') === '1')) { found = true; break; }
  }
  if (found) { if (cur) cur.remove(); sel.value = val; return; }
  if (!cur) { cur = el('optgroup'); cur.label = '当前'; cur.setAttribute('data-cur', '1'); sel.appendChild(cur); }
  cur.innerHTML = '';
  var o2 = el('option', null, presetLabel()); o2.value = val; cur.appendChild(o2);
  sel.value = val;
}
function syncUI() {
  if (ui.syncing) return;
  ui.syncing = true;
  try {
    for (var i = 0; i < ui.binds.length; i++) { try { var b = ui.binds[i]; b.s(b.g()); } catch (e) {} }
    if (ui.presetSel) syncPresetSelect();
    if (ui.strength) { var sv = String(state.intensity); if (ui.strength.value !== sv) ui.strength.value = sv; paintFill(ui.strength); var stv = state.intensity + '%'; if (ui.strengthV && ui.strengthV.textContent !== stv) ui.strengthV.textContent = stv; }
    if (ui.bb) syncBandBar();
    renderSimple();
    // 预设列表只在预设 / 搜索词 / 我的预设变化时刷新，拖动滑块不重建 31 个按钮
    var pk = state.preset + '|' + (ui.presetFilter || '') + '|' + Object.keys(typeof USER_PRESETS !== 'undefined' ? USER_PRESETS : {}).join('\u0001');
    if (pk !== ui._presetKey) { ui._presetKey = pk; refreshPresetList(); }
    if (ui.smartBtn) { var smOn = !!state.smart; if (ui.smartBtn._on !== smOn) { ui.smartBtn._on = smOn; ui.smartBtn.classList.toggle('ss-on', smOn); } }
    else { var sb = ui.panel && ui.panel.querySelector('.ss-smart'); if (sb) sb.classList.toggle('ss-on', !!state.smart); }
    if (ui.status) {
      var stTxt = (state.enabled ? '● ' + presetLabel() : '○ 原音直通') + ' · 强度 ' + state.intensity + '%' + (state.smart ? ' · 智能' : '') + (state.ab ? ' · B' : '');
      if (ui.status.textContent !== stTxt) ui.status.textContent = stTxt;
    }
    // 预设名变化时只更新状态文字，不再让品牌标闪白光或强制重排
    if (ui._lastPreset !== state.preset) {
      ui._lastPreset = state.preset;
      ui._presetInited = true;
    }
    renderPower();
  } finally { ui.syncing = false; }
}
function syncCtrls() { syncUI(); }

/* ── 背景频谱：GPU 顶点直绘，每帧仍然重画 72 根柱条与 72 颗峰值帽 ─────── */
// 以前用 2D Canvas 每帧在 CPU 上填 144 个矩形再整张上传纹理；现在只把 144 个矩形顶点写入
// 7KB 的动态缓冲区，由显卡光栅化并直接参与合成，主线程不再做大块像素填充与纹理上传。
function initSpecGL(cv) {
  var gl = null;
  try {
    gl = cv.getContext('webgl', { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
  } catch (e) { gl = null; }
  if (!gl) return null;
  var vs = 'attribute vec2 a; uniform vec2 u; void main(){ gl_Position = vec4(a.x / u.x * 2.0 - 1.0, 1.0 - a.y / u.y * 2.0, 0.0, 1.0); }';
  var fs = 'precision mediump float; uniform vec4 c; void main(){ gl_FragColor = vec4(c.rgb * c.a, c.a); }';
  function mk(type, src) {
    var s = gl.createShader(type); if (!s) return null;
    gl.shaderSource(s, src); gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  }
  var v = mk(gl.VERTEX_SHADER, vs), f = mk(gl.FRAGMENT_SHADER, fs);
  if (!v || !f) return null;
  var p = gl.createProgram(); if (!p) return null;
  gl.attachShader(p, v); gl.attachShader(p, f); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return null;
  var buf = gl.createBuffer(), loc = gl.getAttribLocation(p, 'a');
  var verts = new Float32Array(864 * 2); // 72 柱条 + 72 峰值帽，每矩形 6 个顶点
  gl.useProgram(p);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, verts.byteLength, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  gl.disable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 0);
  return { gl: gl, buf: buf, verts: verts, uDim: gl.getUniformLocation(p, 'u'), uCol: gl.getUniformLocation(p, 'c') };
}
function drawEQSpec(dt) {
  var cv = ui.specCanvas;
  if (!cv || !ui.svg) return;
  // 频谱优先走 WebGL；不可用时自动回退到 2D Canvas，外观与数据完全一致
  if (ui._specGL === undefined) ui._specGL = initSpecGL(cv);
  var glw = ui._specGL;
  var c = ui.specCtx;
  if (!c) {
    if (glw) c = ui.specCtx = { glw: glw };
    else { try { c = ui.specCtx = cv.getContext('2d'); } catch (e) { return; } }
  }
  var W = ui._vbW || 800, H = ui._vbH || 300;
  if (!(W > 0 && H > 0)) return;
  // 1 倍整数像素画就足够清晰；DPR 1.5 只会让填充像素翻 2.25 倍
  var cw = Math.max(1, Math.round(W)), ch = Math.max(1, Math.round(H));
  if (cv.width !== cw || cv.height !== ch) {
    cv.width = cw; cv.height = ch;
    if (c.glw) c.glw.gl.viewport(0, 0, cw, ch);
  }
  if (!c.glw) { c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, W, H); }
  var spec = typeof readSpectrum === 'function' ? readSpectrum() : null;
  if (!spec || !ctx) return;
  var bars = 72, slot = W / bars, bw = Math.max(1, Math.round(slot * 0.56));
  var sr = ctx.sampleRate || 44100, n = spec.length;
  var key = W + '|' + sr + '|' + n;
  var map = ui._specMap;
  if (!map || map.key !== key) {
    // 每根柱子的三个采样点、插值系数与纵向偏移只按新尺寸算一次，之后每帧只做乘加
    var i0 = new Int16Array(bars * 3), i1 = new Int16Array(bars * 3), fr = new Float32Array(bars * 3), add = new Float32Array(bars), xs = new Float32Array(bars);
    var binHz = (sr / 2) / n;
    for (var k = 0; k < bars; k++) {
      var t0 = k / bars, t1 = (k + 1) / bars;
      var f0 = 20 * Math.pow(1000, t0), f1 = 20 * Math.pow(1000, t1);
      var fc = 20 * Math.pow(1000, (t0 + t1) / 2);
      var freqs = [f0 * 1.03, fc, f1 * 0.97];
      for (var s = 0; s < 3; s++) {
        var xf = freqs[s] / binHz, a = Math.floor(xf), f = xf - a;
        if (a > n - 1) { a = n - 1; f = 0; } else if (a < 0) { a = 0; f = 0; }
        var b1 = a + 1; if (b1 > n - 1) b1 = n - 1;
        i0[k * 3 + s] = a; i1[k * 3 + s] = b1; fr[k * 3 + s] = f;
      }
      var lg = (t0 + t1) * 1.5;
      var tilt = -2.2 * Math.max(0, 1 - lg / 3) + 1.5 * Math.max(0, lg - 2);
      add[k] = (tilt + 92) / 82;
      xs[k] = Math.round(k * slot + (slot - bw) / 2);
    }
    map = ui._specMap = { key: key, i0: i0, i1: i1, fr: fr, add: add, xs: xs, bw: bw, slot: slot };
    ui._specCur = new Float32Array(bars);
    ui._specPeak = new Float32Array(bars);
    ui._specHeights = new Float32Array(bars);
    ui._specX = xs;
  }
  var cur = ui._specCur, peak = ui._specPeak, heights = ui._specHeights;
  var dtc = Math.max(1, Math.min(50, dt || 16.7));
  var kRise = 1 - Math.exp(-dtc / 33);     // 冲高很快跟上
  var kFall = 1 - Math.exp(-dtc / 130);    // 回落到安静位更慢一点，柱子里有呼吸感
  var kPk = Math.exp(-dtc / 806);
  var pkDrop = 0.004 * dtc / 85;
  var i0m = map.i0, i1m = map.i1, frm = map.fr, addm = map.add, xsm = map.xs;
  var inv82 = 1 / 82;
  // x^1.15 查表，省掉每帧 144 次 Math.pow
  var lut = ui._specPow;
  if (!lut) { lut = ui._specPow = new Float32Array(1025); for (var li = 0; li <= 1024; li++) lut[li] = Math.pow(li / 1024, 1.15); }
  var hScale = H * 0.86;
  var anyBar = false;
  // 数据先算完，绘制层只负责把已经算好的高度画出来；两条路径共用同一份物理量
  for (var i = 0; i < bars; i++) {
    var j = i * 3;
    var a0 = spec[i0m[j]], b0 = spec[i1m[j]];
    if (a0 !== a0 || a0 < -500) a0 = -120; if (b0 !== b0 || b0 < -500) b0 = -120;
    var db = a0 + (b0 - a0) * frm[j];
    var a1 = spec[i0m[j + 1]], b1 = spec[i1m[j + 1]];
    if (a1 !== a1 || a1 < -500) a1 = -120; if (b1 !== b1 || b1 < -500) b1 = -120;
    var db1 = a1 + (b1 - a1) * frm[j + 1];
    if (db1 > db) db = db1;
    var a2 = spec[i0m[j + 2]], b2 = spec[i1m[j + 2]];
    if (a2 !== a2 || a2 < -500) a2 = -120; if (b2 !== b2 || b2 < -500) b2 = -120;
    var db2 = a2 + (b2 - a2) * frm[j + 2];
    if (db2 > db) db = db2;
    var norm = db * inv82 + addm[i];
    if (norm > 1) norm = 1; else if (norm < 0) norm = 0;
    var prev = cur[i];
    var cv2 = prev + (norm - prev) * (norm > prev ? kRise : kFall);
    cur[i] = cv2;
    var pk = peak[i];
    var pv = cv2 > pk ? cv2 : (pk * kPk - pkDrop);
    peak[i] = pv > 0 ? pv : 0;
    var idx = (cv2 * 1024) | 0; if (idx > 1024) idx = 1024; else if (idx < 0) idx = 0;
    var h = lut[idx] * hScale;
    heights[i] = h;
    if (h > 0.5) anyBar = true;
  }
  if (c.glw) {
    var g = c.glw, gl = g.gl, buf = g.verts, o = 0;
    for (var i = 0; i < bars; i++) {
      var h = heights[i];
      if (h > 0.5) {
        var x = xsm[i], w = map.bw, hh = Math.max(1, Math.round(h)), y = H - hh, x2 = x + w, y2 = y + hh;
        buf[o++] = x; buf[o++] = y; buf[o++] = x2; buf[o++] = y; buf[o++] = x2; buf[o++] = y2;
        buf[o++] = x; buf[o++] = y; buf[o++] = x2; buf[o++] = y2; buf[o++] = x; buf[o++] = y2;
      }
    }
    var barVerts = o >> 1;
    for (var p = 0; p < bars; p++) {
      var np = peak[p];
      if (np > 0.035) {
        var pidx = (np * 1024) | 0; if (pidx > 1024) pidx = 1024;
        var px = xsm[p], px2 = px + map.bw, py = Math.round(H - lut[pidx] * hScale - 4.5), py2 = py + 2;
        buf[o++] = px; buf[o++] = py; buf[o++] = px2; buf[o++] = py; buf[o++] = px2; buf[o++] = py2;
        buf[o++] = px; buf[o++] = py; buf[o++] = px2; buf[o++] = py2; buf[o++] = px; buf[o++] = py2;
      }
    }
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (o > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, g.buf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, buf.subarray(0, o));
      gl.uniform2f(g.uDim, W, H);
      if (barVerts > 0) {
        gl.uniform4f(g.uCol, 79 / 255, 209 / 255, 197 / 255, .24);
        gl.drawArrays(gl.TRIANGLES, 0, barVerts);
      }
      if ((o >> 1) > barVerts) {
        gl.uniform4f(g.uCol, 185 / 255, 255 / 255, 246 / 255, .85);
        gl.drawArrays(gl.TRIANGLES, barVerts, (o >> 1) - barVerts);
      }
    }
  } else {
    c.fillStyle = 'rgba(79,209,197,.24)';
    c.beginPath();
    if (anyBar) {
      for (var i = 0; i < bars; i++) {
        var h = heights[i];
        if (h > 0.5) c.rect(xsm[i], Math.round(H - h), map.bw, Math.max(1, Math.round(h)));
      }
      c.fill();
    }
    // 峰值帽：每根柱顶一颗 2px 亮点，瞬间冲高再缓慢回落，同一批路径一次填充
    c.fillStyle = 'rgba(185,255,246,.85)';
    c.beginPath();
    var anyCap = false;
    for (var p = 0; p < bars; p++) {
      var np = peak[p];
      if (np > 0.035) { var pidx = (np * 1024) | 0; if (pidx > 1024) pidx = 1024; c.rect(xsm[p], Math.round(H - lut[pidx] * hScale - 4.5), map.bw, 2); anyCap = true; }
    }
    if (anyCap) c.fill();
  }
  ui._specFrames = (ui._specFrames || 0) + 1;
  ui._specLastT = performance.now();
}

/* ── 矢量 EQ 曲线 ─────────────────────────────────────────────────────── */
function drawEQCurve(dt) {
  if (!ui.svg || !ui.svgCurve) return;
  if (!state.modules.eq || !Array.isArray(state.modules.eq.bands)) state.modules.eq = { bands: defaultBands() };
  var W = ui._vbW || 800, H = ui._vbH || 300, mid = H / 2, amp = H / 2 - 14;
  if (!W || !H) return;
  var S = ui.svgNS, mk = ui.svgEl;
  var bands = state.modules.eq.bands;
  var fs = (ctx && ctx.sampleRate) || 44100;
  var kT = clamp(state.intensity, 0, 100) / 100;
  var knT = state.knobs || {};
  var bT = clamp(knT.bass || 0, 0, 100), aT = clamp(knT.air || 0, 0, 100);
  var nb = bands.length;
  var dtc = Math.max(1, Math.min(60, dt || 16.7));
  var moving = false;

  // 显示值向目标缓动：切预设、撤销、导入、智能调音后，曲线平滑变形而不是瞬间跳过去
  var disp = ui._curveDisp;
  if (!disp || disp.gain.length !== nb) {
    disp = ui._curveDisp = { gain: bands.map(function (b) { return b.bypass ? 0 : (b.gain || 0); }), bass: bT, air: aT, k: kT };
  }
  var easeK = 1 - Math.exp(-dtc / 42);
  for (var di = 0; di < nb; di++) {
    var tgt = bands[di].bypass ? 0 : (bands[di].gain || 0);
    var dv = disp.gain[di];
    if (Math.abs(tgt - dv) > 0.01) { disp.gain[di] = dv + (tgt - dv) * easeK; moving = true; }
    else disp.gain[di] = tgt;
  }
  if (Math.abs(bT - disp.bass) > 0.01) { disp.bass += (bT - disp.bass) * easeK; moving = true; } else disp.bass = bT;
  if (Math.abs(aT - disp.air) > 0.01) { disp.air += (aT - disp.air) * easeK; moving = true; } else disp.air = aT;
  if (Math.abs(kT - disp.k) > 0.002) { disp.k += (kT - disp.k) * easeK; moving = true; } else disp.k = kT;
  if (moving) ui.eqDirty = true;

  // 采样点的三角函数只算一次并缓存，拖动时每个点只做乘加，不用对每个频段重复算 cos/sin
  var pkey = W + '|' + fs;
  var pts = ui._eqPts;
  if (!pts || ui._eqPtsKey !== pkey) {
    pts = []; ui._eqPts = pts; ui._eqPtsKey = pkey;
    var tw = 2 * Math.PI / fs;
    for (var sx = 0; sx <= W; sx += 3) {
      var sf = 20 * Math.pow(1000, sx / W), sw = tw * sf;
      pts.push({ x: sx, xs: sx.toFixed(1), f: sf, c1: Math.cos(sw), s1: Math.sin(sw), c2: Math.cos(2 * sw), s2: Math.sin(2 * sw) });
    }
  }
  function bandDbP(cf, p) {
    var nr = cf.b0 + cf.b1 * p.c1 + cf.b2 * p.c2, ni = -(cf.b1 * p.s1 + cf.b2 * p.s2);
    var dr = 1 + cf.a1 * p.c1 + cf.a2 * p.c2, di = -(cf.a1 * p.s1 + cf.a2 * p.s2);
    var den = dr * dr + di * di;
    if (!(den > 1e-14)) return 0;
    var ratio = (nr * nr + ni * ni) / den;
    // 10·log10(x) 换成 ln(x)·10/ln10，拖动时每个采样点少一次 log10 调用
    return ratio > 1e-12 ? Math.log(ratio) * 4.342944819 : -120;
  }
  function mkCoef(b, i, gain, k) {
    return eqCoefs({ type: b.type, freq: b.freq || EQ_FREQS[i], gain: gain * k, q: b.q || 1 }, fs);
  }
  // 量程按目标值算，网格在缓动过程中保持稳定，不来回跳
  var coefT = [];
  for (var ci = 0; ci < nb; ci++) coefT.push(mkCoef(bands[ci], ci, bands[ci].bypass ? 0 : (bands[ci].gain || 0), kT));
  var pPos = 0, pNeg = 0;
  for (var pi = 0; pi < pts.length; pi += 4) {
    var pp = pts[pi], gv = knobDbVals(pp.f, bT, aT, kT);
    for (var gi = 0; gi < nb; gi++) gv += bandDbP(coefT[gi], pp);
    if (gv > pPos) pPos = gv;
    if (gv < pNeg) pNeg = gv;
  }
  var axisMax = Math.max(12, Math.ceil(Math.max(pPos, -pNeg) / 12) * 12);
  var autoScale = axisMax > 12;
  if (ui.eqMeta) ui.eqMeta.textContent = '20 Hz – 20 kHz · ±' + axisMax + ' dB' + (autoScale ? ' · 自动量程' : '');

  // 网格只在尺寸或量程变化时重建，拖动时不反复清空重建 15 个 SVG 节点
  var gridKey = W + '|' + H + '|' + axisMax;
  if (ui._eqGridKey !== gridKey) {
    ui._eqGridKey = gridKey;
    ui.svgGrid.innerHTML = '';
    [-axisMax, -axisMax / 2, 0, axisMax / 2, axisMax].forEach(function (g) {
      var gy = mid - g / axisMax * amp;
      var isBase = g === 0;
      ui.svgGrid.appendChild(mk('line', { x1: 0, y1: gy, x2: W, y2: gy, stroke: isBase ? 'rgba(155,230,220,.55)' : 'rgba(124,146,152,.12)', 'stroke-width': isBase ? 1.2 : 1, 'stroke-dasharray': isBase ? '5 4' : '' }));
      var t = mk('text', { x: 8, y: gy - 4, fill: isBase ? 'rgba(155,230,220,.9)' : 'rgba(124,146,152,.8)', 'font-size': 10 });
      t.textContent = (isBase ? '基准 ' : '') + (g > 0 ? '+' : '') + g + ' dB';
      ui.svgGrid.appendChild(t);
    });
    [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000].forEach(function (f) {
      var gx = Math.log(f / 20) / Math.log(1000) * W;
      ui.svgGrid.appendChild(mk('line', { x1: gx, y1: 0, x2: gx, y2: H, stroke: 'rgba(124,146,152,.10)', 'stroke-width': 1 }));
      var t = mk('text', { x: gx + 4, y: H - 6, fill: 'rgba(124,146,152,.75)', 'font-size': 10 });
      t.textContent = fmtHz(f);
      ui.svgGrid.appendChild(t);
    });
  }

  // 曲线与圆点都用缓动后的增益、旋钮量与强度来画
  var coefs = [];
  for (var cj = 0; cj < nb; cj++) coefs.push(mkCoef(bands[cj], cj, disp.gain[cj], disp.k));
  function totalDbAt(p) {
    var sum = knobDbVals(p.f, disp.bass, disp.air, disp.k);
    for (var i = 0; i < nb; i++) sum += bandDbP(coefs[i], p);
    return sum;
  }
  // 对外仍保留按频率求总增益的接口，按点计算一次三角函数即可
  ui.eqTotalDb = function (f) {
    var w = 2 * Math.PI * f / fs;
    var v = totalDbAt({ f: f, c1: Math.cos(w), s1: Math.sin(w), c2: Math.cos(2 * w), s2: Math.sin(2 * w) });
    return Math.max(-axisMax, Math.min(axisMax, v));
  };
  ui.eqAxisMax = axisMax;

  // 选中单段虚线：path 节点只建一次，之后只改 d 或隐藏
  var sel = ui.selBand || 0;
  var selPath = ui._selPath;
  if (!selPath || selPath.parentNode !== ui.svgSel) {
    ui.svgSel.innerHTML = '';
    selPath = ui._selPath = mk('path', { d: '', fill: 'none', stroke: 'rgba(34,211,238,.55)', 'stroke-width': 1.5, 'stroke-dasharray': '4 4' });
    ui.svgSel.appendChild(selPath);
  }
  if (bands[sel] && !bands[sel].bypass) {
    var dSel = '', cfSel = coefs[sel];
    for (var si = 0; si < pts.length; si++) {
      var yv = bandDbP(cfSel, pts[si]);
      if (yv > axisMax) yv = axisMax; else if (yv < -axisMax) yv = -axisMax;
      dSel += (si === 0 ? 'M' : 'L') + pts[si].xs + ' ' + (mid - yv / axisMax * amp).toFixed(1) + ' ';
    }
    selPath.setAttribute('d', dSel);
    if (selPath.style.display) selPath.style.display = '';
  } else if (selPath.style.display !== 'none') selPath.style.display = 'none';
  // 总曲线
  var d = '';
  for (var qi = 0; qi < pts.length; qi++) {
    var tp = pts[qi], tv = totalDbAt(tp);
    if (tv > axisMax) tv = axisMax; else if (tv < -axisMax) tv = -axisMax;
    d += (qi === 0 ? 'M' : 'L') + tp.xs + ' ' + (mid - tv / axisMax * amp).toFixed(1) + ' ';
  }
  ui.svgCurve.setAttribute('d', d);
  // 曲线下方的柔光池与加宽外发光，让曲线像一根亮着的灯管浮在面板上
  if (ui.svgArea) {
    ui.svgArea.setAttribute('d', d + 'L' + W.toFixed(1) + ' ' + H.toFixed(1) + 'L0 ' + H.toFixed(1) + 'Z');
    var areaFill = state.enabled ? 'rgba(90,216,204,.055)' : 'rgba(124,146,152,.04)';
    if (ui.svgArea._f !== areaFill) { ui.svgArea._f = areaFill; ui.svgArea.setAttribute('fill', areaFill); }
  }
  if (ui.svgGlow) {
    ui.svgGlow.setAttribute('d', d);
    var glowStroke = state.enabled ? 'rgba(90,216,204,.20)' : 'rgba(124,146,152,.14)';
    if (ui.svgGlow._s !== glowStroke) { ui.svgGlow._s = glowStroke; ui.svgGlow.setAttribute('stroke', glowStroke); }
  }
  var strokeNow = state.enabled ? '#6ee7db' : '#7c9298';
  if (ui.svgCurve.getAttribute('stroke') !== strokeNow) { ui.svgCurve.setAttribute('stroke', strokeNow); ui.svgCurve.setAttribute('stroke-width', '2.2'); }
  // 选中频段的竖直游标与顶部小标签，指向当前正在调的频率；换段时从旧位置滑过去
  var gG = ui.svgGuide;
  if (gG) {
    var selB0 = bands[sel] || bands[0];
    if (!ui._guideLine || ui._guideLine.parentNode !== gG) {
      ui._guideLine = mk('line', { x1: 0, y1: 0, x2: 0, y2: 0, stroke: 'rgba(150,244,235,.32)', 'stroke-width': 1, 'stroke-dasharray': '3 5' });
      ui._guideChip = mk('rect', { x: 0, y: 0, width: 62, height: 17, rx: 8.5, fill: 'rgba(10,18,22,.78)', stroke: 'rgba(150,244,235,.40)', 'stroke-width': 1 });
      ui._guideTxt = mk('text', { x: 0, y: 0, fill: '#dffdf8', 'font-size': 9.5 });
      gG.appendChild(ui._guideLine); gG.appendChild(ui._guideChip); gG.appendChild(ui._guideTxt);
    }
    var gFreq = Math.max(20, Math.min(20000, (selB0 && selB0.freq) || EQ_FREQS[sel] || 1000));
    var targetX = Math.log(gFreq / 20) / Math.log(1000) * W;
    var gx = ui._guideX;
    if (gx == null) gx = targetX;
    if (ui._guideAnim) {
      var gk = Math.min(1, (performance.now() - ui._guideAnim.t) / 240);
      var ge = 1 - Math.pow(1 - gk, 3);
      gx = ui._guideAnim.from == null ? targetX : ui._guideAnim.from + (targetX - ui._guideAnim.from) * ge;
      if (gk < 1) moving = true; else { ui._guideAnim = null; gx = targetX; }
    } else {
      gx += (targetX - gx) * 0.28;
      if (Math.abs(targetX - gx) < 0.25) gx = targetX; else moving = true;
    }
    ui._guideX = gx;
    var gl = ui._guideLine;
    gl.setAttribute('x1', gx.toFixed(1)); gl.setAttribute('x2', gx.toFixed(1));
    gl.setAttribute('y1', '0'); gl.setAttribute('y2', H.toFixed(1));
    var gLabel = 'B' + (sel + 1) + '  ' + fmtHz(gFreq);
    if (ui._guideLabel !== gLabel) { ui._guideLabel = gLabel; ui._guideTxt.textContent = gLabel; }
    var chipX = gx + 6; if (chipX + 62 > W) chipX = gx - 68; if (chipX < 4) chipX = 4;
    ui._guideChip.setAttribute('x', chipX.toFixed(1)); ui._guideChip.setAttribute('y', '9');
    ui._guideTxt.setAttribute('x', (chipX + 8).toFixed(1)); ui._guideTxt.setAttribute('y', '21');
  }
  // 圆点：11 个圆只建一次并缓存，拖动时只改坐标和选中态，不再每帧清空重建
  var dotG = ui.svgDots, dels = ui._dotEls;
  if (!dels || dels.length !== bands.length || !dels[0] || dels[0].dot.parentNode !== dotG) {
    dotG.innerHTML = '';
    dels = ui._dotEls = [];
    for (var d0 = 0; d0 < bands.length; d0++) {
      var halo = mk('circle', { cx: 0, cy: 0, r: 10, fill: 'rgba(79,209,197,.16)', class: 'ss-halo' });
      var dot = mk('circle', { cx: 0, cy: 0, r: 4.5, fill: '#131b20', stroke: '#4fd1c5', 'stroke-width': 1.8 });
      dotG.appendChild(halo); dotG.appendChild(dot);
      dels.push({ halo: halo, dot: dot });
    }
  }
  function setA(el, k, v) { if (el['_a_' + k] !== v) { el['_a_' + k] = v; el.setAttribute(k, v); } }
  for (var j = 0; j < bands.length; j++) {
    var b = bands[j], bf = Math.max(20, Math.min(20000, b.freq || EQ_FREQS[j]));
    var px = Math.log(bf / 20) / Math.log(1000) * W, py = mid - ui.eqTotalDb(bf) / axisMax * amp;
    var isSel = j === sel, byp = !!b.bypass, de = dels[j];
    if (isSel) {
      if (de.halo.style.display === 'none') de.halo.style.display = '';
      setA(de.halo, 'cx', px); setA(de.halo, 'cy', py); setA(de.halo, 'r', 10);
    } else if (de.halo.style.display !== 'none') de.halo.style.display = 'none';
    setA(de.dot, 'cx', px); setA(de.dot, 'cy', py);
    setA(de.dot, 'r', isSel ? 6 : 4.5);
    setA(de.dot, 'fill', byp ? '#f28080' : '#131b20');
    setA(de.dot, 'stroke', byp ? '#f28080' : (isSel ? '#7be3d8' : '#4fd1c5'));
    setA(de.dot, 'stroke-width', isSel ? 2 : 1.8);
  }
  ui.eqDirty = moving;
}
