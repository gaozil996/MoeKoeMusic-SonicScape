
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
    box.appendChild(el('span', 'ss-topline'));
    var top = el('div', 'ss-knob-top');
    var start = kv0[k];
    var val = el('div', 'ss-knob-v', knobText(k, start));
    var kl = el('span', 'ss-knob-l ss-tip-anchor', label);
    if (typeof TIPS !== 'undefined' && TIPS[label]) kl.setAttribute('data-tip', TIPS[label]);
    top.appendChild(kl); top.appendChild(val);
    box.appendChild(top);
    var rng = el('input', 'ss-knob-r'); rng.type = 'range'; rng.min = 0; rng.max = 100; rng.step = 1;
    rng.setAttribute('data-knob', k);
    var kDef = k === 'space' ? 50 : 0;
    rng.setAttribute('data-def', kDef);
    paintBase(rng, kDef + '%');
    rng.title = '基准 ' + knobText(k, kDef) + ' · 双击复位';
    rng.value = start;
    paintFill(rng);
    rng.addEventListener('pointerdown', pushUndo);
    rng.addEventListener('input', function () {
      paintFill(rng); setKnob(k, parseFloat(rng.value));
      if (k === 'bass' || k === 'air') scheduleSimpleUI(); else scheduleSyncUI();
    });
    rng.addEventListener('change', function () { renderSimple(true); if (rng.blur) rng.blur(); });
    rng.addEventListener('dblclick', function () {
      var d = parseInt(rng.getAttribute('data-def'), 10);
      pushUndo(); rng.value = d; paintFill(rng); setKnob(k, d); syncUI(); saveStateNow(); toast(label + ' 已复位');
    });
    box.appendChild(rng);
    // 旋钮卡底部一条细玻璃量条，随数值填充，像调音台上一排水平电平灯
    var gauge = el('div', 'ss-knob-gauge'); gauge.appendChild(el('i')); box.appendChild(gauge);
    box.appendChild(el('div', 'ss-knob-sub', knobSub(k, start)));
    knobs.appendChild(box);
  });
  hero.appendChild(knobs);
  var sr = el('div', 'ss-row2 ss-strength');
  var sll = el('label', 'ss-lab ss-tip-anchor', '智能响度'); sll.setAttribute('data-tip', (typeof TIPS !== 'undefined' && TIPS['智能响度']) || ''); sr.appendChild(sll);
  var lc = check('自动匹配 -14 LUFS', state.modules.input.autoLoud, function (v) {
    state.modules.input.autoLoud = v; if (!v) { state.modules.input.autoGainDb = 0; autoDb = 0; } applyInput();
  });
  sr.appendChild(lc.wrap);
  hero.appendChild(sr);
  bindCtl(function () { return !!state.modules.input.autoLoud; }, lc.set);
  // 快捷页节点是新建的，缓存列表必须重建，否则会一直改到上一批已经脱离文档的旧节点
  renderSimple._items = null;
  renderSimple();
}

function setKnob(k, v) {
  var m = state.modules;
  if (!state.knobs) state.knobs = { bass: 0, air: 0 };
  if (k === 'bass') { state.knobs.bass = clamp(v, 0, 100); saveState(); applyKnobs(); return; }
  if (k === 'air') { state.knobs.air = clamp(v, 0, 100); saveState(); applyKnobs(); return; }
  if (k === 'space') { m.stereo.width = (v - 50) / 50 * 1.0; applyStereo(); saveState(); syncUI(); return; }
  if (k === 'reverb') {
    m.reverb.wet = v / 100 * 1.2;
    if (v <= 2) m.reverb.ir = 'none';
    else if (m.reverb.ir === 'none') m.reverb.ir = 'room';
    applyReverb(); saveState(); syncUI(); return;
  }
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
function renderSimple(force) {
  var kv = knobsFromModules();
  // 节点只在第一次查询，之后只在数值变化时写 DOM，拖动时不再整屏刷文本和属性
  if (!renderSimple._items || !renderSimple._items.length || !renderSimple._items[0].v || !renderSimple._items[0].v.isConnected) {
    renderSimple._items = [];
    var boxes = document.querySelectorAll('[data-knob-box]');
    for (var i = 0; i < boxes.length; i++) {
      renderSimple._items.push({ k: boxes[i].getAttribute('data-knob-box'), r: boxes[i].querySelector('.ss-knob-r'), v: boxes[i].querySelector('.ss-knob-v'), sub: boxes[i].querySelector('.ss-knob-sub'), g: boxes[i].querySelector('.ss-knob-gauge > i') });
    }
  }
  var it = renderSimple._items;
  var nowT = performance.now(), pendingText = false;
  for (var j = 0; j < it.length; j++) {
    var o = it[j], val = kv[o.k];
    if (o.r && o.r._shown !== val) { o.r._shown = val; o.r.value = val; paintFill(o.r); }
    if (o.v) {
      var t = knobText(o.k, val);
      // 读数与弹跳动效最多 20Hz 更新；拖完松手时 renderSimple(true) 强制落到最终值，避免每帧改文字触发布局
      if (o.v._t !== t) {
        if (force || !o.v._t || nowT - (o._tt || 0) > 44) {
          o._tt = nowT;
          o.v._t = t; o.v.textContent = t;
          // 数值变化时轻轻弹一下并亮一下；连续拖动时限频，避免每帧都起动画
          if (!o.v._bt || nowT - o.v._bt > 130) {
            o.v._bt = nowT;
            if (o.v.animate) { try { o.v.animate([{ transform: 'scale(1.16)', textShadow: '0 0 18px rgba(190,255,247,.95)' }, { transform: 'scale(1)', textShadow: '0 0 14px rgba(90,216,204,.35)' }], { duration: 200, easing: 'cubic-bezier(.2,1.5,.4,1)' }); } catch (e) {} }
          }
        } else pendingText = true;
      }
    }
    if (o.sub) { var sb = knobSub(o.k, val); if (o.sub._t !== sb) { o.sub._t = sb; o.sub.textContent = sb; } }
    if (o.g) { var sc = clamp(val, 0, 100) / 100; var st = sc.toFixed(3); if (o.g._v !== st) { o.g._v = st; o.g.style.transform = 'scaleX(' + st + ')'; } }
  }
  if (pendingText && !renderSimple._trail) renderSimple._trail = setTimeout(function () {
    renderSimple._trail = 0;
    if (ui.panel && ui.panel.isConnected) renderSimple();
  }, 50);
}

// ---------------- 预设库（可搜索，紧凑列表） ----------------
function buildPresetSide(side) {
  var g = group('全部预设', '搜索或点击名字快速套用 31 套内置预设');
  var search = el('input', 'ss-txt ss-preset-search'); search.placeholder = '搜索预设';
  search.addEventListener('input', function () { ui.presetFilter = search.value.trim().toLowerCase(); refreshPresetList(); });
  var sf = el('div', 'ss-field'); sf.appendChild(search); g.appendChild(sf);
  var grid = el('div', 'ss-pgrid'); grid.id = 'ss-preset-grid'; g.appendChild(grid);
  side.appendChild(g);

  var g2 = group('我的预设', '输入名字点保存，把当前参数存成自己的预设');
  var ug = el('div', 'ss-pgrid'); ug.id = 'ss-user-grid'; g2.appendChild(ug);
  var sr = el('div', 'ss-user-row');
  var nameInp = el('input', 'ss-txt'); nameInp.placeholder = '名称'; nameInp.id = 'ss-preset-name';
  var saveBtn = el('button', 'ss-btn ss-btn-sm', '保存');
  saveBtn.addEventListener('click', function (e) { e.preventDefault(); saveUserPreset(nameInp.value); });
  sr.appendChild(nameInp); sr.appendChild(saveBtn); g2.appendChild(sr);
  side.appendChild(g2);
  refreshPresetList();
}
function refreshPresetList() {
  var grid = document.getElementById('ss-preset-grid');
  if (!grid) return;
  var q = ui.presetFilter || '';
  // 31 个按钮只建一次，搜索与切换预设只切显隐和选中态，不再每次按键清空重建整份 DOM
  if (!grid._btns) {
    grid.innerHTML = '';
    grid._btns = [];
    PRESETS.forEach(function (it, idx) {
      var b = el('button', 'ss-item', it.name);
      b.style.setProperty('--i', String(Math.min(idx, 12)));
      b.setAttribute('data-id', it.id); b.title = it.group + ' · ' + it.name;
      b.addEventListener('click', function (e) { e.preventDefault(); pushUndo(); applyPreset(it.id); });
      grid.appendChild(b);
      grid._btns.push({ b: b, it: it, key: (it.name + ' ' + it.group).toLowerCase() });
    });
    grid._empty = el('div', 'ss-hint', '无匹配预设');
    grid.appendChild(grid._empty);
  }
  var shown = 0;
  for (var i = 0; i < grid._btns.length; i++) {
    var o = grid._btns[i], match = !q || o.key.indexOf(q) >= 0;
    if (o._m !== match) { o._m = match; o.b.style.display = match ? '' : 'none'; }
    var on = state.preset === o.it.id;
    if (o._on !== on) { o._on = on; o.b.classList.toggle('ss-on', on); }
    if (match) shown++;
  }
  if (grid._shown !== shown) { grid._shown = shown; grid._empty.style.display = shown ? 'none' : ''; }
  renderUserPresets();
  ui._presetKey = state.preset + '|' + (ui.presetFilter || '') + '|' + Object.keys(USER_PRESETS).join('\u0001');
}
// ---------------- 把 state 里的 EQ 值刷到控件上 ----------------
function syncBands() {
  for (var i = 0; i < ui.bandCtl.length; i++) {
    var c = ui.bandCtl[i], b = state.modules.eq.bands[i];
    if (!b) continue;
    if (c._gv !== b.gain) {
      c._gv = b.gain;
      c.gain.value = b.gain; paintFill(c.gain);
      var gt = fmtDb(b.gain) + 'dB';
      if (c.gv._t !== gt) { c.gv._t = gt; c.gv.textContent = gt; }
    }
    var ht = fmtHz(b.freq), hi = String(Math.round(b.freq));
    if (c.hz._t !== ht) { c.hz._t = ht; c.hz.textContent = ht; }
    if (c.hzInp._t !== hi) { c.hzInp._t = hi; c.hzInp.value = hi; }
    var qt = 'Q ' + num(b.q, 1);
    if (c.qv._t !== qt) { c.qv._t = qt; c.qv.textContent = qt; }
    if (c.gi) { var gi = fmtDb(b.gain) + (c.gi._u || ''); if (c.gi._t !== gi) { c.gi._t = gi; c.gi.value = gi; } }
    if (c.qi) { var qi = num(b.q, 1) + (c.qi._u || ''); if (c.qi._t !== qi) { c.qi._t = qi; c.qi.value = qi; } }
    var byp = !!b.bypass, pos = !b.bypass && b.gain > 0.05, neg = !b.bypass && b.gain < -0.05;
    if (c._byp !== byp) { c._byp = byp; c.col.classList.toggle('ss-bypass', byp); }
    if (c._pos !== pos) { c._pos = pos; c.col.classList.toggle('ss-pos', pos); }
    if (c._neg !== neg) { c._neg = neg; c.col.classList.toggle('ss-neg', neg); }
  }
  if (ui.bb) syncBandBar();
}
