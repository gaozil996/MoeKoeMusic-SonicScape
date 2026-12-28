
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
  var len = Math.max(1, Math.floor(rate * Math.min(6.0, def.len * (size / 2.0))));
  var buf = ctx.createBuffer(2, len, rate);
  var pre = Math.floor(rate * def.pre);
  var energy = 0;
  for (var ch = 0; ch < 2; ch++) {
    var d = buf.getChannelData(ch);
    for (var i = 0; i < len; i++) {
      if (i < pre) { d[i] = 0; continue; }
      var t = (i - pre) / (len - pre);
      // 前段更密（早期反射），后段衰减；加一点点前置脉冲让尾音更实
      var decay = Math.pow(1 - t, def.decay);
      var v = (Math.random() * 2 - 1) * decay;
      d[i] = v;
      energy += v * v;
    }
  }
  // 归一化到总能量 1，卷积后湿声电平可控
  var scale = energy > 0 ? 1 / Math.sqrt(energy / 2) : 1;
  for (var c2 = 0; c2 < 2; c2++) {
    var dd = buf.getChannelData(c2);
    for (var k = 0; k < len; k++) dd[k] *= scale;
  }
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
  N.exciteWS = ctx.createWaveShaper(); N.exciteWS.curve = makeCurve('off', 0); N.exciteWS.oversample = '4x';
  N.exciteDry = ctx.createGain(); N.exciteDry.gain.value = 1;
  N.exciteWet = ctx.createGain(); N.exciteWet.gain.value = 0;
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
  N.makeup = ctx.createGain();
  N.limiter = ctx.createDynamicsCompressor();
  N.limiter.threshold.value = -1; N.limiter.knee.value = 0; N.limiter.ratio.value = 20;
  N.limiter.attack.value = 0.003; N.limiter.release.value = 0.25;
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

  // ---- 连线 ----
  N.input.connect(N.bassSum);
  N.input.connect(N.kwShelf); N.kwShelf.connect(N.kwHP); N.kwHP.connect(N.kwAn);
  N.input.connect(N.bassLP); N.bassLP.connect(N.bassDrive); N.bassDrive.connect(N.bassWS);
  N.bassWS.connect(N.bassBP); N.bassBP.connect(N.bassGain); N.bassGain.connect(N.bassSum);
  N.bassSum.connect(N.dynAn);
  N.bassSum.connect(N.eq[0]);
  for (i = 0; i < N.eq.length - 1; i++) N.eq[i].connect(N.eq[i + 1]);
  var eqEnd = N.eq[N.eq.length - 1];
  // 音色层：清理 -> 静态低架 -> 动态低架 -> 高架 -> 中高轮廓 -> 齿音保护 -> 补偿
  eqEnd.connect(N.knobHP); N.knobHP.connect(N.knobBass); N.knobBass.connect(N.dynBass); N.dynBass.connect(N.knobAir);
  N.knobAir.connect(N.contour); N.contour.connect(N.deess); N.deess.connect(N.knobTrim);
  N.contour.connect(N.deessAn);  // 激励：干路(1-w) 与 饱和湿路(w) 互补汇入 exciteSum
  N.knobTrim.connect(N.exciteDry); N.exciteDry.connect(N.exciteSum);
  N.knobTrim.connect(N.exciteDrive); N.exciteDrive.connect(N.exciteWS); N.exciteWS.connect(N.exciteWet); N.exciteWet.connect(N.exciteSum);
  N.exciteSum.connect(N.air); N.air.connect(N.compPre); N.compPre.connect(N.comp); N.comp.connect(N.makeup);
  // 干湿
  N.makeup.connect(N.master);
  N.makeup.connect(N.revSend); N.revSend.connect(N.predelay); N.predelay.connect(N.conv); N.conv.connect(N.revReturn); N.revReturn.connect(N.master);
  // M/S 编码
  N.master.connect(N.msSplit);
  N.msSplit.connect(N.l2m, 0, 0); N.msSplit.connect(N.r2m, 1, 0);
  N.msSplit.connect(N.l2s, 0, 0); N.msSplit.connect(N.r2s, 1, 0);
  N.l2m.connect(N.mid); N.r2m.connect(N.mid);
  N.l2s.connect(N.side); N.r2s.connect(N.side);
  N.side.connect(N.sideHP);
  // M/S 解码
  N.mid.connect(N.m2l); N.mid.connect(N.m2r);
  N.sideHP.connect(N.s2l); N.sideHP.connect(N.s2r);
  N.m2l.connect(N.outMerge, 0, 0); N.s2l.connect(N.outMerge, 0, 0);
  N.m2r.connect(N.outMerge, 0, 1); N.s2r.connect(N.outMerge, 0, 1);
  // Crossfeed：直通 + 对侧低通串入
  N.outMerge.connect(N.xfSplit);
  N.xfSplit.connect(N.xfDryL, 0); N.xfDryL.connect(N.xfMerge, 0, 0);
  N.xfSplit.connect(N.xfDryR, 1); N.xfDryR.connect(N.xfMerge, 0, 1);
  N.xfSplit.connect(N.xfLPl, 1); N.xfLPl.connect(N.xfGl); N.xfGl.connect(N.xfMerge, 0, 0);
  N.xfSplit.connect(N.xfLPr, 0); N.xfLPr.connect(N.xfGr); N.xfGr.connect(N.xfMerge, 0, 1);
  // 输出
  N.xfMerge.connect(N.output); N.output.connect(N.vol); N.vol.connect(N.limiter);
  N.limiter.connect(N.analyser); N.analyser.connect(ctx.destination);
  N.limiter.connect(N.lrSplit);
  N.lrSplit.connect(N.lrAnL, 0); N.lrSplit.connect(N.lrAnR, 1);

  nodes = N;
  rmsBuf = new Float32Array(N.analyser.fftSize);
  freqBuf = new Float32Array(N.analyser.frequencyBinCount);
  irCache['room:2'] = makeIR(IR_DEFS.room, 2.0); N.conv.buffer = irCache['room:2'];
  diag.chain = 'ok';
}
function syncVolume() {
  if (!nodes || !claimed) return;
  var v = (claimed.muted === true) ? 0 : (claimed.volume || 1);
  try { nodes.vol.gain.value = v; } catch (e) {}
  try { if (nodes.bypassVol) nodes.bypassVol.gain.value = v; } catch (e) {}
}
