// store.ts — 앱 전용 폴더(네이티브와 같이 쓰는 files/jinjja/) 읽고 쓰기
import { Directory, File } from 'expo-file-system';
import { Native } from '../../modules/jinjja-native';

export const hasNative = !!Native;

export function dir(): Directory | null {
  if (!Native) return null;
  try { return new Directory(Native.dataDir()); } catch { return null; }
}

export function file(name: string): File | null {
  const d = dir();
  return d ? new File(d, name) : null;
}

export function uriOf(name: string): string {
  return file(name)?.uri ?? '';
}

export function readText(name: string): string | null {
  const f = file(name);
  try { return f && f.exists ? f.textSync() : null; } catch { return null; }
}

export function readJson<T = unknown>(name: string): T | null {
  const t = readText(name);
  if (!t) return null;
  try { return JSON.parse(t) as T; } catch { return null; }
}

export function writeText(name: string, text: string): boolean {
  const f = file(name);
  if (!f) return false;
  try {
    if (!f.exists) f.create({ intermediates: true });
    f.writeSync(text);
    return true;
  } catch {
    return false;
  }
}

export function writeJson(name: string, value: unknown): boolean {
  return writeText(name, JSON.stringify(value));
}

export function remove(name: string) {
  const f = file(name);
  try { if (f?.exists) f.delete(); } catch { /* 지우지 못해도 괜찮아요 */ }
}
