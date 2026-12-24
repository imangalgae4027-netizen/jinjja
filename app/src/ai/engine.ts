// engine.ts — 이 휴대폰에서 AI 엔진이 제대로 도는지 점검해요(사진이나 화면은 쓰지 않아요).
//   설치 뒤 한 번, 새 모델이 온 뒤 한 번: 정해진 무늬 사진을 AI 엔진에 넣어 보고,
//   모델을 만든 컴퓨터의 계산 결과와 같은지 봐요. 결과는 AI 모델 카드와 '원인 보내기' 글에 나와요.
import Constants from 'expo-constants';
import { Native } from '../../modules/jinjja-native';
import { getModelState } from './models';
import * as store from './store';

// ok: AI 모델 계산과 사진 열기가 됨, ocr: 글자 읽기 결과('ok' 또는 이유)
export interface EngineCheck { key: string; ok: boolean; ms: number; cos: number; error: string; ocr?: string; photo?: string; t: number }

const FILE = 'engine-check.json';
let running = false;

export function lastEngineCheck(): EngineCheck | null {
  try { return store.readJson<EngineCheck>(FILE); } catch { return null; }
}

export async function checkEngineOnce(force = false): Promise<EngineCheck | null> {
  if (!Native?.checkEngine || running) return lastEngineCheck();
  const m = getModelState();
  if (!m.ready) return lastEngineCheck();
  const key = `${Constants.expoConfig?.version ?? ''}|${m.backbone}|${m.version}`;
  const last = lastEngineCheck();
  if (!force && last && last.key === key) return last;
  running = true;
  let res: EngineCheck;
  try {
    const r = await Native.checkEngine();
    res = { key, ok: !!r.ok, ms: Number(r.ms) || 0, cos: Number(r.cos), error: String(r.error ?? ''), ocr: String(r.ocr ?? ''), photo: String(r.photo ?? ''), t: Date.now() };
  } catch (e) {
    res = { key, ok: false, ms: 0, cos: -1, error: String((e as Error)?.message ?? e), t: Date.now() };
  } finally {
    running = false;
  }
  store.writeJson(FILE, res);
  return res;
}

export function engineCheckLine(c: EngineCheck | null): string {
  if (!c) return '';
  const ocr = c.ocr === 'ok' ? ' · 글자 읽기 통과' : c.ocr ? ` · 글자 읽기 문제(${c.ocr.slice(0, 60)})` : '';
  if (c.ok) return `이 휴대폰 점검: 통과 · ${(c.ms / 1000).toFixed(1)}초${c.cos > 0 ? ` · 일치 ${c.cos.toFixed(4)}` : ''}${ocr}`;
  return `이 휴대폰 점검: 문제가 있어요 (${c.error.slice(0, 120)})${ocr}`;
}
