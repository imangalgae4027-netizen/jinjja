// errors.ts — 앱 화면(자바스크립트)에서 난 오류를 기록하고, 앱이 통째로 꺼지지 않게 해요.
// 기록은 이 휴대폰 안(js-errors.json)에만 남고, 사용자가 '원인 보내기'를 누를 때만 밖으로 나가요.
import * as store from './store';

const FILE = 'js-errors.json';
type Rec = { t: number; where: string; msg: string };

let fatalListener: ((msg: string) => void) | null = null;

export function onFatal(l: ((msg: string) => void) | null) {
  fatalListener = l;
}

export function describe(e: unknown): string {
  if (e instanceof Error) return `${e.name}: ${e.message}\n${String(e.stack ?? '').slice(0, 2500)}`;
  try { return typeof e === 'string' ? e : JSON.stringify(e); } catch { return String(e); }
}

export function record(where: string, e: unknown): string {
  const msg = describe(e);
  try {
    const list = store.readJson<Rec[]>(FILE) ?? [];
    list.unshift({ t: Date.now(), where, msg: msg.slice(0, 3000) });
    store.writeJson(FILE, list.slice(0, 10));
  } catch { /* 기록하지 못해도 계속해요 */ }
  return msg;
}

export function jsErrorsSince(since: number): Rec[] {
  const list = store.readJson<Rec[]>(FILE) ?? [];
  return Array.isArray(list) ? list.filter(x => x && x.t > since) : [];
}

// 처리하지 못한 오류가 나도 앱을 끄지 않고 '다시 불러오기' 화면을 보여 줘요(화면이 아직 없으면 원래대로 해요).
export function installGlobalHandler() {
  const eu = (globalThis as { ErrorUtils?: { getGlobalHandler?: () => (e: unknown, fatal?: boolean) => void; setGlobalHandler?: (h: (e: unknown, fatal?: boolean) => void) => void } }).ErrorUtils;
  if (!eu?.setGlobalHandler) return;
  const prev = eu.getGlobalHandler?.();
  eu.setGlobalHandler((e: unknown, fatal?: boolean) => {
    const msg = record(fatal ? 'fatal' : 'error', e);
    if (!fatal) return;
    if (fatalListener) { fatalListener(msg); return; }
    prev?.(e, fatal);
  });
}

// 기다리지 않는 작업(타이머 등)에서 난 오류는 기록만 하고 넘어가요.
export function safely(where: string, f: () => void) {
  try { f(); } catch (e) { record(where, e); }
}
