// head.ts — 판정 '머리(head)': 폰 안 AI 모델이 만든 요약값(임베딩)을 받아 AI일 확률을 계산해요.
// 큰 AI 모델(백본)은 그대로 두고, 이 작은 머리만 계속 다시 학습시켜요. 그래서 업데이트가 가볍고 빨라요.
//   확률 p = 1 / (1 + e^-(w·e + b) / T)      e: 길이를 1로 맞춘 요약값, T: 확신 정도 보정값
import { b64ToBytes, b64ToF32, b64ToI8, dequantize } from './b64';

export interface Thresholds {
  sus: number;  // 이 확률부터 '흔적이 보여요'(노란색)
  ai: number;   // 이 확률부터 '강하게 의심'(알림)
  low?: number; // 이 확률 아래만 'AI 흔적 적어요'. low~sus는 '판단이 어려워요'(예전 모델에는 없어요)
  // 영상용(장면 여러 개를 모아 판단할 때). 항상 살펴보기가 한 영상의 장면 2개 이상을 모았을 때 써요(예전 모델에는 없어요).
  vsus?: number;
  vai?: number;
  vlow?: number;
}

// 영상 머리: AI 영상 장면으로 따로 배운 판정(예전 모델에는 없어요). 같은 요약값을 써요.
export interface VideoHead {
  w: Float32Array;
  b: number;
  T: number;
  thr: Thresholds; // 장면 하나(sus·ai·low)와 영상 하나(vsus·vai·vlow) 기준
  metrics: Record<string, number>;
}

export interface Head {
  video?: VideoHead;
  version: string;
  backbone: string; // 이 머리가 맞춰진 백본 모델 이름
  dim: number;
  w: Float32Array;
  b: number;
  T: number;
  thr: Thresholds;
  anchors: { e: Float32Array[]; y: number[] }; // 폰 안 학습 때 함께 복습하는 기준 예시
  metrics: Record<string, number>;
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

function parseThr(t: any): Thresholds | null {
  const sus = t?.sus, ai = t?.ai, low0 = t?.low;
  if (!isNum(sus) || !isNum(ai) || !(sus > 0 && sus < ai && ai < 1)) return null;
  const low = isNum(low0) && low0 > 0 && low0 < sus ? low0 : undefined;
  const vsus = t?.vsus, vai = t?.vai, vlow0 = t?.vlow;
  const video = isNum(vsus) && isNum(vai) && vsus > 0 && vsus < vai && vai < 1;
  const vlow = video && isNum(vlow0) && vlow0 > 0 && vlow0 < vsus ? vlow0 : undefined;
  return {
    sus, ai,
    ...(low === undefined ? {} : { low }),
    ...(video ? { vsus, vai } : {}),
    ...(vlow === undefined ? {} : { vlow }),
  };
}

// 영상 머리 읽기: 이상하면 없는 것으로 봐요(사진 머리만 써요).
function parseVideo(v: any, dim: number): VideoHead | undefined {
  if (!v || typeof v !== 'object') return undefined;
  try {
    const w = b64ToF32(String(v.w ?? ''));
    if (w.length !== dim || !isNum(v.b) || !isNum(v.T) || v.T <= 0) return undefined;
    for (let i = 0; i < w.length; i++) if (!Number.isFinite(w[i])) return undefined;
    const thr = parseThr(v.thr);
    if (!thr) return undefined;
    const metrics: Record<string, number> = {};
    for (const [k, x] of Object.entries(v.metrics ?? {})) if (isNum(x)) metrics[k] = x;
    return { w, b: v.b, T: v.T, thr, metrics };
  } catch {
    return undefined;
  }
}

export function parseHead(json: unknown): Head {
  const j = json as Record<string, any>;
  if (!j || typeof j !== 'object' || j.format !== 1) throw new Error('판정 모델 형식이 맞지 않아요.');
  const dim = j.dim;
  if (!Number.isInteger(dim) || dim < 4 || dim > 4096) throw new Error('판정 모델 크기가 이상해요.');
  const w = b64ToF32(String(j.w ?? ''));
  if (w.length !== dim) throw new Error('판정 모델 가중치 길이가 맞지 않아요.');
  if (!isNum(j.b) || !isNum(j.T) || j.T <= 0) throw new Error('판정 모델 값이 이상해요.');
  const thr = parseThr(j.thr);
  if (!thr) throw new Error('판정 기준값이 이상해요.');
  for (let i = 0; i < w.length; i++) if (!Number.isFinite(w[i])) throw new Error('판정 모델에 잘못된 숫자가 있어요.');

  const anchors: Head['anchors'] = { e: [], y: [] };
  if (j.anchors && j.anchors.n > 0) {
    const n = j.anchors.n;
    const q = b64ToI8(String(j.anchors.q));
    const s = b64ToF32(String(j.anchors.s));
    const y = b64ToBytes(String(j.anchors.y));
    if (q.length !== n * dim || s.length !== n || y.length !== n) throw new Error('기준 예시 길이가 맞지 않아요.');
    for (let k = 0; k < n; k++) {
      anchors.e.push(dequantize(q.subarray(k * dim, (k + 1) * dim), s[k]));
      anchors.y.push(y[k] ? 1 : 0);
    }
  }
  const metrics: Record<string, number> = {};
  for (const [k, v] of Object.entries(j.metrics ?? {})) if (isNum(v)) metrics[k] = v;
  const video = parseVideo(j.video, dim);
  return {
    ...(video ? { video } : {}),
    version: String(j.version ?? ''),
    backbone: String(j.backbone ?? ''),
    dim, w, b: j.b, T: j.T,
    thr,
    anchors, metrics,
  };
}

export function l2norm(e: ArrayLike<number>): Float32Array {
  let s = 0;
  for (let i = 0; i < e.length; i++) s += e[i] * e[i];
  const n = Math.sqrt(s) || 1;
  const out = new Float32Array(e.length);
  for (let i = 0; i < e.length; i++) out[i] = e[i] / n;
  return out;
}

export const sigmoid = (z: number) => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));

export function logit(w: Float32Array, b: number, e: ArrayLike<number>): number {
  let z = b;
  for (let i = 0; i < w.length; i++) z += w[i] * e[i];
  return z;
}

// AI일 확률(0~1). e는 길이 1로 맞춘 요약값이어야 해요.
export function prob(h: Pick<Head, 'w' | 'b' | 'T'>, e: ArrayLike<number>): number {
  return sigmoid(logit(h.w, h.b, e) / h.T);
}

// 화면에 보여 줄 0~100점. 'sus' 기준이 60점, 'ai' 기준이 85점 근처가 되게 맞춰요.
// (앱의 다른 부분은 60점 이상을 '흔적이 보여요'로 써요.)
export function displayScore(p: number, thr: Thresholds): number {
  const x = Math.min(1, Math.max(0, p));
  const v = x < thr.sus ? (60 * x) / thr.sus : 60 + (40 * (x - thr.sus)) / (1 - thr.sus);
  return Math.round(Math.min(100, Math.max(0, v)));
}

// 네이티브(안드로이드 감시 서비스)가 읽는 단순한 형식
export interface NativeHead {
  format: 1;
  version: string;
  dim: number;
  w: number[];
  b: number;
  T: number;
  thrSus: number;
  thrAi: number;
  thrLow?: number;
  thrSusV?: number;
  thrAiV?: number;
  thrLowV?: number;
  video?: NativeHead; // 영상 머리(있을 때만)
}

function nativeThr(out: NativeHead, t: Thresholds) {
  out.thrSus = t.sus;
  out.thrAi = t.ai;
  if (t.low !== undefined) out.thrLow = t.low;
  if (t.vsus !== undefined && t.vai !== undefined) { out.thrSusV = t.vsus; out.thrAiV = t.vai; }
  if (t.vlow !== undefined) out.thrLowV = t.vlow;
}

export function toNative(h: Pick<Head, 'version' | 'dim' | 'w' | 'b' | 'T' | 'thr' | 'video'>): NativeHead {
  // Float32는 유효숫자 9자리면 그대로 되살아나요.
  const out: NativeHead = { format: 1, version: h.version, dim: h.dim, w: Array.from(h.w, v => Number(v.toPrecision(9))), b: h.b, T: h.T, thrSus: h.thr.sus, thrAi: h.thr.ai };
  nativeThr(out, h.thr);
  if (h.video) {
    const v: NativeHead = { format: 1, version: h.version, dim: h.dim, w: Array.from(h.video.w, x => Number(x.toPrecision(9))), b: h.video.b, T: h.video.T, thrSus: h.video.thr.sus, thrAi: h.video.thr.ai };
    nativeThr(v, h.video.thr);
    out.video = v;
  }
  return out;
}
