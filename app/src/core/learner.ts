// learner.ts — 폰 안에서 스스로 배우는 부분이에요.
// 모두가 쓰는 판정 머리(전역 모델)는 그대로 두고, 이 폰만의 작은 '보정값'(dw, db)을 배워요.
//   유효 가중치 = 전역 가중치 + 보정값
// 배우는 재료(정답이 확실한 경우만):
//   - user: 사용자가 "AI로 만든 거예요 / 진짜 찍은 거예요"라고 알려 준 것
//   - meta: 파일 안에 AI로 만들었다는 기록(C2PA 등)이 있는 것
//   - platform: 유튜브·인스타그램·틱톡 화면에 'AI 정보', 'AI 생성' 같은 표시가 보인 것
//   - camera: 카메라로 찍었다는 기록이 있는 것(위조될 수 있어 약하게만 반영)
// 안전장치:
//   1) 전역 모델이 함께 보내 준 '기준 예시(anchors)'를 같이 복습해서, 몇 개 예시 때문에 모델이 망가지지 않게 해요.
//   2) 보정값이 너무 커지지 않게 묶어 둬요(L2 벌점 + 최대 크기 제한).
//   3) 예시가 3개 미만이면 보정하지 않아요.
import { b64ToF32, b64ToI8, bytesToB64, dequantize, f32ToB64, quantize } from './b64';
import { sigmoid, type Head } from './head';

export type Source = 'user' | 'meta' | 'platform' | 'camera';
export const SOURCE_WEIGHT: Record<Source, number> = { user: 1.0, meta: 0.8, platform: 0.7, camera: 0.3 };

export interface Example {
  e: Float32Array; // 길이 1로 맞춘 요약값
  y: 0 | 1;        // 1 = AI로 만든 것
  src: Source;
  t: number;       // 배운 시각(ms)
  key: string;     // 같은 장면을 두 번 세지 않으려는 표시
}

export interface Personal {
  base: string;     // 보정값을 맞춘 전역 모델 버전
  dim: number;
  dw: Float32Array;
  db: number;
  buf: Example[];   // 오래된 것부터
  learned: number;  // 지금까지 배운 예시 수
  updated: number;
}

export const LIMITS = { buffer: 300, minExamples: 3, iters: 120, lr: 2.0, l2: 0.01, maxDelta: 1.0 };

export function emptyPersonal(dim: number, base = ''): Personal {
  return { base, dim, dw: new Float32Array(dim), db: 0, buf: [], learned: 0, updated: 0 };
}

export function addExamples(p: Personal, xs: Example[]): Personal {
  const buf = [...p.buf];
  let added = 0;
  for (const x of xs) {
    if (x.e.length !== p.dim) continue;
    const i = buf.findIndex(b => b.key === x.key);
    if (i >= 0) {
      // 같은 장면에 정답이 다르게 들어오거나, 사용자가 직접 알려 주면 예전 것을 바꿔요.
      if (buf[i].y !== x.y || (x.src === 'user' && buf[i].src !== 'user')) buf.splice(i, 1);
      else continue;
    }
    buf.push(x);
    added++;
  }
  if (!added) return p;
  return { ...p, buf: buf.slice(-LIMITS.buffer), learned: p.learned + added };
}

// 보정값을 처음부터 다시 맞춰요(전역 모델이 바뀌어도 그대로 쓸 수 있게).
export function fit(g: Head, p: Personal): Personal {
  const dim = g.dim;
  const dw = new Float32Array(dim);
  let db = 0;
  if (p.dim !== dim || p.buf.length < LIMITS.minExamples) {
    return { ...p, dim, dw, db, base: g.version, updated: Date.now(), buf: p.dim === dim ? p.buf : [] };
  }
  // 재료: 이 폰의 예시 + 기준 예시. 기준 예시 전체의 무게는 이 폰 예시 전체 무게와 같게(최소 2).
  const X: ArrayLike<number>[] = [];
  const Y: number[] = [];
  const C: number[] = [];
  let own = 0;
  for (const x of p.buf) { X.push(x.e); Y.push(x.y); C.push(SOURCE_WEIGHT[x.src] ?? 0.5); own += SOURCE_WEIGHT[x.src] ?? 0.5; }
  const na = g.anchors.e.length;
  if (na) {
    const each = Math.max(2, own) / na;
    for (let k = 0; k < na; k++) { X.push(g.anchors.e[k]); Y.push(g.anchors.y[k]); C.push(each); }
  }
  const total = C.reduce((a, b) => a + b, 0);
  let wNorm = 0;
  for (let i = 0; i < dim; i++) wNorm += g.w[i] * g.w[i];
  const cap = Math.max(LIMITS.maxDelta, LIMITS.maxDelta * Math.sqrt(wNorm));

  const gw = new Float64Array(dim);
  const z0 = X.map(x => { let z = g.b; for (let i = 0; i < dim; i++) z += g.w[i] * x[i]; return z; });
  for (let it = 0; it < LIMITS.iters; it++) {
    gw.fill(0);
    let gb = 0;
    for (let n = 0; n < X.length; n++) {
      const x = X[n];
      let z = z0[n] + db;
      for (let i = 0; i < dim; i++) z += dw[i] * x[i];
      const r = (C[n] * (sigmoid(z / g.T) - Y[n])) / (g.T * total);
      gb += r;
      for (let i = 0; i < dim; i++) gw[i] += r * x[i];
    }
    let s = 0;
    for (let i = 0; i < dim; i++) {
      dw[i] -= LIMITS.lr * (gw[i] + LIMITS.l2 * dw[i]);
      s += dw[i] * dw[i];
    }
    db -= LIMITS.lr * (gb + LIMITS.l2 * db);
    const norm = Math.sqrt(s + db * db);
    if (norm > cap) {
      const f = cap / norm;
      for (let i = 0; i < dim; i++) dw[i] *= f;
      db *= f;
    }
  }
  return { ...p, dim, dw, db, base: g.version, updated: Date.now() };
}

// 실제로 쓰는 판정 머리 = 전역 + 이 폰의 보정값
// 영상 머리(g.video)는 그대로 넘겨요. 이 폰에서 배운 차이(dw)는 사진 머리에만 더해요(영상 머리는 모두가 함께 배운 그대로).
export function effective(g: Head, p: Personal | null): Pick<Head, 'version' | 'dim' | 'w' | 'b' | 'T' | 'thr' | 'video'> {
  const video = g.video ? { video: g.video } : {};
  if (!p || p.dim !== g.dim || p.buf.length < LIMITS.minExamples) return { version: g.version, dim: g.dim, w: g.w, b: g.b, T: g.T, thr: g.thr, ...video };
  const w = new Float32Array(g.dim);
  for (let i = 0; i < g.dim; i++) w[i] = g.w[i] + p.dw[i];
  return { version: `${g.version}+p${p.buf.length}`, dim: g.dim, w, b: g.b + p.db, T: g.T, thr: g.thr, ...video };
}

// 저장 형식: 요약값은 정수 8비트로 줄여 저장해요.
export function serialize(p: Personal): object {
  return {
    format: 1, base: p.base, dim: p.dim, dw: f32ToB64(p.dw), db: p.db, learned: p.learned, updated: p.updated,
    buf: p.buf.map(x => { const { q, s } = quantize(x.e); return { q: bytesToB64(new Uint8Array(q.buffer, q.byteOffset, q.byteLength)), s, y: x.y, src: x.src, t: x.t, key: x.key }; }),
  };
}

export function deserialize(json: unknown, dim: number): Personal {
  const j = json as Record<string, any>;
  if (!j || j.format !== 1 || j.dim !== dim) return emptyPersonal(dim);
  try {
    const dw = b64ToF32(String(j.dw));
    if (dw.length !== dim) return emptyPersonal(dim);
    const buf: Example[] = [];
    for (const x of Array.isArray(j.buf) ? j.buf : []) {
      const q = b64ToI8(String(x.q));
      if (q.length !== dim || !['user', 'meta', 'platform', 'camera'].includes(x.src)) continue;
      buf.push({ e: dequantize(q, Number(x.s) || 0), y: x.y ? 1 : 0, src: x.src, t: Number(x.t) || 0, key: String(x.key ?? '') });
    }
    return { base: String(j.base ?? ''), dim, dw, db: Number(j.db) || 0, buf, learned: Number(j.learned) || buf.length, updated: Number(j.updated) || 0 };
  } catch {
    return emptyPersonal(dim);
  }
}

// 사용자가 '잊어 주세요'를 누르면 이 폰에서 배운 걸 모두 지워요.
export function forget(p: Personal): Personal {
  return emptyPersonal(p.dim, p.base);
}
