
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
