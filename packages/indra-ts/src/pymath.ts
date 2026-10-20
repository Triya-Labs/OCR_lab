// Python / numpy / C numeric semantics the port must reproduce exactly
// (docs/indra-pwa/04-python-to-ts-port-map.md §2).

/** float32 rounding of a JS number (C `float` arithmetic: wrap every operation). */
export const f32 = Math.fround;

/**
 * Round half to even: Python 3 `round(x)`, numpy `rint`, OpenCV `cvRound` and
 * `saturate_cast<int>(float)` (SSE cvtps2dq). `Math.round` rounds half up instead.
 */
export function roundHalfEven(x: number): number {
  const r = Math.round(x);
  return Math.abs(x - Math.trunc(x)) === 0.5 ? 2 * Math.round(x / 2) : r;
}

/** Python `round(x)` with no ndigits: banker's rounding to an integer. */
export const pyRound = roundHalfEven;

/** Python `int(x)`: truncation toward zero. */
export const pyInt = Math.trunc;

/** numpy `median`: the mean of the two middle values for an even count (float64). */
export function median(values: ArrayLike<number>): number {
  const n = values.length;
  if (n === 0) return NaN;
  const a = Float64Array.from(values).sort();
  const m = n >> 1;
  return n % 2 ? a[m]! : (a[m - 1]! + a[m]!) / 2;
}

/**
 * float32 fused multiply-add round(a*b + c) as SIMD FMA computes it. a*b is exact
 * in float64 (24+24 bits); the sum is rounded once to float64, then to float32,
 * which differs from a true single rounding only in vanishingly rare ties.
 */
export function fmaF32(a: number, b: number, c: number): number {
  return Math.fround(a * b + c);
}

/** numpy-style clip of an integer to [lo, hi]. */
export function clampInt(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/**
 * numpy's float32 `add.reduce` over n elements (`a[off + i*stride]`): pairwise
 * summation in float32 (blocks of up to 128 with 8 accumulators, halves split at
 * a multiple of 8). The reduction starts from the identity 0 and sums all n
 * elements pairwise; it does not peel off the first element (checked against
 * numpy 2.5.3 on contiguous 1-D arrays and on the rows of 2-D arrays).
 */
export function pairwiseSumF32(
  a: ArrayLike<number>,
  off = 0,
  n = a.length - off,
  stride = 1,
): number {
  if (n < 8) {
    let res = 0;
    for (let i = 0; i < n; i++) res = f32(res + a[off + i * stride]!);
    return res;
  }
  if (n <= 128) {
    // Eight float32 accumulators (locals, rounded on every add: no allocation).
    let r0 = f32(a[off]!);
    let r1 = f32(a[off + stride]!);
    let r2 = f32(a[off + 2 * stride]!);
    let r3 = f32(a[off + 3 * stride]!);
    let r4 = f32(a[off + 4 * stride]!);
    let r5 = f32(a[off + 5 * stride]!);
    let r6 = f32(a[off + 6 * stride]!);
    let r7 = f32(a[off + 7 * stride]!);
    let i = 8;
    const end = n - (n % 8);
    for (; i < end; i += 8) {
      const k = off + i * stride;
      r0 = f32(r0 + a[k]!);
      r1 = f32(r1 + a[k + stride]!);
      r2 = f32(r2 + a[k + 2 * stride]!);
      r3 = f32(r3 + a[k + 3 * stride]!);
      r4 = f32(r4 + a[k + 4 * stride]!);
      r5 = f32(r5 + a[k + 5 * stride]!);
      r6 = f32(r6 + a[k + 6 * stride]!);
      r7 = f32(r7 + a[k + 7 * stride]!);
    }
    let res = f32(f32(f32(r0 + r1) + f32(r2 + r3)) + f32(f32(r4 + r5) + f32(r6 + r7)));
    for (; i < n; i++) res = f32(res + a[off + i * stride]!);
    return res;
  }
  let n2 = Math.trunc(n / 2);
  n2 -= n2 % 8;
  return f32(
    pairwiseSumF32(a, off, n2, stride) + pairwiseSumF32(a, off + n2 * stride, n - n2, stride),
  );
}

/** numpy's float64 `add.reduce`: the same pairwise summation as pairwiseSumF32, in float64. */
export function pairwiseSumF64(a: ArrayLike<number>, off = 0, n = a.length - off): number {
  if (n < 8) {
    let res = 0;
    for (let i = 0; i < n; i++) res += a[off + i]!;
    return res;
  }
  if (n <= 128) {
    const r = new Float64Array(8);
    for (let j = 0; j < 8; j++) r[j] = a[off + j]!;
    let i = 8;
    const end = n - (n % 8);
    for (; i < end; i += 8) for (let j = 0; j < 8; j++) r[j] = r[j]! + a[off + i + j]!;
    let res = r[0]! + r[1]! + (r[2]! + r[3]!) + (r[4]! + r[5]! + (r[6]! + r[7]!));
    for (; i < n; i++) res += a[off + i]!;
    return res;
  }
  let n2 = Math.trunc(n / 2);
  n2 -= n2 % 8;
  return pairwiseSumF64(a, off, n2) + pairwiseSumF64(a, off + n2, n - n2);
}

/** numpy `np.mean(list_of_floats)`: the pairwise float64 sum divided by n. */
export function meanF64(a: ArrayLike<number>): number {
  return pairwiseSumF64(a) / a.length;
}

/** numpy `a.mean()` of a float32 array: the pairwise float32 sum divided by n in float32. */
export function meanF32(a: ArrayLike<number>): number {
  return f32(pairwiseSumF32(a) / a.length);
}

/** numpy `median` of a float32 array: float32 result (the two middle values averaged in float32). */
export function medianF32(values: ArrayLike<number>): number {
  const n = values.length;
  if (n === 0) return NaN;
  const a = Float32Array.from(values).sort();
  const m = n >> 1;
  return n % 2 ? a[m]! : f32(f32(a[m - 1]! + a[m]!) / 2);
}

// ---------------------------------------------------------------------------
// numpy's float32 SIMD exp / log (x86-64 AVX512F and AVX2+FMA3 kernels,
// numpy/_core/src/umath/loops_exponent_log.dispatch.c.src). They are not
// correctly rounded (up to 2.5 / 3.8 ulp), so Math.exp / Math.log would differ
// in the last bit for a few percent of inputs. Ported from numpy (BSD-3-Clause).
// ---------------------------------------------------------------------------

const F32 = new Float32Array(1);
const U32 = new Uint32Array(F32.buffer);

/** The adjacent float32 above (dir > 0) or below (dir < 0) a finite float32 x. */
function nextF32(x: number, dir: number): number {
  if (x === 0) return dir > 0 ? 1.401298464324817e-45 : -1.401298464324817e-45;
  F32[0] = x;
  U32[0]! += x > 0 === dir > 0 ? 1 : -1;
  return F32[0]!;
}

/** Exact float32 fused multiply-add: a*b + c rounded once (a, b, c float32 values). */
export function fmaF32Exact(a: number, b: number, c: number): number {
  const p = a * b; // exact: 24 + 24 bits
  const t = p + c;
  const r = f32(t);
  if (r === t) return r;
  // Double rounding can only go wrong when t is exactly a float32 midpoint.
  const o = nextF32(r, t > r ? 1 : -1);
  if (2 * t !== r + o) return r;
  const bp = t - c;
  const err = p - bp + (c - (t - bp)); // TwoSum: p + c = t + err exactly
  if (err === 0) return r;
  return err > 0 === o > r ? o : r;
}

const LOG2E_F = f32(1.4426950408889634);
const LOGE2_F = f32(0.6931471805599453);
const SQRT1_2_F = f32(0.7071067811865476);
const EXP_C1 = f32(-6.93145752e-1);
const EXP_C2 = f32(-1.42860677e-6);
// npy_simd_data.h coefficients (C float literals: each rounded to float32).
const EXP_P = [
  9.999999999980870924916e-1, 7.257664613233124478488e-1, 2.473615434895520810817e-1,
  5.114512081637298353406e-2, 6.757896990527504603057e-3, 5.082762527590693718096e-4,
].map(f32);
const EXP_Q = [1, -2.742335390411667452936e-1, 2.159509375685829852307e-2].map(f32);
const LOG_P = [
  0, 9.999999999999998702752e-1, 2.112677543073053063722, 1.480000633576506585156,
  3.808837741388407920751e-1, 2.589979117907922693523e-2,
].map(f32);
const LOG_Q = [
  1, 2.612677543073109236779, 2.453006071784736363091, 9.864942958519418960339e-1,
  1.546476374983906719538e-1, 5.87509540312457434295e-3,
].map(f32);
const RINT_MAGIC = 12582912; // 0x1.8p+23

/** numpy float32 `np.exp` (SIMD kernel) of a float32 value. */
export function npExpF32(xin: number): number {
  if (xin !== xin) return NaN;
  if (xin >= 88.72283935546875) return Infinity;
  if (xin <= -103.97208404541016) return 0;
  let q = f32(xin * LOG2E_F);
  q = f32(f32(q + RINT_MAGIC) - RINT_MAGIC);
  let x = fmaF32Exact(q, EXP_C1, xin);
  x = fmaF32Exact(q, EXP_C2, x);
  x = fmaF32Exact(q, 0, x);
  let num = fmaF32Exact(EXP_P[5]!, x, EXP_P[4]!);
  for (let k = 3; k >= 0; k--) num = fmaF32Exact(num, x, EXP_P[k]!);
  let den = fmaF32Exact(EXP_Q[2]!, x, EXP_Q[1]!);
  den = fmaF32Exact(den, x, EXP_Q[0]!);
  return f32(f32(num / den) * 2 ** q); // scalef: one rounding (denormals included)
}

/** numpy float32 `np.log` (SIMD kernel) of a float32 value. */
export function npLogF32(xin: number): number {
  if (xin !== xin) return NaN;
  if (xin < 0) return NaN;
  if (xin === 0) return -Infinity;
  if (xin === Infinity) return Infinity;
  // getexp / getmant (_MM_MANT_NORM_p5_1): xin = m * 2^e with m in [0.5, 1)
  let e = Math.floor(Math.log2(xin));
  if (2 ** e > xin) e--;
  else if (2 ** (e + 1) <= xin) e++;
  let exponent = e + 1;
  let x = xin / 2 ** exponent; // exact
  if (x <= SQRT1_2_F) {
    x = x + x;
    exponent -= 1;
  }
  x = f32(x - 1);
  let num = fmaF32Exact(LOG_P[5]!, x, LOG_P[4]!);
  for (let k = 3; k >= 0; k--) num = fmaF32Exact(num, x, LOG_P[k]!);
  let den = fmaF32Exact(LOG_Q[5]!, x, LOG_Q[4]!);
  for (let k = 3; k >= 0; k--) den = fmaF32Exact(den, x, LOG_Q[k]!);
  return fmaF32Exact(exponent, LOGE2_F, f32(num / den));
}

/** numpy float32 `np.logaddexp(x, y)`: npy_logaddexpf, with libm expf / log1pf. */
export function logaddexpF32(x: number, y: number): number {
  if (x === y) return f32(x + LOGE2_F);
  const tmp = f32(x - y);
  if (tmp > 0) return f32(x + f32(Math.log1p(f32(Math.exp(-tmp)))));
  if (tmp <= 0) return f32(y + f32(Math.log1p(f32(Math.exp(tmp)))));
  return tmp;
}

// ---------------------------------------------------------------------------
// Python's float64 math.exp / math.log: glibc 2.39's exp and log, the FMA
// variants (__exp_fma / __log_fma, chosen by glibc's ifunc on x86-64 CPUs with
// FMA and AVX2, as on the reference machine). They are not correctly rounded
// (0.51 ulp), and V8's Math.exp / Math.log differ from them in the last bit on
// about 10% / 6% of inputs, which would move ties in the LM beam search. The
// fused multiply-adds are placed as in the compiled libm (checked by
// disassembly); test/pymath.test.ts checks both against Python on 10^5 inputs.
// ---------------------------------------------------------------------------

const F64 = new Float64Array(1);
const I32 = new Int32Array(F64.buffer); // little-endian: [low word, high word]
const SPLIT = 134217729; // 2^27 + 1 (Veltkamp)

/** The adjacent float64 of x toward the sign of dir (x finite, non-zero). */
function nextF64(x: number, dir: number): number {
  F64[0] = x;
  const up = x > 0 === dir > 0;
  let lo = I32[0]! >>> 0;
  let hi = I32[1]!;
  if (up) {
    lo = (lo + 1) >>> 0;
    if (lo === 0) hi++;
  } else {
    if (lo === 0) hi--;
    lo = (lo - 1) >>> 0;
  }
  I32[0] = lo | 0;
  I32[1] = hi;
  return F64[0]!;
}

/**
 * Exact float64 fused multiply-add: a*b + c rounded once (Boldo-Melquiond:
 * exact product, error-free sums, one addition rounded to odd). Valid away from
 * overflow and underflow, which is all the callers here need.
 */
export function fma64(a: number, b: number, c: number): number {
  const p = a * b;
  if (!Number.isFinite(p) || !Number.isFinite(c)) return p + c;
  if (a === 0 || b === 0 || c === 0) return p + c; // exact: one term is zero
  // Exact product: p + e = a * b (Dekker, with Veltkamp splits)
  let t = SPLIT * a;
  const ah = t - (t - a);
  const al = a - ah;
  t = SPLIT * b;
  const bh = t - (t - b);
  const bl = b - bh;
  const e = al * bl - (p - ah * bh - al * bh - ah * bl);
  // c + e = th + tl, p + th = vh + vl (TwoSum)
  const th = c + e;
  let z = th - c;
  const tl = c - (th - z) + (e - z);
  const vh = p + th;
  z = vh - p;
  const vl = p - (vh - z) + (th - z);
  // u = tl + vl rounded to odd
  let u = tl + vl;
  z = u - tl;
  const ue = tl - (u - z) + (vl - z);
  if (ue !== 0 && u !== 0) {
    F64[0] = u;
    if ((I32[0]! & 1) === 0) u = nextF64(u, ue);
  }
  return vh + u;
}

// glibc 2.39 exp / log data (__exp_data, __log_data; ARM optimized-routines,
// MIT), read from the libm the reference runs on. EXP_SCALE[i] = 2^(i/128) as
// the table's scale bits, EXP_TAIL[i] its correction; LOG_INVC / LOG_LOGC the
// log table (1/c, log c).
const EXP_TAIL = new Float64Array([
  0.0, 9.447885451727066e-17, -1.507066976926039e-17, -5.679155082825012e-17,
  4.9997448722726326e-17, -4.823683599994895e-17, 7.357846871247418e-18, 5.773230223741951e-17,
  8.189317638195515e-17, 5.326891139980878e-17, 1.6665881442326747e-18, -1.128113245461828e-17,
  -7.402825309426177e-17, -3.578659767309563e-18, -6.170654745608695e-17, 2.919139999949279e-17,
  -2.7939114859515733e-17, -5.399285355184285e-17, 4.776959425256223e-17, -7.927701432338473e-17,
  9.341710609905046e-17, -5.534520675707472e-17, 4.585670326662351e-17, 2.8582430411116143e-17,
  7.826573258636076e-17, 4.053626906769216e-17, 2.823784425951061e-17, -7.882802262487991e-17,
  3.2904726646008416e-17, -1.5792094703347882e-18, 4.721368121170128e-17, 1.3045277096919659e-17,
  3.3484623336251524e-17, 3.8611199774925664e-17, 5.527550048505249e-17, -3.927184172445234e-17,
  -6.346552106729483e-17, -8.684417614865944e-17, -1.5456342819397733e-17, -8.70763476495455e-17,
  3.750854201303127e-17, -6.616854503526488e-17, -5.346099009198751e-18, -2.443726321015018e-17,
  2.1023049675215714e-18, 7.771067937501065e-17, 1.3357510088834541e-17, 6.938291696959204e-17,
  1.9572585293112036e-17, 6.632256961675804e-17, -5.478069123926778e-17, -4.140839310392624e-17,
  -2.1571477251208752e-17, -3.8287766552120535e-17, 6.663804589232195e-17, 2.3936187400285282e-17,
  5.68648095791174e-17, 1.1264523354521684e-18, 7.007875046906994e-17, -5.0119214278381254e-17,
  -4.8923067513522756e-17, -3.5260089953269434e-17, -6.872303720902018e-17, 5.001446664133532e-18,
  -6.835808657661922e-17, -1.1307344092910212e-17, -8.416011634717156e-18, -2.9247977035436566e-17,
  -2.092304381843353e-17, -3.9778645875427124e-17, -3.833464968654295e-17, 5.763611164480894e-17,
  -2.3591094770850053e-17, 7.260074661098575e-17, 9.50689710108796e-18, -4.272956133839906e-17,
  -6.735219232374683e-17, -2.8396044410430936e-17, -7.226635472101257e-17, 5.786121003395918e-17,
  5.1548301170786783e-17, -9.416257568878152e-18, 2.4253985766689806e-17, -6.604314051707707e-17,
  -6.432131775424189e-18, -1.2204007601863921e-17, -6.336161863401293e-17, -3.7800879246373815e-17,
  1.5341410053603723e-17, 1.2932855580427452e-17, -4.123367330661149e-17, 4.703083974463456e-17,
  -6.152602891550265e-17, 5.827849326195279e-17, 3.540948262646183e-17, -3.2741571320938764e-17,
  4.875160526227062e-17, -5.718569790077838e-17, -4.719539664590972e-18, -5.773451958805706e-17,
  -1.0772487078934056e-17, -6.221808618533911e-17, 1.821405440362259e-17, -6.155536546227639e-17,
  1.685487290628973e-17, 5.3581249177694816e-17, 3.621615935336894e-17, 8.588379527574144e-18,
  1.01562190116415e-17, -2.869134889187244e-17, -5.495118966122005e-17, -5.56965572431627e-17,
  1.790126907604513e-17, -3.2211766346200164e-17, 5.265370768556274e-17, 3.5089866402403033e-17,
  -3.266924100901318e-17, -4.3657593008079375e-17, 1.7963932659833022e-17, 3.4300925275214166e-17,
  -5.545065618639427e-17, -5.149009745457733e-17, 5.336805878514151e-17, 3.498978661192973e-17,
  4.5784915277060095e-17, -5.241934575393899e-17, 2.0414278897578303e-17, 4.124842848606488e-18,
]);
const EXP_SCALE = new Float64Array([
  1.0, 1.0054299011128027, 1.0108892860517005, 1.016378314910953, 1.0218971486541166,
  1.0274459491187637, 1.0330248790212284, 1.0386341019613787, 1.0442737824274138,
  1.0499440858006872, 1.0556451783605572, 1.061377227289262, 1.0671404006768237, 1.0729348675259756,
  1.0787607977571199, 1.0846183622133092, 1.0905077326652577, 1.0964290818163769, 1.102382583307841,
  1.1083684117236787, 1.1143867425958924, 1.1204377524096067, 1.1265216186082418,
  1.1326385195987192, 1.1387886347566916, 1.1449721444318042, 1.1511892299529827,
  1.1574400736337511, 1.1637248587775775, 1.1700437696832502, 1.1763969916502812, 1.182784710984341,
  1.189207115002721, 1.1956643920398273, 1.202156731452703, 1.2086843236265816, 1.215247359980469,
  1.2218460329727576, 1.22848053610687, 1.2351510639369334, 1.241857812073484, 1.2486009771892048,
  1.255380757024691, 1.2621973503942507, 1.2690509571917332, 1.275941778396392, 1.2828700160787783,
  1.2898358734066657, 1.2968395546510096, 1.3038812651919358, 1.3109612115247644, 1.318079601266064,
  1.3252366431597413, 1.3324325470831615, 1.339667524053303, 1.3469417862329458, 1.3542555469368927,
  1.3616090206382248, 1.3690024229745905, 1.3764359707545302, 1.383909881963832, 1.3914243757719262,
  1.3989796725383112, 1.4065759938190154, 1.4142135623730951, 1.4218926021691656, 1.42961333839197,
  1.4373759974489824, 1.4451808069770467, 1.4530279958490526, 1.460917794180647, 1.4688504333369818,
  1.4768261459394993, 1.4848451658727524, 1.4929077282912648, 1.5010140696264256,
  1.5091644275934228, 1.5173590411982147, 1.5255981507445384, 1.533881997840956, 1.5422108254079407,
  1.550584877685, 1.559004400237837, 1.567469639965553, 1.5759808451078865, 1.5845382652524937,
  1.593142151342267, 1.6017927556826934, 1.6104903319492543, 1.6192351351948637, 1.6280274218573478,
  1.6368674497669644, 1.645755478153965, 1.6546917676561943, 1.6636765803267364, 1.6727101796415966,
  1.681792830507429, 1.6909247992693053, 1.7001063537185235, 1.709337763100463, 1.718619298122478,
  1.7279512309618377, 1.7373338352737062, 1.746767386199169, 1.7562521603732995, 1.7657884359332727,
  1.7753764925265212, 1.785016611318935, 1.7947090750031072, 1.804454167806624, 1.8142521755003989,
  1.8241033854070534, 1.8340080864093424, 1.843966568958626, 1.8539791250833855, 1.864046048397789,
  1.8741676341103, 1.8843441790323345, 1.8945759815869656, 1.9048633418176741, 1.9152065613971474,
  1.925605943636125, 1.9360617934922943, 1.9465744175792332, 1.9571441241754002, 1.9677712232331759,
  1.978456026387951, 1.9891988469672663,
]);
const LOG_INVC = new Float64Array([
  1.4504249240398293, 1.442253508327276, 1.4341736174350004, 1.426183816329995, 1.4182825527052965,
  1.4104682921759335, 1.4027396147468003, 1.3950954438932313, 1.3875338232485754,
  1.3800539211058593, 1.3726542695419708, 1.3653332798446802, 1.358090204587874, 1.3509234892132138,
  1.3438320840699889, 1.3368146974742003, 1.329870114677736, 1.322997339161106, 1.316195352741367,
  1.3094628125672239, 1.3027990455471041, 1.2962024229438942, 1.2896726275815547,
  1.2832080305745537, 1.276807885983376, 1.2704714060687552, 1.2641976054949482, 1.257985357514882,
  1.2518337750655457, 1.2457421919097305, 1.2397094966625508, 1.2337348463589233,
  1.2278176973028803, 1.2219570190618474, 1.2161519732977757, 1.2104018095009725, 1.204705805718973,
  1.1990631185441964, 1.1934733004462308, 1.1879350812847385, 1.1824481322833125,
  1.1770114976921955, 1.1716248121809465, 1.1662869231674715, 1.1609977486762766,
  1.1557563220795803, 1.1505619105480347, 1.1454138888505974, 1.140311877374656, 1.1352550225747513,
  1.1302429094831266, 1.1252747693068048, 1.1203501571039876, 1.1154683327680124,
  1.1106291463292157, 1.1058315813301596, 1.1010752177696026, 1.0963597137952512,
  1.0916844827550398, 1.0870487291277784, 1.082452357388312, 1.0778948225025884, 1.0733751731601076,
  1.068893585073351, 1.0644491706655506, 1.0600414846328305, 1.0556701316181605, 1.051334750556926,
  1.0470347288442157, 1.0427699229652954, 1.0385395013738175, 1.034343418940345, 1.0301811073173315,
  1.026052043621297, 1.0219561082336197, 1.0178926505784922, 1.0138614436244586, 1.0098620186501341,
  1.0058938559734134, 1.00195696235014, 0.9961089923088509, 0.9884170338185201, 0.9808429191005297,
  0.9733840169987446, 0.9660377568876556, 0.9588014945307369, 0.9516728569073111,
  0.9446494635965822, 0.9377288993026223, 0.9309091073790681, 0.924187681612722, 0.9175626765599192,
  0.9110320403624034, 0.9045935839762024, 0.8982456375922825, 0.8919860966782501,
  0.8858131121185129, 0.879725075760676, 0.8737201372634685, 0.8677966405782273, 0.8619528050060739,
  0.8561872354420692, 0.8504983927816893, 0.8448844572790304, 0.8393442741575965,
  0.8338762249349438, 0.8284789320557778, 0.8231510800065832, 0.8178913903778707,
  0.8126984007245374, 0.8075710029460227, 0.8025078881160415, 0.7975077379364331, 0.792569604966373,
  0.7876923641254114, 0.7828746724940998, 0.7781155388790811, 0.7734139557869777,
  0.7687687179914933, 0.7641790698041854, 0.7596438763692399, 0.7551621951078668,
  0.7507331780216866, 0.7463557196361751, 0.7420289364869653, 0.7377521537065876,
  0.7335242966002608, 0.729344777457841,
]);
const LOG_LOGC = new Float64Array([
  -0.3718565645633589, -0.36620682668944937, -0.3605888069791945, -0.3550022171419869,
  -0.34944666968829097, -0.3439217713603284, -0.3384271921261188, -0.332962831494342,
  -0.32752794345742586, -0.32212257167088865, -0.3167462884799761, -0.3113985598928366,
  -0.3060794515165526, -0.300788424667644, -0.2955252968476998, -0.29028969275850613,
  -0.2850812793277555, -0.27989987391470095, -0.27474526621870154, -0.2696169863701243,
  -0.26451506180308115, -0.2594387762767383, -0.2543884090981692, -0.24936321635129843,
  -0.24436312405975968, -0.23938801747897287, -0.23443761696705678, -0.22951151871518505,
  -0.2246094963439873, -0.21973149037705753, -0.2148770752847895, -0.210046029103637,
  -0.20523836373934046, -0.20045368751368642, -0.1956917537758045, -0.19095237845203883,
  -0.18623539250290833, -0.18154051731551135, -0.1768677957431919, -0.17221657406412305,
  -0.16758697765942543, -0.16297859687290384, -0.15839151377804228, -0.15382513241456763,
  -0.14927976358922024, -0.14475495398119165, -0.14025044090817573, -0.1357660466685502,
  -0.1313018016355727, -0.12685731518763532, -0.1224325737671279, -0.11802724521862729,
  -0.11364127671663482, -0.10927434611278386, -0.10492665324943573, -0.10059761422644442,
  -0.09628717309055901, -0.09199534069557558, -0.08772190036688698, -0.08346643613867855,
  -0.07922916827544668, -0.0750099004750382, -0.07080805133352897, -0.06662408085151128,
  -0.06245745471915143, -0.0583080438042316, -0.05417576112313327, -0.050060547896805474,
  -0.045962101199052086, -0.04188056008865715, -0.03781540056183985, -0.03376684757915882,
  -0.029734619131772888, -0.025718470239212365, -0.021718543925430822, -0.01773446126981071,
  -0.013766252464051831, -0.009813706322574944, -0.005876555150052809, -0.0019550499938532084,
  0.0038985973556009412, 0.011650571286395461, 0.019342955478919066, 0.0269766014846482,
  0.034552359728422744, 0.04207121767183253, 0.049533940950141186, 0.056941358295944156,
  0.06429439168346107, 0.0715936354946507, 0.07884010933776153, 0.08603438905970506,
  0.09317721180013905, 0.10026951462748457, 0.10731170956330516, 0.11430473320717738,
  0.12124928503033061, 0.12814583422959913, 0.1349951636851756, 0.1417978768189414,
  0.14855476039031146, 0.1552661937658968, 0.16193275688146969, 0.16855539792220497,
  0.1751343179947753, 0.1816702989864325, 0.18816387146023317, 0.1946155228479256,
  0.20102572579389744, 0.2073952090795501, 0.21372429840596396, 0.2200135945981856,
  0.22626374162859975, 0.23247494747693054, 0.23864766620658884, 0.24478265647405806,
  0.25088025827324145, 0.2569408552510595, 0.26296511155101143, 0.2689531327189343,
  0.27490553924610595, 0.2808227248478943, 0.286704979267256, 0.29255295645509705,
  0.2983670386142876, 0.30414734587282055, 0.30989455774829366, 0.31560871301871884,
]);

const EXP_INVLN2N = 184.6649652337873; // 0x1.71547652b82fep+7
const EXP_SHIFT = 6755399441055744; // 0x1.8p52
const EXP_NEGLN2HIN = -0.005415212348111709; // -0x1.62e42fefa0000p-8
const EXP_NEGLN2LON = -1.2864023111638346e-14; // -0x1.cf79abc9e3b3ap-47
const GEXP_C2 = 0.49999999999996786; // 0x1.ffffffffffdbdp-2
const GEXP_C3 = 0.16666666666665886; // 0x1.555555555543cp-3
const GEXP_C4 = 0.0416666808410674; // 0x1.55555cf172b91p-5
const GEXP_C5 = 0.008333335853059549; // 0x1.1111167a4d017p-7

/** 2^e for an integer e in the normal range, exactly. */
function pow2(e: number): number {
  I32[0] = 0;
  I32[1] = (e + 1023) << 20;
  return F64[0]!;
}

/**
 * Python's math.exp (glibc 2.39 __exp_fma) for |x| < 512; outside that range
 * (results beyond about 1e222 or under 1e-222) Math.exp.
 */
export function pyExp(x: number): number {
  const ax = Math.abs(x);
  if (ax < 5.551115123125783e-17) return 1.0 + x; // |x| < 2^-54 (0 included)
  if (!(ax < 512)) return Math.exp(x);
  const kd = fma64(EXP_INVLN2N, x, EXP_SHIFT) - EXP_SHIFT; // the integer k
  const r = fma64(kd, EXP_NEGLN2LON, fma64(kd, EXP_NEGLN2HIN, x));
  const i = kd & 127; // k mod 128 (two's complement)
  const scale = EXP_SCALE[i]! * pow2((kd - i) / 128);
  const r2 = r * r;
  const tmp = fma64(
    r2 * r2,
    fma64(r, GEXP_C5, GEXP_C4),
    fma64(r2, fma64(r, GEXP_C3, GEXP_C2), r + EXP_TAIL[i]!),
  );
  return fma64(scale, tmp, scale);
}

const LOG_LN2HI = 0.6931471805598903; // 0x1.62e42fefa3800p-1
const LOG_LN2LO = 5.497923018708371e-14; // 0x1.ef35793c76730p-45
const LOG_A = [
  -0.5000000000000001, 0.33333333331825593, -0.2499999999622955, 0.20000304511814496,
  -0.16667054827627667,
];
const LOG_B = [
  -0.5, 0.3333333333333352, -0.24999999999998432, 0.19999999999320328, -0.16666666669929706,
  0.14285715076560868, -0.12499997863982555, 0.11110712032936046, -0.10000486757818193,
  0.09181994006195467, -0.08328363062289341,
];

/**
 * Python's math.log (glibc 2.39 __log_fma) for positive normal x; Math.log
 * otherwise (0, subnormals, infinities, NaN, negative numbers).
 */
export function pyLog(x: number): number {
  if (!(x >= 2.2250738585072014e-308 && x < Infinity)) return Math.log(x);
  if (x >= 0.9375 && x < 1.064697265625) {
    // close to 1.0: [1 - 2^-4, 1 + 0x1.09p-4)
    if (x === 1) return 0;
    const B = LOG_B;
    const r = x - 1.0;
    const r2 = r * r;
    const r3 = r * r2;
    const p3 = fma64(r3, B[10]!, fma64(r2, B[9]!, fma64(r, B[8]!, B[7]!)));
    const p2 = fma64(r3, p3, fma64(r2, B[6]!, fma64(r, B[5]!, B[4]!)));
    const p1 = fma64(r3, p2, fma64(r2, B[3]!, fma64(r, B[2]!, B[1]!)));
    const rhi = fma64(-134217728, r, fma64(r, 134217728, r)); // r + w - w, w = r * 2^27
    const rlo = r - rhi;
    const rr = rhi * rhi;
    const hi = fma64(rr, B[0]!, r);
    let lo = fma64(rr, B[0]!, r - hi);
    lo = fma64(B[0]! * rlo, rhi + r, lo);
    const y = fma64(r3, p1, lo);
    return hi + y;
  }
  F64[0] = x;
  const hiw = I32[1]!;
  const tmp = hiw - 0x3fe60000; // the high word of ix - OFF (the low word is unchanged)
  const i = (tmp >> 13) & 127;
  const k = tmp >> 20;
  I32[1] = hiw - (k << 20); // iz = ix - (tmp & 0xfff << 52)
  const z = F64[0]!;
  const invc = LOG_INVC[i]!;
  const logc = LOG_LOGC[i]!;
  const r = fma64(z, invc, -1.0);
  const w = fma64(k, LOG_LN2HI, logc);
  const hi = r + w;
  const lo = fma64(k, LOG_LN2LO, w - hi + r);
  const r2 = r * r;
  const A = LOG_A;
  const q = fma64(r2, fma64(r, A[4]!, A[3]!), fma64(r, A[2]!, A[1]!));
  return fma64(r * r2, q, fma64(r2, A[0]!, lo)) + hi;
}
