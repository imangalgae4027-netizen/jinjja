// analyze.ts — 고른 사진·영상을 폰 안에서 살펴봐요(인터넷으로 보내지 않아요, 무료).
//   장면마다: 폰 안 AI 모델 → 요약값 → 판정 머리 → AI일 확률
//   글자 읽기: 사진은 전체, 영상은 처음·가운데·끝 장면 → 플랫폼 AI 표시, 돈 노리는 문구
import { Native } from '../../modules/jinjja-native';
import { l2norm, prob } from '../core/head';
import type { AIResult } from '../core/judge';
import { aggregate, type ShotScore } from '../core/ondevice';
import type { Shot } from '../media/frames';
import { currentHead } from './learn';
import { getModelState } from './models';

export interface Analysis {
  ai: AIResult;
  embeds: { e: Float32Array; p: number; t: number | null; tile: number }[];
  engineError?: string; // AI 엔진이 장면을 하나도 못 살펴봤을 때 그 이유(engine_broken, engine_died ...)
}

export async function analyzeShots(
  kind: 'image' | 'video',
  shots: Shot[],
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal,
): Promise<Analysis> {
  const head = getModelState().ready ? currentHead() : null;
  // 영상은 영상 머리(AI 영상으로 따로 배운 판정)로, 사진은 사진 머리로 봐요. 영상 머리가 없는 예전 모델은 사진 머리로.
  const judge = head && kind === 'video' && head.video ? { ...head.video, version: head.version } : head;
  const scores: ShotScore[] = [];
  const embeds: Analysis['embeds'] = [];
  let engineError = '';
  for (let i = 0; i < shots.length; i++) {
    if (signal?.aborted) break;
    const s = shots[i];
    let p: number | null = null;
    if (head && Native) {
      try {
        const e = l2norm(await Native.embed(s.uri, s.rect ? [s.rect.x, s.rect.y, s.rect.w, s.rect.h] : null));
        p = prob(judge ?? head, e);
        embeds.push({ e, p, t: s.t, tile: s.tile });
      } catch (e) {
        p = null;
        const code = String((e as { code?: string })?.code ?? '');
        if (code && !engineError) engineError = code;
        // 엔진이 여러 번 멈춰 쉬는 중이면 나머지 장면도 안 돼요. 기다리지 않고 바로 글자 읽기로 넘어가요.
        if (code === 'engine_broken' || code === 'no_model') {
          scores.push({ t: s.t, tile: s.tile, p: null });
          for (let j = i + 1; j < shots.length; j++) scores.push({ t: shots[j].t, tile: shots[j].tile, p: null });
          onProgress?.(shots.length, shots.length);
          break;
        }
      }
    }
    scores.push({ t: s.t, tile: s.tile, p });
    onProgress?.(i + 1, shots.length);
  }
  const views = shots.filter(s => s.tile === 0);
  const pick = kind === 'video'
    ? [...new Set([0, Math.floor(views.length / 2), views.length - 1])].filter(i => i >= 0 && i < views.length)
    : [0];
  const lines: string[] = [];
  if (Native && !signal?.aborted) {
    for (const i of pick) {
      try {
        for (const l of await Native.readText(views[i].uri)) if (l.trim() && !lines.includes(l)) lines.push(l);
      } catch { /* 글자를 못 읽어도 계속해요 */ }
    }
  }
  const ai = aggregate({ kind, shots: scores, thr: judge?.thr ?? { sus: 0.6, ai: 0.85 }, lines, model: !!head && embeds.length > 0, modelVersion: head?.version ?? '' });
  return { ai, embeds, engineError: embeds.length ? undefined : engineError || undefined };
}

// 정답이 확실할 때 배울 장면: 사진은 전체 한 장, 영상은 정답 쪽으로 가장 뚜렷한 세 장
export function teachSet(an: Analysis, kind: 'image' | 'video', y: 0 | 1): Float32Array[] {
  const full = an.embeds.filter(x => x.tile === 0);
  if (kind === 'image') return full.slice(0, 1).map(x => x.e);
  return [...full].sort((a, b) => (y === 1 ? b.p - a.p : a.p - b.p)).slice(0, 3).map(x => x.e);
}
