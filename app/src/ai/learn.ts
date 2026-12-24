// learn.ts — 이 폰이 스스로 배우기 + (원하는 분만) 모두와 함께 배우기
//  1) 확실한 정답이 생기면(파일 기록, 플랫폼 AI 표시, 사용자가 알려 줌) 이 폰의 보정값을 다시 맞춰요.
//  2) 맞춘 결과(전역 + 보정값)를 head.json으로 써 두면 안드로이드 감시 서비스도 바로 같은 기준을 써요.
//  3) '익명 학습 참여'를 켠 경우에만, 사진이 아닌 요약값과 정답을 무료 서버(learn-server)로 보내요.
import { Native } from '../../modules/jinjja-native';
import { b64ToF32, bytesToB64, quantize } from '../core/b64';
import { l2norm, toNative, type Head } from '../core/head';
import { addExamples, deserialize, effective, emptyPersonal, fit, serialize, type Example, type Personal, type Source } from '../core/learner';
import { getModelState } from './models';
import * as store from './store';

export const LEARN_URL = (process.env.EXPO_PUBLIC_LEARN_URL ?? '').trim().replace(/\/$/, '');

type Settings = { contribute: boolean; install: string };

function randomId(): string {
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 24; i++) s += abc[Math.floor(Math.random() * abc.length)];
  return s;
}

export function settings(): Settings {
  const s = store.readJson<Partial<Settings>>('settings.json') ?? {};
  const out: Settings = { contribute: !!s.contribute, install: typeof s.install === 'string' && s.install.length >= 16 ? s.install : randomId() };
  if (out.install !== s.install) store.writeJson('settings.json', out);
  return out;
}

export function setContribute(on: boolean) {
  store.writeJson('settings.json', { ...settings(), contribute: on });
  if (!on) store.remove('contrib.json'); // 끄면 아직 안 보낸 것도 지워요
}

let personal: Personal | null = null;

function global(): Head | null {
  return getModelState().head;
}

function load(g: Head): Personal {
  if (!personal || personal.dim !== g.dim) personal = deserialize(store.readJson('personal.json'), g.dim);
  return personal;
}

// 실제로 쓰는 판정 머리를 만들고, 네이티브가 읽을 head.json으로 써 둬요.
export function currentHead(): ReturnType<typeof effective> | null {
  const g = global();
  if (!g) return null;
  let p = load(g);
  if (p.base !== g.version) {
    p = fit(g, p);
    personal = p;
    store.writeJson('personal.json', serialize(p));
  }
  const eff = effective(g, p);
  store.writeJson('head.json', toNative(eff));
  return eff;
}

// 모델이 준비되거나 새 버전으로 바뀌면 head.json을 바로 써 둬요.
// 안드로이드 감시 서비스는 이 파일이 있어야 살펴보기 시작해요(없으면 화면 구석에 'AI 모델을 받아 주세요').
let synced = '';
export function syncHead(): void {
  try {
    const g = global();
    if (!g) { synced = ''; return; }
    if (g.version === synced && store.file('head.json')?.exists) return;
    if (currentHead()) synced = g.version;
  } catch { /* 못 쓰면 다음에 모델 상태가 바뀔 때 다시 써요 */ }
}

export function learnedCount(): number {
  const g = global();
  return g ? load(g).buf.length : 0;
}

export function keyOf(e: Float32Array): string {
  const { q } = quantize(e);
  return bytesToB64(new Uint8Array(q.buffer, q.byteOffset, Math.min(24, q.length)));
}

// 확실한 정답 예시를 배워요. 새로 배운 수를 돌려줘요.
export function learn(xs: { e: Float32Array; y: 0 | 1; src: Source; key?: string }[]): number {
  const g = global();
  if (!g || !xs.length) return 0;
  const before = load(g);
  const examples: Example[] = xs.filter(x => x.e.length === g.dim).map(x => ({ e: x.e, y: x.y, src: x.src, t: Date.now(), key: x.key || keyOf(x.e) }));
  const next = addExamples(before, examples);
  if (next === before) return 0;
  personal = fit(g, next);
  store.writeJson('personal.json', serialize(personal));
  currentHead();
  queueContrib(examples, g);
  return next.learned - before.learned;
}

export function forgetAll() {
  const g = global();
  personal = g ? emptyPersonal(g.dim, g.version) : null;
  store.remove('personal.json');
  store.remove('contrib.json');
  currentHead();
}

// 안드로이드 감시 서비스가 모아 둔 예시(플랫폼 AI 표시, 알림의 '맞아요/아니에요')를 가져와 배워요.
export function syncFromMonitor(): number {
  if (!Native) return 0;
  let text = '';
  try { text = Native.takeQueue(); } catch { return 0; }
  const xs: { e: Float32Array; y: 0 | 1; src: Source; key?: string }[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const j = JSON.parse(line);
      if ((j.y !== 0 && j.y !== 1) || !['user', 'platform', 'meta', 'camera'].includes(j.src)) continue;
      xs.push({ e: l2norm(b64ToF32(String(j.e))), y: j.y, src: j.src, key: typeof j.key === 'string' ? j.key : undefined });
    } catch { /* 깨진 줄은 건너뛰어요 */ }
  }
  return learn(xs);
}

// ── 모두와 함께 배우기(익명) ─────────────────────────────────────────────
type ContribItem = { q: string; s: number; y: 0 | 1; src: Source };

function queueContrib(examples: Example[], g: Head) {
  if (!LEARN_URL || !settings().contribute) return;
  const cur = store.readJson<{ model: string; items: ContribItem[] }>('contrib.json');
  const items = cur && cur.model === g.backbone ? cur.items : [];
  for (const x of examples) {
    const { q, s } = quantize(x.e);
    items.push({ q: bytesToB64(new Uint8Array(q.buffer, q.byteOffset, q.byteLength)), s, y: x.y, src: x.src });
  }
  store.writeJson('contrib.json', { model: g.backbone, items: items.slice(-200) });
}

export async function flushContrib(): Promise<number> {
  if (!LEARN_URL || !settings().contribute) return 0;
  const cur = store.readJson<{ model: string; items: ContribItem[] }>('contrib.json');
  if (!cur || !cur.items.length) return 0;
  const batch = cur.items.slice(0, 20);
  try {
    const r = await fetch(`${LEARN_URL}/v1/contribute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ v: 1, install: settings().install, model: cur.model, items: batch }),
    });
    if (r.status === 200 || r.status === 400) {
      // 400(형식 오류)은 다시 보내도 같아서 버려요.
      store.writeJson('contrib.json', { model: cur.model, items: cur.items.slice(batch.length) });
      return r.status === 200 ? batch.length : 0;
    }
  } catch { /* 인터넷이 없으면 다음에 보내요 */ }
  return 0;
}
