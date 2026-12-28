/*
 * 声境音效 SonicScape —— 模块化音效引擎（world:MAIN）
 * 全部逻辑在一个 IIFE 内，重复注入直接 return，不会二次包装 play/Audio。
 */
(function () {
'use strict';
if (window.__ss_installed) return;
window.__ss_installed = true;

var STORE_KEY = 'sonicscape_state_v1';
var STORE_PRESETS = 'sonicscape_user_presets_v1';
var LOG = '[声境]';

// 10 段参数 EQ 标准倍频程中心频率
var EQ_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

function defaultBands() {
  return EQ_FREQS.map(function (f, i) {
    return { type: i < 2 ? 'lowshelf' : (i > 7 ? 'highshelf' : 'peaking'), freq: f, gain: 0, q: 1.0 };
  });
}
// 语义化 EQ 构造：g 是 10 段增益(按 EQ_FREQS 顺序)，opt 可改 type/freq/q。
// 这样「超重低音」就真的是抬 31/62Hz，「电话」就真的是两端带通，名字和效果对得上。
function EQ(g, opt) {
  opt = opt || {};
  var bands = defaultBands();
  for (var i = 0; i < 10 && i < g.length; i++) bands[i].gain = g[i] || 0;
  if (opt.types) for (var a in opt.types) if (bands[a]) bands[a].type = opt.types[a];
  if (opt.freqs) for (var b in opt.freqs) if (bands[b]) bands[b].freq = opt.freqs[b];
  if (opt.q) for (var c in opt.q) if (bands[c]) bands[c].q = opt.q[c];
  return { bands: bands };
}

function defaultState() {
  return {
    enabled: true,          // 总开关（快捷开关控制）
    preset: 'off',
    intensity: 100,
    open: false,
    view: 'simple',      // simple=四个旋钮；advanced=全部参数
    tab: 'presets',
    ab: null,
    knobs: { bass: 0, air: 0 },   // 顶部旋钮：干净低架/高架提升，不做失真
    modules: {
      input:  { autoLoud: false, gain: 0 },
      bass:   { on: false, freq: 90, amount: 0.6 },
      eq:     { bands: defaultBands() },
      excite: { type: 'off', drive: 0.4, air: 0 },
      comp:   { th: -28, knee: 3, ratio: 6, at: 0.003, rel: 0.15, makeup: 4, limiter: true, ceiling: -1 },
      reverb: { ir: 'room', wet: 0.3, predelay: 18, size: 2.0 },
      stereo: { width: 0.25, mid: 0, side: 0, sideLowcut: 0 },
      crossfeed: { on: false, preset: 'mid', level: 0.35 },
      output: { gain: 0 }
    },
    smart: false
  };
}

var state = defaultState();
function deepClone(o) { return JSON.parse(JSON.stringify(o)); }
function loadState() {
  try {
    var raw = localStorage.getItem(STORE_KEY);
    if (!raw) return;
    var o = JSON.parse(raw);
    if (!o || !o.modules) return;
    state.enabled = (typeof o.enabled === 'boolean') ? o.enabled : true;
    state.preset = (typeof o.preset === 'string') ? o.preset : 'off';
    state.intensity = (typeof o.intensity === 'number') ? o.intensity : 100;
    state.open = !!o.open;
    state.view = (o.view === 'advanced') ? 'advanced' : 'simple';
    state.tab = (typeof o.tab === 'string') ? o.tab : 'presets';
    state.smart = !!o.smart;
    if (!state.knobs) state.knobs = { bass: 0, air: 0 };
    if (o.knobs) {
      state.knobs.bass = clamp(+(o.knobs.bass || 0), 0, 100);
      state.knobs.air = clamp(+(o.knobs.air || 0), 0, 100);
    }
    var base = defaultState();
    for (var k in base.modules) {
      if (state.modules[k] && o.modules[k]) {
        for (var j in base.modules[k]) {
          if (o.modules[k][j] !== undefined) state.modules[k][j] = deepClone(o.modules[k][j]);
        }
      }
    }
    if (o.modules.eq && Array.isArray(o.modules.eq.bands) && o.modules.eq.bands.length === 10) {
      state.modules.eq.bands = o.modules.eq.bands;
    }
  } catch (e) {}
}
var _saveT = null;
function saveState() {
  if (_saveT) clearTimeout(_saveT);
  _saveT = setTimeout(function () { try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) {} }, 300);
}
function saveStateNow() { try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) {} }
window.addEventListener('beforeunload', saveStateNow);
function loadUserPresets() { try { var r = localStorage.getItem(STORE_PRESETS); if (r) return JSON.parse(r); } catch (e) {} return {}; }
function saveUserPresets(o) { try { localStorage.setItem(STORE_PRESETS, JSON.stringify(o)); } catch (e) {} }

var IR_DEFS = {
  none:   { label: '关闭', decay: 0, pre: 0, len: 0.05 },
  room:   { label: '小房间', decay: 1.8, pre: 0.006, len: 0.5 },
  hall:   { label: '音乐厅', decay: 2.6, pre: 0.012, len: 1.4 },
  stage:  { label: '舞台', decay: 2.4, pre: 0.010, len: 1.2 },
  plate:  { label: '钢板', decay: 3.0, pre: 0.004, len: 1.0 },
  church: { label: '教堂', decay: 3.2, pre: 0.020, len: 1.8 },
  spring: { label: '弹簧', decay: 2.0, pre: 0.003, len: 0.7 }
};

// ---------------- 预设库（10 段语义化，名字与效果一致） ----------------
function P(o) { return o; }
var PRESETS = [
  // 经典音效
  P({ id: 'c_3d', name: '3D丽音', group: '经典音效', modules: {
    eq: EQ([2, 2, 1, 0, -1, 0, 1, 2, 3, 2]), stereo: { width: 0.35 }, reverb: { ir: 'stage', wet: 0.28 } } }),
  P({ id: 'c_bass', name: '超重低音', group: '经典音效', modules: {
    eq: EQ([9, 8, 5, 1, -2, -2, -1, 0, 1, 1]), knobs: { bass: 50 }, comp: { th: -20, ratio: 4, makeup: 1 } } }),
  P({ id: 'c_vocal', name: '纯净人声', group: '经典音效', modules: {
    eq: EQ([-5, -4, -2, 0, 1, 3, 5, 4, 2, 0]), excite: { type: 'tube', drive: 0.25, air: 3 }, stereo: { mid: 2 }, reverb: { ir: 'room', wet: 0.06 } } }),
  P({ id: 'c_hifi', name: 'HiFi现场', group: '经典音效', modules: {
    eq: EQ([3, 2, 1, 0, 0, 1, 2, 2, 2, 1]), reverb: { ir: 'hall', wet: 0.32 }, stereo: { width: 0.25 } } }),

  // 流派
  P({ id: 'g_pop', name: '流行', group: '流派', modules: { eq: EQ([4, 3, 1, 0, 0, 1, 2, 2, 2, 1]), comp: { th: -22, ratio: 3, makeup: 1 } } }),
  P({ id: 'g_rock', name: '摇滚', group: '流派', modules: { eq: EQ([6, 4, 1, -1, 0, 1, 3, 3, 2, 1]), knobs: { bass: 30 }, comp: { th: -18, ratio: 4, makeup: 1 } } }),
  P({ id: 'g_elec', name: '电子', group: '流派', modules: { eq: EQ([8, 6, 2, -2, -3, -1, 1, 3, 4, 3]), knobs: { bass: 25 }, reverb: { ir: 'plate', wet: 0.1 } } }),
  P({ id: 'g_jazz', name: '爵士', group: '流派', modules: { eq: EQ([2, 1, 0, 0, 1, 1, 1, 1, 1, 0]), excite: { type: 'tape', drive: 0.25 } } }),
  P({ id: 'g_class', name: '古典', group: '流派', modules: { eq: EQ([-2, -1, 0, 0, 0, 0, 1, 1, 2, 2]), comp: { th: -28, ratio: 2, makeup: 0 }, reverb: { ir: 'hall', wet: 0.2 } } }),
  P({ id: 'g_hiphop', name: '嘻哈', group: '流派', modules: { eq: EQ([9, 7, 3, 0, -1, -1, 0, 1, 2, 1]), knobs: { bass: 45 }, comp: { th: -16, ratio: 5, makeup: 1 } } }),
  P({ id: 'g_metal', name: '金属', group: '流派', modules: { eq: EQ([6, 3, -1, 1, 3, 0, -2, 3, 4, 2]), comp: { th: -16, ratio: 4, makeup: 1 }, excite: { type: 'tube', drive: 0.3 } } }),
  P({ id: 'g_vocal', name: '清唱人声', group: '流派', modules: { eq: EQ([-3, -2, -1, 0, 2, 3, 4, 3, 1, 0]), stereo: { mid: 3 }, reverb: { ir: 'plate', wet: 0.12 } } }),
  P({ id: 'g_lofi', name: 'Lo-Fi', group: '流派', modules: { eq: EQ([3, 2, 1, 1, 0, -1, -2, -4, -6, -8]), excite: { type: 'tape', drive: 0.4 }, reverb: { ir: 'room', wet: 0.1 } } }),
  P({ id: 'g_anime', name: '二次元', group: '流派', modules: { eq: EQ([2, 1, 0, 0, 1, 2, 3, 3, 4, 4]), excite: { type: 'soft', drive: 0.3, air: 4 }, reverb: { ir: 'hall', wet: 0.22 } } }),

  // 设备
  P({ id: 'h_earbud', name: '半入耳耳机', group: '设备', modules: { eq: EQ([6, 4, 2, 1, 0, 0, 1, 2, 3, 4]), knobs: { bass: 28 }, excite: { type: 'soft', drive: 0.2, air: 5 } } }),
  P({ id: 'h_over', name: '头戴开放式', group: '设备', modules: { eq: EQ([1, 1, 0, 0, 0, 0, 0, 1, 1, 1]), stereo: { width: 0.15 } } }),
  P({ id: 'h_inear', name: '入耳监听', group: '设备', modules: { eq: EQ([-1, -1, 0, 0, 0, 0, 0, -1, -1, -2]), comp: { th: -20, ratio: 2.5, makeup: 0 } } }),
  P({ id: 'h_speaker', name: '小音箱外放', group: '设备', modules: { eq: EQ([6, 5, 3, 1, 0, 0, 1, 2, 3, 3]), knobs: { bass: 30 }, stereo: { sideLowcut: 150 } } }),
  P({ id: 'h_car', name: '车载', group: '设备', modules: { eq: EQ([6, 4, 2, 0, 0, 1, 1, 2, 2, 1]), knobs: { bass: 40 }, reverb: { ir: 'stage', wet: 0.3 }, stereo: { width: 0.4 } } }),

  // 场景（带通/低通用 type 覆盖，效果名副其实）
  P({ id: 's_live', name: '现场演唱会', group: '场景', modules: { eq: EQ([3, 2, 1, 0, 0, 1, 2, 2, 2, 2]), reverb: { ir: 'stage', wet: 0.36 }, stereo: { width: 0.3 } } }),
  P({ id: 's_under', name: '水下', group: '场景', modules: { eq: EQ([2, 3, 1, 0, 0, 0, 0, 0, 0, 0], { types: { 7: 'lowpass' }, freqs: { 7: 700 } }), reverb: { ir: 'hall', wet: 0.4 } } }),
  P({ id: 's_concert', name: '演唱会·人声', group: '场景', modules: { eq: EQ([2, 1, 0, 0, 1, 2, 3, 3, 2, 1]), stereo: { mid: 2, width: 0.2 }, reverb: { ir: 'hall', wet: 0.3 } } }),
  P({ id: 's_immersive', name: '沉浸环绕', group: '场景', modules: { eq: EQ([2, 1, 0, 0, 0, 1, 1, 2, 3, 2]), stereo: { width: 0.45 }, reverb: { ir: 'church', wet: 0.3 } } }),
  P({ id: 's_phone', name: '电话', group: '场景', modules: { eq: EQ([0, 0, -2, 2, 4, 5, 3, 0, 0, 0], { types: { 1: 'highpass', 7: 'lowpass' }, freqs: { 1: 300, 7: 3400 } }), comp: { th: -18, ratio: 8, makeup: 2 } } }),
  P({ id: 's_radio', name: '电台', group: '场景', modules: { eq: EQ([0, 0, -2, 1, 3, 5, 4, 1, -6, -12]), comp: { th: -16, ratio: 8, makeup: 2 } } }),
  P({ id: 's_vinyl', name: '黑胶唱片', group: '场景', modules: { eq: EQ([1, 1, 0, 0, 0, -1, -2, -3, -6, -10]), excite: { type: 'tape', drive: 0.45 }, reverb: { ir: 'room', wet: 0.12 } } }),

  // 监听/母带
  P({ id: 'm_studio', name: '录音棚', group: '监听', modules: { eq: EQ([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), comp: { th: -20, ratio: 4, makeup: 2 } } }),
  P({ id: 'm_hires', name: 'Hi-Res监听', group: '监听', modules: { eq: EQ([0, 0, 0, 0, 0, 0, 0, 0, 1, 2]), comp: { th: -30, ratio: 2, makeup: 0 } } }),
  P({ id: 'm_master', name: '母带微光', group: '监听', modules: { eq: EQ([1, 0, 0, 0, 0, 0, 0, 1, 1, 2]), excite: { type: 'soft', drive: 0.2, air: 3 }, comp: { th: -18, ratio: 2.5, makeup: 2 } } }),
  P({ id: 'm_trans', name: '通透清晰度', group: '监听', modules: { eq: EQ([-1, -1, 0, 0, 0, 1, 2, 3, 4, 5]), excite: { type: 'soft', drive: 0.25, air: 6 } } }),

  P({ id: 'off', name: '关闭(原音)', group: '基础', modules: {
    eq: EQ([0,0,0,0,0,0,0,0,0,0]), comp: { th: 0, knee: 0, ratio: 1, at: 0.01, rel: 0.25, makeup: 0, limiter: false, ceiling: 0 },
    reverb: { ir: 'none', wet: 0 }, stereo: { width: 0, mid: 0, side: 0, sideLowcut: 0 },
    knobs: { bass: 0, air: 0 }, bass: { on: false }, excite: { type: 'off', drive: 0, air: 0 }, input: { autoLoud: false, gain: 0 }, output: { gain: 0 } } })
];
// 内置预设不得超过 ±10dB 总增益，避免叠加低频 EQ 与顶部旋钮后曲线失控；
// 用户手动拉满旋钮仍可到 +15/+18dB，自由度不受影响。
(function normalizePresets() {
  var fs = 44100;
  PRESETS.forEach(function (p) {
    var m = p.modules || {}, bands = m.eq && m.eq.bands;
    if (!bands || bands.length !== 10) return;
    var kn = p.knobs || (m && m.knobs) || { bass: 0, air: 0 };
    var bBase = clamp(+(kn.bass || 0), 0, 100);
    function peakOf(scale) {
      var mx = 0;
      for (var x = 0; x <= 120; x++) {
        var f = 20 * Math.pow(1000, x / 120), sum = 0;
        // 近似顶部旋钮贡献，和真实 low shelf 同量级
        sum += (bBase * scale / 100 * 15) / (1 + Math.pow(f / 88, 2));
        for (var i = 0; i < 10; i++) {
          var b = bands[i];
          var cf = eqCoefs({ type: b.type, freq: b.freq || EQ_FREQS[i], gain: (b.gain || 0) * scale, q: b.q || 1 }, fs);
          sum += coefMagDb(cf, f, fs);
        }
        if (sum > mx) mx = sum;
      }
      return mx;
    }
    var pk = peakOf(1);
    if (pk <= 10) return;
    var lo = 0.2, hi = 1;
    for (var t = 0; t < 14; t++) {
      var mid = (lo + hi) / 2;
      if (peakOf(mid) > 10) hi = mid; else lo = mid;
    }
    var s = lo;
    bands.forEach(function (b) { b.gain = +(b.gain * s).toFixed(1); });
    if (p.knobs) p.knobs.bass = Math.round(bBase * s);
    if (m.knobs) m.knobs.bass = Math.round(bBase * s);
  });
})();
var GROUPS = ['基础', '经典音效', '流派', '设备', '场景', '监听'];
function findPreset(id) {
  for (var i = 0; i < PRESETS.length; i++) if (PRESETS[i].id === id) return PRESETS[i];
  return PRESETS[PRESETS.length - 1];
}
loadState();
var USER_PRESETS = loadUserPresets();
var CUSTOM_IR = null, CUSTOM_IR_NAME = '';
