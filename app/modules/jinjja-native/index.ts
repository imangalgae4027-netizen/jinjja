// 진짜일까 네이티브 모듈(안드로이드: Kotlin, 아이폰: Swift)을 자바스크립트에서 부르는 곳
// Expo Go처럼 모듈이 없는 곳에서는 null이라서, 앱은 '모델 없음'으로 동작해요.
import { requireOptionalNativeModule, type EventSubscription } from 'expo';

// running: 지금 돌고 있어요, enabled: 휴대폰 설정(접근성)에서 켜져 있어요
// enabled인데 running이 아니면: 켜는 중이거나, 앱이 멈춘 뒤 안드로이드가 살펴보기를 멈춰 둔 거예요.
// inferMs: AI 계산 한 번(평균), sceneMs: 새 영상이 보인 뒤 첫 표시까지(평균). 둘 다 밀리초, 아직 없으면 0
// paused: 앱에서 끈 상태(접근성은 켠 채로 쉬어요). 켜기를 누르면 설정에 가지 않고 바로 다시 살펴봐요.
export type MonitorState = { running: boolean; enabled: boolean; paused?: boolean; reason: string; since: number; scans: number; alerts: number; model?: string; engine?: string; inferMs?: number; sceneMs?: number };

export type InstallInfo = { installer: string; sideloaded: boolean; sdk: number; device: string };

// AI 엔진(:engine 프로세스) 상태. broken: 여러 번 멈춰서 쉬는 중, ocrOff: 글자 읽기만 꺼 둠, cfg: 쓰는 방식(0~2)
export type EngineState = { broken: boolean; ocrOff: boolean; cfg: number; fails: number; last: string };

type Events = {
  onAlert: (e: { id: string }) => void;
  onMonitor: (e: { running: boolean; reason: string }) => void;
  onFeedback: (e: { id: string; y: number }) => void;
  onLearn: (e: { src: string }) => void;
};

export interface JinjjaNativeModule {
  dataDir(): string;
  loadModel(): Promise<{ ok: boolean; dim: number; error?: string }>;
  embed(uri: string, rect: number[] | null): Promise<number[]>;
  forgetImage?(): boolean;
  readText(uri: string): Promise<string[]>;
  monitorSupported(): boolean;
  watchEnabled(): boolean;
  openWatchSettings(guide?: string | null): boolean;
  openAppInfo?(guide?: string | null): boolean;
  stopWatch(): boolean;
  startWatch?(): boolean;
  // 빠른 설정 타일 추가 부탁: added · already · no · manual(직접 추가) · error:…
  addTile?(): Promise<string>;
  monitorState(): MonitorState;
  installInfo?(): InstallInfo;
  problems?(since: number): string;
  engineState?(): EngineState;
  resetEngine?(): Promise<boolean>;
  checkEngine?(): Promise<{ ok: boolean; ms: number; cos: number; error: string; ocr?: string; photo?: string; cfg: number }>;
  readAlerts(): string;
  takeQueue(): string;
  feedback(id: string, y: number): Promise<boolean>;
  clearAlerts(): boolean;
  addListener<K extends keyof Events>(event: K, listener: Events[K]): EventSubscription;
}

export const Native = requireOptionalNativeModule<JinjjaNativeModule>('JinjjaNative');
