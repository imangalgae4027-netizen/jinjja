// 진짜일까 네이티브 모듈(안드로이드: Kotlin, 아이폰: Swift)을 자바스크립트에서 부르는 곳
// Expo Go처럼 모듈이 없는 곳에서는 null이라서, 앱은 '모델 없음'으로 동작해요.
import { requireOptionalNativeModule, type EventSubscription } from 'expo';

// running: 지금 돌고 있어요, enabled: 휴대폰 설정(접근성)에서 켜져 있어요
export type MonitorState = { running: boolean; enabled: boolean; reason: string; since: number; scans: number; alerts: number };

type Events = {
  onAlert: (e: { id: string }) => void;
  onMonitor: (e: { running: boolean; reason: string }) => void;
  onFeedback: (e: { id: string; y: number }) => void;
  onLearn: (e: { src: string }) => void;
};

export interface JinjjaNativeModule {
  dataDir(): string;
  loadModel(): Promise<{ ok: boolean; dim: number }>;
  embed(uri: string, rect: number[] | null): Promise<number[]>;
  readText(uri: string): Promise<string[]>;
  monitorSupported(): boolean;
  watchEnabled(): boolean;
  openWatchSettings(): boolean;
  stopWatch(): boolean;
  monitorState(): MonitorState;
  readAlerts(): string;
  takeQueue(): string;
  feedback(id: string, y: number): Promise<boolean>;
  clearAlerts(): boolean;
  addListener<K extends keyof Events>(event: K, listener: Events[K]): EventSubscription;
}

export const Native = requireOptionalNativeModule<JinjjaNativeModule>('JinjjaNative');
