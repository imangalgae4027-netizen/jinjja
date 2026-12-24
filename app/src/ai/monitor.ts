// monitor.ts — 안드로이드 '항상 살펴보기'(접근성 서비스) 켜기·끄기, 화면 표시, 알림 기록
// 켜는 순서: ① 알림 허용(없어도 표시는 돼요) ② AI 모델 준비 ③ 휴대폰 설정 → 접근성에서 '진짜일까 자동 살펴보기' 켜기(한 번만)
// 한 번 켜 두면 잠금을 풀어도, 휴대폰을 다시 켜도 계속 살펴봐요.
import { PermissionsAndroid, Platform } from 'react-native';
import { Native, type MonitorState } from '../../modules/jinjja-native';
import { rulesForNative } from '../core/scam';
import { currentHead, syncFromMonitor } from './learn';
import { getModelState } from './models';
import * as store from './store';

// 알림에 앱 이름을 쉽게 보여 주려고 써요. 여기에 없는 앱도 모두 살펴봐요.
export const APP_NAMES: Record<string, string> = {
  'com.google.android.youtube': '유튜브',
  'com.instagram.android': '인스타그램',
  'com.facebook.katana': '페이스북',
  'com.zhiliaoapp.musically': '틱톡',
  'com.ss.android.ugc.trill': '틱톡',
  'com.zhiliaoapp.musically.go': '틱톡 라이트',
  'com.nhn.android.band': '밴드',
  'com.kakao.talk': '카카오톡',
  'com.kakao.story': '카카오스토리',
  'com.nhn.android.search': '네이버',
  'com.android.chrome': '크롬',
  'com.sec.android.app.sbrowser': '삼성 인터넷',
  'com.twitter.android': 'X(트위터)',
  'com.instagram.barcelona': '스레드',
  'com.google.android.apps.photos': '구글 포토',
  'com.sec.android.gallery3d': '갤러리',
};

// 살펴보지 않고 쉬는 앱(설정·키보드처럼 사진·영상과 상관없는 화면). 홈 화면과 이 앱은 휴대폰에서 알아서 빼요.
export const SKIP_APPS = ['com.android.settings', 'com.samsung.android.honeyboard', 'com.google.android.inputmethod.latin'];

const PREFS = 'monitor-prefs.json';
type Prefs = { badge?: boolean };

export function badgeOn(): boolean {
  return store.readJson<Prefs>(PREFS)?.badge !== false;
}

export function setBadge(on: boolean) {
  store.writeJson(PREFS, { ...(store.readJson<Prefs>(PREFS) ?? {}), badge: on });
  writeConfig();
}

export const monitorAvailable = Platform.OS === 'android' && !!Native && (() => { try { return Native!.monitorSupported(); } catch { return false; } })();

export function writeConfig() {
  if (!monitorAvailable) return;
  store.writeJson('config.json', {
    allApps: true,       // 모든 앱에서 살펴봐요
    exclude: SKIP_APPS,
    names: APP_NAMES,
    badge: badgeOn(),    // 화면 구석 표시
    intervalMs: 3000,    // 보통 3초에 한 번 화면을 봐요(바뀐 게 없거나 느린 기기·절전·발열 때는 더 천천히)
    sameScene: 10,       // 장면 지문이 10비트 이하로 다르면 멈춘 화면(다시 살펴보지 않아요)
    bigScene: 20,        // 장면 지문이 20비트 넘게 달라지면 새 장면(다음 영상)으로 보고 다시 살펴봐요
    recheckMs: 12_000,   // 같은 영상은 12초에 한 번만 다시 살펴봐요
    ocrEveryMs: 15_000,  // 화면 글자 읽기는 새 장면일 때, 15초에 한 번까지만
    consecutive: 2,      // 1분 30초 안에 '강하게 의심' 장면이 2번 나와야 알림
    cooldownMs: 90_000,  // 알림 사이 최소 1분 30초
    minBattery: 15,      // 충전 중이 아니고 배터리 15% 미만이면 쉬어요
    ocr: true,
    ...rulesForNative(),
  });
}

export type StartResult = 'ok' | 'model' | 'access' | 'unsupported';

// 켜기 버튼: 'access'면 안내를 보여 준 뒤 접근성 설정을 열어요.
export async function startMonitoring(): Promise<StartResult> {
  if (!monitorAvailable || !Native) return 'unsupported';
  if (Number(Platform.Version) >= 33) {
    try { await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS); } catch { /* 알림 없이도 표시는 돼요 */ }
  }
  writeConfig();
  let on = false;
  try { on = Native.watchEnabled(); } catch { on = false; }
  if (!on) return 'access';
  // 켜져 있어도 모델이 없으면 화면 구석에 'AI 모델을 받아 주세요'가 떠요.
  return getModelState().ready && currentHead() ? 'ok' : 'model';
}

export async function notificationsAllowed(): Promise<boolean> {
  if (Platform.OS !== 'android' || Number(Platform.Version) < 33) return true;
  try { return await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS); } catch { return true; }
}

export function openWatchSettings(): boolean {
  try { return !!Native?.openWatchSettings(); } catch { return false; }
}

export function stopMonitoring() {
  try { Native?.stopWatch(); } catch { /* 이미 꺼져 있어요 */ }
}

const OFF: MonitorState = { running: false, enabled: false, reason: '', since: 0, scans: 0, alerts: 0 };

export function monitorState(): MonitorState {
  try { return Native ? { ...OFF, ...Native.monitorState() } : OFF; } catch { return OFF; }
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
