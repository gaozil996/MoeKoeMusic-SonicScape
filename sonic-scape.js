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
    view: 'simple',
    tab: 'hero',
    ab: null,
    knobs: { bass: 0, air: 0 },   // 顶部旋钮：干净低架/高架提升，不做失真
    // 默认必须是真正的原音：压缩/混响/增宽全部中性，任何处理都由预设或用户显式开启
    modules: {
      input:  { autoLoud: false, gain: 0 },
      bass:   { on: false, freq: 90, amount: 0.6 },
      eq:     { bands: defaultBands() },
      excite: { type: 'off', drive: 0, air: 0 },
      comp:   { th: 0, knee: 0, ratio: 1, at: 0.01, rel: 0.25, makeup: 0, limiter: false, ceiling: 0 },
      reverb: { ir: 'none', wet: 0, predelay: 0, size: 1.0 },
      stereo: { width: 0, mid: 0, side: 0, sideLowcut: 0 },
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
    state.tab = (typeof o.tab === 'string') ? o.tab : 'hero';
    state.smart = !!o.smart;
    state.ab = null;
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
    sanitizeState();
  } catch (e) { state.modules = defaultState().modules; }
}
// 把状态里所有数值夹回合法的范围，并补全缺失字段：
// 老版本存档、导入的 JSON、我的预设都走这一道，防止超限值把音频链带歪。
function sanitizeState() {
  if (!state || typeof state !== 'object') state = defaultState();
  if (!state.modules || typeof state.modules !== 'object') state.modules = defaultState().modules;
  var dm = defaultState().modules, m = state.modules;
  for (var k in dm) {
    if (!dm.hasOwnProperty(k)) continue;
    if (!m[k] || typeof m[k] !== 'object') m[k] = deepClone(dm[k]);
    else for (var j in dm[k]) if (dm[k].hasOwnProperty(j) && m[k][j] === undefined) m[k][j] = deepClone(dm[k][j]);
  }
  if (!m.eq || !Array.isArray(m.eq.bands) || m.eq.bands.length !== 10) m.eq = { bands: defaultBands() };
  m.eq.bands.forEach(function (b, i) {
    if (!b || typeof b !== 'object') b = m.eq.bands[i] = { type: 'peaking', freq: EQ_FREQS[i], gain: 0, q: 1 };
    if (['peaking', 'lowshelf', 'highshelf', 'lowpass', 'highpass'].indexOf(b.type) < 0) b.type = 'peaking';
    b.freq = clamp(isFinite(+b.freq) ? +b.freq : EQ_FREQS[i], 20, 20000);
    b.gain = clamp(isFinite(+b.gain) ? +b.gain : 0, -15, 15);
    b.q = clamp(isFinite(+b.q) ? +b.q : 1, 0.1, 10);
    b.bypass = !!b.bypass;
  });
  if (['off', 'tube', 'tape', 'soft'].indexOf(m.excite.type) < 0) m.excite.type = 'off';
  m.excite.drive = clamp(isFinite(+m.excite.drive) ? +m.excite.drive : 0, 0, EXCITE_DRIVE_MAX);
  m.excite.air = clamp(isFinite(+m.excite.air) ? +m.excite.air : 0, 0, EXCITE_AIR_MAX);
  m.comp.th = clamp(isFinite(+m.comp.th) ? +m.comp.th : 0, -45, 0);
  m.comp.knee = clamp(isFinite(+m.comp.knee) ? +m.comp.knee : 0, 0, 60);
  m.comp.ratio = clamp(isFinite(+m.comp.ratio) ? +m.comp.ratio : 1, 1, 20);
  m.comp.at = clamp(isFinite(+m.comp.at) ? +m.comp.at : 0.01, 0, 1);
  m.comp.rel = clamp(isFinite(+m.comp.rel) ? +m.comp.rel : 0.25, 0, 1);
  m.comp.makeup = clamp(isFinite(+m.comp.makeup) ? +m.comp.makeup : 0, -24, 24);
  m.comp.ceiling = clamp(isFinite(+m.comp.ceiling) ? +m.comp.ceiling : -1, -12, 0);
  m.comp.limiter = !!m.comp.limiter;
  if (m.reverb.ir === 'custom') {
    // 自定义 IR 只存在内存里，刷新后无法恢复，回到小房间或关闭，避免显示自定义却没有声音
    if (!CUSTOM_IR) m.reverb.ir = (m.reverb.wet > 0) ? 'room' : 'none';
  } else if (['none', 'room', 'hall', 'stage', 'plate', 'church', 'spring'].indexOf(m.reverb.ir) < 0) {
    m.reverb.ir = 'none';
  }
  m.reverb.wet = clamp(isFinite(+m.reverb.wet) ? +m.reverb.wet : 0, 0, 1.2);
  m.reverb.predelay = clamp(isFinite(+m.reverb.predelay) ? +m.reverb.predelay : 0, 0, 300);
  m.reverb.size = clamp(isFinite(+m.reverb.size) ? +m.reverb.size : 1, 0.5, 6);
  m.stereo.width = clamp(isFinite(+m.stereo.width) ? +m.stereo.width : 0, -1, 1);
  m.stereo.mid = clamp(isFinite(+m.stereo.mid) ? +m.stereo.mid : 0, -18, 18);
  m.stereo.side = clamp(isFinite(+m.stereo.side) ? +m.stereo.side : 0, -18, 18);
  m.stereo.sideLowcut = clamp(isFinite(+m.stereo.sideLowcut) ? +m.stereo.sideLowcut : 0, 0, 1000);
  m.bass.freq = clamp(isFinite(+m.bass.freq) ? +m.bass.freq : 90, 30, 250);
  m.bass.amount = clamp(isFinite(+m.bass.amount) ? +m.bass.amount : 0.6, 0, 1);
  m.bass.on = !!m.bass.on;
  if (['low', 'mid', 'high'].indexOf(m.crossfeed.preset) < 0) m.crossfeed.preset = 'mid';
  m.crossfeed.level = clamp(isFinite(+m.crossfeed.level) ? +m.crossfeed.level : 0.35, 0, 1.2);
  m.crossfeed.on = !!m.crossfeed.on;
  m.input.gain = clamp(isFinite(+m.input.gain) ? +m.input.gain : 0, -24, 24);
  m.input.autoLoud = !!m.input.autoLoud;
  m.input.autoGainDb = clamp(isFinite(+m.input.autoGainDb) ? +m.input.autoGainDb : 0, -12, 12);
  m.output.gain = clamp(isFinite(+m.output.gain) ? +m.output.gain : 0, -24, 12);
  state.intensity = clamp(isFinite(+state.intensity) ? +state.intensity : 100, 0, 100);
  if (['hero', 'dyn', 'space', 'stereo', 'io', 'lib'].indexOf(state.tab) < 0) state.tab = 'hero';
  if (!state.knobs || typeof state.knobs !== 'object') state.knobs = { bass: 0, air: 0 };
  state.knobs.bass = clamp(isFinite(+state.knobs.bass) ? +state.knobs.bass : 0, 0, 100);
  state.knobs.air = clamp(isFinite(+state.knobs.air) ? +state.knobs.air : 0, 0, 100);
  state.enabled = !!state.enabled;
  state.smart = !!state.smart;
}
var _saveT = null;
function stateToJson() { return JSON.stringify(state, function (k, v) { return k === 'ab' ? null : v; }); }
function saveState() {
  if (_saveT) clearTimeout(_saveT);
  _saveT = setTimeout(function () { try { localStorage.setItem(STORE_KEY, stateToJson()); } catch (e) {} }, 300);
}
function saveStateNow() { if (_saveT) { clearTimeout(_saveT); _saveT = null; } try { localStorage.setItem(STORE_KEY, stateToJson()); } catch (e) {} }
window.addEventListener('beforeunload', saveStateNow);
function loadUserPresets() { try { var r = localStorage.getItem(STORE_PRESETS); if (r) return JSON.parse(r); } catch (e) {} return {}; }
function saveUserPresets(o) { try { localStorage.setItem(STORE_PRESETS, JSON.stringify(o)); } catch (e) {} }

// 每种空间用不同的 RT60、早期反射密度、阻尼、立体声宽度和金属/扩散染色，
// 保证切换空间时不只是「同一个混响换了个名字」，而是一耳朵能听出房间形状。
var IR_DEFS = {
  none:   { label: '关闭', decay: 0, pre: 0, len: 0.05, rt: 0, bright: 0, width: 0, er: 0, mod: 0 },
  room:   { label: '小房间', decay: 2.4, pre: 0.004, len: 0.42, rt: 0.32, bright: 0.55, width: 0.55, er: 4, mod: 0.15 },
  hall:   { label: '音乐厅', decay: 1.6, pre: 0.016, len: 1.9, rt: 1.75, bright: 0.45, width: 1.0, er: 3, mod: 0.35 },
  stage:  { label: '舞台', decay: 1.9, pre: 0.010, len: 1.15, rt: 1.15, bright: 0.7, width: 0.8, er: 5, mod: 0.2 },
  plate:  { label: '钢板', decay: 1.15, pre: 0.002, len: 1.45, rt: 1.35, bright: 1.0, width: 1.0, er: 1, mod: 0.9 },
  church: { label: '教堂', decay: 1.05, pre: 0.024, len: 3.2, rt: 3.0, bright: 0.28, width: 1.0, er: 6, mod: 0.25 },
  spring: { label: '弹簧', decay: 1.5, pre: 0.003, len: 0.8, rt: 0.72, bright: 0.85, width: 0.65, er: 2, mod: 0.7 }
};

// 控件悬停提示词典（全局 tooltip 用，避免每个控件都写一遍）
var TIPS = {
  '强度': '总效果量：100% 是预设设计值，调低整体变淡，调到 0 近似原音',
  '频率': '中心频率 20 Hz–20 kHz。可直接点数字输入，如 200、2.5k',
  '增益': '该频段的提升或衰减，基准 0 dB，范围 ±15 dB',
  'Q': 'Q 值决定影响带宽：越大越窄，越小越宽，基准 1.0',
  '类型': '频段类型：峰值、低架、高架、低通、高通',
  '驱动': '激励强度：越大谐波越多、越暖；过高会发糊，建议 0.05–0.3',
  '空气感': '高频空气感：6.5 kHz 以上轻微提亮，建议 0–3',
  '阈值dB': '压缩阈值：低于此音量不压缩，越低压得越狠，基准 -28 dB',
  '拐点': '压缩拐点：越大过渡越柔和，越小越接近硬限幅',
  '比率': '压缩比率：4:1 表示超过阈值 4 dB 只输出 1 dB，基准 1:1 不压缩',
  '启动': '压缩启动时间：越短越能抓住瞬态，基准 3 ms',
  '释放': '压缩释放时间：越长恢复越慢，越平滑',
  '补偿dB': '压缩后的音量补偿，基准 0 dB；正值会整体变响',
  '限幅顶': '真峰限幅的天花板，默认 -1 dB，防止削波',
  '空间': '混响空间类型：小房间、音乐厅、舞台、钢板、教堂、弹簧各有不同的衰减和音色',
  '湿度': '混响湿声比例：0% 完全干声，30% 左右自然，过高会糊',
  '预延时': '混响第一次到达前的延迟，越大空间越开阔，基准 0 ms',
  '尺寸': '空间尺寸：越大衰减越长、越空，基准 1.0',
  '宽度': '中侧宽度：中间 50% 是原样，往左收窄，往右加宽立体声',
  '中央M': '中央声道增益：正数人声更靠前，负数更空灵',
  '侧向S': '侧向声道增益：正数更宽，负数更集中',
  '侧向低切': '切掉侧向声道的低频，避免低音发虚，0 表示关闭',
  '中心频率': '低音谐波增强的作用频率，默认 90 Hz',
  '谐波量': '低音谐波的混合量，越大越暖，过大发糊',
  '强度档': '交叉馈送强度：弱/中/强三档，决定对侧串音多少',
  '混合量': '交叉馈送混合比例，越大耳机里声场越靠前',
  '输入增益': '进入效果链之前的增益，基准 0 dB，用于匹配不同音源',
  '输出增益': '离开效果链后的总增益，基准 0 dB，调低可防炸耳',
  '低音': '低音旋钮：88 Hz 低架提升，基准 0 dB；正值会叠加动态低音和等响补偿',
  '亮度': '亮度旋钮：6.5 kHz 高架加 2.8 kHz 轮廓，基准 0 dB',
  '声场': '声场旋钮：中侧宽度，基准 50%（原样），往左收窄往右加宽',
  '混响': '混响旋钮：卷积混响湿度，基准 0%（关闭）',
  '智能响度': '自动匹配 -14 LUFS，让不同歌曲响度一致',
  '激励 / 饱和': '谐波饱和：电子管/磁带/柔和三种染色，小音量也能听出厚度，过量会糊',
  '压缩器': '动态压缩：压低大动态、抬高低电平，让整体更稳更响但不炸',
  '卷积混响': '用真实房间脉冲响应做的混响，不同空间有不同衰减与音色',
  '立体声场 / 中侧': 'M/S 立体声处理：宽度、中央、侧向、侧向低切',
  '低音谐波增强（进阶）': '给超低频补谐波，小喇叭也能听到低频，默认关闭',
  '耳机交叉馈送（crossfeed）': '把对侧声道串一点过来，模拟音箱摆位，戴耳机久听不累',
  '输入': '进入效果链前的响度与增益控制',
  '输出': '离开效果链后的增益，以及宿主音量接管说明'
};

// 激励/饱和上限收窄到原版 30%：驱动 0–0.3、空气感 0–7.2
var EXCITE_DRIVE_MAX = 0.3, EXCITE_AIR_MAX = 7.2, EXCITE_WET_MAX = 0.3, EXCITE_DRIVE_GAIN_MAX = 2.25;

// ---------------- 预设库（10 段语义化，名字与效果一致） ----------------
function P(o) { return o; }
var PRESETS = [
  // 经典音效
  P({ id: 'c_3d', name: '3D丽音', group: '经典音效', modules: {
    eq: EQ([2, 2, 1, 0, -1, 0, 1, 2, 3, 2]), stereo: { width: 0.35 }, reverb: { ir: 'stage', wet: 0.28 } } }),
  P({ id: 'c_bass', name: '超重低音', group: '经典音效', modules: {
    eq: EQ([6, 5, 3, 1, -2, -2, -1, 0, 1, 1]), knobs: { bass: 25 }, comp: { th: -20, ratio: 4, makeup: 4 } } }),
  P({ id: 'c_vocal', name: '纯净人声', group: '经典音效', modules: {
    eq: EQ([-4, -3, -1, 0, 1, 2, 3, 2, 1, 0]), stereo: { mid: 1.5 }, reverb: { ir: 'room', wet: 0.05 } } }),
  P({ id: 'c_hifi', name: 'HiFi现场', group: '经典音效', modules: {
    eq: EQ([3, 2, 1, 0, 0, 1, 2, 2, 2, 1]), reverb: { ir: 'hall', wet: 0.32 }, stereo: { width: 0.25 } } }),

  // 流派
  P({ id: 'g_pop', name: '流行', group: '流派', modules: { eq: EQ([4, 3, 1, 0, 0, 1, 2, 2, 2, 1]), comp: { th: -22, ratio: 3, makeup: 7 } } }),
  P({ id: 'g_rock', name: '摇滚', group: '流派', modules: { eq: EQ([4, 3, 1, -1, 0, 1, 2, 2, 2, 1]), knobs: { bass: 15 }, comp: { th: -18, ratio: 4, makeup: 5 } } }),
  P({ id: 'g_elec', name: '电子', group: '流派', modules: { eq: EQ([5, 4, 2, -2, -3, -1, 1, 2, 3, 2]), knobs: { bass: 12 }, reverb: { ir: 'plate', wet: 0.1 } } }),
  P({ id: 'g_jazz', name: '爵士', group: '流派', modules: { eq: EQ([2, 1, 0, 0, 1, 1, 1, 1, 1, 0]), excite: { type: 'tape', drive: 0.12 } } }),
  P({ id: 'g_class', name: '古典', group: '流派', modules: { eq: EQ([-2, -1, 0, 0, 0, 0, 1, 1, 2, 2]), comp: { th: -28, ratio: 2, makeup: 10 }, reverb: { ir: 'hall', wet: 0.2 } } }),
  P({ id: 'g_hiphop', name: '嘻哈', group: '流派', modules: { eq: EQ([6, 5, 2, 0, -1, -1, 0, 1, 2, 1]), knobs: { bass: 22 }, comp: { th: -16, ratio: 5, makeup: 3 } } }),
  P({ id: 'g_metal', name: '金属', group: '流派', modules: { eq: EQ([4, 2, -1, 1, 2, 0, -1, 2, 3, 1]), comp: { th: -18, ratio: 3, makeup: 3 }, excite: { type: 'tube', drive: 0.12 } } }),
  P({ id: 'g_vocal', name: '清唱人声', group: '流派', modules: { eq: EQ([-3, -2, -1, 0, 1, 2, 3, 2, 1, 0]), stereo: { mid: 2 }, reverb: { ir: 'plate', wet: 0.12 } } }),
  P({ id: 'g_lofi', name: 'Lo-Fi', group: '流派', modules: { eq: EQ([3, 2, 1, 1, 0, -1, -2, -4, -6, -8]), excite: { type: 'tape', drive: 0.15 }, reverb: { ir: 'room', wet: 0.1 } } }),
  P({ id: 'g_anime', name: '二次元', group: '流派', modules: { eq: EQ([2, 1, 0, 0, 1, 2, 3, 3, 4, 4]), excite: { type: 'soft', drive: 0.12, air: 2 }, reverb: { ir: 'hall', wet: 0.18 } } }),

  // 设备
  P({ id: 'h_earbud', name: '半入耳耳机', group: '设备', modules: { eq: EQ([4, 3, 2, 1, 0, 0, 1, 2, 2, 3]), knobs: { bass: 14 }, excite: { type: 'soft', drive: 0.1, air: 2 } } }),
  P({ id: 'h_over', name: '头戴开放式', group: '设备', modules: { eq: EQ([1, 1, 0, 0, 0, 0, 0, 1, 1, 1]), stereo: { width: 0.15 } } }),
  P({ id: 'h_inear', name: '入耳监听', group: '设备', modules: { eq: EQ([-1, -1, 0, 0, 0, 0, 0, -1, -1, -2]), comp: { th: -20, ratio: 2.5, makeup: 7 } } }),
  P({ id: 'h_speaker', name: '小音箱外放', group: '设备', modules: { eq: EQ([4, 3, 2, 1, 0, 0, 1, 2, 2, 2]), knobs: { bass: 15 }, stereo: { sideLowcut: 150 } } }),
  P({ id: 'h_car', name: '车载', group: '设备', modules: { eq: EQ([4, 3, 1, 0, 0, 1, 1, 2, 2, 1]), knobs: { bass: 12 }, reverb: { ir: 'stage', wet: 0.3 }, stereo: { width: 0.4 } } }),

  // 场景（带通/低通用 type 覆盖，效果名副其实）
  P({ id: 's_live', name: '现场演唱会', group: '场景', modules: { eq: EQ([3, 2, 1, 0, 0, 1, 2, 2, 2, 2]), reverb: { ir: 'stage', wet: 0.36 }, stereo: { width: 0.3 } } }),
  P({ id: 's_under', name: '水下', group: '场景', modules: { eq: EQ([2, 3, 1, 0, 0, 0, 0, 0, 0, 0], { types: { 7: 'lowpass' }, freqs: { 7: 700 } }), reverb: { ir: 'hall', wet: 0.4 } } }),
  P({ id: 's_concert', name: '演唱会·人声', group: '场景', modules: { eq: EQ([2, 1, 0, 0, 1, 2, 2, 2, 2, 1]), stereo: { mid: 2, width: 0.2 }, reverb: { ir: 'hall', wet: 0.3 } } }),
  P({ id: 's_immersive', name: '沉浸环绕', group: '场景', modules: { eq: EQ([2, 1, 0, 0, 0, 1, 1, 2, 3, 2]), stereo: { width: 0.45 }, reverb: { ir: 'church', wet: 0.3 } } }),
  P({ id: 's_phone', name: '电话', group: '场景', modules: { eq: EQ([0, 0, -2, 2, 4, 5, 3, 0, 0, 0], { types: { 1: 'highpass', 7: 'lowpass' }, freqs: { 1: 300, 7: 3400 } }), comp: { th: -18, ratio: 8, makeup: 8 } } }),
  P({ id: 's_radio', name: '电台', group: '场景', modules: { eq: EQ([0, 0, -2, 1, 3, 5, 4, 1, -6, -12]), comp: { th: -16, ratio: 8, makeup: 5 } } }),
  P({ id: 's_vinyl', name: '黑胶唱片', group: '场景', modules: { eq: EQ([1, 1, 0, 0, 0, -1, -2, -3, -6, -10]), excite: { type: 'tape', drive: 0.15 }, reverb: { ir: 'room', wet: 0.12 } } }),

  // 监听/母带
  P({ id: 'm_studio', name: '录音棚', group: '监听', modules: { eq: EQ([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), comp: { th: -20, ratio: 4, makeup: 14 } } }),
  P({ id: 'm_hires', name: 'Hi-Res监听', group: '监听', modules: { eq: EQ([0, 0, 0, 0, 0, 0, 0, 0, 1, 2]), comp: { th: -30, ratio: 2, makeup: 15 } } }),
  P({ id: 'm_master', name: '母带微光', group: '监听', modules: { eq: EQ([1, 0, 0, 0, 0, 0, 0, 1, 1, 2]), excite: { type: 'soft', drive: 0.1, air: 1.5 }, comp: { th: -20, ratio: 2.5, makeup: 8 } } }),
  P({ id: 'm_trans', name: '通透清晰度', group: '监听', modules: { eq: EQ([-1, -1, 0, 0, 0, 1, 2, 3, 4, 5]), excite: { type: 'soft', drive: 0.1, air: 2.5 } } }),

  P({ id: 'off', name: '关闭(原音)', group: '基础', modules: {
    eq: EQ([0,0,0,0,0,0,0,0,0,0]), comp: { th: 0, knee: 0, ratio: 1, at: 0.01, rel: 0.25, makeup: 0, limiter: false, ceiling: 0 },
    reverb: { ir: 'none', wet: 0 }, stereo: { width: 0, mid: 0, side: 0, sideLowcut: 0 },
    knobs: { bass: 0, air: 0 }, bass: { on: false }, excite: { type: 'off', drive: 0, air: 0 }, input: { autoLoud: false, gain: 0 }, output: { gain: 0 } } })
];
var GROUPS = ['基础', '经典音效', '流派', '设备', '场景', '监听'];
function findPreset(id) {
  for (var i = 0; i < PRESETS.length; i++) if (PRESETS[i].id === id) return PRESETS[i];
  return PRESETS[PRESETS.length - 1];
}
loadState();
var USER_PRESETS = loadUserPresets();
var CUSTOM_IR = null, CUSTOM_IR_NAME = '';

// ---------------- 运行时 ----------------
var ctx = null, nodes = null, claimed = null, srcNode = null;
var rms = 0, peak = 0, rmsBuf = null, freqBuf = null;
var irCache = {};
var claimedPlayed = false;
var diag = { chain: '-', src: '-', err: '-' };
var smartAccum = null, smartFrames = 0, smartTimer = null;

function dbToGain(db) { return Math.pow(10, db / 20); }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function mono(n) { try { n.channelCount = 1; n.channelCountMode = 'explicit'; n.channelInterpretation = 'speakers'; } catch (e) {} return n; }

// 饱和曲线：输入先经前置增益推进弯曲区，曲线用固定强整形，谐波真实可闻
function makeCurve(kind, drive) {
  var n = 2048, c = new Float32Array(n), k = clamp(drive, 0, 1) * 3 + 0.2;
  for (var i = 0; i < n; i++) {
    var x = (i / (n - 1)) * 2 - 1, y;
    if (kind === 'tube') y = Math.tanh(x * (2 + k * 3)) / Math.tanh(2 + k * 3) * (1 - 0.18 * x * x);
    else if (kind === 'tape') y = Math.tanh(x * (2 + k * 2)) / Math.tanh(2 + k * 2) * (1 - 0.08 * x * x);
    else if (kind === 'soft') y = Math.tanh(x * (1 + k)) / Math.tanh(1 + k);
    else y = x;
    c[i] = y;
  }
  return c;
}
// 低音谐波生成曲线：强非线性，专门把低音推出 2/3 次谐波
function bassCurve(amount) {
  var n = 2048, c = new Float32Array(n), k = 2 + clamp(amount, 0, 1) * 10;
  for (var i = 0; i < n; i++) {
    var x = (i / (n - 1)) * 2 - 1;
    c[i] = Math.tanh(x * k) / Math.tanh(k);
  }
  return c;
}
// 低音谐波生成曲线：负半波压得比正半波重，产生奇偶混合谐波（全波积分器的近似）
function harmCurve(amount) {
  var n = 2048, c = new Float32Array(n), k = 0.35 + clamp(amount, 0, 1) * 0.65;
  for (var i = 0; i < n; i++) {
    var x = (i / (n - 1)) * 2 - 1;
    var y = Math.tanh(x * 2.2);
    if (x < 0) y *= k;
    c[i] = y;
  }
  return c;
}
// 生成卷积 IR：双声道去相关噪声 + 指数衰减。normalize=false 时手动归一化，
// 保证湿声有明确能量（旧版 normalize=true + 短 IR 导致混响几乎听不见）。
function makeIR(def, size) {
  var rate = ctx.sampleRate;
  size = clamp(size || 2, 0.5, 6);
  if (!def || def.rt === 0 || def.ir === 'none') {
    var b0 = ctx.createBuffer(2, Math.max(1, Math.floor(rate * 0.02)), rate);
    return b0;
  }
  // 每个空间按自己的 RT60、预延时、亮度、立体声宽度、早期反射密度、调制深度生成：
  // 教堂最长最暗最湿；钢板短而极亮、几乎无早期反射；弹簧带梳状与颤音；
  // 小房间短促贴耳；舞台中等偏亮带几次明显反射；音乐厅长而宽。
  var rt = Math.max(0.08, def.rt * (0.55 + 0.45 * size / 2));
  var pre = def.pre * (0.6 + 0.4 * size / 2);
  var len = Math.max(1, Math.floor(rate * Math.min(6.0, rt * 1.25)));
  var buf = ctx.createBuffer(2, len, rate);
  var preN = Math.floor(rate * pre);
  var bright = clamp(def.bright == null ? 0.5 : def.bright, 0, 1);
  var width = clamp(def.width == null ? 0.8 : def.width, 0, 1);
  var erCount = def.er | 0;
  var mod = clamp(def.mod || 0, 0, 1);
  // 早期反射：每个声道在 pre 后 3~45ms 放 erCount 个稀疏脉冲，幅度递减
  var erL = new Float32Array(len), erR = new Float32Array(len);
  for (var e = 0; e < erCount; e++) {
    var off = Math.floor(rate * (0.003 + 0.045 * Math.pow((e + 1) / (erCount + 1), 1.3) * (0.6 + 0.4 * size / 2)));
    var amp = 0.55 * Math.pow(0.72, e) * (0.7 + 0.6 * Math.random());
    var iL = preN + off, iR = preN + off + Math.floor((Math.random() - 0.5) * rate * 0.004);
    if (iL < len) erL[iL] += (Math.random() < 0.5 ? -amp : amp);
    if (iR < len) erR[iR] += (Math.random() < 0.5 ? -amp : amp);
  }
  // 主体扩散噪声：指数衰减 + 一阶低通做明暗 + 轻微调幅做弹簧/钢板
  var a = 0.06 + 0.9 * bright * bright;   // 低通系数，越小越暗
  var fm = 3 + Math.random() * 5;
  var lpl = 0, lpr = 0, energy = 0;
  for (var i = preN; i < len; i++) {
    var t = (i - preN) / (len - preN);
    var tt = (i - preN) / rate;
    var decay = Math.exp(-6.908 * tt / rt);       // 到 rt 处衰减 60dB
    var shape = Math.min(1, tt / 0.012);          // 开头 12ms 渐入，避免硬切
    var common = (Math.random() * 2 - 1);
    var nL = Math.random() * 2 - 1, nR = Math.random() * 2 - 1;
    // 宽度：width 小则两声道更接近，width 1 完全独立
    var wL = nL * width + common * (1 - width);
    var wR = nR * width + common * (1 - width);
    if (mod > 0.01) {
      var m = 1 + mod * 0.55 * Math.sin(2 * Math.PI * fm * tt);
      wL *= m; wR *= m;
    }
    lpl += (wL - lpl) * a; lpr += (wR - lpr) * a;
    var vL = lpl * decay * shape, vR = lpr * decay * shape;
    if (i < len) { erL[i] += vL; erR[i] += vR; }
    energy += (vL * vL + vR * vR) * 0.5;
  }
  // 弹簧：额外的短延迟梳状（金属弹簧感），其余空间 mod 低基本听不出
  if (mod > 0.5) {
    var d1 = Math.floor(rate * 0.017), d2 = Math.floor(rate * 0.031);
    for (var k = d2; k < len; k++) {
      erL[k] += (erL[k - d1] * 0.45 + erL[k - d2] * 0.3) * 0.5;
      erR[k] += (erR[k - d1] * 0.45 + erR[k - d2] * 0.3) * 0.5;
    }
  }
  var dL = buf.getChannelData(0), dR = buf.getChannelData(1);
  var scale = energy > 0 ? 1 / Math.sqrt(energy) : 1;
  for (var j = 0; j < len; j++) { dL[j] = erL[j] * scale; dR[j] = erR[j] * scale; }
  return buf;
}
function propDesc(proto, name) {
  while (proto) { var d = Object.getOwnPropertyDescriptor(proto, name); if (d) return d; proto = Object.getPrototypeOf(proto); }
  return null;
}
function hookProp(el, name, onChange) {
  var d = propDesc(Object.getPrototypeOf(el), name);
  if (!d || !d.get || !d.set) return false;
  try {
    Object.defineProperty(el, name, { configurable: true, enumerable: d.enumerable,
      get: function () { return d.get.call(this); }, set: function (v) { d.set.call(this, v); onChange(v, this); } });
  } catch (e) { return false; }
  return true;
}

// ---------------- 节点图 ----------------
function buildChain() {
  var N = {}, i;
  N.input = ctx.createGain();                     // 自动响度/输入增益
  // 低音谐波补充（missing fundamental）：低通取超低频 -> 非对称整形 -> 带通留 100-260Hz 谐波 -> 混入
  N.bassSum = ctx.createGain();
  N.bassLP = ctx.createBiquadFilter(); N.bassLP.type = 'lowpass'; N.bassLP.frequency.value = 90; N.bassLP.Q.value = 0.7;
  N.bassDrive = ctx.createGain(); N.bassDrive.gain.value = 2;
  N.bassWS = ctx.createWaveShaper(); N.bassWS.curve = harmCurve(0.5); N.bassWS.oversample = '4x';
  N.bassBP = ctx.createBiquadFilter(); N.bassBP.type = 'bandpass'; N.bassBP.frequency.value = 150; N.bassBP.Q.value = 0.8;
  N.bassGain = ctx.createGain(); N.bassGain.gain.value = 0;
  // 低频能量检测，给动态低音用
  N.dynAn = ctx.createAnalyser(); N.dynAn.fftSize = 1024; N.dynAn.smoothingTimeConstant = 0.5;
  N.dynBuf = new Float32Array(N.dynAn.frequencyBinCount);
  // 10 段参数 EQ
  N.eq = EQ_FREQS.map(function (f, idx) {
    var b = ctx.createBiquadFilter();
    b.type = idx < 2 ? 'lowshelf' : (idx > 7 ? 'highshelf' : 'peaking');
    b.frequency.value = f; b.Q.value = 1.0; b.gain.value = 0;
    return b;
  });
  // 激励/饱和：干湿互补 crossfade，前置增益推进曲线
  N.exciteSum = ctx.createGain();
  N.exciteDrive = ctx.createGain(); N.exciteDrive.gain.value = 3;
  N.exciteHP = ctx.createBiquadFilter(); N.exciteHP.type = 'highpass'; N.exciteHP.frequency.value = 140; N.exciteHP.Q.value = 0.7; // 激励前切掉低频，避免饱和互调发糊
  N.exciteWS = ctx.createWaveShaper(); N.exciteWS.curve = makeCurve('off', 0); N.exciteWS.oversample = '4x';
  N.exciteDry = ctx.createGain(); N.exciteDry.gain.value = 1;
  N.exciteWet = ctx.createGain(); N.exciteWet.gain.value = 0;
  N.exciteTone = ctx.createBiquadFilter(); N.exciteTone.type = 'lowpass'; N.exciteTone.frequency.value = 7000; N.exciteTone.Q.value = 0.5; // 饱和后收一点高频毛刺
  N.air = ctx.createBiquadFilter(); N.air.type = 'highshelf'; N.air.frequency.value = 8500; N.air.gain.value = 0;
  // 音色层：24Hz 清理 -> 静态低架 -> 动态低架 -> 高架 -> 中高轮廓 -> 齿音保护 -> 等响补偿
  N.knobHP = ctx.createBiquadFilter(); N.knobHP.type = 'highpass'; N.knobHP.frequency.value = 24; N.knobHP.Q.value = 0;
  N.knobBass = ctx.createBiquadFilter(); N.knobBass.type = 'lowshelf'; N.knobBass.frequency.value = 88; N.knobBass.gain.value = 0;
  N.dynBass = ctx.createBiquadFilter(); N.dynBass.type = 'lowshelf'; N.dynBass.frequency.value = 88; N.dynBass.gain.value = 0;
  N.knobAir = ctx.createBiquadFilter(); N.knobAir.type = 'highshelf'; N.knobAir.frequency.value = 6500; N.knobAir.gain.value = 0;
  N.contour = ctx.createBiquadFilter(); N.contour.type = 'peaking'; N.contour.frequency.value = 2800; N.contour.Q.value = 1.2; N.contour.gain.value = 0;
  N.deess = ctx.createBiquadFilter(); N.deess.type = 'peaking'; N.deess.frequency.value = 6500; N.deess.Q.value = 1.4; N.deess.gain.value = 0;
  N.deessAn = ctx.createAnalyser(); N.deessAn.fftSize = 1024; N.deessAn.smoothingTimeConstant = 0.6;
  N.deessBuf = new Float32Array(N.deessAn.frequencyBinCount);
  N.knobTrim = ctx.createGain(); N.knobTrim.gain.value = 1;
  // 动态：compPre 把信号顶进压缩阈值，comp 后 makeup 补偿（不再是抬峰值）
  N.compPre = ctx.createGain(); N.compPre.gain.value = 1;
  N.comp = ctx.createDynamicsCompressor();
  N.comp.knee.value = 4; N.comp.attack.value = 0.003; N.comp.release.value = 0.18;
  N.compTrim = ctx.createGain();   // 抵消浏览器压缩器自带的隐性补偿增益，防止预设一开就炸
  N.makeup = ctx.createGain();
  N.limiter = ctx.createDynamicsCompressor();
  N.limiter.threshold.value = -1; N.limiter.knee.value = 0; N.limiter.ratio.value = 20;
  N.limiter.attack.value = 0.003; N.limiter.release.value = 0.25;
  N.limiterTrim = ctx.createGain();   // 抵消限幅器自带的隐性补偿，天花板才真的等于设定值
  // 左右声道独立监测，用来验证 crossfeed 和 M/S 真的在动
  N.lrSplit = ctx.createChannelSplitter(2);
  N.lrAnL = ctx.createAnalyser(); N.lrAnL.fftSize = 2048; N.lrAnL.smoothingTimeConstant = 0.5;
  N.lrAnR = ctx.createAnalyser(); N.lrAnR.fftSize = 2048; N.lrAnR.smoothingTimeConstant = 0.5;
  N.lrBufL = new Float32Array(N.lrAnL.frequencyBinCount);
  N.lrBufR = new Float32Array(N.lrAnR.frequencyBinCount);
  // 混响
  N.revSend = ctx.createGain(); N.revSend.gain.value = 0;
  N.predelay = ctx.createDelay(1.0); N.predelay.delayTime.value = 0.02;
  N.conv = ctx.createConvolver(); N.conv.normalize = false;   // IR 已手动归一化
  N.revReturn = ctx.createGain(); N.revReturn.gain.value = 1;
  N.master = ctx.createGain(); N.master.channelCount = 2; N.master.channelCountMode = 'explicit'; N.master.channelInterpretation = 'speakers';
  // M/S 矩阵
  N.msSplit = ctx.createChannelSplitter(2);
  N.l2m = mono(ctx.createGain()); N.l2m.gain.value = 0.7071;
  N.r2m = mono(ctx.createGain()); N.r2m.gain.value = 0.7071;
  N.l2s = mono(ctx.createGain()); N.l2s.gain.value = 0.7071;
  N.r2s = mono(ctx.createGain()); N.r2s.gain.value = -0.7071;
  N.mid = mono(ctx.createGain()); N.mid.gain.value = 1;
  N.side = mono(ctx.createGain()); N.side.gain.value = 1;
  N.sideHP = mono(ctx.createBiquadFilter()); N.sideHP.type = 'highpass'; N.sideHP.frequency.value = 20;
  N.m2l = mono(ctx.createGain()); N.m2l.gain.value = 0.7071;
  N.m2r = mono(ctx.createGain()); N.m2r.gain.value = 0.7071;
  N.s2l = mono(ctx.createGain()); N.s2l.gain.value = 0.7071;
  N.s2r = mono(ctx.createGain()); N.s2r.gain.value = -0.7071;
  N.outMerge = ctx.createChannelMerger(2);
  // 级间直通中继：M/S 与 Crossfeed 关闭时信号直接穿过这里，不进入已断开的矩阵
  N.xfIn = ctx.createGain(); N.xfIn.gain.value = 1;
  // Crossfeed（bs2b / Bauer 近似）：对侧信号 700Hz 低通后串入，耳机久听不累
  N.xfSplit = ctx.createChannelSplitter(2);
  N.xfMerge = ctx.createChannelMerger(2);
  N.xfLPr = mono(ctx.createBiquadFilter()); N.xfLPr.type = 'lowpass'; N.xfLPr.frequency.value = 700; N.xfLPr.Q.value = 0;
  N.xfLPl = mono(ctx.createBiquadFilter()); N.xfLPl.type = 'lowpass'; N.xfLPl.frequency.value = 700; N.xfLPl.Q.value = 0;
  N.xfGl = ctx.createGain(); N.xfGl.gain.value = 0;     // R -> L
  N.xfGr = ctx.createGain(); N.xfGr.gain.value = 0;     // L -> R
  N.xfDryL = ctx.createGain(); N.xfDryL.gain.value = 1;
  N.xfDryR = ctx.createGain(); N.xfDryR.gain.value = 1;
  // 输出：output=手动增益, vol=系统音量, enabled=总开关旁路
  N.output = ctx.createGain();
  N.vol = ctx.createGain();
  N.analyser = ctx.createAnalyser(); N.analyser.fftSize = 2048; N.analyser.smoothingTimeConstant = 0.8;
  // K 加权支路（ITU-R BS.1770），只做分析不改声音，用来算 LUFS
  N.kwShelf = ctx.createBiquadFilter(); N.kwShelf.type = 'highshelf'; N.kwShelf.frequency.value = 1682; N.kwShelf.gain.value = 3.9998;
  N.kwHP = ctx.createBiquadFilter(); N.kwHP.type = 'highpass'; N.kwHP.frequency.value = 38.135; N.kwHP.Q.value = -6.02;
  N.kwAn = ctx.createAnalyser(); N.kwAn.fftSize = 2048; N.kwAn.smoothingTimeConstant = 0;
  N.kwBuf = new Float32Array(N.kwAn.fftSize);

  // ---- 固定连线（不随模块开关变化的部分） ----
  N.kwShelf.connect(N.kwHP); N.kwHP.connect(N.kwAn);
  N.bassLP.connect(N.bassDrive); N.bassDrive.connect(N.bassWS);
  N.bassWS.connect(N.bassBP); N.bassBP.connect(N.bassGain); N.bassGain.connect(N.bassSum);
  for (i = 0; i < N.eq.length - 1; i++) N.eq[i].connect(N.eq[i + 1]);
  var eqEnd = N.eq[N.eq.length - 1];
  eqEnd.connect(N.knobHP);
  // 音色层固定串联，进入端由 rewireChain 按需接到 knobBass 或直通 knobTrim
  N.knobBass.connect(N.dynBass); N.dynBass.connect(N.knobAir);
  N.knobAir.connect(N.contour); N.contour.connect(N.deess); N.deess.connect(N.knobTrim);
  // 激励湿路固定串联，干路与湿路汇入 exciteSum；是否进入这一支由 rewireChain 决定
  N.exciteHP.connect(N.exciteDrive); N.exciteDrive.connect(N.exciteWS); N.exciteWS.connect(N.exciteTone); N.exciteTone.connect(N.exciteWet); N.exciteWet.connect(N.exciteSum);
  N.exciteDry.connect(N.exciteSum);
  N.air.connect(N.compPre);
  N.compPre.connect(N.comp); N.comp.connect(N.compTrim); N.compTrim.connect(N.makeup);
  // 混响湿路固定串联，发送端由 rewireChain 按需接到 makeup
  N.revSend.connect(N.predelay); N.predelay.connect(N.conv); N.conv.connect(N.revReturn); N.revReturn.connect(N.master);
  // M/S 内部固定
  N.msSplit.connect(N.l2m, 0, 0); N.msSplit.connect(N.r2m, 1, 0);
  N.msSplit.connect(N.l2s, 0, 0); N.msSplit.connect(N.r2s, 1, 0);
  N.l2m.connect(N.mid); N.r2m.connect(N.mid);
  N.l2s.connect(N.side); N.r2s.connect(N.side);
  N.side.connect(N.sideHP);
  N.mid.connect(N.m2l); N.mid.connect(N.m2r);
  N.sideHP.connect(N.s2l); N.sideHP.connect(N.s2r);
  N.m2l.connect(N.outMerge, 0, 0); N.s2l.connect(N.outMerge, 0, 0);
  N.m2r.connect(N.outMerge, 0, 1); N.s2r.connect(N.outMerge, 0, 1);
  N.outMerge.connect(N.xfIn);
  // Crossfeed 内部固定
  N.xfSplit.connect(N.xfDryL, 0); N.xfDryL.connect(N.xfMerge, 0, 0);
  N.xfSplit.connect(N.xfDryR, 1); N.xfDryR.connect(N.xfMerge, 0, 1);
  N.xfSplit.connect(N.xfLPl, 1); N.xfLPl.connect(N.xfGl); N.xfGl.connect(N.xfMerge, 0, 0);
  N.xfSplit.connect(N.xfLPr, 0); N.xfLPr.connect(N.xfGr); N.xfGr.connect(N.xfMerge, 0, 1);
  N.xfMerge.connect(N.output); N.output.connect(N.vol);
  N.limiter.connect(N.limiterTrim);
  N.limiterTrim.connect(N.lrSplit);
  N.lrSplit.connect(N.lrAnL, 0); N.lrSplit.connect(N.lrAnR, 1);
  N.analyser.connect(ctx.destination);
  // 各模块有效标志，apply* 更新后由 rewireChain 合并成一次位掩码比对，只有真正变化才重新接线
  N._f = { enabled: !!state.enabled, bass: false, eq: false, tone: false, excite: false, air: false, comp: false, limiter: false, reverb: false, ms: false, cf: false, autoLoud: false, dyn: false };
  N._mask = -1; N._dynTap = false;

  nodes = N;
  rmsBuf = new Float32Array(N.analyser.fftSize);
  freqBuf = new Float32Array(N.analyser.frequencyBinCount);
  // 混响 IR 改为用到才生成，首次接管不再在主线程预生成 2 秒卷积核
  diag.chain = 'ok';
  rewireChain();
}
// 只把真正启用或非中性的模块留在音频图里；其余节点上游断开或下游不拉取，Web Audio 不再为空转处理
var _rewireDefer = 0;
function rewireChain() {
  if (!nodes || !ctx) return;
  if (_rewireDefer) return;
  var N = nodes, f = N._f, en = !!state.enabled;
  f.enabled = en;
  var m = (en ? 1 : 0) | (f.bass ? 2 : 0) | (f.eq ? 4 : 0) | (f.tone ? 8 : 0) | (f.excite ? 16 : 0) | (f.air ? 32 : 0) | (f.comp ? 64 : 0) | (f.limiter ? 128 : 0) | (f.reverb ? 256 : 0) | (f.ms ? 512 : 0) | (f.cf ? 1024 : 0) | (f.autoLoud ? 2048 : 0) | (f.dyn ? 4096 : 0);
  if (m === N._mask) return;
  N._mask = m;
  function off(n) { try { n.disconnect(); } catch (e) {} }
  function on(a, b, outIdx, inIdx) { try { if (outIdx == null) a.connect(b); else a.connect(b, outIdx, inIdx == null ? 0 : inIdx); } catch (e) {} }
  // 输入分路
  off(N.input); on(N.input, N.bassSum);
  if (f.bass) on(N.input, N.bassLP);
  if (f.autoLoud) on(N.input, N.kwShelf);
  // 低音谐波支路以 bassSum 汇合，EQ 或直通
  off(N.bassSum);
  if (f.dyn) on(N.bassSum, N.dynAn);
  if (f.eq) on(N.bassSum, N.eq[0]); else on(N.bassSum, N.knobHP);
  // 音色层以 knobHP 直通 knobTrim 或进入完整层
  off(N.knobHP);
  if (f.tone) on(N.knobHP, N.knobBass); else on(N.knobHP, N.knobTrim);
  // 齿音分析只在动态低音工作时挂接
  if (f.dyn !== N._dynTap) {
    N._dynTap = f.dyn;
    if (f.dyn) on(N.contour, N.deessAn); else { try { N.contour.disconnect(N.deessAn); } catch (e) {} }
  }
  // 激励与空气感：未启用时完全绕过 4x 过采样整形链
  off(N.knobTrim);
  if (f.excite) { on(N.knobTrim, N.exciteDry); on(N.knobTrim, N.exciteHP); }
  else if (f.air) on(N.knobTrim, N.air);
  else on(N.knobTrim, N.compPre);
  off(N.exciteSum);
  if (f.excite) { if (f.air) on(N.exciteSum, N.air); else on(N.exciteSum, N.compPre); }
  // 压缩器：不压缩时只保留 compPre 增益与 makeup 补偿直通
  off(N.compPre);
  if (f.comp) on(N.compPre, N.comp); else on(N.compPre, N.makeup);
  // 混响发送：只在有有效空间且湿度大于 0 时接通 Convolver
  off(N.makeup); on(N.makeup, N.master);
  if (f.reverb) on(N.makeup, N.revSend);
  // M/S 与 Crossfeed 以中继 xfIn 汇合
  off(N.master);
  if (f.ms) on(N.master, N.msSplit); else on(N.master, N.xfIn);
  off(N.xfIn);
  if (f.cf) on(N.xfIn, N.xfSplit); else on(N.xfIn, N.output);
  // 限幅器：关闭时 vol 直接到 limiterTrim（增益为 1）
  off(N.vol);
  if (f.limiter) on(N.vol, N.limiter); else on(N.vol, N.limiterTrim);
  // 总开关关闭时断开整条音效链末端，浏览器从 destination 拉不到这条链，不再为空输入做 DSP
  off(N.limiterTrim);
  if (en) { on(N.limiterTrim, N.analyser); on(N.limiterTrim, N.lrSplit); }
}
// AudioParam 写入去重：拖动时同值不重复下发音频线程，平滑参数只在目标变化时排一次斜坡
function rampP(p, v, tc) {
  var k = '_ssR';
  if (p[k] === v) return;
  p[k] = v;
  try { p.setTargetAtTime(v, ctx.currentTime, tc == null ? 0.03 : tc); } catch (e) { try { p.value = v; } catch (er) {} }
}
function setP(p, v) {
  var k = '_ssV';
  if (p[k] === v) return;
  p[k] = v;
  try { p.value = v; } catch (e) {}
}
function syncVolume() {
  if (!nodes || !claimed) return;
  var v = (claimed.muted === true) ? 0 : (claimed.volume || 1);
  setP(nodes.vol.gain, v);
  if (nodes.bypassVol) setP(nodes.bypassVol.gain, v);
  if (typeof kickLoop === 'function' && state.open) kickLoop();
}

// ---------------- 模块应用 ----------------
var kwMs = 0, autoDb = 0, lastLufsT = 0;
function applyInput() {
  if (!nodes) return;
  var m = state.modules.input;
  var g = clamp(m.gain || 0, -24, 24);
  // 关闭自动响度时清掉旧补偿，避免下次一开就带着上一次的增益跳变
  if (!m.autoLoud) { autoDb = 0; kwMs = 0; }
  var extra = m.autoLoud ? clamp(autoDb, -12, 12) : 0;
  rampP(nodes.input.gain, dbToGain(g + extra), 0.05);
  if (nodes._f) nodes._f.autoLoud = !!m.autoLoud;
  // 自动响度/动态低音都靠定时分析驱动，这里按需启停；关闭后整条 K 加权支路直接断开
  if (typeof syncDyn === 'function') syncDyn();
  rewireChain();
}
function lufsTick() {
  if (!nodes || !nodes.kwAn) return;
  if (!state.modules.input.autoLoud) { autoDb = 0; kwMs = 0; return; }
  // 动态低音与自动响度共用 60ms 节拍时，响度每 110ms 采一次就够，减少一半分析器读取
  var nowL = performance.now();
  if (lastLufsT && nowL - lastLufsT < 105) return;
  lastLufsT = nowL;
  var b = nodes.kwBuf;
  try { nodes.kwAn.getFloatTimeDomainData(b); } catch (e) { return; }
  var s = 0;
  for (var i = 0; i < b.length; i++) s += b[i] * b[i];
  var msNow = s / b.length;
  kwMs = kwMs > 0 ? kwMs * 0.90 + msNow * 0.10 : msNow;
  if (!(kwMs > 1e-9)) return;
  var lufs = -0.691 + 10 * Math.log10(kwMs);
  // 减掉已应用的补偿，得到补偿前的节目响度，否则会形成闭环只补偿一半
  var raw = lufs - autoDb;
  var want = clamp(-14 - raw, -12, 12);
  // 死区 0.25dB 内不动，避免持续微抖；每 tick 最多走 0.35dB，既快又不抽气
  var diff = want - autoDb;
  if (Math.abs(diff) > 0.25) autoDb += clamp(diff * 0.22, -0.35, 0.35);
  rampP(nodes.input.gain, dbToGain(clamp((state.modules.input.gain || 0) + autoDb, -30, 24)), 0.25);
}
function currentLufs() {
  if (!(kwMs > 1e-9)) return null;
  return +(-0.691 + 10 * Math.log10(kwMs)).toFixed(1);
}
function applyBass() {
  if (!nodes) return;
  var m = state.modules.bass, amt = clamp(m.amount || 0, 0, 1);
  try {
    rampP(nodes.bassLP.frequency, clamp(m.freq || 90, 40, 160), 0.05);
    rampP(nodes.bassBP.frequency, clamp((m.freq || 90) * 1.7, 90, 400), 0.05);
    rampP(nodes.bassDrive.gain, 1.2 + amt * 2.2, 0.05);
    if (nodes.bassWS.__amt !== amt) { nodes.bassWS.curve = harmCurve(amt); nodes.bassWS.__amt = amt; }
    // 谐波最多混入 30%，量小才不脏
    var out = m.on ? amt * 0.3 : 0;
    rampP(nodes.bassGain.gain, out, 0.05);
    if (nodes._f) nodes._f.bass = !!m.on && out > 0.0005;
    rewireChain();
  } catch (e) {}
}
function applyEQ() {
  if (!nodes) return;
  if (!state.modules.eq || !Array.isArray(state.modules.eq.bands)) state.modules.eq = { bands: defaultBands() };
  var bands = state.modules.eq.bands, k = clamp(state.intensity, 0, 100) / 100, active = false;
  for (var i = 0; i < nodes.eq.length && i < bands.length; i++) {
    var b = bands[i], f = nodes.eq[i];
    try {
      // 旁路一律变平直 peaking 增益 0，低通/高通旁路后也真正直通
      var byp = !!b.bypass;
      var type = byp ? 'peaking' : (b.type || 'peaking');
      var gainDb = byp ? 0 : (b.gain || 0) * k;
      if (f.type !== type) f.type = type;
      setP(f.frequency, clamp(b.freq || EQ_FREQS[i], 20, 20000));
      setP(f.Q, clamp(b.q || 1, 0.1, 10));
      setP(f.gain, gainDb);
      if (!byp && (type === 'lowpass' || type === 'highpass' || Math.abs(gainDb) > 0.005)) active = true;
    } catch (e) {}
  }
  if (nodes._f) nodes._f.eq = active;
  rewireChain();
  // 任何 EQ 改动都标记曲线重绘并持久化，由渲染循环合并到下一帧
  ui.eqDirty = true;
  if (typeof kickLoop === 'function') kickLoop();
  saveState();
}
var lastCurveKey = '';
// 激励/饱和：驱动 0–0.3、空气感 0–7.2，wet 上限 0.3（原版上限的 30%）。
// 低音量下也能听出厚度，但不会一开就糊、刺、破。
function applyExcite() {
  if (!nodes) return;
  var m = state.modules.excite, k = clamp(state.intensity, 0, 100) / 100;
  var type = m.type || 'off';
  try {
    var drive = clamp(m.drive || 0, 0, EXCITE_DRIVE_MAX);
    var wet = (type === 'off') ? 0 : clamp(0.02 + drive * 0.9, 0, EXCITE_WET_MAX) * k;
    // 关闭时不再生成查表曲线，也不重复写常量参数
    if (wet > 0.0001) {
      var ck = type + ':' + drive.toFixed(2);
      if (ck !== lastCurveKey) { nodes.exciteWS.curve = makeCurve(type, drive); lastCurveKey = ck; }
    }
    setP(nodes.exciteDry.gain, 1 - wet * 0.55);              // 干湿互补，电平不翻倍
    setP(nodes.exciteWet.gain, wet);
    setP(nodes.exciteDrive.gain, 1.15 + drive * (EXCITE_DRIVE_GAIN_MAX - 1.15));  // 0.3 驱动对应 2.25 倍前置增益，足够出谐波
    if (nodes.exciteHP) setP(nodes.exciteHP.frequency, type === 'tape' ? 180 : 130);
    if (nodes.exciteTone) setP(nodes.exciteTone.frequency, type === 'tube' ? 6000 : (type === 'tape' ? 5200 : 7500));
    var airGain = clamp(m.air || 0, 0, EXCITE_AIR_MAX) * k;
    setP(nodes.air.gain, airGain);
    if (nodes._f) {
      nodes._f.excite = type !== 'off' && wet > 0.0001;
      nodes._f.air = Math.abs(airGain) > 0.005;
    }
    rewireChain();
  } catch (e) {}
}
function applyComp() {
  if (!nodes) return;
  var m = state.modules.comp;
  try {
    var th = clamp(m.th != null ? m.th : -24, -45, 0);
    var ratio = clamp(m.ratio != null ? m.ratio : 4, 1, 20);
    setP(nodes.comp.threshold, th);
    setP(nodes.comp.knee, clamp(m.knee != null ? m.knee : 4, 0, 60));
    setP(nodes.comp.ratio, ratio);
    setP(nodes.comp.attack, clamp(m.at != null ? m.at : 0.003, 0, 1));
    setP(nodes.comp.release, clamp(m.rel != null ? m.rel : 0.18, 0, 1));
    // 压缩前预增益：把信号顶进阈值，压缩才真正发生；补偿只补回一部分，避免抬峰值
    // 阈值拉得越低，自动补回越多音量，用户听到的是「压平」而不是「变小声」
    var auto = clamp((-28 - (m.th != null ? m.th : -24)) * 0.15, 0, 4);
    var mk = clamp((m.makeup || 0) + auto, -24, 24);
    setP(nodes.compPre.gain, dbToGain(clamp(mk * 0.6, -16, 16)));
    setP(nodes.makeup.gain, dbToGain(clamp(mk * 0.4, -10, 10)));
    // 限幅兜住压缩后峰值
    var lim = !!m.limiter;
    setP(nodes.limiter.threshold, lim ? clamp(m.ceiling != null ? m.ceiling : -1, -12, 0) : 0);
    setP(nodes.limiter.ratio, lim ? 20 : 1);
    setP(nodes.limiter.attack, lim ? 0.001 : 0.01);
    setP(nodes.limiter.release, lim ? 0.12 : 0.25);
    // Chromium 的 DynamicsCompressor 自带 makeup = -th*(1-1/ratio) dB 的内部增益，
    // 这里反向抵消，只保留用户自己设的补偿，预设才不会被悄悄抬响十几 dB。
    var hiddenDb = ratio > 1 ? (-th * (1 - 1 / ratio)) : 0;
    rampP(nodes.compTrim.gain, dbToGain(-clamp(hiddenDb, 0, 24)), 0.03);
    if (nodes.limiterTrim) {
      var limHidden = lim ? (-nodes.limiter.threshold.value * (1 - 1 / 20)) : 0;
      rampP(nodes.limiterTrim.gain, dbToGain(-clamp(limHidden, 0, 24)), 0.03);
    }
    if (nodes._f) {
      nodes._f.comp = ratio > 1.0001;
      nodes._f.limiter = lim;
    }
    rewireChain();
  } catch (e) {}
}
function applyReverb() {
  if (!nodes) return;
  var m = state.modules.reverb;
  try {
    // 每个空间给一点基础湿度偏置（教堂/音乐厅更湿，房间/舞台更干），
    // 用户滑到 0 仍然全干，不会抢走手动控制。
    var def = IR_DEFS[m.ir] || IR_DEFS.room;
    var bias = (m.ir === 'church') ? 0.10 : (m.ir === 'hall') ? 0.06 : (m.ir === 'plate') ? 0.04 : 0;
    var wet0 = (m.wet != null ? m.wet : 0.2);
    var wetSend = wet0 > 0 ? clamp(wet0 + bias, 0, 1.2) : 0;   // 滑到 0 就是全干，不再被偏置偷偷加湿
    var valid = m.ir === 'custom' ? !!CUSTOM_IR : m.ir !== 'none';
    var active = !!(valid && wetSend > 0);
    setP(nodes.revSend.gain, active ? wetSend : 0);
    setP(nodes.predelay.delayTime, clamp((m.predelay || 0) / 1000, 0, 0.3));
    if (active) {
      // 目标 IR：按「空间+尺寸」缓存，同一个只生成一次；全干时一个卷积核都不生成
      var targetIR = null;
      if (m.ir === 'custom' && CUSTOM_IR) targetIR = CUSTOM_IR;
      else {
        var sz = Math.round(clamp(m.size || 2, 0.5, 6) * 2) / 2;
        var key = (m.ir || 'room') + ':' + sz;
        if (!irCache[key]) irCache[key] = makeIR(IR_DEFS[m.ir] || IR_DEFS.room, sz);
        targetIR = irCache[key];
      }
      // 换 Convolver buffer 会阻塞主线程几十毫秒，放到稍后执行，点击不卡
      if (targetIR && nodes.conv.buffer !== targetIR) scheduleIR(targetIR);
    }
    if (nodes._f) nodes._f.reverb = active;
    rewireChain();
  } catch (e) {}
}
var _irTimer = null, _pendingIR = null;
function scheduleIR(buf) {
  _pendingIR = buf;
  if (_irTimer) return;
  _irTimer = setTimeout(function () {
    _irTimer = null;
    var b = _pendingIR; _pendingIR = null;
    if (b && nodes && nodes.conv && nodes.conv.buffer !== b) { try { nodes.conv.buffer = b; } catch (e) {} }
  }, 220);
}
function applyStereo() {
  if (!nodes) return;
  var m = state.modules.stereo;
  try {
    var w = clamp(m.width || 0, -1, 1);
    var sideDb = clamp(m.side || 0, -18, 18);
    var midDb = clamp(m.mid || 0, -18, 18);
    var sideGain = clamp(dbToGain(sideDb) * (1 + w * 1.8), 0, 8);  // 上限钳位，防过载
    setP(nodes.side.gain, sideGain);
    setP(nodes.mid.gain, dbToGain(midDb));
    var lowcut = (m.sideLowcut && m.sideLowcut > 0) ? clamp(m.sideLowcut, 20, 1000) : 20;
    setP(nodes.sideHP.frequency, lowcut);
    if (nodes._f) nodes._f.ms = Math.abs(w) > 0.001 || Math.abs(midDb) > 0.01 || Math.abs(sideDb) > 0.01 || (m.sideLowcut || 0) > 0;
    rewireChain();
  } catch (e) {}
}
function applyOutput() {
  if (!nodes) return;
  try { setP(nodes.output.gain, dbToGain(clamp(state.modules.output.gain || 0, -24, 12))); } catch (e) {}
}
var enabledApplied = null, wiredTo = null;
function applyEnabled() {
  if (!nodes || !claimed) return;
  syncDyn();
  // 关闭时走原音直通，只经过音量与电平表，不进任何音效节点
  var want;
  if (state.enabled) {
    want = nodes.input;
    if (nodes.bypass) { try { nodes.bypass.disconnect(); } catch (e) {} nodes.bypass = null; }
  } else {
    if (!nodes.bypass) {
      nodes.bypass = ctx.createGain(); nodes.bypass.gain.value = 1;
      nodes.bypassVol = ctx.createGain();
      nodes.bypass.connect(nodes.bypassVol);
      nodes.bypassVol.connect(nodes.analyser);
    }
    want = nodes.bypass;
  }
  if (enabledApplied === state.enabled && wiredTo === want) { if (nodes._f) nodes._f.enabled = !!state.enabled; rewireChain(); return; }
  try {
    srcNode.disconnect();
    srcNode.connect(want);
    enabledApplied = state.enabled;
    wiredTo = want;
    syncVolume();
  } catch (e) {}
  // 开关决定整条音效链末端是否挂到分析器，关闭时该链不再被时钟拉动
  rewireChain();
  // 周期性核对实际接线，任何路径把 srcNode 断开都能自愈，不必用户重开一次开关
  if (!applyEnabled.guard) applyEnabled.guard = setInterval(function () {
    if (!claimed || !nodes || !srcNode || ctx.state === 'closed') return;
    var want = state.enabled ? nodes.input : nodes.bypass;
    if (wiredTo !== want) { enabledApplied = null; applyEnabled(); }
  }, 2500);
}
function applyAll() {
  // 切预设/导入/对照时十个模块一起改，先暂缓重连，全部算完只重组一次音频图
  _rewireDefer++;
  try {
    applyInput(); applyBass(); applyEQ(); applyKnobs(); applyExcite(); applyComp(); applyReverb(); applyStereo(); applyCrossfeed(); applyOutput();
    applyEnabled(); syncVolume();
  } finally { _rewireDefer--; rewireChain(); }
  if (typeof syncBands === 'function') syncBands();
  updateUI();
  ui.eqDirty = true;
  if (typeof kickLoop === 'function') kickLoop();
}

// 顶部旋钮：低音 = 静态低架 + 动态低架 + 可选谐波；亮度 = 高架 + 中高轮廓
function applyKnobs() {
  if (!state.knobs) state.knobs = { bass: 0, air: 0 };
  if (!nodes || !nodes.knobBass) return;
  var k = clamp(state.intensity, 0, 100) / 100;
  var kn = state.knobs || { bass: 0, air: 0 };
  var bassDb = clamp(kn.bass || 0, 0, 100) / 100 * 15 * k;    // 0..+15dB @88Hz 静态低架
  var airDb = clamp(kn.air || 0, 0, 100) / 100 * 18 * k;     // 0..+18dB @6.5kHz 高架
  var contourDb = clamp(kn.air || 0, 0, 100) / 100 * 8 * k;  // 0..+8dB @2.8kHz 轮廓
  try {
    rampP(nodes.knobBass.gain, bassDb, 0.03);
    rampP(nodes.knobAir.gain, airDb, 0.03);
    rampP(nodes.contour.gain, contourDb, 0.03);
    // 等响补偿：提升多的部分预先让出余量，限幅器不猛压，整体音量不跳
    var trimDb = -(bassDb * 0.22 + airDb * 0.12 + contourDb * 0.08);
    rampP(nodes.knobTrim.gain, Math.pow(10, trimDb / 20), 0.03);
    if (nodes._f) nodes._f.tone = Math.abs(bassDb) > 0.01 || Math.abs(airDb) > 0.01 || Math.abs(contourDb) > 0.01;
  } catch (e) {}
  dynWant = bassDb * 0.8;   // 动态低音最多再补 80% 的静态量
  syncDyn();
  rewireChain();
}

// ---------------- 动态低音 + 齿音保护 ----------------
var dynTimer = null, dynCur = 0, dynWant = 0, dynCalm = 0, dynLastT = 0;
function syncDyn() {
  var en = !!(state.enabled && nodes && ctx);
  var needDyn = en && dynWant > 0.05;
  var needLoud = en && !!state.modules.input.autoLoud;
  if (nodes && nodes._f) { nodes._f.dyn = needDyn; nodes._f.autoLoud = needLoud; }
  if (needDyn) {
    if (!dynTimer || syncDyn._mode !== 60) {
      if (dynTimer) clearInterval(dynTimer);
      dynTimer = setInterval(dynTick, 60); syncDyn._mode = 60;
    }
  } else {
    // 动态低音/齿音停用时把这两个滤波器增益真正归零，不能只停定时器把旧值留在链里
    if (nodes && nodes.dynBass && ctx) rampP(nodes.dynBass.gain, 0, 0.08);
    if (nodes && nodes.deess && ctx) rampP(nodes.deess.gain, 0, 0.08);
    dynCur = 0; dynCalm = 0;
    if (needLoud) {
      if (!dynTimer || syncDyn._mode !== 120) {
        if (dynTimer) clearInterval(dynTimer);
        dynTimer = setInterval(lufsTick, 120); syncDyn._mode = 120;
      }
    } else if (dynTimer) { clearInterval(dynTimer); dynTimer = null; syncDyn._mode = 0; }
  }
  if (typeof rewireChain === 'function') rewireChain();
}
function bandAvgDb(buf, fLow, fHigh, an) {
  try {
    var binHz = ctx.sampleRate / an.fftSize;
    var a = Math.max(1, Math.floor(fLow / binHz)), b = Math.min(buf.length - 1, Math.ceil(fHigh / binHz));
    var s = 0, n = 0;
    for (var i = a; i <= b; i++) { var v = buf[i]; if (isFinite(v)) { s += v; n++; } }
    return n ? s / n : -140;
  } catch (e) { return -140; }
}
function dynTick() {
  if (!nodes || !ctx || !nodes.dynAn) return;
  if (!nodes._f || !nodes._f.dyn) return;
  // 平静时降频：动态低音与齿音都稳定后每 3 个 tick 才采样一次，节省分析器调用
  if (dynCalm > 6 && (dynTick.n = (dynTick.n || 0) + 1) % 3 !== 0) { lufsTick(); return; }
  var db = -140;
  try { nodes.dynAn.getFloatFrequencyData(nodes.dynBuf); db = bandAvgDb(nodes.dynBuf, 40, 160, nodes.dynAn); } catch (e) { return; }
  // 低频弱就多补，低频本身很足时只补 35%，避免糊
  var t = clamp((db + 58) / 38, 0, 1);
  var target = dynWant * (0.35 + 0.65 * (1 - t));
  var coef = target > dynCur ? 0.28 : 0.07;   // attack 约 120ms，release 约 500ms
  var before = dynCur;
  dynCur += (target - dynCur) * coef;
  if (Math.abs(dynCur - before) < 0.02 && Math.abs(target - dynCur) < 0.05) dynCalm++; else dynCalm = 0;
  rampP(nodes.dynBass.gain, dynCur, 0.05);
  applyDeess();
  lufsTick();
}
function bandMaxDb(buf, fLow, fHigh, an) {
  try {
    var binHz = ctx.sampleRate / an.fftSize;
    var a = Math.max(1, Math.floor(fLow / binHz)), b = Math.min(buf.length - 1, Math.ceil(fHigh / binHz));
    var peak = -140;
    for (var i = a; i <= b; i++) { var v = buf[i]; if (isFinite(v) && v > peak) peak = v; }
    return peak;
  } catch (e) { return -140; }
}
function applyDeess() {
  if (!nodes || !nodes.deess) return;
  if (!dynTimer || !nodes._f || !nodes._f.dyn) { rampP(nodes.deess.gain, 0, 0.05); return; }
  var db = -140;
  try { nodes.deessAn.getFloatFrequencyData(nodes.deessBuf); db = bandMaxDb(nodes.deessBuf, 5000, 9000, nodes.deessAn); } catch (e) {}
  // 齿音是尖峰，看峰值。超过 -42dB 开始压，最多 -3.5dB
  var over = clamp((db + 42) / 20, 0, 1);
  rampP(nodes.deess.gain, -6 * over, 0.06);
}

function applyCrossfeed() {
  if (!nodes || !nodes.xfGl) return;
  var m = state.modules.crossfeed || { on: false, preset: 'mid', level: 0.35 };
  var pres = { low: { fc: 360, feed: 0.6 }, mid: { fc: 500, feed: 0.7 }, high: { fc: 700, feed: 0.8 } }[m.preset] || { fc: 500, feed: 0.7 };
  var lv = clamp(m.level == null ? 0.35 : m.level, 0, 1.2);
  try {
    rampP(nodes.xfLPl.frequency, pres.fc, 0.04);
    rampP(nodes.xfLPr.frequency, pres.fc, 0.04);
    rampP(nodes.xfGl.gain, m.on ? pres.feed * lv : 0, 0.04);
    rampP(nodes.xfGr.gain, m.on ? pres.feed * lv : 0, 0.04);
    var dry = m.on ? (1 - 0.22 * lv) : 1;
    rampP(nodes.xfDryL.gain, dry, 0.04);
    rampP(nodes.xfDryR.gain, dry, 0.04);
    if (nodes._f) nodes._f.cf = !!m.on && lv > 0.001;
    rewireChain();
  } catch (e) {}
}

// ---------------- 预设应用 ----------------
function applyPreset(id) {
  var p = findPreset(id);
  state.preset = p.id;
  var base = defaultState();
  // 预设从「关闭(原音)」的中性参数起步，而不是从带压缩和 30% 混响的默认值起步。
  // 否则没写混响/压缩的预设会偷偷带上房间混响和自动补偿，音量比原音高出一大截。
  var offPreset = findPreset('off');
  if (offPreset && offPreset.modules) {
    for (var ok in offPreset.modules) if (offPreset.modules.hasOwnProperty(ok) && base.modules[ok]) {
      var od = offPreset.modules[ok];
      for (var oj in od) if (od.hasOwnProperty(oj)) base.modules[ok][oj] = deepClone(od[oj]);
    }
  }
  if (p.modules) {
    for (var mk in p.modules) if (p.modules.hasOwnProperty(mk) && base.modules[mk]) {
      var ov = p.modules[mk], dst = base.modules[mk];
      for (var j in ov) if (ov.hasOwnProperty(j)) dst[j] = deepClone(ov[j]);
    }
  }
  if (!Array.isArray(base.modules.eq.bands) || base.modules.eq.bands.length !== 10) base.modules.eq = { bands: defaultBands() };
  // 预设里的激励数值直接夹到新上限：drive ≤ 0.3，air ≤ 7.2（原版上限的 30%）
  if (base.modules.excite) {
    base.modules.excite.drive = clamp(base.modules.excite.drive || 0, 0, EXCITE_DRIVE_MAX);
    base.modules.excite.air = clamp(base.modules.excite.air || 0, 0, EXCITE_AIR_MAX);
  }
  // 预设总带自己的旋钮值；没写就归零，不继承上一个预设的旋钮
  var pk = p.knobs || (p.modules && p.modules.knobs) || { bass: 0, air: 0 };
  state.knobs = {
    bass: clamp(+(pk.bass || 0), 0, 100),
    air: clamp(+(pk.air || 0), 0, 100)
  };
  base.knobs = state.knobs;
  base.intensity = state.intensity; base.open = state.open; base.tab = state.tab; base.enabled = state.enabled;
  // 切预设时停止还在跑的智能分析，否则 3 秒后它会把刚选的预设覆盖掉
  if (typeof cancelSmart === 'function') cancelSmart();
  state.modules = base.modules;
  state.smart = false; state.ab = null;
  state.modules.input.autoGainDb = 0;
  autoDb = 0; kwMs = 0;
  sanitizeState();
  saveStateNow(); applyAll();
  toast('已切换：' + p.name);
}

// ---------------- 接管 audio ----------------
function resume() { if (ctx && ctx.state !== 'running') { try { ctx.resume().catch(function () {}); } catch (e) {} } }
function onPlay() { claimedPlayed = true; resume(); if (typeof kickLoop === 'function' && state.open) kickLoop(); if (state.smart && claimed && (claimed.currentSrc || '') !== lastSmartSrc) startSmart(); }
// 冷启动时 AudioContext 常在用户手势前创建而被浏览器挂起；任何点击/按键都顺手恢复一次
document.addEventListener('pointerdown', resume, true);
document.addEventListener('keydown', resume, true);
document.addEventListener('visibilitychange', function () { if (!document.hidden) resume(); });
function claim(el) {
  if (claimed === el) return;
  // 主世界可能先接管过这个 audio，不能重复 createMediaElementSource（会静音/抛 InvalidStateError）
  if (window.__ss_claimed && window.__ss_claimed !== el) {
    try { window.__ss_claimed.dispatchEvent(new Event('ss-reclaim')); } catch (e) {}
  }
  if (claimed) { try { if (srcNode) srcNode.disconnect(); } catch (e) {} }
  claimed = el; window.__ss_el = el; window.__ss_claimed = el; diag.how = 'ctor';
  try { ctx = new (window.AudioContext || window.webkitAudioContext)(); }
  catch (e) { diag.err = 'AudioContext: ' + e.message; return; }
  try { ctx.onstatechange = function () { updateDiag(); if (state.open && ctx.state === 'running' && typeof kickLoop === 'function') kickLoop(); }; } catch (e) {}
  buildChain();
  try { srcNode = ctx.createMediaElementSource(el); srcNode.connect(nodes.input); diag.src = 'ok'; }
  catch (e) { diag.src = 'fail'; diag.err = 'capture: ' + e.message; return; }
  hookProp(el, 'volume', function () { syncVolume(); });
  hookProp(el, 'muted', function () { syncVolume(); });
  installSetSinkHook(el);
  el.addEventListener('play', onPlay, true);
  el.addEventListener('playing', function () { if (state.open && typeof kickLoop === 'function') kickLoop(); }, true);
  el.addEventListener('seeked', function () { if (state.open && typeof kickLoop === 'function') kickLoop(); }, true);
  resume(); setTimeout(resume, 300); setTimeout(resume, 1000);
  // 保留用户上次的总开关选择；首次默认开。不强制打开，否则关了重启又自己开
  if (typeof state.enabled !== 'boolean') state.enabled = true;
  enabledApplied = null; wiredTo = null;   // 让 applyEnabled 按当前状态接线
  applyAll();
  // 音频元素可能还没设置 src，此时又一次 claim 会复用同一个 AudioContext 和链
  el.addEventListener('loadstart', function () {
    if (claimed !== el) return;
    resume();
    enabledApplied = null; wiredTo = null;
    applyEnabled(); syncVolume();
  }, true);
}
function installSetSinkHook(el) {
  var orig = el.setSinkId;
  if (typeof orig !== 'function') return;
  el.setSinkId = function () { var r = orig.apply(this, arguments); if (ctx && typeof ctx.setSinkId === 'function') { try { ctx.setSinkId(arguments[0]); } catch (e) {} } return r; };
}
function maybeClaim(el) { if (!claimed && el.preload !== 'metadata') claim(el); }
var origPlay = HTMLMediaElement.prototype.play;
HTMLMediaElement.prototype.play = function () {
  if (this.tagName === 'AUDIO' && this.crossOrigin === 'anonymous' && this !== claimed && !claimedPlayed) claim(this);
  return origPlay.apply(this, arguments);
};
(function hookAudioCtor() {
  var OrigAudio = window.Audio;
  if (typeof OrigAudio !== 'function') return;
  window.Audio = function Audio() {
    var el = new OrigAudio();
    try {
      hookProp(el, 'crossOrigin', function (v) { if (v === 'anonymous') maybeClaim(el); });
      hookProp(el, 'preload', function (v) {
        if (v === 'metadata' && claimed === el) {
          // 宿主偶尔会先建一个 preload=metadata 的探测 audio；它若已开始播放就不能丢
          if (el.paused && !el.src) {
            try { if (srcNode) srcNode.disconnect(); } catch (e) {}
            claimed = null; srcNode = null; claimedPlayed = false; enabledApplied = null; wiredTo = null;
            diag.src = 'skip:probe'; diag.chain = '-';
          } else {
            el.preload = 'auto';
          }
        }
      });
    } catch (e) {}
    return el;
  };
  window.Audio.prototype = OrigAudio.prototype;
  try { Object.setPrototypeOf(window.Audio, OrigAudio); } catch (e) {}
})();

// ---------------- 反馈：toast ----------------
function toast(msg, kind) {
  var t = document.getElementById('ss-toast');
  if (!t) { t = document.createElement('div'); t.id = 'ss-toast'; t.className = 'ss-toast'; document.body.appendChild(t); }
  if (t.textContent !== msg) t.textContent = msg;
  // 先摘掉 ss-show 强制重排再戴回去，连续弹同一句时入场动画和底部计时线也能重新播
  t.className = 'ss-toast';
  void t.offsetWidth;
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
var meterPeakPct = 0;
function paintMeter(mp, dt) {
  var bar = ui.meterBar;
  if (!bar) return;
  // 只动合成器友好的 scaleX，不写 width，不再触发整条顶栏重排与重绘；平滑在 JS 里算，不用 CSS 过渡
  var shown = bar._w || 0;
  var diff = mp - shown;
  shown = Math.abs(diff) < 0.08 ? mp : shown + diff * 0.36;
  if (bar._w !== shown) { bar._w = shown; bar.style.transform = 'scaleX(' + (shown / 100).toFixed(3) + ')'; }
  // 峰值保持线：跟着最高点走，停住一小会儿再回落，同样只动 transform
  var pk = meterPeakPct;
  if (mp >= pk) pk = mp;
  else pk = Math.max(mp, pk - (dt || 50) * 0.045);
  meterPeakPct = pk;
  if (ui.meterPeak) {
    var t = Math.round((pk - 100) * 10) / 10;
    if (ui.meterPeak._t !== t) {
      ui.meterPeak._t = t;
      ui.meterPeak.style.transform = 'translateX(' + t + '%)';
      var on = pk > 0.6;
      if (ui.meterPeak._on !== on) { ui.meterPeak._on = on; ui.meterPeak.classList.toggle('ss-on', on); }
    }
  }
}
function sampleLevels(dt) {
  if (nodes && nodes.analyser) {
    try {
      nodes.analyser.getFloatTimeDomainData(rmsBuf);
      var s = 0, p = 0, b = rmsBuf, len = b.length;
      for (var i = 0; i < len; i++) { var v = b[i]; s += v * v; var av = v < 0 ? -v : v; if (av > p) p = av; }
      rms = Math.sqrt(s / len); peak = p;
    } catch (e) { rms = 0; peak = 0; }
  }
  // 只在面板打开且渲染循环运行时更新表头电平；不再挂 200ms 全局定时器空转
  if (state.open && ui.meterBar) paintMeter(meterPct(rms), dt || 20);
}
function dbVal() { return rms > 0 ? (20 * Math.log10(rms + 1e-9)).toFixed(1) : '-∞'; }
function meterPct(v) { var d = v > 1e-5 ? 20 * Math.log10(v) : -100; return Math.round(clamp((d + 60) / 48 * 100, 0, 100)); }

// ---------------- 智能引擎 ----------------
// 智能调音：分三段看音乐，而不是只算一次平均值。
// 1) 频谱倾斜：低频/中频/高频/人声相对能量，决定 EQ 与旋钮；
// 2) 动态：峰值与 RMS 之比（峰均比）决定压缩阈值与比率，瞬态越多压得越轻；
// 3) 节拍与噪声底：低频能量的起伏和噪声底决定动态低音与噪声门判断。
// 分析窗口 3 秒、每 120ms 一帧（25 帧），完成后自动停表；智能开着时每 45 秒低频复检一次。
var SMART_FRAMES = 25, SMART_REFRESH_MS = 45000;
var lastSmartSrc = '';
function cancelSmart() {
  if (smartTimer) { clearInterval(smartTimer); smartTimer = null; }
  if (finishSmart._re) { clearTimeout(finishSmart._re); finishSmart._re = null; }
  smartAccum = null; smartFrames = 0;
  if (ui.panel) { var sb1 = ui.panel.querySelector('.ss-smart'); if (sb1) sb1.classList.remove('ss-busy'); }
}
function startSmart() {
  smartAccum = { low: 0, mid: 0, high: 0, vocal: 0, sub: 0, pres: 0, crest: 0, noise: 1, lowVar: 0, n: 0, loud: 0, peaks: [], prevLow: 0, lowDiff: 0, beats: 0 };
  smartFrames = 0;
  // 智能分析中按钮外圈转细进度环
  if (ui.panel) { var sb0 = ui.panel.querySelector('.ss-smart'); if (sb0) sb0.classList.add('ss-busy'); }
  lastSmartSrc = claimed ? (claimed.currentSrc || '') : '';
  if (smartTimer) clearInterval(smartTimer);
  smartTimer = setInterval(function () {
    var spec = readSpectrum();
    if (!spec) return;
    var lo = bandDb(spec, 30, 160), sub = bandDb(spec, 25, 80), mid = bandDb(spec, 300, 2000), hi = bandDb(spec, 6000, 16000), voc = bandDb(spec, 800, 3500);
    var p = Math.pow(10, lo / 20);
    smartAccum.low += p; smartAccum.sub += Math.pow(10, sub / 20);
    smartAccum.mid += Math.pow(10, mid / 20);
    smartAccum.high += Math.pow(10, hi / 20); smartAccum.vocal += Math.pow(10, voc / 20);
    smartAccum.loud += rms; smartAccum.pres += peak;
    smartAccum.peaks.push(peak);
    smartAccum.crest += (peak > 1e-6 && rms > 1e-6) ? 20 * Math.log10(peak / rms) : 12;
    smartAccum.noise = Math.min(smartAccum.noise, Math.max(0.00002, rms));
    // 低频能量的短时变化：大起大落说明有鼓/节拍，决定动态低音是否要保守
    var d = p - (smartAccum.prevLow || p); smartAccum.lowVar += Math.abs(d); smartAccum.prevLow = p;
    if (d > 0.08 && smartAccum.lowDiff < 0.3) { smartAccum.lowDiff = 0.3; smartAccum.beats++; } else if (smartAccum.lowDiff > 0) smartAccum.lowDiff -= 0.02;
    smartAccum.n++; smartFrames++;
    if (smartFrames >= SMART_FRAMES) finishSmart();
  }, 120);
}
function finishSmart() {
  if (smartTimer) { clearInterval(smartTimer); smartTimer = null; }
  if (ui.panel) { var sb2 = ui.panel.querySelector('.ss-smart'); if (sb2) sb2.classList.remove('ss-busy'); }
  if (!smartAccum) return;
  var a = smartAccum, n = Math.max(1, a.n);
  pushUndo();   // 智能调音可以撤销回调之前的状态
  function lin(v) { return 20 * Math.log10(v / n + 1e-9); }
  var L = lin(a.low), S = lin(a.sub), M = lin(a.mid), H = lin(a.high), V = lin(a.vocal), overall = (L + M + H) / 3;
  var bL = clamp((L - overall) / 12, -1, 1), bH = clamp((H - overall) / 12, -1, 1), bV = clamp((V - M) / 10, -1, 1);
  var crest = clamp(a.crest / n, 3, 24);          // 峰均比，越大说明瞬态越强
  var loud = a.loud / n, pres = a.pres / n;
  var noiseFloor = 20 * Math.log10(a.noise + 1e-9);
  var beatDensity = clamp(a.beats / n, 0, 1);
  var isQuiet = (20 * Math.log10(loud + 1e-9)) < -30;
  var bands = defaultBands();
  // EQ：低频多的收一点，低频少的补一点；高频同理；中频凹的抬 1k-4k 保人声
  bands[0].gain += +clamp(-bL * 4, -4.5, 3.5).toFixed(1); bands[1].gain += +clamp(-bL * 3, -3.5, 3).toFixed(1);
  bands[2].gain += +clamp(-bL * 1.5, -2, 1.5).toFixed(1);
  bands[8].gain += +clamp(-bH * 3, -3, 2.5).toFixed(1); bands[9].gain += +clamp(-bH * 2, -2.5, 2).toFixed(1);
  bands[5].gain += +clamp((M - (L + H) / 2) * 0.25, -1.5, 2).toFixed(1);
  if (bV < -0.08) { bands[6].gain += +clamp(2.5 * Math.abs(bV), 0, 3).toFixed(1); bands[7].gain += +clamp(3 * Math.abs(bV), 0, 3.5).toFixed(1); }
  else if (bV > 0.25) { bands[6].gain += -1.2; bands[7].gain += -1.2; }
  // 每段限幅 ±5 dB，防止智能把声音调歪
  bands.forEach(function (b) { b.gain = clamp(b.gain, -5, 5); });
  state.modules.eq = { bands: bands };
  state.modules.excite = { type: (isQuiet || bV < -0.2) ? 'soft' : 'off', drive: isQuiet ? 0.1 : 0.04, air: isQuiet ? 1.5 : 0 };
  state.modules.stereo.width = clamp((bL + bH) * 0.12 + (bV > 0.2 ? -0.08 : 0), -0.2, 0.35);
  state.modules.bass = { on: false, freq: 90, amount: 0.6 };
  // 压缩：瞬态多（crest 高）→ 阈值高一点、比率低一点，保住鼓点；平坦响的 → 轻压
  var compOn = crest < 16 || isQuiet;
  state.modules.comp = compOn
    ? { th: +clamp(-16 - (16 - crest) * 0.8, -26, -14).toFixed(0), knee: 6, ratio: +clamp(1.8 + (16 - crest) * 0.25, 1.5, 4).toFixed(1), at: 0.006, rel: 0.22, makeup: 0, limiter: true, ceiling: -1 }
    : { th: 0, knee: 0, ratio: 1, at: 0.01, rel: 0.25, makeup: 0, limiter: true, ceiling: -1 };
  state.modules.reverb = { ir: 'none', wet: 0, predelay: 0, size: 1.0 };
  if (!state.knobs) state.knobs = { bass: 0, air: 0 };
  // 旋钮：只补缺的，不缺的不硬加
  state.knobs.bass = clamp(Math.round(-bL * 40 * (beatDensity > 0.4 ? 0.7 : 1)), 0, 45);
  state.knobs.air = clamp(Math.round(-bH * 35), 0, 40);
  // 智能响度：自动匹配到 -14 LUFS（低音量时给一点额外增益）
  var target = 0.126;
  if (loud > 0.0001) {
    state.modules.input.autoLoud = true;
    state.modules.input.autoGainDb = +clamp(20 * Math.log10(target / loud), -12, 12).toFixed(2);
    state.modules.input.gain = 0;
    // 立即按测得的增益起步，lufsTick 之后在它基础上微调，不再从 0 dB 慢慢爬
    autoDb = state.modules.input.autoGainDb; kwMs = 0;
  }
  state.preset = 'smart'; state.smart = true;
  sanitizeState();
  saveStateNow(); applyAll(); syncUI();
  window.__ss_lastSmart = {
    L: +L.toFixed(1), S: +S.toFixed(1), M: +M.toFixed(1), H: +H.toFixed(1), V: +V.toFixed(1),
    crest: +crest.toFixed(1), loud: +loud.toFixed(4), noiseFloor: +noiseFloor.toFixed(1),
    beatDensity: +beatDensity.toFixed(2), isQuiet: isQuiet, compOn: compOn,
    autoGainDb: state.modules.input.autoGainDb,
    eq: bands.map(function (b) { return b.gain; }),
    knobs: { bass: state.knobs.bass, air: state.knobs.air },
    confidence: +clamp((a.n / SMART_FRAMES) * (loud > 0.0002 ? 1 : 0.4), 0, 1).toFixed(2)
  };
  toast('智能调音完成' + (isQuiet ? '（音量偏小，已补增益）' : ''), 'ok');
  // 开着智能时低频复检：45 秒后如果歌变了再跑一轮（只跑一次，不常驻计时器）
  if (state.smart) {
    if (finishSmart._re) clearTimeout(finishSmart._re);
    finishSmart._re = setTimeout(function () {
      // 只在歌曲真的换了才重新分析，暂停恢复不重算，免得把用户后续手调覆盖掉
      if (state.smart && claimed && !claimed.paused && (claimed.currentSrc || '') !== lastSmartSrc) { try { startSmart(); } catch (e) {} }
    }, SMART_REFRESH_MS);
  }
}
function toggleSmart(on) {
  state.smart = !!on;
  if (!state.smart) {
    cancelSmart();
    state.modules.input.autoLoud = false; state.modules.input.autoGainDb = 0; autoDb = 0; kwMs = 0;
    applyInput(); toast('智能调音已关');
  }
  else { if (!claimed) { toast('先播放一首歌再开智能'); state.smart = false; return; } startSmart(); toast('智能分析中… 约 3 秒'); }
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
    (t.tagName === 'INPUT' && t.type === 'checkbox') || (t.closest && t.closest('.ss-item[data-id]'));
  if (!hit) return;
  // 强度被拖到 0 时调参同样没声音，恢复到 100 再动参数
  if (state.intensity < 5) {
    state.intensity = 100;
    if (ui.strength) { ui.strength.value = 100; paintFill(ui.strength); }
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
  if (typeof renderPower === 'function') renderPower();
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

// ---------------- A/B ----------------
function toggleAB() {
  // 连同顶部快捷旋钮、预设名和强度一起对照，B 侧必须是彻底的原音
  var cur = { modules: deepClone(state.modules), knobs: deepClone(state.knobs || { bass: 0, air: 0 }), preset: state.preset, intensity: state.intensity };
  if (state.ab) {
    var a = state.ab;
    state.modules = a.modules; state.knobs = a.knobs || { bass: 0, air: 0 };
    state.preset = a.preset || 'off'; state.intensity = (a.intensity != null ? a.intensity : 100);
    state.ab = null;
  } else {
    state.ab = cur;
    state.modules = defaultState().modules;
    state.knobs = { bass: 0, air: 0 };
    state.preset = 'off'; state.intensity = 100;
  }
  if (!Array.isArray(state.modules.eq.bands) || state.modules.eq.bands.length !== 10) state.modules.eq = { bands: defaultBands() };
  cancelSmart();
  state.smart = false; state.modules.input.autoGainDb = 0; autoDb = 0; kwMs = 0;
  sanitizeState();
  saveStateNow(); applyAll();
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
    btn.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); try { btn.blur(); } catch (er) {} togglePanel(); });
    var ref = host.querySelector('.playback-speed');
    if (ref) host.insertBefore(btn, ref.nextSibling); else host.appendChild(btn);
    ui.btn = btn;
  }
  // 没有播放栏控件区（某些布局）就不放按钮，但面板照建，快捷键仍能打开

  ui.panel = buildPanel();
  document.body.appendChild(ui.panel);
  // 面板重建时把挂在旧节点上的缓存全部作废，避免继续改到已脱离文档的节点
  ui._eqGridKey = null; ui._eqPtsKey = null; ui._eqPts = null; ui._curveDisp = null; ui._curveDrawT = 0;
  ui._dotEls = null; ui._selPath = null; ui._guideLine = null; ui._guideChip = null; ui._guideTxt = null; ui._guideLabel = null;
  ui._guideAnim = null; ui._guideX = null; ui._specMap = null; ui._specCur = null; ui._specPeak = null; ui._specHeights = null; ui._specX = null;
  ui._specPow = null; ui._vbW = null; ui._vbH = null; ui._bbBaseBand = -1; ui._bbKey = ''; ui._presetKey = ''; ui._presetInited = false;
  buildPresetSide(page(ui.pages, 'lib'));
  buildHero(page(ui.pages, 'hero'));
  buildDynPage(page(ui.pages, 'dyn'));
  buildSpacePage(page(ui.pages, 'space'));
  buildStereoPage(page(ui.pages, 'stereo'));
  buildIOPage(page(ui.pages, 'io'));
  buildLibPage(page(ui.pages, 'lib'));
  switchTab(state.tab === 'presets' || state.tab === 'eq' ? 'hero' : (state.tab || 'hero'));
  syncBands(); updateUI(); renderUserPresets(); ui.eqDirty = true;
  drawEQCurve();
  // 上次状态是打开面板时，启动后就要把渲染循环跑起来，否则曲线/电平不刷新
  if (state.open) { fitPlayerGap(); if (ui.fitEQCanvas) ui.fitEQCanvas(); startLoop(); sampleLevels(); updateDiag(); }
  // 任何调参动作自动开总开关，避免「关了以后调半天没反应」
  ['input', 'change', 'click'].forEach(function (ev) { ui.panel.addEventListener(ev, autoEnable, true); });
  installFocusGuard();
  installTooltip();
  installMotionFX();
  // 所有滑块初始化时按当前值铺一层液面
  var _rgs = ui.panel.querySelectorAll('input[type=range]');
  for (var _ri = 0; _ri < _rgs.length; _ri++) paintFill(_rgs[_ri]);
}

// ── 液态玻璃 4.0 透光介质光学引擎 ──────────────────────────────────────
// 光不是贴在控件上的固定贴图：表面镜面高光用硬弹簧紧跟指针，玻璃内部折射与底部映光滞后并反向，
// 水介质尾迹用软弹簧拖出随速度拉伸的椭园长尾，色散只在真正移动时显现；
// 棱镜边高光弧指向指针相对玻璃中心的真实方位，绕控件转一圈，亮弧就贴着边缘扫过一圈；
// 跨控件时继承上一段指针速度，快进是细长冷光，慢进是宽软水光，急转才甩出新的折射扫光。
// 只有正在悬停的目标控件在运动时跑 rAF，停稳 140ms 后彻底停下，空闲零开销。
var fxState = {
  active: null, raf: 0, mx: 0, my: 0,
  px: 0, py: 0, pt: 0, hasPtr: false,
  w: 1, h: 1, zoom: 1,
  ax: 0, ay: 0, avx: 0, avy: 0,
  bx: 0, by: 0, bvx: 0, bvy: 0,
  rim: 0, rimv: 0,
  speed: 0, dir: 0, energy: 0,
  flareDir: 0, lastFlare: 0, lastTick: 0, idleAt: 0,
  poolRect: null, poolSeen: false, leftAt: 0, morphs: null, bleedM: 20, bleedA: 1, glideId: 0,
  arriveAt: 0, arriveDur: 240, ripAnims: null,
  kind: 'liquid', snapX: 12, snapY: 12, lastRx: 9, lastRy: 9,
  leaving: false, leaveEl: null, leaveAt: 0, leaveDur: 360, leaveStart: 1, fade: 1, settle: 1
};
var FX_SEL = '.ss-btn, .ss-item, .ss-band, .ss-knob, .ss-tab, .ss-check, .ss-row2, .ss-field, .ss-bandbar, .ss-bandbar-c, .ss-eqframe, .ss-user-row, .ss-top-strength, .ss-top-meter, .ss-brand, .ss-del';
// 不同尺度与角色的控件用不同材质家族，不再把同一团水光等比缩小套到所有控件上
function fxKindOf(t) {
  if (!t || !t.classList) return 'liquid';
  if (t.classList.contains('ss-band')) return 'liquid';
  if (t.classList.contains('ss-eqframe')) return 'pane';
  if (t.classList.contains('ss-knob')) return 'gauge';
  if (t.classList.contains('ss-bandbar') || t.classList.contains('ss-bandbar-c')) return 'rail';
  if (t.classList.contains('ss-top-strength') || t.classList.contains('ss-top-meter')) return 'meter';
  if (t.classList.contains('ss-tab') || t.classList.contains('ss-item') || t.classList.contains('ss-user-row') || t.classList.contains('ss-brand')) return 'foil';
  if (t.classList.contains('ss-del') || t.classList.contains('ss-close') || t.classList.contains('ss-btn-icon')) return 'bead';
  if (t.classList.contains('ss-btn')) return 'capsule';
  if (t.classList.contains('ss-check')) return 'snap';
  if (t.classList.contains('ss-field') || t.classList.contains('ss-row2')) return 'edge';
  return 'liquid';
}
function fxHasFlare(kind) {
  return kind === 'liquid' || kind === 'pane' || kind === 'foil' || kind === 'capsule' || kind === 'bead';
}
function installMotionFX() {
  if (installMotionFX._done) return;
  installMotionFX._done = true;
  var panel = ui.panel;
  // 面板建好就把 6 个独立光池节点一次性预热并挂在面板里，首次悬停和快速划过都不再临时建节点
  for (var pi = 0; pi < FX_POOL_COUNT; pi++) {
    var pp = fxBuildPool();
    panel.appendChild(pp.root);
    fxFree.push(pp);
  }
  panel.addEventListener('pointerover', function (e) {
    if (e.pointerType === 'touch') return;
    var t = e.target && e.target.closest ? e.target.closest(FX_SEL) : null;
    if (t && !panel.contains(t)) t = null;
    if (t) {
      if (t !== fxState.active) enterFx(t, e);
      if (t.classList.contains('ss-btn') && t.closest('.ss-acts')) moveActPill(t); else clearActPill();
    } else {
      clearActPill();
      if (fxState.active) leaveFx(fxState.active);
    }
  });
  panel.addEventListener('pointerleave', function () {
    fxState.hasPtr = false;
    clearActPill();
    if (fxState.active) leaveFx(fxState.active);
  });
  panel.addEventListener('pointermove', function (e) {
    if (e.pointerType === 'touch') return;
    var now = performance.now();
    // 即使当前没悬停控件也记录最后一个指针采样，跨控件进入时才能继承真实运动方向与速度
    fxState.px = e.clientX; fxState.py = e.clientY; fxState.pt = now; fxState.hasPtr = true;
    if (!fxState.active) return;
    fxState.mx = e.clientX; fxState.my = e.clientY;
    fxKick();
  });
  panel.addEventListener('pointerdown', function (e) {
    if (e.pointerType === 'touch' || e.button !== 0) return;
    var raw = e.target;
    if (raw && raw.closest && raw.closest('input, select, textarea, option')) return;
    var t = raw && raw.closest ? raw.closest(FX_SEL) : null;
    if (!t || !panel.contains(t)) return;
    var k = fxKindOf(t);
    if (t !== fxState.active) enterFx(t, e);
    fxRipple(t, e.clientX, e.clientY);
  });
  panel.addEventListener('scroll', function () {
    if (!fxState.active) return;
    fxState.active._fxR = null;
    fxKick();
  }, true);
  window.addEventListener('resize', function () {
    if (!fxState.active) return;
    fxState.active._fxR = null;
    fxKick();
  });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && fxState.active) fxKick();
  });
  panel.addEventListener('focusin', function (e) {
    var t = e.target;
    if (!t || !t.classList) return;
    if (t.classList.contains('ss-txt') || t.classList.contains('ss-sel') || t.classList.contains('ss-numin') || t.classList.contains('ss-code') || t.type === 'checkbox') {
      t.classList.remove('ss-focus-pulse'); void t.offsetWidth; t.classList.add('ss-focus-pulse');
    }
  });
  panel.addEventListener('input', function (e) { if (e.target && e.target.type === 'range') paintFill(e.target); }, true);
}

function fxKick() {
  // 十三轮只保留一次性的小波纹，由 WAAPI 在合成层播放，不再需要逐帧 rAF 追指针
  return;
}

function fxClamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
function fxNormDeg(a) {
  a = a % 360;
  if (a > 180) a -= 360;
  if (a < -180) a += 360;
  return a;
}

// 每个控件各用各的独立光池：正在用的池只属于当前控件，离开的池在原位独立渐隐后回收进空闲池复用，
// 不再跨控件搬运，也不重复建节点、建合成层。固定只建 6 个池轮流用，快速划过一整排控件也不会堆积节点。
var FX_POOL_COUNT = 6;
var fxPool = null;
var fxFree = [];
var fxGhosts = [];
function fxBuildPool() {
  var root = el('div', 'ss-fx-pool'); root.setAttribute('aria-hidden', 'true');
  var gl = el('span', 'ss-fx-glint');
  // 十一轮水镜：斜向水光带、细透镜弧、局部棱边反光与紫青回声、细光带、折射色散
  var veil = el('i', 'ss-fx-veil');
  var orb = el('i', 'ss-fx-orb');
  var ribbon = el('i', 'ss-fx-ribbon');
  var disp = el('i', 'ss-fx-disp');
  var rimg = el('i', 'ss-fx-rimg');
  var rimg2 = el('i', 'ss-fx-rimg2');
  gl.appendChild(veil); gl.appendChild(orb); gl.appendChild(ribbon); gl.appendChild(disp); gl.appendChild(rimg); gl.appendChild(rimg2);
  root.appendChild(gl);
  // 按压水滴波纹：裁在控件圆角内，三圈细环依次扩散
  var ripclip = el('div', 'ss-fx-ripclip');
  var rip1 = el('i', 'ss-fx-rip ss-fx-rip1');
  var rip2 = el('i', 'ss-fx-rip ss-fx-rip2');
  var rip3 = el('i', 'ss-fx-rip ss-fx-rip3');
  ripclip.appendChild(rip1); ripclip.appendChild(rip2); ripclip.appendChild(rip3);
  root.appendChild(ripclip);
  return { root: root, gl: gl, anim: null, veil: veil, orb: orb, rimg: rimg, rimg2: rimg2, ribbon: ribbon, disp: disp, ripclip: ripclip, rip1: rip1, rip2: rip2, rip3: rip3 };
}
function fxResetPool(L) {
  if (!L) return;
  if (L.anim) { try { L.anim.cancel(); } catch (e) {} L.anim = null; }
  try { var aa = L.gl.getAnimations ? L.gl.getAnimations() : []; for (var i = 0; i < aa.length; i++) aa[i].cancel(); } catch (e) {}
  try { if (L.orb && L.orb.getAnimations) { var oa = L.orb.getAnimations(); for (var oi = 0; oi < oa.length; oi++) oa[oi].cancel(); } if (L.orb) L.orb._ha = null; } catch (e) {}
  try { var ra = L.root.getAnimations ? L.root.getAnimations({ subtree: true }) : []; for (var ri = 0; ri < ra.length; ri++) ra[ri].cancel(); } catch (e) {}
  var nodes = [L.veil, L.orb, L.ribbon, L.disp, L.rimg, L.rimg2];
  for (var j = 0; j < nodes.length; j++) { nodes[j]._fxC = null; nodes[j].style.transform = ''; nodes[j].style.opacity = ''; }
  L.gl.style.opacity = ''; L.gl.style.transform = '';
  var r = L.root; r.className = 'ss-fx-pool'; r.removeAttribute('data-fx-kind');
  r.style.left = ''; r.style.top = ''; r.style.width = ''; r.style.height = ''; r.style.borderRadius = ''; r.style.transform = '';
  fxPool = L;
  return L;
}
function ensureFxPool() {
  if (fxPool && fxPool.root) return fxPool;
  if (fxFree.length) return fxResetPool(fxFree.pop());
  return fxResetPool(fxBuildPool());
}
var FX_BLEED = 28;
function fxPositionPool(t) {
  if (!fxPool || !fxPool.root || !t) return;
  var root = fxPool.root;
  if (root.parentNode !== ui.panel) ui.panel.appendChild(root);
  var r = t._fxR;
  if (!r) return;
  var b = ui.panel.getBoundingClientRect();
  // 宿主页面给 html 设了 zoom（1.05），面板里的绝对定位坐标是缩放前的布局坐标，
  // getBoundingClientRect 返回的是缩放后的视觉坐标；这里必须除回缩放倍数，否则光池会整体偏移放大
  var z = fxState.zoom > 0 ? fxState.zoom : 1;
  var l = (r.left - b.left) / z, tp = (r.top - b.top) / z, w = r.width / z, h = r.height / z;
  var rad = parseFloat(getComputedStyle(t).borderRadius) || 0;
  var s = root.style;
  s.left = l.toFixed(1) + 'px';
  s.top = tp.toFixed(1) + 'px';
  s.width = w.toFixed(1) + 'px';
  s.height = h.toFixed(1) + 'px';
  s.borderRadius = rad > 0 ? rad + 'px' : '0px';
  s.transform = '';
  var kd = fxState.kind || 'liquid';
  if (root.getAttribute('data-fx-kind') !== kd) root.setAttribute('data-fx-kind', kd);
  fxState.poolRect = { l: l, t: tp, w: w, h: h };
  if (kd === 'snap') {
    var inp = t.querySelector ? t.querySelector('input[type=checkbox]') : null;
    if (inp) {
      var ir = inp.getBoundingClientRect();
      fxState.snapX = (ir.left + ir.width / 2 - r.left) / z;
      fxState.snapY = (ir.top + ir.height / 2 - r.top) / z;
    } else { fxState.snapX = 12; fxState.snapY = h / 2; }
  }
}

function fxAnim(node, frames, opts) {
  if (!node || !node.animate) return null;
  try {
    if (node._ha) { node._ha.cancel(); node._ha = null; }
    var a = node.animate(frames, opts);
    node._ha = a;
    a.onfinish = function () { if (node._ha === a) node._ha = null; };
    return a;
  } catch (e) { return null; }
}
function fxTr(x, y, extra) {
  return 'translate3d(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px,0) translate(-50%,-50%) ' + (extra || '');
}
function fxClampPt(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
// 十四轮：每个材质模块一套独立的小动效，各自形状、方向、节奏都不同，但都只占指针附近很小一块、峰值很淡、播完即散
function fxHoverKind(L, kind, lx, ly, w, h) {
  if (!L) return;
  var e = 'cubic-bezier(.22,.68,.3,1)';
  var e2 = 'cubic-bezier(.28,.58,.34,1)';
  var x = fxClampPt(lx, 0, w), y = fxClampPt(ly, 0, h);
  if (kind === 'liquid') {
    var cy = fxClampPt(y, 14, Math.max(14, h - 14));
    fxAnim(L.orb, [
      { transform: fxTr(x, cy, 'scale(.42,.50)'), opacity: 0, offset: 0, easing: 'cubic-bezier(.2,.72,.3,1)' },
      { transform: fxTr(x, cy - 1, 'scale(.90,.92)'), opacity: .30, offset: .30, easing: e2 },
      { transform: fxTr(x, cy - 1, 'scale(1.06,1.06)'), opacity: .13, offset: .64, easing: 'linear' },
      { transform: fxTr(x, cy - 2, 'scale(1.20,1.18)'), opacity: 0, offset: 1 }
    ], { duration: 460, fill: 'none' });
    var ry = fxClampPt(y - 2, 16, Math.max(16, h - 22));
    fxAnim(L.rimg, [
      { transform: fxTr(x, ry, 'scaleY(.45)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, ry - 5, 'scaleY(1)'), opacity: .30, offset: .32, easing: 'cubic-bezier(.3,.55,.35,1)' },
      { transform: fxTr(x, ry - 14, 'scaleY(.72)'), opacity: 0, offset: 1 }
    ], { duration: 430, fill: 'none' });
    return;
  }
  if (kind === 'pane') {
    fxAnim(L.orb, [
      { transform: fxTr(x, y, 'scale(.30)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scale(.96)'), opacity: .32, offset: .26, easing: e2 },
      { transform: fxTr(x, y, 'scale(1.12)'), opacity: .13, offset: .62, easing: 'linear' },
      { transform: fxTr(x, y, 'scale(1.26)'), opacity: 0, offset: 1 }
    ], { duration: 390, fill: 'none' });
    var px = fxClampPt(x, 20, Math.max(20, w - 20));
    fxAnim(L.rimg, [
      { transform: fxTr(px - 5, y, 'scaleX(.18)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(px + 1, y, 'scaleX(.82)'), opacity: .30, offset: .28, easing: e2 },
      { transform: fxTr(px + 7, y, 'scaleX(1)'), opacity: .14, offset: .66, easing: 'linear' },
      { transform: fxTr(px + 11, y, 'scaleX(.88)'), opacity: 0, offset: 1 }
    ], { duration: 480, fill: 'none' });
    return;
  }
  if (kind === 'gauge') {
    fxAnim(L.orb, [
      { transform: fxTr(x, y, 'rotate(-55deg) scale(.72)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'rotate(-18deg) scale(.96)'), opacity: .34, offset: .30, easing: e2 },
      { transform: fxTr(x, y, 'rotate(8deg) scale(1.06)'), opacity: .14, offset: .64, easing: 'linear' },
      { transform: fxTr(x, y, 'rotate(24deg) scale(1.14)'), opacity: 0, offset: 1 }
    ], { duration: 460, fill: 'none' });
    fxAnim(L.rimg, [
      { transform: fxTr(x, y, 'rotate(-55deg) translateY(-13px)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'rotate(-18deg) translateY(-13px)'), opacity: .28, offset: .30, easing: e2 },
      { transform: fxTr(x, y, 'rotate(8deg) translateY(-13px)'), opacity: .10, offset: .64, easing: 'linear' },
      { transform: fxTr(x, y, 'rotate(24deg) translateY(-13px)'), opacity: 0, offset: 1 }
    ], { duration: 460, fill: 'none' });
    return;
  }
  if (kind === 'foil') {
    var fy = fxClampPt(y, 14, Math.max(14, h - 14));
    var f0 = fxClampPt(x - 14, 8, Math.max(8, w - 8));
    var f1 = fxClampPt(x + 16, 8, Math.max(8, w - 8));
    fxAnim(L.ribbon, [
      { transform: fxTr(f0, fy, 'skewX(-18deg) scaleX(.7)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(f0 + (f1 - f0) * .4, fy, 'skewX(-18deg) scaleX(1)'), opacity: .28, offset: .26, easing: 'cubic-bezier(.3,.55,.35,1)' },
      { transform: fxTr(f0 + (f1 - f0) * .75, fy, 'skewX(-18deg) scaleX(1)'), opacity: .17, offset: .66, easing: 'linear' },
      { transform: fxTr(f1, fy, 'skewX(-18deg) scaleX(.85)'), opacity: 0, offset: 1 }
    ], { duration: 420, fill: 'none' });
    var ux = fxClampPt(x, 12, Math.max(12, w - 12));
    fxAnim(L.disp, [
      { transform: fxTr(ux, h - 2, 'scaleX(.15)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(ux, h - 2, 'scaleX(.9)'), opacity: .24, offset: .34, easing: 'cubic-bezier(.3,.55,.35,1)' },
      { transform: fxTr(ux, h - 2, 'scaleX(1.05)'), opacity: .10, offset: .7, easing: 'linear' },
      { transform: fxTr(ux, h - 2, 'scaleX(1.1)'), opacity: 0, offset: 1 }
    ], { duration: 380, fill: 'none' });
    return;
  }
  if (kind === 'capsule') {
    fxAnim(L.orb, [
      { transform: fxTr(x, y, 'scale(.55,.80)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scale(.98,1)'), opacity: .30, offset: .30, easing: e2 },
      { transform: fxTr(x, y, 'scale(1.08,1.02)'), opacity: .13, offset: .64, easing: 'linear' },
      { transform: fxTr(x, y, 'scale(1.16,1.05)'), opacity: 0, offset: 1 }
    ], { duration: 420, fill: 'none' });
    var clx = fxClampPt(x, 14, Math.max(14, w - 14));
    fxAnim(L.rimg, [
      { transform: fxTr(clx - 4, h - 2, 'scaleX(.35)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(clx + 1, h - 2, 'scaleX(.95)'), opacity: .26, offset: .32, easing: 'cubic-bezier(.3,.55,.35,1)' },
      { transform: fxTr(clx + 6, h - 2, 'scaleX(1)'), opacity: 0, offset: 1 }
    ], { duration: 380, fill: 'none' });
    return;
  }
  if (kind === 'bead') {
    fxAnim(L.orb, [
      { transform: fxTr(x, y, 'scale(.35)'), opacity: 0, offset: 0, easing: 'cubic-bezier(.2,.72,.3,1)' },
      { transform: fxTr(x, y, 'scale(.94)'), opacity: .34, offset: .28, easing: e2 },
      { transform: fxTr(x, y, 'scale(1.10)'), opacity: .12, offset: .62, easing: 'linear' },
      { transform: fxTr(x, y, 'scale(1.20)'), opacity: 0, offset: 1 }
    ], { duration: 330, fill: 'none' });
    fxAnim(L.rimg, [
      { transform: fxTr(x, y, 'scale(.25)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scale(.95)'), opacity: .20, offset: .34, easing: 'cubic-bezier(.3,.55,.35,1)' },
      { transform: fxTr(x, y, 'scale(1.28)'), opacity: 0, offset: 1 }
    ], { duration: 320, delay: 45, fill: 'none' });
    return;
  }
  if (kind === 'rail') {
    var rmx = fxClampPt(x, 8, Math.max(8, w - 8));
    var rmy = h / 2;
    fxAnim(L.orb, [
      { transform: fxTr(rmx, rmy, 'scaleY(.3)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(rmx, rmy - 1, 'scaleY(1)'), opacity: .40, offset: .28, easing: e2 },
      { transform: fxTr(rmx, rmy - 1, 'scaleY(.75)'), opacity: .15, offset: .64, easing: 'linear' },
      { transform: fxTr(rmx, rmy, 'scaleY(.45)'), opacity: 0, offset: 1 }
    ], { duration: 340, fill: 'none' });
    var rlx = fxClampPt(x, 16, Math.max(16, w - 16));
    fxAnim(L.rimg, [
      { transform: fxTr(rlx, h - 2, 'scaleX(.22)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(rlx, h - 2, 'scaleX(.95)'), opacity: .30, offset: .32, easing: 'cubic-bezier(.3,.55,.35,1)' },
      { transform: fxTr(rlx, h - 2, 'scaleX(1.06)'), opacity: 0, offset: 1 }
    ], { duration: 380, fill: 'none' });
    return;
  }
  if (kind === 'meter') {
    var mx = fxClampPt(x, 10, Math.max(10, w - 10));
    fxAnim(L.orb, [
      { transform: fxTr(mx, y, 'scaleX(.35)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(mx, y, 'scaleX(1)'), opacity: .36, offset: .28, easing: e2 },
      { transform: fxTr(mx, y, 'scaleX(1.10)'), opacity: .14, offset: .64, easing: 'linear' },
      { transform: fxTr(mx, y, 'scaleX(1.22)'), opacity: 0, offset: 1 }
    ], { duration: 360, fill: 'none' });
    fxAnim(L.rimg, [
      { transform: fxTr(mx - 11, y, 'scale(.45)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(mx - 11, y, 'scale(1)'), opacity: .28, offset: .32, easing: 'cubic-bezier(.3,.55,.35,1)' },
      { transform: fxTr(mx - 11, y, 'scale(1.2)'), opacity: 0, offset: 1 }
    ], { duration: 330, delay: 25, fill: 'none' });
    return;
  }
  if (kind === 'edge') {
    var ex = fxClampPt(x, 16, Math.max(16, w - 16));
    fxAnim(L.orb, [
      { transform: fxTr(ex, h - 2, 'scaleX(.15)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(ex + 1, h - 2, 'scaleX(.88)'), opacity: .36, offset: .30, easing: e2 },
      { transform: fxTr(ex + 2, h - 2, 'scaleX(1.02)'), opacity: .16, offset: .64, easing: 'linear' },
      { transform: fxTr(ex + 3, h - 2, 'scaleX(1.12)'), opacity: 0, offset: 1 }
    ], { duration: 360, fill: 'none' });
    var ey = fxClampPt(y, 8, Math.max(8, h - 8));
    fxAnim(L.rimg, [
      { transform: fxTr(ex, ey + 4, 'scaleY(.4)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(ex, ey - 1, 'scaleY(1)'), opacity: .30, offset: .30, easing: e2 },
      { transform: fxTr(ex, ey - 2, 'scaleY(.8)'), opacity: 0, offset: 1 }
    ], { duration: 380, fill: 'none' });
    return;
  }
  if (kind === 'snap') {
    var sx = (typeof fxState.snapX === 'number') ? fxState.snapX : x;
    var sy = (typeof fxState.snapY === 'number') ? fxState.snapY : y;
    fxAnim(L.orb, [
      { transform: fxTr(sx, sy, 'rotate(0deg) scale(.55)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(sx, sy, 'rotate(-6deg) scale(.98)'), opacity: .36, offset: .28, easing: e2 },
      { transform: fxTr(sx, sy, 'rotate(-2deg) scale(1.06)'), opacity: .15, offset: .64, easing: 'linear' },
      { transform: fxTr(sx, sy, 'rotate(0deg) scale(1.14)'), opacity: 0, offset: 1 }
    ], { duration: 360, fill: 'none' });
    return;
  }
  fxAnim(L.orb, [
    { transform: fxTr(x, y, 'scale(.34)'), opacity: 0, offset: 0, easing: e },
    { transform: fxTr(x, y, 'scale(.82)'), opacity: .30, offset: .28, easing: e2 },
    { transform: fxTr(x, y, 'scale(1.04)'), opacity: .13, offset: .64, easing: 'linear' },
    { transform: fxTr(x, y, 'scale(1.26)'), opacity: 0, offset: 1 }
  ], { duration: 440, fill: 'none' });
}
function fxRipple(t, cx, cy) {
  var L = fxPool;
  if (!L || !L.root || !t || !t._fxR || t !== fxState.active) return;
  var z = fxState.zoom > 0 ? fxState.zoom : 1;
  var x = fxClamp((cx - t._fxR.left) / z, 0, fxState.w), y = fxClamp((cy - t._fxR.top) / z, 0, fxState.h);
  if (!(x === x) || !isFinite(x) || !(y === y) || !isFinite(y)) return;
  if (fxState.ripAnims) { for (var i = 0; i < fxState.ripAnims.length; i++) { try { fxState.ripAnims[i].cancel(); } catch (e) {} } }
  fxState.ripAnims = [];
  function rip(node, frames, opts) {
    if (!node || !node.animate) return;
    if (node._a) { try { node._a.cancel(); } catch (e) {} node._a = null; }
    try {
      var a = node.animate(frames, opts); node._a = a; fxState.ripAnims.push(a);
      a.onfinish = function () { if (node._a === a) node._a = null; };
    } catch (e) {}
  }
  var kind = fxState.kind || 'liquid';
  var e = 'cubic-bezier(.2,.7,.3,1)';
  var h1 = fxState.h;
  if (kind === 'liquid') {
    rip(L.rip1, [
      { transform: fxTr(x, y, 'translateY(0px) scale(.55,.65)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'translateY(-1px) scale(1.05,1.02)'), opacity: .42, offset: .28, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'translateY(-2px) scale(1.38,1.32)'), opacity: .13, offset: .68, easing: 'linear' },
      { transform: fxTr(x, y, 'translateY(-2px) scale(1.55,1.42)'), opacity: 0, offset: 1 }
    ], { duration: 460, fill: 'none' });
    rip(L.rip2, [
      { transform: fxTr(x, y, 'scale(.45,.55)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scale(.92,.88)'), opacity: .22, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'scale(1.22,1.16)'), opacity: 0, offset: 1 }
    ], { duration: 500, delay: 45, fill: 'none' });
    return;
  }
  if (kind === 'pane') {
    rip(L.rip1, [
      { transform: fxTr(x, y, 'scaleX(.22)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x + 2, y, 'scaleX(.86)'), opacity: .40, offset: .28, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x + 5, y, 'scaleX(1.05)'), opacity: .15, offset: .66, easing: 'linear' },
      { transform: fxTr(x + 7, y, 'scaleX(1.15)'), opacity: 0, offset: 1 }
    ], { duration: 400, fill: 'none' });
    rip(L.rip2, [
      { transform: fxTr(x, y, 'scale(.5)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scale(1)'), opacity: .20, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'scale(1.22)'), opacity: 0, offset: 1 }
    ], { duration: 340, delay: 25, fill: 'none' });
    return;
  }
  if (kind === 'gauge') {
    rip(L.rip1, [
      { transform: fxTr(x, y, 'rotate(-45deg) scale(.72)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'rotate(-8deg) scale(.98)'), opacity: .38, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'rotate(18deg) scale(1.10)'), opacity: .12, offset: .68, easing: 'linear' },
      { transform: fxTr(x, y, 'rotate(30deg) scale(1.16)'), opacity: 0, offset: 1 }
    ], { duration: 420, fill: 'none' });
    rip(L.rip2, [
      { transform: fxTr(x, y, 'scale(.5)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scale(1.05)'), opacity: .24, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'scale(1.4)'), opacity: 0, offset: 1 }
    ], { duration: 320, fill: 'none' });
    return;
  }
  if (kind === 'foil') {
    var fy = fxClampPt(y, 14, Math.max(14, h1 - 14));
    var fx0 = fxClampPt(x - 12, 8, Math.max(8, fxState.w - 8));
    var fx1 = fxClampPt(x + 14, 8, Math.max(8, fxState.w - 8));
    rip(L.rip1, [
      { transform: fxTr(fx0, fy, 'skewX(-18deg) scaleX(.8)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(fx0 + (fx1 - fx0) * .45, fy, 'skewX(-18deg) scaleX(1)'), opacity: .32, offset: .28, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(fx0 + (fx1 - fx0) * .8, fy, 'skewX(-18deg) scaleX(.96)'), opacity: .12, offset: .68, easing: 'linear' },
      { transform: fxTr(fx1, fy, 'skewX(-18deg) scaleX(.85)'), opacity: 0, offset: 1 }
    ], { duration: 400, fill: 'none' });
    rip(L.rip2, [
      { transform: fxTr(x, h1 - 2, 'scaleX(.2)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, h1 - 2, 'scaleX(.92)'), opacity: .28, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, h1 - 2, 'scaleX(1.15)'), opacity: 0, offset: 1 }
    ], { duration: 380, fill: 'none' });
    return;
  }
  if (kind === 'capsule') {
    rip(L.rip1, [
      { transform: fxTr(x, y, 'scale(.55,.80)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scale(.98,1)'), opacity: .42, offset: .28, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'scale(1.10,1.03)'), opacity: .14, offset: .68, easing: 'linear' },
      { transform: fxTr(x, y, 'scale(1.18,1.04)'), opacity: 0, offset: 1 }
    ], { duration: 420, fill: 'none' });
    rip(L.rip2, [
      { transform: fxTr(x, y, 'scale(.45,.70)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scale(.86,.92)'), opacity: .22, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'scale(1.05,.95)'), opacity: 0, offset: 1 }
    ], { duration: 460, delay: 35, fill: 'none' });
    return;
  }
  if (kind === 'bead') {
    rip(L.rip1, [
      { transform: fxTr(x, y, 'scale(.55)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scale(.98)'), opacity: .40, offset: .28, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'scale(1.38)'), opacity: 0, offset: 1 }
    ], { duration: 280, fill: 'none' });
    rip(L.rip2, [
      { transform: fxTr(x, y, 'scale(.45)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scale(.86)'), opacity: .22, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'scale(1.20)'), opacity: 0, offset: 1 }
    ], { duration: 300, delay: 30, fill: 'none' });
    return;
  }
  if (kind === 'rail') {
    var ry = h1 / 2;
    rip(L.rip1, [
      { transform: fxTr(x, ry, 'scaleX(.30)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, ry, 'scaleX(1.0)'), opacity: .42, offset: .28, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, ry, 'scaleX(1.35)'), opacity: .13, offset: .68, easing: 'linear' },
      { transform: fxTr(x, ry, 'scaleX(1.55)'), opacity: 0, offset: 1 }
    ], { duration: 360, fill: 'none' });
    rip(L.rip2, [
      { transform: fxTr(x, h1 - 2, 'scaleX(.35)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, h1 - 2, 'scaleX(.95)'), opacity: .24, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, h1 - 2, 'scaleX(1.25)'), opacity: 0, offset: 1 }
    ], { duration: 340, delay: 25, fill: 'none' });
    return;
  }
  if (kind === 'meter') {
    rip(L.rip1, [
      { transform: fxTr(x, y, 'scaleX(.35)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scaleX(1)'), opacity: .40, offset: .28, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'scaleX(1.18)'), opacity: .13, offset: .68, easing: 'linear' },
      { transform: fxTr(x, y, 'scaleX(1.30)'), opacity: 0, offset: 1 }
    ], { duration: 340, fill: 'none' });
    rip(L.rip2, [
      { transform: fxTr(x - 10, y, 'scale(.4)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x - 10, y, 'scale(1)'), opacity: .22, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x - 10, y, 'scale(1.3)'), opacity: 0, offset: 1 }
    ], { duration: 300, delay: 25, fill: 'none' });
    return;
  }
  if (kind === 'edge') {
    rip(L.rip1, [
      { transform: fxTr(x, h1 - 2, 'scaleX(.12)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x + 1, h1 - 2, 'scaleX(.9)'), opacity: .40, offset: .28, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x + 2, h1 - 2, 'scaleX(1.08)'), opacity: .14, offset: .68, easing: 'linear' },
      { transform: fxTr(x + 3, h1 - 2, 'scaleX(1.22)'), opacity: 0, offset: 1 }
    ], { duration: 360, fill: 'none' });
    rip(L.rip2, [
      { transform: fxTr(x, y, 'translateY(1px) scaleY(.5)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'translateY(-2px) scaleY(1)'), opacity: .28, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'translateY(-6px) scaleY(.8)'), opacity: 0, offset: 1 }
    ], { duration: 340, fill: 'none' });
    return;
  }
  if (kind === 'snap') {
    rip(L.rip1, [
      { transform: fxTr(x, y, 'rotate(0deg) scale(.62)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'rotate(6deg) scale(.98)'), opacity: .40, offset: .28, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'rotate(8deg) scale(1.22)'), opacity: 0, offset: 1 }
    ], { duration: 340, fill: 'none' });
    rip(L.rip2, [
      { transform: fxTr(x, y, 'scale(.4)'), opacity: 0, offset: 0, easing: e },
      { transform: fxTr(x, y, 'scale(1)'), opacity: .24, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
      { transform: fxTr(x, y, 'scale(1.4)'), opacity: 0, offset: 1 }
    ], { duration: 300, delay: 20, fill: 'none' });
    return;
  }
  rip(L.rip1, [
    { transform: fxTr(x, y, 'scale(.26)'), opacity: 0, offset: 0, easing: e },
    { transform: fxTr(x, y, 'scale(.94)'), opacity: .42, offset: .30, easing: 'cubic-bezier(.28,.58,.34,1)' },
    { transform: fxTr(x, y, 'scale(1.32)'), opacity: .13, offset: .68, easing: 'linear' },
    { transform: fxTr(x, y, 'scale(1.45)'), opacity: 0, offset: 1 }
  ], { duration: 440, fill: 'none' });
  rip(L.rip2, [
    { transform: fxTr(x, y, 'scale(.20)'), opacity: 0, offset: 0, easing: e },
    { transform: fxTr(x, y, 'scale(.78)'), opacity: .24, offset: .32, easing: 'cubic-bezier(.28,.58,.34,1)' },
    { transform: fxTr(x, y, 'scale(1.12)'), opacity: 0, offset: 1 }
  ], { duration: 500, delay: 50, fill: 'none' });
}

function fxReadMetrics(t) {
  if (!t._fxR) t._fxR = t.getBoundingClientRect();
  var z = (typeof pageZoom === 'function') ? pageZoom() : 1;
  if (!(z > 0)) z = 1;
  fxState.zoom = z;
  fxState.w = Math.max(1, t._fxR.width / z);
  fxState.h = Math.max(1, t._fxR.height / z);
  fxPositionPool(t);
}

function updateEQProbe(frame, x, y) {
  if (!ui.eqCross) return;
  var r = frame._fxR || (frame._fxR = frame.getBoundingClientRect());
  var z = pageZoom();
  var W = r.width / z, H = r.height / z;
  if (!(W > 1 && H > 1)) return;
  var lx = Math.max(0, Math.min(W, (x - r.left) / z));
  var ly = Math.max(0, Math.min(H, (y - r.top) / z));
  frame.style.setProperty('--cx', lx.toFixed(1) + 'px');
  frame.style.setProperty('--cy', ly.toFixed(1) + 'px');
  frame.style.setProperty('--chipx', (lx > W - 122 ? lx - 122 : lx + 10).toFixed(1) + 'px');
  frame.style.setProperty('--chipy', (ly > H - 30 ? ly - 28 : ly + 10).toFixed(1) + 'px');
  if (ui.eqChip && typeof fmtHz === 'function') {
    var ratio = Math.max(0, Math.min(1, lx / W));
    var f = 20 * Math.pow(1000, ratio);
    var db = ui.eqTotalDb ? ui.eqTotalDb(f) : 0;
    var txt = fmtHz(f) + ' · ' + (db >= 0 ? '+' : '') + db.toFixed(1) + ' dB';
    if (ui.eqChip.textContent !== txt) ui.eqChip.textContent = txt;
  }
}

// 按真实入射线或转向方向，从当前点一路走到玻璃边缘；快进更细更亮，慢进更宽更柔
function fxFlare(t, lx, ly, vx, vy, sp, isEnter) {
  var L = fxPool;
  if (!L || !L.shi || !L.shi.animate) return false;
  var dx = vx, dy = vy, len = Math.sqrt(dx * dx + dy * dy);
  if (len < 1) {
    dx = fxState.w / 2 - lx; dy = fxState.h / 2 - ly; len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1) { dx = 1; dy = 0; len = 1; }
  }
  dx /= len; dy /= len;
  var w = fxState.w, h = fxState.h;
  var tx = 1e9, ty = 1e9;
  if (dx > 1e-4) tx = (w - lx) / dx; else if (dx < -1e-4) tx = -lx / dx;
  if (dy > 1e-4) ty = (h - ly) / dy; else if (dy < -1e-4) ty = -ly / dy;
  var travel = Math.max(0, Math.min(tx, ty));
  if (!(travel > 8)) travel = Math.max(w, h) * 0.5;
  var diag = Math.sqrt(w * w + h * h);
  var speedN = fxClamp(sp / 1600, 0, 1);
  var bw = Math.max(20, Math.min(108, diag * 0.22 * (1 - speedN * 0.22) + 5));
  var bh = diag * 2.1;
  var deg = Math.atan2(dy, dx) * 180 / Math.PI;
  L.shi.style.width = bw.toFixed(1) + 'px';
  L.shi.style.height = bh.toFixed(1) + 'px';
  L.shi.style.marginLeft = (-bw / 2).toFixed(1) + 'px';
  L.shi.style.marginTop = (-bh / 2).toFixed(1) + 'px';
  var x0 = lx - w / 2, y0 = ly - h / 2;
  var x1 = x0 + dx * travel, y1 = y0 + dy * travel;
  var peak = isEnter ? (0.46 + speedN * 0.44) : (0.40 + speedN * 0.44);
  // 5.0 折射光刃拉长到接近一秒到一秒半：掠过前段、中段停留显影、尾段收束，避免一闪即逝
  var dur = Math.max(920, Math.min(1500, 1060 + diag * 0.55 - speedN * 140));
  if (L.anim) { try { L.anim.cancel(); } catch (er) {} L.anim = null; }
  try {
    var tfr = function (k) { return 'translate3d(' + (x0 + dx * travel * k).toFixed(1) + 'px,' + (y0 + dy * travel * k).toFixed(1) + 'px,0) rotate(' + deg.toFixed(1) + 'deg) scaleX('; };
    var a = L.shi.animate([
      { transform: tfr(0) + '.54)', opacity: 0, easing: 'cubic-bezier(.25,.62,.28,1)' },
      { transform: tfr(.22) + '.86)', opacity: peak * .86, offset: .20, easing: 'cubic-bezier(.3,.6,.3,1)' },
      { transform: tfr(.55) + '1.04)', opacity: peak, offset: .48, easing: 'cubic-bezier(.34,.55,.34,1)' },
      { transform: tfr(.82) + '.96)', opacity: peak * .62, offset: .74, easing: 'cubic-bezier(.34,.52,.36,1)' },
      { transform: tfr(1) + '1.10)', opacity: 0 }
    ], { duration: dur });
    L.anim = a;
    a.onfinish = function () { if (L.anim === a) L.anim = null; };
  } catch (er) {}
  ui._sheens = (ui._sheens || 0) + 1;
  ui._flares = (ui._flares || 0) + 1;
  return true;
}

function enterFx(t, e) {
  // 十三轮：每个控件只在指针进入时化开一枚很小很淡的波纹，不常驻、不追指针、不铺大片水光，安静看界面不受打扰
  var enterNow = performance.now();
  var enterGap = fxState._lastEnter ? enterNow - fxState._lastEnter : 9999;
  fxState._lastEnter = enterNow;
  if (fxState.active && fxState.active !== t) leaveFx(fxState.active, enterGap);
  fxState.active = t;
  fxState.kind = fxKindOf(t);
  t._fxR = t.getBoundingClientRect();
  ensureFxPool();
  if (!fxHasFlare(fxState.kind) && fxPool && fxPool.anim) {
    try { fxPool.anim.cancel(); } catch (er) {}
    fxPool.anim = null;
  }
  fxReadMetrics(t);
  if (fxPool && fxPool.root) {
    fxPool.root.classList.add('ss-hov');
    fxState.poolSeen = true;
  }
  var r = t._fxR, z = fxState.zoom, w = fxState.w, h = fxState.h;
  var ex = (e && typeof e.clientX === 'number') ? e.clientX : (r.left + r.width / 2);
  var ey = (e && typeof e.clientY === 'number') ? e.clientY : (r.top + r.height / 2);
  var lx = fxClamp((ex - r.left) / z, 0, w);
  var ly = fxClamp((ey - r.top) / z, 0, h);
  fxState.mx = ex; fxState.my = ey;
  fxState.ax = lx; fxState.ay = ly;
  fxState.ripAnims = null;
  fxHoverKind(fxPool, fxState.kind, lx, ly, w, h);
  if (t === ui.eqFrame) updateEQProbe(t, ex, ey);
}

function leaveFx(t, gap) {
  if (fxState.active === t) {
    var L = fxPool;
    var kd = fxState.kind;
    fxPool = null;
    fxState.active = null;
    fxState.poolRect = null;
    fxState.poolSeen = false;
    fxState.arriveAt = 0;
    fxState.ripAnims = null;
    if (fxState.raf) { cancelAnimationFrame(fxState.raf); fxState.raf = 0; }
    fxState.lastTick = 0; fxState.idleAt = 0; fxState.energy = 0;
    if (L && L.root) {
      var root = L.root, gl = L.gl;
      root.classList.remove('ss-fx-live'); root.classList.remove('ss-fx-glide');
      var released = false;
      var release = function () {
        if (released) return; released = true;
        try { if (L.anim) { L.anim.cancel(); L.anim = null; } } catch (er) {}
        try { var ga = gl.getAnimations ? gl.getAnimations() : []; for (var gi = 0; gi < ga.length; gi++) ga[gi].cancel(); } catch (er) {}
        try { if (L.orb && L.orb.getAnimations) L.orb.getAnimations().forEach(function (a) { a.cancel(); }); if (L.orb) L.orb._ha = null; } catch (er) {}
        try { var la = L.root.getAnimations ? L.root.getAnimations({ subtree: true }) : []; for (var li = 0; li < la.length; li++) la[li].cancel(); } catch (er) {}
        root.className = 'ss-fx-pool'; root.removeAttribute('data-fx-kind');
        gl.style.opacity = ''; gl.style.transform = '';
        if (fxFree.indexOf(L) < 0) fxFree.push(L);
      };
      if (gl) {
        // 快速扫过时被掠过的旧光池用更短但仍平滑的渐隐；停稳后再离开则走完整的舒展渐隐
        var fastSweep = typeof gap === 'number' && gap < 75;
        var dur = fastSweep ? 140 : ((kd === 'liquid' || kd === 'pane') ? 240 : 200);
        var finished = false, ghostTimer = 0;
        var ghost = { kill: null };
        var done = function () {
          if (finished) return; finished = true;
          clearTimeout(ghostTimer);
          var gidx = fxGhosts.indexOf(ghost); if (gidx >= 0) fxGhosts.splice(gidx, 1);
          release();
        };
        ghost.kill = done;
        // 离场只让这一个控件自己的光池在原地独立渐淡，不搬运不复用给下一个控件。
        // 常态保留上一控件的一个独立渐隐池；若不到 250ms 又连续掠过第三个控件，收掉两步前的旧池，避免多层重渐变同时拖慢高刷。
        while (fxGhosts.length) {
          var oldGhost = fxGhosts.pop();
          try { if (oldGhost && oldGhost.kill) oldGhost.kill(); } catch (er) {}
        }
        fxGhosts.push(ghost);
        var curOp = 1;
        try { curOp = parseFloat(getComputedStyle(gl).opacity); if (!(curOp >= 0)) curOp = 1; } catch (er) {}
        try {
          var a = gl.animate([
            { opacity: curOp, transform: 'scale(1)' },
            { opacity: 0, transform: 'scale(.982)' }
          ], { duration: dur, easing: 'cubic-bezier(.25,.46,.45,.94)', fill: 'forwards' });
          a.onfinish = done;
        } catch (er) { done(); }
        ghostTimer = setTimeout(done, dur + 420);
      } else release();
    }
  }
  if (!t) return;
  t.classList.remove('ss-hov'); t.classList.remove('ss-tilt'); t.classList.remove('ss-fx-live');
  t.style.removeProperty('--fx-x'); t.style.removeProperty('--fx-y');
  t.style.removeProperty('--fx-rx'); t.style.removeProperty('--fx-ry'); t.style.removeProperty('--fx-my');
  if (t === ui.eqFrame) { t.style.removeProperty('--cx'); t.style.removeProperty('--cy'); }
  t._fxR = null;
}

function fxPut(node, key, prop, val) {
  var c = node._fxC || (node._fxC = {});
  if (c[key] === val) return;
  c[key] = val;
  node.style[prop] = val;
}
// 透明度按 2% 台阶写，速度微变时不再每帧重写 7 个 opacity
function fxOp(v) { var q = Math.round(Math.max(0, Math.min(1, v)) * 50) / 50; return q.toFixed(2); }

function fxApply() { return null; }
function fxMove() {}
function moveActPill(btn) {
  var p = ui.actPill;
  if (!p) return;
  p.style.width = btn.offsetWidth + 'px';
  p.style.height = btn.offsetHeight + 'px';
  p.style.transform = 'translate3d(' + btn.offsetLeft + 'px,' + btn.offsetTop + 'px,0)';
  p.classList.add('ss-on');
}
function clearActPill() { if (ui.actPill) ui.actPill.classList.remove('ss-on'); }

// 焦点治理：点完按钮/滑块立刻把焦点还给页面，空格永远归播放器暂停/播放。
// 下拉框展开时保留焦点，选中后失焦；文本输入框要打字，不在这里收焦点。
function installFocusGuard() {
  if (installFocusGuard._done) return;
  installFocusGuard._done = true;
  function isTextTarget(t) {
    if (!t || !t.tagName) return false;
    var tag = t.tagName.toLowerCase();
    if (tag === 'textarea') return true;
    if (tag === 'input') { var ty = (t.type || 'text').toLowerCase(); return ty === 'text' || ty === 'number' || ty === 'search'; }
    return false;
  }
  // 滑块/复选框松开后可以立刻失焦；按钮不在按住时 blur，
  // 否则浏览器会先给按钮加聚焦高亮再瞬间抹掉，看起来像「闪一下」。
  // 按钮的焦点由 pointerleave / 空格 keydown 兜底收走，不会挡住歌曲播放暂停。
  document.addEventListener('pointerup', function (e) {
    if (!state.open) return;
    var t = e.target;
    if (!t || !t.closest || !t.closest('#ss-panel')) return;
    var ctl = t.closest('input[type=range], input[type=checkbox]');
    if (ctl) setTimeout(function () { try { ctl.blur(); } catch (er) {} }, 0);
  }, true);
  function inSS(el) { return !!(el && el.closest && (el.closest('#ss-panel') || el.id === 'ss-toggle')); }
  document.addEventListener('mouseout', function (e) {
    if (!state.open) return;
    // 鼠标真的离开面板/播放栏开关时才清焦点；元素内部移动不算
    if (e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('#ss-panel, #ss-toggle')) return;
    var ae = document.activeElement;
    if (inSS(ae) && !isTextTarget(ae) && ae.tagName.toLowerCase() !== 'select') {
      try { ae.blur(); } catch (er) {}
    }
  }, true);
  // 下拉框在选中某一项后（change）自己失焦；点面板外别处时顺手收掉焦点
  document.addEventListener('pointerdown', function (e) {
    if (!state.open) return;
    var ae = document.activeElement;
    if (!ae || ae.tagName.toLowerCase() !== 'select') return;
    if (!ae.closest || !ae.closest('#ss-panel')) return;
    if (e.target === ae || (e.target && e.target.closest && e.target.closest('select') === ae)) return;
    try { ae.blur(); } catch (er) {}
  }, true);
  // 空格键：如果焦点意外留在按钮/下拉/滑块/复选框上，先失焦再放行，
  // 让事件继续冒泡到宿主播放器的全局空格快捷键；文本输入框里的空格照常输入。
  document.addEventListener('keydown', function (e) {
    if (!state.open) return;
    if (e.key !== ' ' && e.code !== 'Space') return;
    var ae = document.activeElement;
    if (!inSS(ae)) return;
    if (isTextTarget(ae)) return;
    try { ae.blur(); } catch (er) {}
    // 不 preventDefault、不 stopPropagation，宿主收到同一个事件后切换播放/暂停
  }, true);
  // 面板里的按钮/复选框在 keyup 时不再被空格触发
  document.addEventListener('keyup', function (e) {
    if (!state.open) return;
    if (e.key !== ' ' && e.code !== 'Space') return;
    var ae = document.activeElement;
    if (inSS(ae) && !isTextTarget(ae)) { try { ae.blur(); } catch (er) {} }
  }, true);
}

// 全局悬浮提示：鼠标停在任意带 data-tip 的控件上 260ms 后，在鼠标附近出现一个小浮层；
// 跟随鼠标但会避开窗口边缘，不拦截任何点击。
function installTooltip() {
  if (installTooltip._done) return;
  installTooltip._done = true;
  var tip = el('div', 'ss-tip'); tip.id = 'ss-tip'; document.body.appendChild(tip);
  var cur = null, showT = null;
  var moveAttached = false, lastX = 0, lastY = 0, tipRaf = 0;
  ui.hideTip = function () { hide(); };
  // 宿主页面给 html 设了 zoom（1.05），视觉坐标和固定元素写入的布局坐标差一个缩放倍数，
  // 这里统一换算后再定位，否则浮层会随高度/位置越偏越远。
  // 跟着鼠标指针走的标准悬浮提示：出现在指针右下 14px，靠近边缘自动翻到左侧/上方。
  // 只挂在标签文字上，按钮、下拉、滑块、输入框一律不弹，不会挡住操作。
  // 浮层宽高只在文字变化时量一次，指针移动时不再读取布局，避免每次 mousemove 强制重排
  function place(mx, my) {
    var z = pageZoom();
    var w = tip._w || 0, h = tip._h || 0;
    var vw = window.innerWidth / z, vh = window.innerHeight / z, pad = 8 / z;
    var x = mx / z, y = my / z;
    var left = x + 14 / z, top = y + 18 / z;
    if (left + w > vw - pad) left = x - w - 14 / z;
    if (top + h > vh - pad) top = y - h - 12 / z;
    if (left < pad) left = pad;
    if (top < pad) top = pad;
    tip.style.left = left.toFixed(1) + 'px'; tip.style.top = top.toFixed(1) + 'px';
  }
  function onMove(e) {
    lastX = e.clientX; lastY = e.clientY;
    if (installTooltip.clickLock) {
      var curT = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
      // 移到别的控件，或移到没提示的空白处，都解除锁定
      if (curT !== installTooltip.clickLock) installTooltip.clickLock = null;
      if (!cur) { detachMove(); return; }
      return;
    }
    if (!cur) { detachMove(); return; }
    var tipOver = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
    if (tipOver !== cur) { hide(); return; }
    // 同一帧内只写一次浮层坐标，高回报率鼠标也不会每事件都触发布局读取
    if (!tipRaf) tipRaf = requestAnimationFrame(function () {
      tipRaf = 0;
      if (cur) place(lastX, lastY);
    });
  }
  function attachMove() { if (!moveAttached) { moveAttached = true; document.addEventListener('mousemove', onMove, true); } }
  function detachMove() { if (moveAttached && !cur && !installTooltip.clickLock) { moveAttached = false; document.removeEventListener('mousemove', onMove, true); } }
  function hide() {
    cur = null; tip._w = 0; tip._h = 0; if (showT) { clearTimeout(showT); showT = null; }
    tip.classList.remove('ss-show');
    detachMove();
  }
  function show(t) {
    var txt = t.getAttribute('data-tip');
    if (!txt) return;
    cur = t; tip.textContent = txt; tip.classList.add('ss-show');
    tip._w = tip.offsetWidth; tip._h = tip.offsetHeight;
    place(lastX || window.innerWidth / 2, lastY || window.innerHeight / 2);
    attachMove();
  }
  document.addEventListener('mouseover', function (e) {
    lastX = e.clientX; lastY = e.clientY;
    var t = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
    // 刚点完按钮时鼠标还停在按钮上，不弹提示；要移开再移回来才重新计时
    if (installTooltip.clickLock && t && t.closest && t.closest('#ss-panel')) return;
    if (t === cur) return;
    if (showT) clearTimeout(showT);
    if (!t) { hide(); return; }
    var txt = t.getAttribute('data-tip');
    if (!txt) { hide(); return; }
    showT = setTimeout(function () { showT = null; show(t); }, 260);
  }, true);
  document.addEventListener('mousedown', function (e) {
    hide();
    var t = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
    // 点下按钮就锁住提示，直到鼠标移到别的元素上
    installTooltip.clickLock = t || true;
    attachMove();
  }, true);
  document.addEventListener('scroll', function () { if (cur || installTooltip.clickLock) hide(); }, true);
  window.addEventListener('blur', function () { installTooltip.clickLock = null; hide(); });
}

function togglePanel() {
  state.open = !state.open; saveState();
  if (ui.panel) {
    clearTimeout(togglePanel._outT);
    clearTimeout(togglePanel._t);
    clearTimeout(togglePanel._rt);
    // 面板开关瞬时完成：不做整屏透明度或缩放过场，避免刷新大块模糊面时闪白或掉帧
    ui.panel.classList.remove('ss-in', 'ss-reveal', 'ss-out');
    if (!state.open) {
      ui.panel.classList.add('ss-hidden');
      ui.panel.classList.add('ss-paused');
    } else {
      ui.panel.classList.remove('ss-hidden');
      if (ui.syncTabPill) ui.syncTabPill(false);
    }
  }
  if (state.open) { fitPlayerGap(); if (ui.fitEQCanvas) ui.fitEQCanvas(); startLoop(); sampleLevels(); updateDiag(); drawEQCurve(); }
  else {
    stopLoop();
    if (typeof fxState !== 'undefined' && fxState.active) leaveFx(fxState.active);
    if (ui.hideTip) ui.hideTip();
    var ae = document.activeElement;
    if (ae && ae.closest && ae.closest('#ss-panel')) { try { ae.blur(); } catch (e) {} }
  }
  updateUI();
}

// 宿主页面全局缩放（默认 1），浮层写坐标前要按它换算
function pageZoom() {
  try {
    var z = parseFloat(getComputedStyle(document.documentElement).zoom);
    return (isFinite(z) && z > 0.1) ? z : 1;
  } catch (e) { return 1; }
}

// 按宿主播放栏实际高度留出底部空间
var playerBarHeight = 88;
function fitPlayerGap() {
  if (!ui.panel) return;
  ui.panel.style.bottom = (Math.max(0, Math.min(200, playerBarHeight)) / pageZoom()).toFixed(1) + 'px';
  // 播放栏高度基本固定，只在窗口尺寸变化时量一次，避免每帧读布局
  if (fitPlayerGap._ro || !window.ResizeObserver) return;
  var bar = document.querySelector('.player-container, #player-container');
  if (!bar) return;
  fitPlayerGap._ro = new ResizeObserver(function () {
    playerBarHeight = Math.round(bar.getBoundingClientRect().height) || 88;
    fitPlayerGap();
  });
  fitPlayerGap._ro.observe(bar);
}

function updateUI() {
  if (!ui.panel) return;
  if (typeof syncUI === 'function') syncUI();
}

// ---------------- 渲染循环（面板打开且音频在播时才全速跑） ----------------
// 面板打开且音频在播时每帧画电平与背景频谱；曲线按需 30fps 重画；诊断文字 2Hz。
// 暂停、静音停止或没有音频时，先留 900ms 让峰值与频谱自然落回去，然后彻底停掉 rAF 进入 260ms 一次的轻量巡检，空闲零帧耗。
var lastFrameT = 0, lastDiag = 0, lastMeterT = 0, loopWakeT = 0;
function isAudioLive() {
  var el = (typeof claimed !== 'undefined') ? claimed : null;
  if (!el) el = window.__ss_el || null;
  return !!(el && !el.paused && !el.ended && (el.currentSrc || el.src));
}
function kickLoop() {
  if (!state.open) return;
  if (ui.raf) return;
  if (loopWakeT) { clearTimeout(loopWakeT); loopWakeT = 0; }
  startLoop();
}
function startLoop() {
  if (ui.panel) ui.panel.classList.remove('ss-paused');
  if (ui.raf) return;
  if (loopWakeT) { clearTimeout(loopWakeT); loopWakeT = 0; }
  lastFrameT = 0; lastMeterT = 0;
  var idleSince = 0;
  var tick = function (t) {
    if (!state.open) { ui.raf = null; return; }
    var live = isAudioLive();
    if (live) idleSince = 0; else if (!idleSince) idleSince = t;
    var tail = !!idleSince && (t - idleSince) < 900;
    // 悬停只靠 pointermove 自己的 rAF 更新反光，不再占着主循环；暂停时无论鼠标停在哪都能真正休眠
    if (!live && !tail && !ui.eqDirty) {
      // 进入空闲：停掉 rAF，只保留低频巡检；任何交互（kickLoop）会立刻恢复全速
      ui.raf = null;
      if (ui.panel) ui.panel.classList.add('ss-paused');
      if (!loopWakeT) loopWakeT = setTimeout(function () {
        loopWakeT = 0;
        if (state.open && (isAudioLive() || ui.eqDirty)) kickLoop();
      }, 260);
      return;
    }
    var dt = lastFrameT ? Math.min(50, t - lastFrameT) : 16.7;
    lastFrameT = t;
    if (t - lastMeterT > 12) { lastMeterT = t; sampleLevels(dt); }
    if (ui.svg && state.modules.eq && ui.specCanvas) {
      // 暂停后只让频谱自然衰减，不持续读分析器
      if (live || tail) drawEQSpec(dt);
    }
    if (ui.eqDirty && (t - (ui._curveDrawT || 0) >= 28 || !ui._curveDrawT)) {
      ui._curveDrawT = t;
      drawEQCurve(dt);
    }
    if (t - lastDiag > 500) { lastDiag = t; updateDiag(); }
    ui.raf = requestAnimationFrame(tick);
  };
  ui.raf = requestAnimationFrame(tick);
  fitPlayerGap();
}
function stopLoop() {
  if (ui.raf) { cancelAnimationFrame(ui.raf); ui.raf = null; }
  if (loopWakeT) { clearTimeout(loopWakeT); loopWakeT = 0; }
  // 面板隐藏时暂停循环动画与过渡，避免离屏空转；关闭淡出期间不加，等隐藏后再暂停
  if (ui.panel && !ui.panel.classList.contains('ss-out')) ui.panel.classList.add('ss-paused');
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
  // 面向用户的精简状态行：音效开关、预设、实时电平；开发调试字段只在出错时露出
  var nm = state.enabled ? presetLabel() : '原音';
  var parts = [state.enabled ? '音效开启' : '原音直通', nm];
  if (state.enabled) parts.push('电平 ' + dbVal() + ' dB');
  if (diag.err && diag.err !== '-') parts.push('异常：' + diag.err);
  return parts.join(' · ');
}
function updateDiag() {
  if (!ui.diag) return;
  var t = diagText();
  if (ui.diag._t !== t) { ui.diag._t = t; ui.diag.textContent = t; }
}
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
      comp: { th: nodes.comp.threshold.value, ratio: nodes.comp.ratio.value, trim: +nodes.compTrim.gain.value.toFixed(3), limTrim: nodes.limiterTrim ? +nodes.limiterTrim.gain.value.toFixed(3) : null },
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
  specInfo: function () {
    return { bars: 72, frames: ui._specFrames || 0, lastT: ui._specLastT || 0,
      heights: ui._specHeights ? Array.from(ui._specHeights) : [],
      xs: ui._specX ? Array.from(ui._specX) : [], width: ui._specMap ? ui._specMap.bw : 0,
      slot: ui._specMap ? ui._specMap.slot : 0, peaks: ui._specPeak ? Array.from(ui._specPeak) : [] };
  },
  userPresets: function () { return Object.keys(USER_PRESETS); },
  saveUserPreset: function (n) { saveUserPreset(n); return Object.keys(USER_PRESETS); },
  applyUserPreset: function (n) { applyUserPreset(n); return window.__ss.diag(); },
  fx: function () {
    var p = ui.panel;
    return {
      active: fxState.active ? String(fxState.active.className || '') : '',
      waves: p ? p.querySelectorAll('.ss-wave').length : 0,
      touches: p ? p.querySelectorAll('.ss-touch').length : 0,
      sheens: p ? p.querySelectorAll('.ss-fx-sheen').length : 0,
      glints: p ? p.querySelectorAll('.ss-fx-glint').length : 0,
      rims: p ? p.querySelectorAll('.ss-fx-rim').length : 0,
      sheenCount: ui._sheens || 0,
      flareCount: ui._flares || 0,
      light: fxState.active ? {
        raf: fxState.raf ? 1 : 0, w: +fxState.w.toFixed(1), h: +fxState.h.toFixed(1),
        ax: +fxState.ax.toFixed(1), ay: +fxState.ay.toFixed(1),
        bx: +fxState.bx.toFixed(1), by: +fxState.by.toFixed(1),
        stretch: +(1 + Math.min(1.85, Math.sqrt((fxState.ax - fxState.bx) * (fxState.ax - fxState.bx) + (fxState.ay - fxState.by) * (fxState.ay - fxState.by)) / 30 + fxClamp(fxState.speed, 0, 1) * 0.42)).toFixed(3),
        speed: +fxState.speed.toFixed(3), dir: +fxState.dir.toFixed(1),
        rim: +fxState.rim.toFixed(1), energy: +fxState.energy.toFixed(2)
      } : null,
      waveCount: ui._waves || 0,
      actPill: ui.actPill && ui.actPill.classList.contains('ss-on') ? { w: ui.actPill.offsetWidth, h: ui.actPill.offsetHeight, tf: ui.actPill.style.transform, cls: ui.actPill.className } : null,
      eqChip: ui.eqChip ? ui.eqChip.textContent : '',
      eqVars: ui.eqFrame ? { cx: ui.eqFrame.style.getPropertyValue('--cx'), cy: ui.eqFrame.style.getPropertyValue('--cy') } : null,
      overflowX: ui.pages ? getComputedStyle(ui.pages).overflowX : '',
      scrollW: ui.pages ? ui.pages.scrollWidth : 0,
      clientW: ui.pages ? ui.pages.clientWidth : 0
    };
  },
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
// 主界面挂载检测：只在尚未建面板时低频检查，最多 40 秒；离开歌词页或用不到就停，不永久空转
var _iv = null, _ivTries = 0;
function watchMount() {
  if (ui.panel && ui.panel.parentNode) { if (_iv) { clearInterval(_iv); _iv = null; } return; }
  _ivTries++;
  if (isMainUI() && !ui.panel) ensureUI();
  if ((ui.panel && ui.panel.parentNode) || _ivTries > 100) { if (_iv) { clearInterval(_iv); _iv = null; } }
}
if (!ui.panel) _iv = setInterval(watchMount, 400);
window.addEventListener('hashchange', function () {
  if (!isMainUI()) { if (state.open) { state.open = false; saveState(); if (ui.panel) ui.panel.classList.add('ss-hidden'); stopLoop(); if (typeof fxState !== 'undefined' && fxState.active) leaveFx(fxState.active); if (ui.hideTip) ui.hideTip(); } }
  else if (!ui.panel) ensureUI();
});
document.addEventListener('keydown', function (e) {
  if (e.key !== 'Escape' || !state.open) return;
  var ae = document.activeElement;
  if (ae && ae.closest && ae.closest('#ss-panel') && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT')) return;
  e.preventDefault(); togglePanel();
}, true);
window.addEventListener('resize', function () { if (state.open) fitPlayerGap(); if (!window.ResizeObserver && ui.fitEQCanvas) ui.fitEQCanvas(); if (ui.syncTabPill) ui.syncTabPill(false); });
if (console && console.log) console.log(LOG + ' SonicScape 已加载');
})();
