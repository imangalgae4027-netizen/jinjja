// manifest.ts — 최신 모델 안내서(manifest.json)를 읽고 검사해요.
// 학습 파이프라인(learn/)이 GitHub 릴리스에 올리는 파일이에요. 앱은 이걸 보고
// 큰 AI 모델(백본)이나 판정 머리가 바뀌었는지 확인한 뒤 필요한 것만 내려받아요.

export interface BackboneSpec {
  id: string;
  url: string;
  sha256: string;
  bytes: number;
  input: string;
  output: string;
  size: number;
  mean: number[];
  std: number[];
  dim: number;
  // 정해진 무늬 사진(무늬 1)의 요약값. 휴대폰의 AI 엔진이 모델을 만든 컴퓨터와 같게 계산하는지 스스로 점검할 때 써요.
  check?: { pattern: 1; embed: number[] };
}

export interface Manifest {
  format: 1;
  version: string;
  created: string;
  backbone: BackboneSpec;
  head: { url: string; sha256: string; bytes: number; version: string };
  notes: string;
}

const HEX64 = /^[0-9a-f]{64}$/;
const isHttps = (u: unknown) => typeof u === 'string' && /^https:\/\/[^\s]+$/.test(u);
const nums3 = (a: unknown) => Array.isArray(a) && a.length === 3 && a.every(x => typeof x === 'number' && Number.isFinite(x));

export function parseManifest(json: unknown): Manifest {
  const j = json as Record<string, any>;
  if (!j || j.format !== 1) throw new Error('모델 안내서 형식이 맞지 않아요.');
  const b = j.backbone ?? {};
  const h = j.head ?? {};
  const bad = (what: string) => { throw new Error(`모델 안내서의 ${what} 값이 이상해요.`); };
  if (typeof b.id !== 'string' || !b.id) bad('백본 이름');
  if (!isHttps(b.url)) bad('백본 주소');
  if (typeof b.sha256 !== 'string' || !HEX64.test(b.sha256)) bad('백본 확인값');
  if (!Number.isInteger(b.bytes) || b.bytes < 1000 || b.bytes > 400_000_000) bad('백본 크기');
  if (typeof b.input !== 'string' || typeof b.output !== 'string') bad('백본 입출력 이름');
  if (!Number.isInteger(b.size) || b.size < 32 || b.size > 1024) bad('입력 크기');
  if (!nums3(b.mean) || !nums3(b.std) || b.std.some((v: number) => v <= 0)) bad('정규화');
  if (!Number.isInteger(b.dim) || b.dim < 4 || b.dim > 4096) bad('요약값 길이');
  if (!isHttps(h.url)) bad('판정 머리 주소');
  if (typeof h.sha256 !== 'string' || !HEX64.test(h.sha256)) bad('판정 머리 확인값');
  if (!Number.isInteger(h.bytes) || h.bytes < 10 || h.bytes > 20_000_000) bad('판정 머리 크기');
  // 점검 자료는 없어도 돼요(예전 안내서). 있으면 길이와 숫자를 확인하고, 이상하면 버려요(모델은 그대로 써요).
  const c = b.check;
  const check = c && c.pattern === 1 && Array.isArray(c.embed) && c.embed.length === b.dim && c.embed.every((x: unknown) => typeof x === 'number' && Number.isFinite(x))
    ? { pattern: 1 as const, embed: c.embed as number[] }
    : undefined;
  return {
    format: 1,
    version: String(j.version ?? ''),
    created: String(j.created ?? ''),
    backbone: { id: b.id, url: b.url, sha256: b.sha256, bytes: b.bytes, input: b.input, output: b.output, size: b.size, mean: b.mean, std: b.std, dim: b.dim, ...(check ? { check } : {}) },
    head: { url: h.url, sha256: h.sha256, bytes: h.bytes, version: String(h.version ?? j.version ?? '') },
    notes: String(j.notes ?? ''),
  };
}

export type UpdatePlan = { backbone: boolean; head: boolean };

export function planUpdate(local: Manifest | null, remote: Manifest): UpdatePlan {
  if (!local) return { backbone: true, head: true };
  const backbone = local.backbone.sha256 !== remote.backbone.sha256;
  return { backbone, head: backbone || local.head.sha256 !== remote.head.sha256 };
}

export function mb(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1_000_000))}MB`;
}
