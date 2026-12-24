// models.ts — 폰 안 AI 모델 받기·업데이트 (무료: GitHub 릴리스에서 받아요)
//   EXPO_PUBLIC_MODEL_URL = https://github.com/<주인>/<저장소>/releases/latest/download/manifest.json
// 큰 백본은 와이파이일 때 자동으로, 데이터 요금이 드는 연결이면 버튼을 눌렀을 때만 받아요.
// 작은 판정 머리(수백 KB)는 새 버전이 나오면 바로 받아요. 받은 파일은 확인값(SHA-256)을 꼭 맞춰 봐요.
import { File } from 'expo-file-system';
import * as Network from 'expo-network';
import { Native } from '../../modules/jinjja-native';
import { parseHead, type Head } from '../core/head';
import { parseManifest, planUpdate, type Manifest, type UpdatePlan } from '../core/manifest';
import * as store from './store';

export const MODEL_URL = (process.env.EXPO_PUBLIC_MODEL_URL ?? '').trim();
const CHECK_EVERY_MS = 2 * 86400_000;

export interface ModelState {
  ready: boolean;          // 장면을 살펴볼 수 있어요
  version: string;
  backbone: string;
  head: Head | null;       // 전역 판정 머리
  pending: { manifest: Manifest; plan: UpdatePlan } | null; // 받아야 할 새 버전
  busy: string;            // 지금 하는 일(받는 중 …%)
  error: string;
}

let state: ModelState = { ready: false, version: '', backbone: '', head: null, pending: null, busy: '', error: '' };
const listeners = new Set<(s: ModelState) => void>();
const set = (patch: Partial<ModelState>) => { state = { ...state, ...patch }; listeners.forEach(l => l(state)); };

export const getModelState = () => state;
export function onModelState(l: (s: ModelState) => void): () => void { listeners.add(l); return () => { listeners.delete(l); }; }

function localManifest(): Manifest | null {
  try { return parseManifest(store.readJson('manifest.json')); } catch { return null; }
}

// 이미 받아 둔 모델을 불러와요.
export async function loadLocal(): Promise<ModelState> {
  if (!Native) { set({ error: '' }); return state; }
  const m = localManifest();
  let head: Head | null = null;
  try { head = parseHead(store.readJson('global-head.json')); } catch { head = null; }
  let ready = false;
  if (m && head && head.dim === m.backbone.dim) {
    try { ready = (await Native.loadModel()).ok; } catch { ready = false; }
  }
  set({ ready, head: ready ? head : null, version: ready ? head!.version : '', backbone: m?.backbone.id ?? '', error: '' });
  return state;
}

async function fetchManifest(): Promise<Manifest> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 20_000);
  try {
    const r = await fetch(MODEL_URL, { signal: ctl.signal, headers: { accept: 'application/json' } });
    if (!r.ok) throw new Error(r.status === 404 ? '아직 배포된 모델이 없어요.' : `모델 안내서를 받지 못했어요(${r.status}).`);
    return parseManifest(await r.json());
  } finally {
    clearTimeout(t);
  }
}

async function onWifi(): Promise<boolean> {
  try { return (await Network.getNetworkStateAsync()).type === Network.NetworkStateType.WIFI; } catch { return false; }
}

// 새 버전이 있는지 보고, 받을 수 있으면 받아요. force: 버튼을 누른 경우(데이터 요금이 들어도 받기)
export async function checkForUpdate({ force = false, auto = false } = {}): Promise<ModelState> {
  if (!Native || !MODEL_URL || state.busy) return state;
  const last = Number(store.readText('last-check.txt') || 0);
  if (auto && Date.now() - last < CHECK_EVERY_MS && state.ready) return state;
  set({ busy: '새 모델 확인 중', error: '' });
  try {
    const remote = await fetchManifest();
    store.writeText('last-check.txt', String(Date.now()));
    const plan = planUpdate(localManifest(), remote);
    if (!plan.backbone && !plan.head) { set({ busy: '', pending: null }); return state; }
    if (plan.backbone && !force && !(await onWifi())) {
      set({ busy: '', pending: { manifest: remote, plan } }); // 와이파이가 아니면 버튼을 기다려요
      return state;
    }
    await install(remote, plan);
  } catch (e) {
    set({ busy: '', error: e instanceof Error ? e.message : '모델을 받지 못했어요.' });
  }
  return state;
}

async function downloadChecked(url: string, sha256: string, name: string, onProgress?: (p: number) => void): Promise<File> {
  const d = store.dir();
  if (!d) throw new Error('저장할 곳이 없어요.');
  const tmp = new File(d, `${name}.download`);
  try { if (tmp.exists) tmp.delete(); } catch { /* 없어도 괜찮아요 */ }
  const f = await File.downloadFileAsync(url, tmp, {
    idempotent: true,
    onProgress: p => { if (p.totalBytes > 0) onProgress?.(p.bytesWritten / p.totalBytes); },
  });
  const got = (await f.digest('SHA-256')).toLowerCase();
  if (got !== sha256.toLowerCase()) {
    try { f.delete(); } catch { /* 지우지 못해도 괜찮아요 */ }
    throw new Error('받은 파일이 깨졌어요. 다시 받아 주세요.');
  }
  const dest = new File(d, name);
  f.moveSync(dest, { overwrite: true });
  return dest;
}

// 백본 사양(model.json): AI 엔진이 이 파일을 읽어요. 내용이 같으면 다시 쓰지 않아요
// (파일이 바뀌면 엔진이 '새 모델'로 보고 처음 방식부터 다시 해요).
function writeSpec(remote: Manifest) {
  const b = remote.backbone;
  const text = JSON.stringify({ id: b.id, input: b.input, output: b.output, size: b.size, mean: b.mean, std: b.std, dim: b.dim, ...(b.check ? { check: b.check } : {}) });
  if (store.readText('model.json') !== text) store.writeText('model.json', text);
}

async function install(remote: Manifest, plan: UpdatePlan) {
  const pct = (what: string) => (p: number) => set({ busy: `${what} ${Math.round(p * 100)}%` });
  let head: Head | null = state.head;
  if (plan.head) {
    set({ busy: '판정 모델 받는 중' });
    const hf = await downloadChecked(remote.head.url, remote.head.sha256, 'global-head.next.json');
    head = parseHead(JSON.parse(hf.textSync()));
    if (head.dim !== remote.backbone.dim) throw new Error('판정 모델과 AI 모델의 크기가 맞지 않아요.');
  }
  if (plan.backbone) {
    set({ busy: 'AI 모델 받는 중 0%' });
    await downloadChecked(remote.backbone.url, remote.backbone.sha256, 'model.onnx', pct('AI 모델 받는 중'));
    writeSpec(remote);
  } else {
    // 백본은 그대로지만 사양에 새 점검 자료가 생겼으면 사양 파일만 고쳐요(같으면 건드리지 않아요).
    writeSpec(remote);
  }
  if (plan.head) {
    const next = store.file('global-head.next.json');
    const cur = store.file('global-head.json');
    if (next && cur) next.moveSync(cur, { overwrite: true });
  }
  store.writeJson('manifest.json', remote);
  set({ busy: '', pending: null });
  await loadLocal();
}

// 버튼: '지금 받기'
export async function installPending(): Promise<ModelState> {
  const p = state.pending;
  if (!p || state.busy) return state;
  try { await install(p.manifest, p.plan); } catch (e) { set({ busy: '', error: e instanceof Error ? e.message : '모델을 받지 못했어요.' }); }
  return state;
}
