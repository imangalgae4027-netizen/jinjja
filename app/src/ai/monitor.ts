// monitor.ts — 안드로이드 '자동 살펴보기' 켜기·끄기, 알림 기록
// 켜는 순서: ① 알림 허용 ② 사용 정보 접근(어떤 앱이 떠 있는지) ③ AI 모델 준비 ④ 화면 녹화 허락(매번)
import { PermissionsAndroid, Platform } from 'react-native';
import { Native, type MonitorState } from '../../modules/jinjja-native';
import { rulesForNative } from '../core/scam';
import { currentHead, syncFromMonitor } from './learn';
import { getModelState } from './models';
import * as store from './store';

export const TARGET_APPS: { pkg: string; name: string; on: boolean }[] = [
  { pkg: 'com.google.android.youtube', name: '유튜브', on: true },
  { pkg: 'com.instagram.android', name: '인스타그램', on: true },
  { pkg: 'com.facebook.katana', name: '페이스북', on: true },
  { pkg: 'com.zhiliaoapp.musically', name: '틱톡', on: true },
  { pkg: 'com.ss.android.ugc.trill', name: '틱톡', on: true },
  { pkg: 'com.nhn.android.band', name: '밴드', on: true },
  { pkg: 'com.kakao.story', name: '카카오스토리', on: false },
  { pkg: 'com.nhn.android.search', name: '네이버', on: false },
];

export const monitorAvailable = Platform.OS === 'android' && !!Native && (() => { try { return Native!.monitorSupported(); } catch { return false; } })();

export function writeConfig() {
  const apps = TARGET_APPS.filter(a => a.on);
  store.writeJson('config.json', {
    targets: apps.map(a => a.pkg),
    names: Object.fromEntries(TARGET_APPS.map(a => [a.pkg, a.name])),
    intervalMs: 3000,    // 3초에 한 번까지만
    sameScene: 10,       // 장면 지문이 10비트 이하로 다르면 같은 장면(건너뛰기)
    consecutive: 2,      // 1분 30초 안에 '강하게 의심' 장면이 2번 나와야 알림
    cooldownMs: 90_000,  // 알림 사이 최소 1분 30초
    minBattery: 20,      // 충전 중이 아니고 배터리 20% 미만이면 쉬어요
    ocr: true,
    ...rulesForNative(),
  });
}

export type StartResult = 'ok' | 'notifications' | 'usage' | 'model' | 'denied' | 'unsupported';

export async function startMonitoring(): Promise<StartResult> {
  if (!monitorAvailable || !Native) return 'unsupported';
  if (Platform.OS === 'android' && Number(Platform.Version) >= 33) {
    const r = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
    if (r !== PermissionsAndroid.RESULTS.GRANTED) return 'notifications';
  }
  if (!Native.usageAccessGranted()) return 'usage';
  if (!getModelState().ready || !currentHead()) return 'model';
  writeConfig();
  try {
    return (await Native.startMonitor()) ? 'ok' : 'denied';
  } catch {
    return 'denied';
  }
}

export function stopMonitoring() {
  try { Native?.stopMonitor(); } catch { /* 이미 꺼져 있어요 */ }
}

export function monitorState(): MonitorState {
  try { return Native ? Native.monitorState() : { running: false, reason: '', since: 0, scans: 0, alerts: 0 }; } catch { return { running: false, reason: '', since: 0, scans: 0, alerts: 0 }; }
}

export function openUsageSettings() {
  try { Native?.openUsageAccessSettings(); } catch { /* 설정을 열지 못했어요 */ }
}

export interface Alert {
  id: string;
  t: number;
  app: string;
  name: string;
  score: number;
  labels: string[];
  scam: string[];
  danger: boolean;
  thumb: string; // 미리보기 사진 주소(file://)
  title: string;
  text: string;
  fb: 0 | 1 | null;
}

export function readAlerts(): Alert[] {
  if (!Native) return [];
  let text = '';
  try { text = Native.readAlerts(); } catch { return []; }
  const base = (() => { try { return Native!.dataDir(); } catch { return ''; } })();
  const out: Alert[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const j = JSON.parse(line);
      out.push({
        id: String(j.id), t: Number(j.t) || 0, app: String(j.app ?? ''), name: String(j.name ?? ''), score: Number(j.score) || 0,
        labels: Array.isArray(j.labels) ? j.labels.map(String) : [], scam: Array.isArray(j.scam) ? j.scam.map(String) : [],
        danger: !!j.danger, thumb: j.thumb ? base + String(j.thumb) : '', title: String(j.title ?? ''), text: String(j.text ?? ''),
        fb: j.fb === 0 || j.fb === 1 ? j.fb : null,
      });
    } catch { /* 깨진 줄은 건너뛰어요 */ }
  }
  return out.sort((a, b) => b.t - a.t);
}

export async function alertFeedback(id: string, y: 0 | 1): Promise<boolean> {
  if (!Native) return false;
  const ok = await Native.feedback(id, y);
  if (ok) syncFromMonitor();
  return ok;
}

export function clearAlerts() {
  try { Native?.clearAlerts(); } catch { /* 이미 비어 있어요 */ }
}
