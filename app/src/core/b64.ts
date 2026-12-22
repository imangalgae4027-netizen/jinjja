// b64.ts — 숫자 배열(Float32·Int8)과 base64 글자 사이를 바꿔요.
// 모델 파일(head.json)과 학습 기여 자료가 이 형식을 써요. 리틀 엔디언(작은 쪽부터)으로 저장해요.

const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const REV = new Int16Array(128).fill(-1);
for (let i = 0; i < ABC.length; i++) REV[ABC.charCodeAt(i)] = i;
REV['-'.charCodeAt(0)] = 62; // URL용 base64도 받아요
REV['_'.charCodeAt(0)] = 63;

export function bytesToB64(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += ABC[(n >> 18) & 63] + ABC[(n >> 12) & 63] + ABC[(n >> 6) & 63] + ABC[n & 63];
  }
  const left = bytes.length - i;
  if (left === 1) {
    const n = bytes[i] << 16;
    out += ABC[(n >> 18) & 63] + ABC[(n >> 12) & 63] + '==';
  } else if (left === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += ABC[(n >> 18) & 63] + ABC[(n >> 12) & 63] + ABC[(n >> 6) & 63] + '=';
  }
  return out;
}

export function b64ToBytes(s: string): Uint8Array {
  const clean = s.replace(/[\s=]/g, '');
  if (clean.length % 4 === 1) throw new Error('base64 길이가 맞지 않아요.');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const v = [0, 1, 2, 3].map(k => {
      const c = clean.charCodeAt(i + k);
      if (Number.isNaN(c)) return 0;
      const d = c < 128 ? REV[c] : -1;
      if (d < 0) throw new Error('base64에 쓸 수 없는 글자가 있어요.');
      return d;
    });
    const n = (v[0] << 18) | (v[1] << 12) | (v[2] << 6) | v[3];
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

export function f32ToB64(a: Float32Array): string {
  const dv = new DataView(new ArrayBuffer(a.length * 4));
  for (let i = 0; i < a.length; i++) dv.setFloat32(i * 4, a[i], true);
  return bytesToB64(new Uint8Array(dv.buffer));
}

export function b64ToF32(s: string): Float32Array {
  const b = b64ToBytes(s);
  if (b.length % 4) throw new Error('Float32 자료 길이가 맞지 않아요.');
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out = new Float32Array(b.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = dv.getFloat32(i * 4, true);
  return out;
}

export function b64ToI8(s: string): Int8Array {
  const b = b64ToBytes(s);
  return new Int8Array(b.buffer, b.byteOffset, b.byteLength);
}

// 요약값(임베딩)을 작게 보내려고 한 벡터마다 배율 하나 + 정수 8비트로 줄여요.
export function quantize(e: Float32Array): { q: Int8Array; s: number } {
  let m = 0;
  for (let i = 0; i < e.length; i++) m = Math.max(m, Math.abs(e[i]));
  const s = m > 0 ? m / 127 : 1;
  const q = new Int8Array(e.length);
  for (let i = 0; i < e.length; i++) q[i] = Math.max(-127, Math.min(127, Math.round(e[i] / s)));
  return { q, s };
}

export function dequantize(q: Int8Array, s: number): Float32Array {
  const out = new Float32Array(q.length);
  for (let i = 0; i < q.length; i++) out[i] = q[i] * s;
  return out;
}
