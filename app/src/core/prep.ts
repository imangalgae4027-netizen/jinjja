// prep.ts — AI 모델에 넣기 전 사진을 다듬는 방법(기준 구현).
// 안드로이드(코틀린), 아이폰(스위프트), 학습 파이프라인(파이썬)이 모두 이 순서를 똑같이 따라요.
// 순서가 같아야 폰에서 계산한 요약값과 학습할 때의 요약값이 맞아요. 테스트로 파이썬과 비교해요.
//   1) 영역 고르기: 비율(0~1)로 받은 영역을 픽셀로 바꿔요(없으면 사진 전체)
//   2) 그 안에서 가운데 정사각형을 잘라요
//   3) 상자 평균으로 k배 줄여요: k = max(1, floor(변 / size))  → 줄인 변 m은 size 이상 2·size 미만
//   4) 쌍선형 보간으로 size×size로 맞춰요(픽셀 중심 기준)
//   5) 0~1로 바꾼 뒤 (값 - 평균) / 표준편차, 채널(R,G,B)별로 나눠 담아요(CHW)

export interface FracRect { x: number; y: number; w: number; h: number }

export function squareIn(W: number, H: number, r?: FracRect | null): { x0: number; y0: number; side: number } {
  let rx = 0, ry = 0, rw = W, rh = H;
  if (r) {
    rx = Math.min(W - 1, Math.max(0, Math.round(r.x * W)));
    ry = Math.min(H - 1, Math.max(0, Math.round(r.y * H)));
    rw = Math.max(1, Math.min(W - rx, Math.round(r.w * W)));
    rh = Math.max(1, Math.min(H - ry, Math.round(r.h * H)));
  }
  const side = Math.min(rw, rh);
  return { x0: rx + Math.floor((rw - side) / 2), y0: ry + Math.floor((rh - side) / 2), side };
}

// rgba: 가로 W, 세로 H, 한 픽셀에 4바이트(R,G,B,A)
export function prep(
  rgba: Uint8Array, W: number, H: number,
  size: number, mean: number[], std: number[],
  r?: FracRect | null,
): Float32Array {
  const { x0, y0, side } = squareIn(W, H, r);
  const k = Math.max(1, Math.floor(side / size));
  const m = Math.floor(side / k);
  // 3) 상자 평균
  const red = new Float64Array(m * m * 3);
  const inv = 1 / (k * k);
  for (let i = 0; i < m; i++) {
    for (let j = 0; j < m; j++) {
      let sr = 0, sg = 0, sb = 0;
      for (let dy = 0; dy < k; dy++) {
        let p = ((y0 + i * k + dy) * W + (x0 + j * k)) * 4;
        for (let dx = 0; dx < k; dx++, p += 4) { sr += rgba[p]; sg += rgba[p + 1]; sb += rgba[p + 2]; }
      }
      const o = (i * m + j) * 3;
      red[o] = sr * inv; red[o + 1] = sg * inv; red[o + 2] = sb * inv;
    }
  }
  // 4) 쌍선형 보간 + 5) 정규화
  const out = new Float32Array(3 * size * size);
  const scale = m / size;
  const plane = size * size;
  for (let oy = 0; oy < size; oy++) {
    const sy = Math.min(m - 1, Math.max(0, (oy + 0.5) * scale - 0.5));
    const y1 = Math.floor(sy), y2 = Math.min(y1 + 1, m - 1), fy = sy - y1;
    for (let ox = 0; ox < size; ox++) {
      const sx = Math.min(m - 1, Math.max(0, (ox + 0.5) * scale - 0.5));
      const x1 = Math.floor(sx), x2 = Math.min(x1 + 1, m - 1), fx = sx - x1;
      for (let c = 0; c < 3; c++) {
        const a = red[(y1 * m + x1) * 3 + c], b = red[(y1 * m + x2) * 3 + c];
        const d = red[(y2 * m + x1) * 3 + c], e = red[(y2 * m + x2) * 3 + c];
        const v = (a * (1 - fx) + b * fx) * (1 - fy) + (d * (1 - fx) + e * fx) * fy;
        out[c * plane + oy * size + ox] = (v / 255 - mean[c]) / std[c];
      }
    }
  }
  return out;
}

// 테스트용 무늬 사진(파이썬 테스트와 같은 공식)
export function testPattern(W: number, H: number): Uint8Array {
  const a = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = (y * W + x) * 4;
    a[p] = (x * 7 + y * 13) % 256;
    a[p + 1] = ((x * 3) ^ (y * 5)) % 256;
    a[p + 2] = (x * y) % 256;
    a[p + 3] = 255;
  }
  return a;
}
