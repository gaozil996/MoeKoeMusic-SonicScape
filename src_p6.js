
// ---------------- 快捷旋钮 ----------------
function knobText(k, v) {
  if (k === 'bass') return '+' + Math.round(clamp(v, 0, 100) / 100 * 15) + 'dB';
  if (k === 'air') return '+' + Math.round(clamp(v, 0, 100) / 100 * 18) + 'dB';
  if (k === 'space') return (v > 50 ? '+' : '') + Math.round((v - 50) / 50 * 100) + '%';
  return Math.round(v / 100 * 120) + '%';
}
function knobSub(k, v) {
  if (k === 'bass') return '88Hz 低架 + 动态';
  if (k === 'air') return '6.5k 高架 + 2.8k 轮廓';
  if (k === 'space') return '立体声宽度';
  return '卷积混响湿度';
}
function buildHero(hero) {
  hero.innerHTML = '';
  var knobs = el('div', 'ss-knobs');
  var kv0 = knobsFromModules();
  [['bass', '低音'], ['air', '亮度'], ['space', '声场'], ['reverb', '混响']].forEach(function (p) {
    var k = p[0], label = p[1];
    var box = el('div', 'ss-knob'); box.setAttribute('data-knob-box', k);
    var top = el('div', 'ss-knob-top');
    var start = kv0[k];
    var val = el('div', 'ss-knob-v', knobText(k, start));
    top.appendChild(el('span', 'ss-knob-l', label)); top.appendChild(val);
    box.appendChild(top);
    var rng = el('input', 'ss-knob-r'); rng.type = 'range'; rng.min = 0; rng.max = 100; rng.step = 1;
    rng.setAttribute('data-knob', k);
    rng.setAttribute('data-def', k === 'space' ? 50 : 0);
    rng.value = start;
    rng.addEventListener('pointerdown', pushUndo);
    rng.addEventListener('input', function () { setKnob(k, parseFloat(rng.value)); syncUI(); });
    rng.addEventListener('dblclick', function () {
      var d = parseInt(rng.getAttribute('data-def'), 10);
      pushUndo(); rng.value = d; setKnob(k, d); syncUI(); saveStateNow(); toast(label + ' 已复位');
    });
    box.appendChild(rng);
    box.appendChild(el('div', 'ss-knob-sub', knobSub(k, start)));
    knobs.appendChild(box);
  });
  hero.appendChild(knobs);
  var sr = el('div', 'ss-row2 ss-strength');
  sr.appendChild(el('label', 'ss-lab', '智能响度'));
  var lc = check('自动匹配 -14 LUFS', state.modules.input.autoLoud, function (v) {
    state.modules.input.autoLoud = v; if (!v) { state.modules.input.autoGainDb = 0; autoDb = 0; } applyInput();
  });
  sr.appendChild(lc.wrap);
  hero.appendChild(sr);
  bindCtl(function () { return !!state.modules.input.autoLoud; }, lc.set);
  renderSimple();
}

function setKnob(k, v) {
  var m = state.modules;
  if (!state.knobs) state.knobs = { bass: 0, air: 0 };
  if (k === 'bass') { state.knobs.bass = clamp(v, 0, 100); saveState(); applyKnobs(); return; }
  if (k === 'air') { state.knobs.air = clamp(v, 0, 100); saveState(); applyKnobs(); return; }
  if (k === 'space') { m.stereo.width = (v - 50) / 50 * 1.0; }
  else if (k === 'reverb') {
    m.reverb.wet = v / 100 * 1.2;
    if (v <= 2) m.reverb.ir = 'none';
    else if (m.reverb.ir === 'none') m.reverb.ir = 'room';
  }
  saveStateNow(); applyAll(); syncUI();
}
function knobsFromModules() {
  var m = state.modules, kn = state.knobs || {};
  return {
    bass: Math.round(clamp(kn.bass || 0, 0, 100)),
    air: Math.round(clamp(kn.air || 0, 0, 100)),
    space: Math.round(((m.stereo && m.stereo.width || 0) + 1) / 2 * 100),
    reverb: Math.round(Math.min(1, (m.reverb && m.reverb.wet || 0) / 1.2) * 100)
  };
}
function renderSimple() {
  var kv = knobsFromModules();
  var boxes = document.querySelectorAll('[data-knob-box]');
  for (var i = 0; i < boxes.length; i++) {
    var k = boxes[i].getAttribute('data-knob-box');
    var r = boxes[i].querySelector('.ss-knob-r');
    if (r) r.value = kv[k];
    var v = boxes[i].querySelector('.ss-knob-v');
    if (v) v.textContent = knobText(k, kv[k]);
    var sub = boxes[i].querySelector('.ss-knob-sub');
    if (sub) sub.textContent = knobSub(k, kv[k]);
  }
}

// ---------------- 预设库（可搜索，紧凑列表） ----------------
function buildPresetSide(side) {
  var g = group('全部预设');
  var search = el('input', 'ss-txt ss-preset-search'); search.placeholder = '搜索 31 个预设…';
  search.addEventListener('input', function () { ui.presetFilter = search.value.trim().toLowerCase(); refreshPresetList(); });
  g.appendChild(search);
  var grid = el('div', 'ss-pgrid'); grid.id = 'ss-preset-grid'; g.appendChild(grid);
  side.appendChild(g);

  var g2 = group('我的预设');
  var ug = el('div', 'ss-pgrid'); ug.id = 'ss-user-grid'; g2.appendChild(ug);
  var sr = el('div', 'ss-user-row');
  var nameInp = el('input', 'ss-txt'); nameInp.placeholder = '预设名'; nameInp.id = 'ss-preset-name';
  var saveBtn = el('button', 'ss-btn ss-btn-sm', '保存');
  saveBtn.addEventListener('click', function (e) { e.preventDefault(); saveUserPreset(nameInp.value); });
  sr.appendChild(nameInp); sr.appendChild(saveBtn); g2.appendChild(sr);
  side.appendChild(g2);
  refreshPresetList();
}
function refreshPresetList() {
  var grid = document.getElementById('ss-preset-grid');
  if (!grid) return;
  grid.innerHTML = '';
  var q = ui.presetFilter || '';
  PRESETS.forEach(function (it) {
    if (q && (it.name + ' ' + it.group).toLowerCase().indexOf(q) < 0) return;
    var b = el('button', 'ss-item' + (state.preset === it.id ? ' ss-on' : ''), it.name);
    b.setAttribute('data-id', it.id); b.title = it.group + ' · ' + it.name;
    b.addEventListener('click', function (e) { e.preventDefault(); pushUndo(); applyPreset(it.id); });
    grid.appendChild(b);
  });
  if (!grid.children.length) grid.appendChild(el('div', 'ss-hint', '没有匹配的预设'));
  renderUserPresets();
}
function renderUserPresets() {
  var ug = document.getElementById('ss-user-grid');
  if (!ug) return;
  ug.innerHTML = '';
  Object.keys(USER_PRESETS).forEach(function (name) {
    var r = el('div', 'ss-user-row');
    var b = el('button', 'ss-item', name);
    b.addEventListener('click', function (e) { e.preventDefault(); pushUndo(); applyUserPreset(name); });
    var d = el('button', 'ss-del', '×'); d.title = '删除';
    d.addEventListener('click', function (e) { e.preventDefault(); deleteUserPreset(name); });
    r.appendChild(b); r.appendChild(d); ug.appendChild(r);
  });
}

// ---------------- 把 state 里的 EQ 值刷到控件上 ----------------
function syncBands() {
  for (var i = 0; i < ui.bandCtl.length; i++) {
    var c = ui.bandCtl[i], b = state.modules.eq.bands[i];
    if (!b) continue;
    c.gain.value = b.gain; c.gv.textContent = fmtDb(b.gain) + 'dB';
    c.hz.textContent = fmtHz(b.freq); c.hzInp.value = Math.round(b.freq);
    c.qv.textContent = 'Q ' + num(b.q, 1);
    c.col.classList.toggle('ss-bypass', !!b.bypass);
  }
  if (ui.bb) selectBand(ui.selBand);
}
