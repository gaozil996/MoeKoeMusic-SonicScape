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
