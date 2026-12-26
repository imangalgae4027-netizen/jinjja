// monitor.ts — 안드로이드 '항상 살펴보기'(접근성 서비스) 켜기·끄기, 화면 표시, 알림 기록
// 켜는 순서: ① 안내 동의(처음 한 번) ② 알림 허용(없어도 표시는 돼요) ③ 휴대폰 설정 → 접근성에서 '진짜일까 자동 살펴보기' 켜기
// AI 모델은 따로 받아요(와이파이면 저절로). 모델이 없으면 화면 구석에 'AI 모델을 받아 주세요'가 떠요.
// 한 번 켜 두면 잠금을 풀어도, 휴대폰을 다시 켜도 계속 살펴봐요. 살펴보기는 앱과 다른 프로세스에서 돌아요.
import { PermissionsAndroid, Platform } from 'react-native';
import { Native, type EngineState, type InstallInfo, type MonitorState } from '../../modules/jinjja-native';
import { engineCheckLine, lastEngineCheck } from './engine';
import { rulesForNative } from '../core/scam';
import { jsErrorsSince } from './errors';
import { syncFromMonitor, syncHead } from './learn';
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

// 영상만 나오는 앱: 화면 일부(위아래 제목 띠가 있는 편집 영상)여도 첫 장면부터 영상 판정으로 봐요.
// 다른 앱의 화면 일부는 사진인지 영상인지 다음 화면을 보고 정해요(Rules.kt의 DEFAULT_VIDEO_APPS와 같아요).
export const VIDEO_APPS = [
  'com.zhiliaoapp.musically', 'com.ss.android.ugc.trill', 'com.zhiliaoapp.musically.go',
  'com.google.android.youtube', 'com.google.android.apps.youtube.kids',
];

// 살펴보지 않고 쉬는 앱(설정·키보드처럼 사진·영상과 상관없는 화면). 홈 화면과 이 앱은 휴대폰에서 알아서 빼요.
export const SKIP_APPS = ['com.android.settings', 'com.samsung.android.honeyboard', 'com.google.android.inputmethod.latin'];

const PREFS = 'monitor-prefs.json';
type Prefs = { badge?: boolean; big?: boolean };

export function badgeOn(): boolean {
  return store.readJson<Prefs>(PREFS)?.badge !== false;
}

export function setBadge(on: boolean) {
  store.writeJson(PREFS, { ...(store.readJson<Prefs>(PREFS) ?? {}), badge: on });
  writeConfig();
}

// 화면 구석 표시를 크게(글씨 1.35배). 눈이 불편한 분을 위해서요.
export function badgeBig(): boolean {
  return store.readJson<Prefs>(PREFS)?.big === true;
}

export function setBadgeBig(on: boolean) {
  store.writeJson(PREFS, { ...(store.readJson<Prefs>(PREFS) ?? {}), big: on });
  writeConfig();
}

// 빠른 설정(알림창)에 '진짜일까' 타일을 추가해 달라고 휴대폰에 부탁해요. 돌려주는 값은 사람이 읽을 안내예요.
export async function addQuickTile(): Promise<{ ok: boolean; text: string }> {
  const manual = "화면 위에서 알림창을 두 번 내린 뒤 연필(편집) 단추를 누르고, '진짜일까'를 위로 끌어다 놓아 주세요.";
  let r = 'manual';
  try { r = (await Native?.addTile?.()) ?? 'manual'; } catch { r = 'manual'; }
  if (r === 'added') return { ok: true, text: '추가했어요. 알림창을 내리면 바로 켜고 끌 수 있어요.' };
  if (r === 'already') return { ok: true, text: '이미 추가돼 있어요. 알림창을 내리면 보여요.' };
  if (r === 'no') return { ok: false, text: '추가하지 않았어요. 언제든 다시 누를 수 있어요.' };
  return { ok: false, text: manual };
}

export const monitorAvailable = Platform.OS === 'android' && !!Native && (() => { try { return Native!.monitorSupported(); } catch { return false; } })();

export function writeConfig() {
  if (!monitorAvailable) return;
  store.writeJson('config.json', {
    allApps: true,       // 모든 앱에서 살펴봐요
    exclude: SKIP_APPS,
    names: APP_NAMES,
    videoApps: VIDEO_APPS, // 영상만 나오는 앱(첫 장면부터 영상 판정)
    stillMs: 900,        // 다른 앱의 화면 일부: 0.9초 넘게 그대로면 사진으로 보고 사진 판정 점수를 보여요
    badge: badgeOn(),    // 화면 구석 표시
    badgeBig: badgeBig(), // 표시를 크게
    intervalMs: 1200,    // 1.2초에 한 번 화면을 봐요(가벼운 일). 새 영상을 빨리 알아채려고요. 바뀐 게 없거나 절전·발열 때는 더 천천히
    sameScene: 10,       // 장면 지문이 10비트 이하로 다르면 멈춘 화면(다시 살펴보지 않아요)
    bigScene: 20,        // 장면 지문이 20비트 넘게 달라지면 새 장면(다음 영상)으로 보고 바로 살펴봐요
    burst: 3,            // 새 영상은 장면 3개를 잇달아 보고, 그 평균으로 판단해요
    recheckMs: 8_000,    // 그 뒤 같은 영상은 8초에 한 번만 다시 살펴봐요(계산이 느린 휴대폰은 더 드물게)
    ocrEveryMs: 6_000,   // 화면 글자 읽기(AI 표시·워터마크)는 새 영상마다, 6초에 한 번까지만
    consecutive: 2,      // 한 영상의 장면 2개 이상을 모은 점수가 '강하게 의심'이어야 알림
    cooldownMs: 90_000,  // 알림 사이 최소 1분 30초
    minBattery: 15,      // 충전 중이 아니고 배터리 15% 미만이면 쉬어요
    ocr: true,
    ...rulesForNative(),
  });
}

// 켜기 버튼을 눌렀을 때 다음에 할 일
//  ok: 이미 돌고 있어요  consent: 안내 화면(처음 한 번)  access: 접근성 설정을 열었어요
//  stuck: 접근성은 켜져 있는데 멈춰 있어요(앱이 꺼진 뒤 안드로이드가 멈춰 둠) → 껐다 켜기 안내
//  unsupported: 안드로이드 10 이하
export type StartResult = 'ok' | 'consent' | 'access' | 'stuck' | 'unsupported';

const CONSENT = 'consent.json';

// 구글 플레이 규칙: 접근성을 켜기 전에 따로 된 화면에서 무엇을 보는지 알리고 동의를 받아요(한 번만).
export function consented(): boolean {
  return !!store.readJson<{ v?: number }>(CONSENT)?.v;
}

export function giveConsent() {
  store.writeJson(CONSENT, { v: 1, t: Date.now() });
}

// 설정 화면 위에 잠깐 뜨는 안내(무엇을 누르면 되는지)
export const GUIDE_ON = "'설치된 앱'에서 '진짜일까 자동 살펴보기'를 눌러 켜 주세요";
export const GUIDE_RESTART = "'진짜일까 자동 살펴보기'를 껐다가 다시 켜 주세요";
export const GUIDE_RESTRICTED = "오른쪽 위 ⋮ → '제한된 설정 허용'을 눌러 주세요";

export function openWatchSettings(guide: string = GUIDE_ON): boolean {
  try { return !!Native?.openWatchSettings(guide); } catch { return false; }
}

export function openAppInfo(): boolean {
  try { return !!Native?.openAppInfo?.(GUIDE_RESTRICTED); } catch { return false; }
}

export function installInfo(): InstallInfo | null {
  try { return Native?.installInfo?.() ?? null; } catch { return null; }
}

// APK로 설치한 안드로이드 13 이상은 접근성을 켤 때 '제한된 설정' 창이 나올 수 있어요(플레이 스토어로 깔면 안 나와요).
export function restrictedLikely(): boolean {
  const i = installInfo();
  return !!i && i.sdk >= 33 && i.sideloaded;
}

async function askNotifications() {
  if (Platform.OS === 'android' && Number(Platform.Version) >= 33) {
    try { await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS); } catch { /* 알림 없이도 표시는 돼요 */ }
  }
}

// 켜기 버튼: 필요한 것을 차례로(알림 허용 → 설정 → 접근성 화면 열기) 해요.
export async function startMonitoring(): Promise<StartResult> {
  if (!monitorAvailable || !Native) return 'unsupported';
  if (!consented()) return 'consent';
  await askNotifications();
  writeConfig();
  syncHead(); // 모델이 있으면 판정 기준(head.json)을 바로 써 둬요.
  // 앱에서 꺼 둔(쉬는) 살펴보기를 깨워요. 접근성은 처음 한 번만 켜면 되고, 그다음부터는 설정에 안 가도 돼요.
  try { Native.startWatch?.(); } catch { /* 예전 앱이면 없어요 */ }
  const st = monitorState();
  if (st.running) return 'ok';
  if (st.enabled) return 'stuck';
  openWatchSettings(GUIDE_ON);
  return 'access';
}

export async function notificationsAllowed(): Promise<boolean> {
  if (Platform.OS !== 'android' || Number(Platform.Version) < 33) return true;
  try { return await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS); } catch { return true; }
}

// 끄기: 접근성 스위치는 켠 채로 두고 살펴보기만 쉬어요(화면을 보지 않고 표시도 숨겨요).
// 다시 켤 때는 앱에서 '켜기'만 누르면 돼요. 완전히 끄려면 휴대폰 설정 → 접근성에서 끄면 돼요.
export function stopMonitoring() {
  try { Native?.stopWatch(); } catch { /* 이미 꺼져 있어요 */ }
}

const OFF: MonitorState = { running: false, enabled: false, paused: false, reason: '', since: 0, scans: 0, alerts: 0 };

export function monitorState(): MonitorState {
  try { return Native ? { ...OFF, ...Native.monitorState() } : OFF; } catch { return OFF; }
}

// 앱이나 살펴보기가 문제로 끝난 기록(지난번에 확인한 뒤로). 사용자가 Claude에게 보내 고칠 수 있게 보여 줘요.
export interface Problem { t: number; process: string; reason: string; desc: string; trace?: string; rssKb?: number }
const SEEN = 'problems-seen.json';

export function newProblems(): Problem[] {
  const since = Number(store.readJson<{ t?: number }>(SEEN)?.t ?? 0);
  let native: Problem[] = [];
  try {
    const arr = Native?.problems ? (JSON.parse(Native.problems(since)) as Problem[]) : [];
    native = Array.isArray(arr) ? arr.filter(x => x && Number(x.t) > since) : [];
  } catch {
    native = [];
  }
  const js = jsErrorsSince(since).map(x => ({ t: x.t, process: 'app-js', reason: 'js', desc: `[${x.where}] ${x.msg}` }));
  return [...native, ...js].sort((a, b) => b.t - a.t).slice(0, 6);
}

export function markProblemsSeen() {
  store.writeJson(SEEN, { t: Date.now() });
}

const REASONS: Record<string, string> = {
  crash_log: '오류로 꺼짐', crash: '오류로 꺼짐', crash_native: '내부 오류로 꺼짐', anr: '응답 없음으로 꺼짐',
  low_memory: '메모리가 모자라 꺼짐', excessive_resource: '배터리·성능을 많이 써서 꺼짐', init_failure: '시작하다 꺼짐',
  js: '화면 오류',
};

export function problemText(list: Problem[], extra = ''): string {
  const i = installInfo();
  const e = engineState();
  const head = [
    `진짜일까 오류 보고 (${new Date().toISOString()})`,
    i ? `기기: ${i.device}, 안드로이드 SDK ${i.sdk}, 설치: ${i.installer || '알 수 없음'}` : '',
    e ? `AI 엔진: 방식 ${e.cfg}, 멈춤 ${e.fails}번${e.broken ? ', 쉬는 중' : ''}${e.ocrOff ? ', 글자 읽기 끔' : ''}${e.last ? `\n마지막: ${e.last.slice(0, 400)}` : ''}` : '',
    engineCheckLine(lastEngineCheck()),
    (() => { const m = monitorState(); return [m.engine ? `살펴보기 엔진 점검: ${m.engine}` : '', m.inferMs ? `살펴보기 속도: AI 계산 ${Math.round(m.inferMs)}ms, 새 영상 첫 표시 ${Math.round(m.sceneMs || 0)}ms` : '', m.model ? `살펴보기 마지막 문제: ${m.model}` : ''].filter(Boolean).join('\n'); })(),
  ];
  const body = list.map(x => {
    const mem = x.rssKb ? ` · 메모리 ${Math.round(x.rssKb / 1024)}MB` : '';
    const trace = x.trace ? `\n${String(x.trace).slice(0, 2500)}` : '';
    return `- ${new Date(x.t).toLocaleString()} · ${x.process} · ${REASONS[x.reason] ?? x.reason}${mem}\n${String(x.desc || '').slice(0, 3000)}${trace}`;
  });
  return [...head, extra, ...body].filter(Boolean).join('\n');
}

export function isEngineProblem(x: Problem): boolean {
  return x.process.endsWith(':engine') || x.process === 'engine';
}

export function problemLabel(x: Problem): string {
  const where = isEngineProblem(x) ? 'AI 엔진' : x.process.endsWith(':watch') || x.process === 'watch' ? '항상 살펴보기' : '앱';
  return `${where} · ${REASONS[x.reason] ?? '꺼짐'}`;
}

// AI 엔진: 휴대폰 사정으로 멈추면 다른 방식으로 다시 켜져요. 여러 번 멈추면 쉬어요(그래도 앱은 꺼지지 않아요).
export function engineState(): EngineState | null {
  try { return Native?.engineState ? Native.engineState() : null; } catch { return null; }
}

export async function resetEngine(): Promise<void> {
  try { await Native?.resetEngine?.(); } catch { /* 다음에 다시 해요 */ }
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
  why: string; // 왜 알렸는지 한 줄(1.4.5부터, 예전 알림은 비어 있어요)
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
        why: String(j.why ?? ''),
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
