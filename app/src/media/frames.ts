// frames.ts — 영상에서 장면을 뽑고, 사진은 전체와 확대 조각 영역을 정해요.
// 사진은 다시 압축하지 않고 원본을 그대로 폰 안 AI 모델에 넘겨요(압축하면 AI 흔적이 지워질 수 있어요).
import * as VideoThumbnails from 'expo-video-thumbnails';
import { ImageManipulator } from 'expo-image-manipulator';
import { planTimes, tileFracs } from '../core/judge';
import type { FracRect } from '../core/prep';

export interface Shot {
  t: number | null;       // 영상 장면의 시간(초). 사진은 null
  uri: string;            // 사진 파일(영상은 뽑은 장면)
  tile: number;           // 0 = 전체, 1~4 = 확대 조각
  rect: FracRect | null;  // 조각 영역(비율)
}

async function sizeOf(uri: string): Promise<{ width: number; height: number }> {
  const ref = await ImageManipulator.manipulate(uri).renderAsync();
  return { width: ref.width, height: ref.height };
}

export async function videoShots(
  uri: string,
  durationSec: number,
  max = 10,
  onProgress?: (done: number, total: number) => void,
): Promise<{ shots: Shot[]; duration: number }> {
  // 길이를 모르면 앞부분을 1.5초 간격으로 훑어요.
  const known = durationSec > 0;
  const times = known ? planTimes(durationSec, max) : [0, 1.5, 3, 4.5, 6, 7.5, 9].slice(0, max);
  const shots: Shot[] = [];
  for (let i = 0; i < times.length; i++) {
    try {
      const th = await VideoThumbnails.getThumbnailAsync(uri, { time: Math.round(times[i] * 1000), quality: 1 });
      shots.push({ t: times[i], uri: th.uri, tile: 0, rect: null });
    } catch {
      if (!known && shots.length) break; // 길이를 모를 때는 끝을 지나면 멈춰요
    }
    onProgress?.(i + 1, times.length);
  }
  if (!shots.length) throw new Error('영상에서 장면을 뽑지 못했어요.');
  return { shots, duration: known ? durationSec : shots[shots.length - 1].t ?? 0 };
}

export async function imageShots(uri: string, width?: number | null, height?: number | null, max = 5): Promise<Shot[]> {
  const size = width && height ? { width, height } : await sizeOf(uri);
  const shots: Shot[] = [{ t: null, uri, tile: 0, rect: null }];
  tileFracs(size.width, size.height).slice(0, Math.max(0, max - 1)).forEach((rect, i) => shots.push({ t: null, uri, tile: i + 1, rect }));
  return shots;
}
