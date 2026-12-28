
// ---------------- 动态 / 混响 / 声场 / IO / 生态 ----------------
// 注意：所有回调都实时从 state.modules 取值，不缓存对象引用，
// 否则切预设（state.modules 整体替换）后控件就写到废弃对象上，表现为「调了没反应」。

function buildDynPage(p) {
  var g1 = group('激励 / 饱和'); p.appendChild(g1);
  var typeSel = select([
    { value: 'off', label: '关闭' }, { value: 'tube', label: '电子管' }, { value: 'tape', label: '磁带' }, { value: 'soft', label: '柔和' }
  ], state.modules.excite.type, function (v) { state.modules.excite.type = v; applyExcite(); });
  g1.appendChild(row('类型', typeSel));
  bindCtl(function () { return state.modules.excite.type; }, function (x) { typeSel.value = x; });

  var d = slider(0, 1, 0.05, state.modules.excite.drive, function (v) { state.modules.excite.drive = v; applyExcite(); }, function (x) { return num(x, 1); });
  var a = slider(0, 24, 0.5, state.modules.excite.air, function (v) { state.modules.excite.air = v; applyExcite(); }, function (x) { return num(x, 1); });
  g1.appendChild(row('驱动', d.s, d.v)); g1.appendChild(row('空气感', a.s, a.v));
  bindCtl(function () { return state.modules.excite.drive; }, d.set);
  bindCtl(function () { return state.modules.excite.air; }, a.set);

  var g2 = group('压缩器'); p.appendChild(g2);
  var cw = el('div', 'ss-cols');
  [['阈值dB', 'th', -45, 0, 1, 0], ['拐点', 'knee', 0, 60, 1, 0], ['比率', 'ratio', 1, 20, 0.5, 0],
   ['启动', 'at', 0, 1, 0.005, 2], ['释放', 'rel', 0, 1, 0.01, 2], ['补偿dB', 'makeup', -24, 24, 0.5, 1]].forEach(function (cfg) {
    var key = cfg[1];
    var fmt = function (x) {
      if (key === 'at' || key === 'rel') return Math.round(x * 1000) + 'ms';
      return num(x, cfg[5]);
    };
    var s = slider(cfg[2], cfg[3], cfg[4], state.modules.comp[key], function (v) { state.modules.comp[key] = v; applyComp(); }, fmt);
    cw.appendChild(row(cfg[0], s.s, s.v));
    bindCtl(function () { return state.modules.comp[key]; }, s.set);
  });
  g2.appendChild(cw);
  var lc = check('真峰限幅', state.modules.comp.limiter, function (v) { state.modules.comp.limiter = v; applyComp(); });
  g2.appendChild(lc.wrap);
  bindCtl(function () { return !!state.modules.comp.limiter; }, lc.set);
  var ce = slider(-12, 0, 0.5, state.modules.comp.ceiling == null ? -1 : state.modules.comp.ceiling, function (v) { state.modules.comp.ceiling = v; applyComp(); }, function (x) { return num(x, 1) + 'dB'; });
  g2.appendChild(row('限幅顶', ce.s, ce.v));
  bindCtl(function () { var c = state.modules.comp; return c.ceiling == null ? -1 : c.ceiling; }, ce.set);
}

function buildSpacePage(p) {
  var g = group('卷积混响'); p.appendChild(g);
  var opts = Object.keys(IR_DEFS).map(function (k) { return { value: k, label: IR_DEFS[k].label }; });
  opts.push({ value: 'custom', label: '自定义 IR…' });
  var irSel = select(opts, state.modules.reverb.ir, function (v) {
    state.modules.reverb.ir = v;
    if (v === 'custom' && !CUSTOM_IR) openIRPicker();
    applyReverb();
    toast('混响：' + (IR_DEFS[v] ? IR_DEFS[v].label : '自定义'));
  });
  g.appendChild(row('空间', irSel));
  bindCtl(function () { return state.modules.reverb.ir; }, function (x) { irSel.value = x; });

  var w = slider(0, 1.2, 0.01, state.modules.reverb.wet, function (v) { state.modules.reverb.wet = v; applyReverb(); }, function (x) { return Math.round(x * 100) + '%'; });
  var pd = slider(0, 300, 1, state.modules.reverb.predelay, function (v) { state.modules.reverb.predelay = v; applyReverb(); }, function (x) { return Math.round(x) + 'ms'; });
  var sz = slider(0.5, 6, 0.1, state.modules.reverb.size, function (v) { state.modules.reverb.size = v; applyReverb(); }, function (x) { return num(x, 1); });
  g.appendChild(row('湿度', w.s, w.v)); g.appendChild(row('预延时', pd.s, pd.v)); g.appendChild(row('尺寸', sz.s, sz.v));
  bindCtl(function () { return state.modules.reverb.wet; }, w.set);
  bindCtl(function () { return state.modules.reverb.predelay; }, pd.set);
  bindCtl(function () { return state.modules.reverb.size; }, sz.set);

  var imp = el('button', 'ss-btn', '导入自定义 IR (.wav)');
  imp.addEventListener('click', function (e) { e.preventDefault(); openIRPicker(); });
  g.appendChild(imp);
  ui.irHint = el('p', 'ss-hint', CUSTOM_IR ? ('已载入：' + CUSTOM_IR_NAME) : '可选单/双声道 wav 作为脉冲响应');
  g.appendChild(ui.irHint);
}

function buildStereoPage(p) {
  var g = group('立体声场 / 中侧'); p.appendChild(g);
  var w = slider(-1, 1, 0.05, state.modules.stereo.width, function (v) { state.modules.stereo.width = v; applyStereo(); }, function (x) { return Math.round((x + 1) / 2 * 100); });
  var mid = slider(-18, 18, 0.5, state.modules.stereo.mid, function (v) { state.modules.stereo.mid = v; applyStereo(); }, function (x) { return num(x, 1) + 'dB'; });
  var side = slider(-18, 18, 0.5, state.modules.stereo.side, function (v) { state.modules.stereo.side = v; applyStereo(); }, function (x) { return num(x, 1) + 'dB'; });
  var lc = slider(0, 1000, 10, state.modules.stereo.sideLowcut, function (v) { state.modules.stereo.sideLowcut = v; applyStereo(); }, function (x) { return x > 0 ? Math.round(x) + 'Hz' : '关'; });
  g.appendChild(row('宽度', w.s, w.v)); g.appendChild(row('中央M', mid.s, mid.v));
  g.appendChild(row('侧向S', side.s, side.v)); g.appendChild(row('侧向低切', lc.s, lc.v));
  bindCtl(function () { return state.modules.stereo.width; }, w.set);
  bindCtl(function () { return state.modules.stereo.mid; }, mid.set);
  bindCtl(function () { return state.modules.stereo.side; }, side.set);
  bindCtl(function () { return state.modules.stereo.sideLowcut; }, lc.set);

  var g2 = group('低音谐波增强（进阶）'); p.appendChild(g2);
  g2.appendChild(el('p', 'ss-hint', '给超低音补谐波，让手机小喇叭也听得到低频。会产生额外谐波，默认关闭；平时用顶部「低音」旋钮就够，那个是干净的。'));
  var on = check('开启', state.modules.bass.on, function (v) { state.modules.bass.on = v; applyBass(); });
  g2.appendChild(on.wrap);
  bindCtl(function () { return !!state.modules.bass.on; }, on.set);
  var f = slider(30, 250, 5, state.modules.bass.freq, function (v) { state.modules.bass.freq = v; applyBass(); }, function (x) { return Math.round(x) + 'Hz'; });
  var am = slider(0, 1, 0.05, state.modules.bass.amount, function (v) { state.modules.bass.amount = v; applyBass(); }, function (x) { return num(x, 1); });
  g2.appendChild(row('中心频率', f.s, f.v)); g2.appendChild(row('谐波量', am.s, am.v));
  bindCtl(function () { return state.modules.bass.freq; }, f.set);
  bindCtl(function () { return state.modules.bass.amount; }, am.set);

  var g3 = group('耳机交叉馈送（crossfeed）'); p.appendChild(g3);
  g3.appendChild(el('p', 'ss-hint', '把对侧声音串一点过来，模拟两隻音箱的位置，戴耳机久听不累。'));
  var cfOn = check('开启', state.modules.crossfeed.on, function (v) { state.modules.crossfeed.on = v; applyCrossfeed(); });
  g3.appendChild(cfOn.wrap);
  bindCtl(function () { return !!state.modules.crossfeed.on; }, cfOn.set);
  var cfSel = select([{ value: 'low', label: '弱' }, { value: 'mid', label: '中' }, { value: 'high', label: '强' }],
    state.modules.crossfeed.preset, function (v) { state.modules.crossfeed.preset = v; applyCrossfeed(); });
  g3.appendChild(row('强度档', cfSel));
  bindCtl(function () { return state.modules.crossfeed.preset; }, function (x) { cfSel.value = x; });
  var cfLv = slider(0, 1.2, 0.05, state.modules.crossfeed.level, function (v) { state.modules.crossfeed.level = v; applyCrossfeed(); }, function (x) { return Math.round(x * 100) + '%'; });
  g3.appendChild(row('混合量', cfLv.s, cfLv.v));
  bindCtl(function () { return state.modules.crossfeed.level; }, cfLv.set);
}

function buildIOPage(p) {
  var g = group('输入'); p.appendChild(g);
  var c = check('响度自动匹配（EBU R128）', state.modules.input.autoLoud, function (v) {
    state.modules.input.autoLoud = v; if (!v) { state.modules.input.autoGainDb = 0; autoDb = 0; } applyInput();
  });
  g.appendChild(c.wrap);
  bindCtl(function () { return !!state.modules.input.autoLoud; }, c.set);
  var ig = slider(-24, 24, 0.5, state.modules.input.gain, function (v) { state.modules.input.gain = v; applyInput(); }, function (x) { return num(x, 1) + 'dB'; });
  g.appendChild(row('输入增益', ig.s, ig.v));
  bindCtl(function () { return state.modules.input.gain; }, ig.set);

  var g2 = group('输出'); p.appendChild(g2);
  var og = slider(-24, 12, 0.5, state.modules.output.gain, function (v) { state.modules.output.gain = v; applyOutput(); }, function (x) { return num(x, 1) + 'dB'; });
  g2.appendChild(row('输出增益', og.s, og.v));
  bindCtl(function () { return state.modules.output.gain; }, og.set);
  g2.appendChild(el('p', 'ss-hint', '音量/静音由插件接管补偿，宿主滑块照常有效'));
}

function buildLibPage(p) {
  var g = group('配置导入导出'); p.appendChild(g);
  g.appendChild(el('p', 'ss-hint', '导出当前配置成 JSON 发给别人，或粘贴别人的 JSON 导入'));
  var r = el('div', 'ss-row2');
  var exp = el('button', 'ss-btn', '导出'); exp.addEventListener('click', function (e) { e.preventDefault(); exportPreset(); });
  var imp = el('button', 'ss-btn', '导入'); imp.addEventListener('click', function (e) { e.preventDefault(); importPreset(); });
  var cp = el('button', 'ss-btn', '复制'); cp.addEventListener('click', function (e) { e.preventDefault(); copyConfig(); });
  r.appendChild(exp); r.appendChild(imp); r.appendChild(cp); g.appendChild(r);
  ui.codeBox = el('textarea', 'ss-code'); ui.codeBox.placeholder = 'JSON'; g.appendChild(ui.codeBox);
  ui.stat = el('div', 'ss-stat', ''); g.appendChild(ui.stat);

  var g2 = group('耳机校正（AutoEQ）'); p.appendChild(g2);
  g2.appendChild(el('p', 'ss-hint', '把 autoeq.app 生成的 ParametricEQ.txt 内容粘进来，自动铺到 10 段，Preamp 落到输入增益。'));
  ui.aeqBox = el('textarea', 'ss-code');
  ui.aeqBox.placeholder = 'Preamp: -6.8 dB\nFilter 1: ON PK Fc 105 Hz Gain 6.9 dB Q 3.000';
  g2.appendChild(ui.aeqBox);
  var r2 = el('div', 'ss-row2');
  var imp2 = el('button', 'ss-btn', '导入 AutoEQ');
  imp2.addEventListener('click', function (e) { e.preventDefault(); importAutoEQ(); });
  var clr = el('button', 'ss-btn', '清空校正');
  clr.addEventListener('click', function (e) {
    e.preventDefault();
    state.modules.eq = { bands: defaultBands() };
    state.modules.input.gain = 0; state.preset = 'off';
    saveStateNow(); applyAll(); syncUI(); ui.eqDirty = true; toast('校已清空', 'ok');
  });
  r2.appendChild(imp2); r2.appendChild(clr); g2.appendChild(r2);
  ui.aeqStat = el('div', 'ss-stat', ''); g2.appendChild(ui.aeqStat);
}

// AutoEQ/EqualizerAPO 的 ParametricEQ 文本，Preamp + PK/LSC/HSC
function parseAutoEQ(txt) {
  var preamp = 0, out = [];
  String(txt || '').split(/\r?\n/).forEach(function (line) {
    var m = line.match(/Preamp\s*[:：]\s*(-?[\d.]+)\s*dB/i);
    if (m) preamp = parseFloat(m[1]);
    var f = line.match(/Filter\s+\d+\s*[:：]\s*ON\s+(PK|PEQ|LS|LSC|HS|HSC)\s+Fc\s+([\d.]+)\s*Hz\s+Gain\s+(-?[\d.]+)\s*dB(?:\s+Q\s+([\d.]+))?/i);
    if (f) {
      var t = /PK|PEQ/i.test(f[1]) ? 'peaking' : /LS/i.test(f[1]) ? 'lowshelf' : 'highshelf';
      out.push({ type: t, freq: +f[2], gain: +f[3], q: f[4] ? +f[4] : 1 });
    }
  });
  return { preamp: preamp, filters: out };
}
function importAutoEQ() {
  var r = parseAutoEQ(ui.aeqBox ? ui.aeqBox.value : '');
  if (!r.filters.length) { toast('没解析到 Filter 行', 'off'); return; }
  var bands = defaultBands();
  for (var i = 0; i < 10; i++) {
    var f = r.filters[i];
    if (f) bands[i] = { type: f.type, freq: clamp(f.freq, 20, 20000), gain: clamp(f.gain, -15, 15), q: clamp(f.q, 0.1, 10) };
    else bands[i] = { type: 'peaking', freq: EQ_FREQS[i], gain: 0, q: 1 };
  }
  state.modules.eq = { bands: bands };
  state.modules.input.gain = clamp(r.preamp, -24, 24);
  state.preset = 'imported'; state.smart = false; state.ab = null;
  saveStateNow(); applyAll(); syncUI(); ui.eqDirty = true;
  if (ui.aeqStat) ui.aeqStat.textContent = '已导入 ' + r.filters.length + ' 段，Preamp ' + r.preamp + ' dB';
  toast('AutoEQ 已导入 ' + r.filters.length + ' 段', 'ok');
}
function currentConfig() { return { v: 1, name: state.preset, intensity: state.intensity, modules: state.modules }; }
function exportPreset() {
  var txt = JSON.stringify(currentConfig());
  if (ui.codeBox) ui.codeBox.value = txt;
  try { navigator.clipboard.writeText(txt); } catch (e) {}
  if (ui.stat) ui.stat.textContent = '已导出 ' + txt.length + ' 字节';
  toast('已导出', 'ok');
}
function importPreset() {
  var txt = ui.codeBox ? ui.codeBox.value.trim() : '';
  if (!txt) { toast('先粘贴 JSON', 'off'); return; }
  try {
    var o = JSON.parse(txt); if (!o.modules) throw new Error('格式不对');
    state.modules = deepClone(o.modules);
    state.intensity = o.intensity != null ? o.intensity : 100;
    if (!state.modules.eq || !Array.isArray(state.modules.eq.bands) || state.modules.eq.bands.length !== 10) state.modules.eq = { bands: defaultBands() };
    state.preset = 'imported'; state.smart = false; state.ab = null;
    saveStateNow(); applyAll(); syncUI(); syncBands(); ui.eqDirty = true;
    if (ui.stat) ui.stat.textContent = '导入成功';
    toast('导入成功', 'ok');
  } catch (e) { if (ui.stat) ui.stat.textContent = '导入失败：' + e.message; toast('导入失败', 'off'); }
}
function copyConfig() {
  var txt = JSON.stringify(currentConfig());
  if (ui.codeBox) ui.codeBox.value = txt;
  try { navigator.clipboard.writeText(txt); } catch (e) {}
  toast('已复制', 'ok');
}

// ---------------- 我的预设 ----------------
function saveUserPreset(name) {
  name = (name || '').trim() || ('预设' + (Object.keys(USER_PRESETS).length + 1));
  USER_PRESETS[name] = { modules: deepClone(state.modules), intensity: state.intensity, ts: Date.now() };
  saveUserPresets(USER_PRESETS); renderUserPresets();
  toast('已保存：' + name, 'ok');
}
function delUserPreset(name) {
  delete USER_PRESETS[name]; saveUserPresets(USER_PRESETS); renderUserPresets();
  toast('已删除：' + name);
}
function applyUserPreset(name) {
  var o = USER_PRESETS[name]; if (!o) return;
  state.modules = deepClone(o.modules);
  state.intensity = o.intensity != null ? o.intensity : 100;
  if (!state.modules.eq || !Array.isArray(state.modules.eq.bands) || state.modules.eq.bands.length !== 10) {
    state.modules.eq = { bands: defaultBands() };
  }
  state.preset = 'user:' + name; state.smart = false; state.ab = null;
  saveStateNow(); applyAll(); syncUI(); syncBands(); ui.eqDirty = true;
  toast('已应用：' + name, 'ok');
}
function renderUserPresets() {
  var g = ui.panel && ui.panel.querySelector('#ss-user-grid'); if (!g) return;
  g.innerHTML = '';
  Object.keys(USER_PRESETS).forEach(function (name) {
    var r = el('div', 'ss-user-row');
    var b = el('button', 'ss-item', name); b.addEventListener('click', function (e) { e.preventDefault(); applyUserPreset(name); });
    var d = el('button', 'ss-del', '×'); d.addEventListener('click', function (e) { e.preventDefault(); delUserPreset(name); });
    r.appendChild(b); r.appendChild(d); g.appendChild(r);
  });
}

// ---------------- IR 导入 ----------------
function openIRPicker() {
  var inp = el('input'); inp.type = 'file'; inp.accept = '.wav,audio/wav'; inp.style.display = 'none'; document.body.appendChild(inp);
  inp.addEventListener('change', function () {
    var f = inp.files && inp.files[0]; if (!f) return;
    var fr = new FileReader();
    fr.onload = function () {
      try {
        ctx.decodeAudioData(fr.result.slice(0), function (buf) {
          CUSTOM_IR = buf; CUSTOM_IR_NAME = f.name; state.modules.reverb.ir = 'custom'; applyReverb();
          toast('已载入 IR：' + f.name, 'ok'); saveState();
        }, function () { toast('IR 解码失败，用 wav', 'off'); });
      } catch (e) { toast('IR 载入失败', 'off'); }
    };
    fr.readAsArrayBuffer(f); inp.remove();
  });
  inp.click();
}

// ---------------- EQ 拖点（SVG 坐标 = viewBox 坐标） ----------------
function bindEQDrag() {
  var drag = -1;
  function pt(e) {
    var r = ui.eqCanvas.getBoundingClientRect();
    var vb = (ui.eqCanvas.getAttribute('viewBox') || '0 0 800 300').split(' ').map(Number);
    return { x: (e.clientX - r.left) * vb[2] / r.width, y: (e.clientY - r.top) * vb[3] / r.height };
  }
  ui.eqCanvas.addEventListener('pointerdown', function (e) {
    var q = pt(e), best = -1, bd = 28;
    state.modules.eq.bands.forEach(function (b, i) { var c = eqCanvasPos(b, i, ui.eqTotalDb), d = Math.hypot(c.x - q.x, c.y - q.y); if (d < bd) { bd = d; best = i; } });
    if (best >= 0) { pushUndo(); drag = best; selectBand(best); try { ui.eqCanvas.setPointerCapture(e.pointerId); } catch (er) {} }
  });
  ui.eqCanvas.addEventListener('pointermove', function (e) {
    if (drag < 0) return;
    var q = pt(e), vb = (ui.eqCanvas.getAttribute('viewBox') || '0 0 800 300').split(' ').map(Number);
    var W = vb[2], H = vb[3], amp = H / 2 - 14, b = state.modules.eq.bands[drag];
    var axisMax = ui.eqAxisMax || 12;
    b.freq = Math.round(clamp(20 * Math.pow(1000, q.x / W), 20, 20000));
    var targetDb = clamp((H / 2 - q.y) / amp * axisMax, -axisMax, axisMax);
    var others = knobDbAt(b.freq), fs = (ctx && ctx.sampleRate) || 44100, k = clamp(state.intensity, 0, 100) / 100;
    for (var i = 0; i < state.modules.eq.bands.length; i++) {
      if (i === drag) continue;
      var ob = state.modules.eq.bands[i], cf = eqCoefs({ type: ob.type, freq: ob.freq || EQ_FREQS[i], gain: ob.bypass ? 0 : (ob.gain || 0) * k, q: ob.q || 1 }, fs);
      others += coefMagDb(cf, b.freq, fs);
    }
    b.gain = +clamp((targetDb - others) / (k || 1), -15, 15).toFixed(1);
    applyEQ(); syncBands(); ui.eqDirty = true; drawEQCurve();
    var c = ui.bandCtl[drag];
    if (c) { c.gain.value = b.gain; c.gv.textContent = fmtDb(b.gain) + 'dB'; c.hz.textContent = fmtHz(b.freq); }
    selectBand(drag);
  });
  ui.eqCanvas.addEventListener('pointerup', function () { if (drag >= 0) { drag = -1; saveStateNow(); } });
}
// 旋钮低架/高架/轮廓在某个频率上的增益，用于曲线和圆点对齐
function knobDbAt(f) {
  var k = clamp(state.intensity, 0, 100) / 100, kn = state.knobs || {};
  var b = clamp(kn.bass || 0, 0, 100) / 100 * 15 * k;
  var a = clamp(kn.air || 0, 0, 100) / 100 * 18 * k;
  var c = clamp(kn.air || 0, 0, 100) / 100 * 8 * k;
  var ratio = Math.log(Math.max(1, f) / 2800) / Math.LN2;
  return b / (1 + Math.pow(f / 88, 2))
    + a / (1 + Math.pow(6500 / f, 2))
    + c * Math.exp(-(ratio * ratio) / (2 * 1.2 * 1.2 * 0.32));
}
function eqCanvasPos(b, i, totalDb) {
  var vb = (ui.eqCanvas.getAttribute('viewBox') || '0 0 800 300').split(' ').map(Number);
  var W = vb[2], H = vb[3];
  var f = clamp(b.freq || EQ_FREQS[i], 20, 20000);
  var db = typeof totalDb === 'function' ? totalDb(f) : clamp((b.gain || 0) + knobDbAt(f), -15, 15);
  return { x: Math.log(f / 20) / Math.log(1000) * W, y: H / 2 - db / 15 * (H / 2 - 14) };
}
