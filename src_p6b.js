
// ---------------- 动态 / 混响 / 声场 / IO / 生态 ----------------
// 注意：所有回调都实时从 state.modules 取值，不缓存对象引用，
// 否则切预设（state.modules 整体替换）后控件就写到废弃对象上，表现为「调了没反应」。

function buildDynPage(p) {
  var g1 = group('激励 / 饱和', '谐波饱和：电子管偏暖、磁带偏柔、柔和最轻；驱动 0–0.3、空气感 0–7.2，小音量也出厚度不糊'); p.appendChild(g1);
  var typeSel = select([
    { value: 'off', label: '关闭' }, { value: 'tube', label: '电子管' }, { value: 'tape', label: '磁带' }, { value: 'soft', label: '柔和' }
  ], state.modules.excite.type, function (v) { state.modules.excite.type = v; applyExcite(); }, TIPS['类型'] + '；电子管偏暖、磁带偏柔、柔和最轻');
  // 类型说明放在分组标题上（简短一句），「类型」标签本身不弹浮层
  var g1t = g1.querySelector('.ss-group-h .ss-tip-anchor');
  if (g1t) g1t.setAttribute('data-tip', '激励类型：电子管偏暖、磁带偏柔、柔和最轻');
  g1.appendChild(row('类型', typeSel, null, ''));
  bindCtl(function () { return state.modules.excite.type; }, function (x) { typeSel.value = x; });

  var d = slider(0, EXCITE_DRIVE_MAX, 0.01, Math.min(state.modules.excite.drive, EXCITE_DRIVE_MAX), function (v) { state.modules.excite.drive = v; applyExcite(); }, function (x) { return num(x, 2); }, 0, TIPS['驱动'] + '（上限 ' + EXCITE_DRIVE_MAX + '）');
  var a = slider(0, EXCITE_AIR_MAX, 0.2, Math.min(state.modules.excite.air, EXCITE_AIR_MAX), function (v) { state.modules.excite.air = v; applyExcite(); }, function (x) { return num(x, 1); }, 0, TIPS['空气感'] + '（上限 ' + EXCITE_AIR_MAX + '）');
  g1.appendChild(row('驱动', d.s, d.v, TIPS['驱动'])); g1.appendChild(row('空气感', a.s, a.v, TIPS['空气感']));
  bindCtl(function () { return state.modules.excite.drive; }, d.set);
  bindCtl(function () { return state.modules.excite.air; }, a.set);

  var g2 = group('压缩器'); p.appendChild(g2);
  var cw = el('div', 'ss-comp');
  [['阈值dB', 'th', -45, 0, 1, 0, 0], ['拐点', 'knee', 0, 60, 1, 0, 0], ['比率', 'ratio', 1, 20, 0.5, 0, 1],
   ['启动', 'at', 0, 1, 0.005, 2, 0.01], ['释放', 'rel', 0, 1, 0.01, 2, 0.25], ['补偿dB', 'makeup', -24, 24, 0.5, 1, 0]].forEach(function (cfg) {
    var key = cfg[1];
    var fmt = function (x) {
      if (key === 'at' || key === 'rel') return Math.round(x * 1000) + 'ms';
      return num(x, cfg[5]);
    };
    var s = slider(cfg[2], cfg[3], cfg[4], state.modules.comp[key], function (v) { state.modules.comp[key] = v; applyComp(); }, fmt, cfg[6], TIPS[cfg[0]] || '');
    cw.appendChild(row(cfg[0], s.s, s.v, TIPS[cfg[0]] || ''));
    bindCtl(function () { return state.modules.comp[key]; }, s.set);
  });
  g2.appendChild(cw);
  var lc = check('真峰限幅', state.modules.comp.limiter, function (v) { state.modules.comp.limiter = v; applyComp(); }, '真峰限幅：把超过天花板的峰值压住，防止数字削波，强烈建议常开');
  g2.appendChild(lc.wrap);
  bindCtl(function () { return !!state.modules.comp.limiter; }, lc.set);
  var ce = slider(-12, 0, 0.5, state.modules.comp.ceiling == null ? -1 : state.modules.comp.ceiling, function (v) { state.modules.comp.ceiling = v; applyComp(); }, function (x) { return num(x, 1) + 'dB'; }, -1, TIPS['限幅顶']);
  g2.appendChild(row('限幅顶', ce.s, ce.v, TIPS['限幅顶']));
  bindCtl(function () { var c = state.modules.comp; return c.ceiling == null ? -1 : c.ceiling; }, ce.set);
}

function buildSpacePage(p) {
  var g = group('卷积混响', '小房间短而贴耳，音乐厅长而宽，舞台偏亮有反射，钢板极亮而密，教堂最长最暗，弹簧带金属梳状'); p.appendChild(g);
  var opts = Object.keys(IR_DEFS).map(function (k) { return { value: k, label: IR_DEFS[k].label }; });
  opts.push({ value: 'custom', label: '自定义 IR…' });
  var irSel = select(opts, state.modules.reverb.ir, function (v) {
    // 没载入过自定义 IR 时先弹选择器，选完文件解码成功再切到 custom；
    // 取消选择就保持原来的空间，不会出现「选了自定义却没声音」。
    if (v === 'custom' && !CUSTOM_IR) { openIRPicker(); syncUI(); return; }
    state.modules.reverb.ir = v;
    // 换空间时按空间特性给一套合适的预延时/尺寸，省得每次手动调；
    // 用户之后仍然可以随意改，改完以手动为准。
    var def = IR_DEFS[v];
    if (def && v !== 'none' && v !== 'custom') {
      state.modules.reverb.predelay = Math.round(def.pre * 1000);
      state.modules.reverb.size = +(1.0 + (def.rt || 1) * 0.6).toFixed(1);
    }
    applyReverb();
    toast('混响：' + (IR_DEFS[v] ? IR_DEFS[v].label : '自定义'));
  }, TIPS['空间']);
  g.appendChild(row('空间', irSel, null, TIPS['空间']));
  bindCtl(function () { return state.modules.reverb.ir; }, function (x) { irSel.value = x; });

  var w = slider(0, 1.2, 0.01, state.modules.reverb.wet, function (v) { state.modules.reverb.wet = v; applyReverb(); }, function (x) { return Math.round(x * 100) + '%'; }, 0, TIPS['湿度']);
  var pd = slider(0, 300, 1, state.modules.reverb.predelay, function (v) { state.modules.reverb.predelay = v; applyReverb(); }, function (x) { return Math.round(x) + 'ms'; }, 0, TIPS['预延时']);
  var sz = slider(0.5, 6, 0.1, state.modules.reverb.size, function (v) { state.modules.reverb.size = v; applyReverb(); }, function (x) { return num(x, 1); }, 1.0, TIPS['尺寸']);
  g.appendChild(row('湿度', w.s, w.v, TIPS['湿度'])); g.appendChild(row('预延时', pd.s, pd.v, TIPS['预延时'])); g.appendChild(row('尺寸', sz.s, sz.v, TIPS['尺寸']));
  bindCtl(function () { return state.modules.reverb.wet; }, w.set);
  bindCtl(function () { return state.modules.reverb.predelay; }, pd.set);
  bindCtl(function () { return state.modules.reverb.size; }, sz.set);

  var imp = el('button', 'ss-btn', '导入自定义 IR (.wav)');
  imp.addEventListener('click', function (e) { e.preventDefault(); openIRPicker(); });
  g.appendChild(imp);
  ui.irHint = el('p', 'ss-hint ss-stat', CUSTOM_IR ? ('已载入：' + CUSTOM_IR_NAME) : '');
  ui.irHint.style.display = CUSTOM_IR ? '' : 'none';
  g.appendChild(ui.irHint);
}

function buildStereoPage(p) {
  var g = group('立体声场 / 中侧'); p.appendChild(g);
  var w = slider(-1, 1, 0.05, state.modules.stereo.width, function (v) { state.modules.stereo.width = v; applyStereo(); }, function (x) { return Math.round((x + 1) / 2 * 100); }, 0, TIPS['宽度']);
  var mid = slider(-18, 18, 0.5, state.modules.stereo.mid, function (v) { state.modules.stereo.mid = v; applyStereo(); }, function (x) { return num(x, 1) + 'dB'; }, 0, TIPS['中央M']);
  var side = slider(-18, 18, 0.5, state.modules.stereo.side, function (v) { state.modules.stereo.side = v; applyStereo(); }, function (x) { return num(x, 1) + 'dB'; }, 0, TIPS['侧向S']);
  var lc = slider(0, 1000, 10, state.modules.stereo.sideLowcut, function (v) { state.modules.stereo.sideLowcut = v; applyStereo(); }, function (x) { return x > 0 ? Math.round(x) + 'Hz' : '关'; }, 0, TIPS['侧向低切']);
  g.appendChild(row('宽度', w.s, w.v, TIPS['宽度'])); g.appendChild(row('中央M', mid.s, mid.v, TIPS['中央M']));
  g.appendChild(row('侧向S', side.s, side.v, TIPS['侧向S'])); g.appendChild(row('侧向低切', lc.s, lc.v, TIPS['侧向低切']));
  bindCtl(function () { return state.modules.stereo.width; }, w.set);
  bindCtl(function () { return state.modules.stereo.mid; }, mid.set);
  bindCtl(function () { return state.modules.stereo.side; }, side.set);
  bindCtl(function () { return state.modules.stereo.sideLowcut; }, lc.set);

  var g2 = group('低音谐波增强', '给超低音补谐波，小喇叭也能听到低频；平时用顶部「低音」旋钮就够，那个是干净的'); p.appendChild(g2);
  var on = check('开启', state.modules.bass.on, function (v) { state.modules.bass.on = v; applyBass(); }, '低音谐波增强开关，默认关闭');
  g2.appendChild(on.wrap);
  bindCtl(function () { return !!state.modules.bass.on; }, on.set);
  var f = slider(30, 250, 5, state.modules.bass.freq, function (v) { state.modules.bass.freq = v; applyBass(); }, function (x) { return Math.round(x) + 'Hz'; }, 90, TIPS['中心频率']);
  var am = slider(0, 1, 0.05, state.modules.bass.amount, function (v) { state.modules.bass.amount = v; applyBass(); }, function (x) { return num(x, 1); }, 0, TIPS['谐波量']);
  g2.appendChild(row('中心频率', f.s, f.v, TIPS['中心频率'])); g2.appendChild(row('谐波量', am.s, am.v, TIPS['谐波量']));
  bindCtl(function () { return state.modules.bass.freq; }, f.set);
  bindCtl(function () { return state.modules.bass.amount; }, am.set);

  var g3 = group('耳机交叉馈送', '把对侧声音串一点过来，模拟两隻音箱的位置，戴耳机久听不累'); p.appendChild(g3);
  var cfOn = check('开启', state.modules.crossfeed.on, function (v) { state.modules.crossfeed.on = v; applyCrossfeed(); }, '交叉馈送开关，戴耳机时建议开');
  g3.appendChild(cfOn.wrap);
  bindCtl(function () { return !!state.modules.crossfeed.on; }, cfOn.set);
  var cfSel = select([{ value: 'low', label: '弱' }, { value: 'mid', label: '中' }, { value: 'high', label: '强' }],
    state.modules.crossfeed.preset, function (v) { state.modules.crossfeed.preset = v; applyCrossfeed(); }, TIPS['强度档']);
  g3.appendChild(row('强度档', cfSel, null, TIPS['强度档']));
  bindCtl(function () { return state.modules.crossfeed.preset; }, function (x) { cfSel.value = x; });
  var cfLv = slider(0, 1.2, 0.05, state.modules.crossfeed.level, function (v) { state.modules.crossfeed.level = v; applyCrossfeed(); }, function (x) { return Math.round(x * 100) + '%'; }, 0, TIPS['混合量']);
  g3.appendChild(row('混合量', cfLv.s, cfLv.v, TIPS['混合量']));
  bindCtl(function () { return state.modules.crossfeed.level; }, cfLv.set);
}

function buildIOPage(p) {
  var g = group('输入'); p.appendChild(g);
  var c = check('响度自动匹配（EBU R128）', state.modules.input.autoLoud, function (v) {
    state.modules.input.autoLoud = v; if (!v) { state.modules.input.autoGainDb = 0; autoDb = 0; } applyInput();
  }, '按 EBU R128 测节目响度，自动补到 -14 LUFS，让不同歌曲响度一致');
  g.appendChild(c.wrap);
  bindCtl(function () { return !!state.modules.input.autoLoud; }, c.set);
  var ig = slider(-24, 24, 0.5, state.modules.input.gain, function (v) { state.modules.input.gain = v; applyInput(); }, function (x) { return num(x, 1) + 'dB'; }, 0, TIPS['输入增益']);
  g.appendChild(row('输入增益', ig.s, ig.v, TIPS['输入增益']));
  bindCtl(function () { return state.modules.input.gain; }, ig.set);

  var g2 = group('输出', '离开效果链后的总增益；音量与静音由插件接管，宿主滑块照常有效'); p.appendChild(g2);
  var og = slider(-24, 12, 0.5, state.modules.output.gain, function (v) { state.modules.output.gain = v; applyOutput(); }, function (x) { return num(x, 1) + 'dB'; }, 0, TIPS['输出增益']);
  g2.appendChild(row('输出增益', og.s, og.v, TIPS['输出增益']));
  bindCtl(function () { return state.modules.output.gain; }, og.set);
}

function buildLibPage(p) {
  var g = group('配置导入导出', '导出当前配置成 JSON 发给别人，或粘贴别人的 JSON 导入'); p.appendChild(g);
  var r = el('div', 'ss-row2');
  var exp = el('button', 'ss-btn', '导出'); exp.title = '导出当前配置为 JSON 并复制'; exp.addEventListener('click', function (e) { e.preventDefault(); exportPreset(); });
  var imp = el('button', 'ss-btn', '导入'); imp.title = '导入文本框里的 JSON'; imp.addEventListener('click', function (e) { e.preventDefault(); importPreset(); });
  var cp = el('button', 'ss-btn', '复制'); cp.title = '复制当前配置 JSON'; cp.addEventListener('click', function (e) { e.preventDefault(); copyConfig(); });
  r.appendChild(exp); r.appendChild(imp); r.appendChild(cp); g.appendChild(r);
  ui.codeBox = el('textarea', 'ss-code'); ui.codeBox.placeholder = 'JSON';
  var cf = el('div', 'ss-field'); cf.appendChild(ui.codeBox); g.appendChild(cf);
  ui.stat = el('div', 'ss-stat', ''); g.appendChild(ui.stat);

  var g2 = group('耳机校正 AutoEQ', '粘贴 autoeq.app 生成的 ParametricEQ.txt 内容，自动铺到 10 段 EQ，Preamp 落到输入增益'); p.appendChild(g2);
  ui.aeqBox = el('textarea', 'ss-code');
  ui.aeqBox.placeholder = 'Preamp: -6.8 dB\nFilter 1: ON PK Fc 105 Hz Gain 6.9 dB Q 3.000';
  var af = el('div', 'ss-field'); af.appendChild(ui.aeqBox); g2.appendChild(af);
  var r2 = el('div', 'ss-row2');
  var imp2 = el('button', 'ss-btn', '导入 AutoEQ');
  imp2.addEventListener('click', function (e) { e.preventDefault(); importAutoEQ(); });
  var clr = el('button', 'ss-btn', '清空校正');
  clr.addEventListener('click', function (e) {
    e.preventDefault();
    pushUndo();
    applyPreset('off');
    toast('校已清空，已回到原音', 'ok');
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
  pushUndo();
  cancelSmart();
  var bands = defaultBands();
  for (var i = 0; i < 10; i++) {
    var f = r.filters[i];
    if (f) bands[i] = { type: f.type, freq: clamp(f.freq, 20, 20000), gain: clamp(f.gain, -15, 15), q: clamp(f.q, 0.1, 10) };
    else bands[i] = { type: 'peaking', freq: EQ_FREQS[i], gain: 0, q: 1 };
  }
  state.modules.eq = { bands: bands };
  state.modules.input.gain = clamp(r.preamp, -24, 24);
  state.modules.input.autoLoud = false; state.modules.input.autoGainDb = 0; autoDb = 0; kwMs = 0;
  state.preset = 'imported'; state.smart = false; state.ab = null;
  sanitizeState();
  saveStateNow(); applyAll();
  if (ui.aeqStat) ui.aeqStat.textContent = '已导入 ' + r.filters.length + ' 段';
  toast('AutoEQ 已导入 ' + r.filters.length + ' 段', 'ok');
}
function currentConfig() { return { v: 1, name: state.preset, intensity: state.intensity, knobs: deepClone(state.knobs || { bass: 0, air: 0 }), modules: deepClone(state.modules) }; }
function exportPreset() {
  var txt = JSON.stringify(currentConfig());
  if (ui.codeBox) ui.codeBox.value = txt;
  try { var pr = navigator.clipboard.writeText(txt); if (pr && pr.catch) pr.catch(function () {}); } catch (e) {}
  if (ui.stat) ui.stat.textContent = '已导出';
  toast('已导出', 'ok');
}
function importPreset() {
  var txt = ui.codeBox ? ui.codeBox.value.trim() : '';
  if (!txt) { toast('先粘贴 JSON', 'off'); return; }
  try {
    var o = JSON.parse(txt); if (!o || !o.modules || typeof o.modules !== 'object') throw new Error('格式不对');
    pushUndo();
    cancelSmart();
    state.modules = deepClone(o.modules);
    state.intensity = clamp(isFinite(+o.intensity) ? +o.intensity : 100, 0, 100);
    if (o.knobs && typeof o.knobs === 'object') {
      state.knobs = { bass: clamp(+o.knobs.bass || 0, 0, 100), air: clamp(+o.knobs.air || 0, 0, 100) };
    }
    state.preset = 'imported'; state.smart = false; state.ab = null;
    sanitizeState();
    state.modules.input.autoGainDb = 0; autoDb = 0; kwMs = 0;
    saveStateNow(); applyAll();
    if (ui.stat) ui.stat.textContent = '导入成功';
    toast('导入成功', 'ok');
  } catch (e) { if (ui.stat) ui.stat.textContent = '导入失败：' + e.message; toast('导入失败', 'off'); }
}
function copyConfig() {
  var txt = JSON.stringify(currentConfig());
  if (ui.codeBox) ui.codeBox.value = txt;
  try { var pr = navigator.clipboard.writeText(txt); if (pr && pr.catch) pr.catch(function () {}); } catch (e) {}
  toast('已复制', 'ok');
}

// ---------------- 我的预设 ----------------
function saveUserPreset(name) {
  name = (name || '').trim() || ('预设' + (Object.keys(USER_PRESETS).length + 1));
  USER_PRESETS[name] = { modules: deepClone(state.modules), intensity: state.intensity, knobs: deepClone(state.knobs || { bass: 0, air: 0 }), ts: Date.now() };
  saveUserPresets(USER_PRESETS); ui._presetKey = ''; renderUserPresets();
  toast('已保存：' + name, 'ok');
}
function delUserPreset(name) {
  delete USER_PRESETS[name]; saveUserPresets(USER_PRESETS); ui._presetKey = ''; renderUserPresets();
  toast('已删除：' + name);
}
function applyUserPreset(name) {
  var o = USER_PRESETS[name]; if (!o) return;
  pushUndo();
  cancelSmart();
  state.modules = deepClone(o.modules);
  state.intensity = clamp(isFinite(+o.intensity) ? +o.intensity : 100, 0, 100);
  state.knobs = o.knobs ? { bass: clamp(+o.knobs.bass || 0, 0, 100), air: clamp(+o.knobs.air || 0, 0, 100) } : { bass: 0, air: 0 };
  state.preset = 'user:' + name; state.smart = false; state.ab = null;
  sanitizeState();
  state.modules.input.autoGainDb = 0; autoDb = 0; kwMs = 0;
  saveStateNow(); applyAll();
  toast('已应用：' + name, 'ok');
}
function renderUserPresets() {
  var g = ui.panel && ui.panel.querySelector('#ss-user-grid'); if (!g) return;
  g.innerHTML = '';
  Object.keys(USER_PRESETS).forEach(function (name) {
    var r = el('div', 'ss-user-row');
    var b = el('button', 'ss-item', name); b.title = '点击套用';
    b.addEventListener('click', function (e) { e.preventDefault(); applyUserPreset(name); });
    var d = el('button', 'ss-del', '×'); d.title = '删除';
    d.addEventListener('click', function (e) { e.preventDefault(); delUserPreset(name); });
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
          if (ui.irHint) { ui.irHint.textContent = '已载入：' + CUSTOM_IR_NAME; ui.irHint.style.display = ''; }
          syncUI();
          toast('已载入 IR：' + f.name, 'ok'); saveState();
        }, function () { toast('IR 解码失败，用 wav', 'off'); });
      } catch (e) { toast('IR 载入失败', 'off'); }
    };
    fr.readAsArrayBuffer(f); inp.remove();
  });
  inp.addEventListener('cancel', function () { try { inp.remove(); } catch (e) {} });
  inp.click();
}

// ---------------- EQ 拖点（SVG 坐标 = viewBox 坐标） ----------------
function bindEQDrag() {
  var drag = -1;
  function pt(e) {
    var r = ui.eqCanvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (ui._vbW || 800) / r.width, y: (e.clientY - r.top) * (ui._vbH || 300) / r.height };
  }
  ui.eqCanvas.addEventListener('pointerdown', function (e) {
    var q = pt(e), best = -1, bd = 28;
    var bands0 = state.modules.eq.bands;
    for (var bi = 0; bi < bands0.length; bi++) { var c = eqCanvasPos(bands0[bi], bi, ui.eqTotalDb), d = Math.hypot(c.x - q.x, c.y - q.y); if (d < bd) { bd = d; best = bi; } }
    if (best >= 0) { pushUndo(); drag = best; selectBand(best); try { ui.eqCanvas.setPointerCapture(e.pointerId); } catch (er) {} }
  });
  ui.eqCanvas.addEventListener('pointermove', function (e) {
    if (drag < 0) return;
    var q = pt(e);
    var W = ui._vbW || 800, H = ui._vbH || 300, amp = H / 2 - 14, b = state.modules.eq.bands[drag];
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
    // applyEQ 内部已标脏并唤醒渲染循环；syncBands 只更新变化的值，滑动时不再重复写控件与重绘
    applyEQ(); syncBands(); scheduleDraw();
  });
  function endDrag() { if (drag >= 0) { drag = -1; saveStateNow(); } }
  ui.eqCanvas.addEventListener('pointerup', endDrag);
  ui.eqCanvas.addEventListener('pointercancel', endDrag);
  ui.eqCanvas.addEventListener('lostpointercapture', endDrag);
  window.addEventListener('pointerup', endDrag);
}
// 旋钮低架/高架/轮廓在某个频率上的增益，用于曲线和圆点对齐；可传入缓动中的显示值
function knobDbVals(f, bass, air, k) {
  var b = clamp(bass || 0, 0, 100) / 100 * 15 * k;
  var a = clamp(air || 0, 0, 100) / 100 * 18 * k;
  var c = clamp(air || 0, 0, 100) / 100 * 8 * k;
  var ratio = Math.log(Math.max(1, f) / 2800) / Math.LN2;
  return b / (1 + Math.pow(f / 88, 2))
    + a / (1 + Math.pow(6500 / f, 2))
    + c * Math.exp(-(ratio * ratio) / (2 * 1.2 * 1.2 * 0.32));
}
function knobDbAt(f) {
  var k = clamp(state.intensity, 0, 100) / 100, kn = state.knobs || {};
  return knobDbVals(f, kn.bass || 0, kn.air || 0, k);
}
function eqCanvasPos(b, i, totalDb) {
  var W = ui._vbW || 800, H = ui._vbH || 300;
  var f = clamp(b.freq || EQ_FREQS[i], 20, 20000);
  var axisMax = ui.eqAxisMax || 12;
  var db = typeof totalDb === 'function' ? totalDb(f) : clamp((b.gain || 0) + knobDbAt(f), -axisMax, axisMax);
  return { x: Math.log(f / 20) / Math.log(1000) * W, y: H / 2 - db / axisMax * (H / 2 - 14) };
}
