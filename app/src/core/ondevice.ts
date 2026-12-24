// ondevice.ts — 폰 안 AI 모델이 매긴 장면별 확률과 화면 글자를 모아 하나의 분석 결과로 만들어요.
// 결과 모양은 judge.ts의 AIResult와 같아서, 판정 합치기(combine)와 결과 카드를 그대로 써요.
import type { AIResult } from './judge';
import { displayScore, type Thresholds } from './head';
import { findLabels, scamCheck, findMarks } from './scam';

export interface ShotScore {
  t: number | null; // 영상 장면 시간(초), 사진은 null
  tile: number;     // 0 = 전체, 1~4 = 확대 조각(왼쪽 위, 오른쪽 위, 왼쪽 아래, 오른쪽 아래)
  p: number | null; // AI일 확률(모델이 없거나 실패하면 null)
}

const TILE_NAMES = ['', '왼쪽 위', '오른쪽 위', '왼쪽 아래', '오른쪽 아래'];
const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / (a.length || 1);
const stdev = (a: number[]) => { const m = mean(a); return Math.sqrt(mean(a.map(x => (x - m) ** 2))); };

export function aggregate({ kind, shots, thr, lines, model, modelVersion = '' }: {
  kind: 'image' | 'video';
  shots: ShotScore[];
  thr: Thresholds;
  lines: string[];    // 화면에서 읽은 글자(줄 단위)
  model: boolean;     // 폰 안 AI 모델로 장면을 살펴봤는지
  modelVersion?: string;
}): AIResult {
  const text = lines.join('\n').trim();
  // 플랫폼 AI 표시('AI 정보' 등)와 생성기 워터마크(Sora, Veo, Kling 등)
  const labels = [...findLabels(lines), ...findMarks(lines).map(m => `${m} 워터마크`)];
  const scam = scamCheck(text);
  const views = shots.filter(s => s.tile === 0);
  const tiles = shots.filter(s => s.tile > 0 && s.p !== null);
  const vp = views.map(s => s.p).filter((p): p is number => p !== null);
  const looked = model && vp.length > 0;

  let p = 0;
  let partialSign = '';
  let spread = 0;
  if (looked) {
    if (kind === 'video') {
      const sorted = [...vp].sort((a, b) => b - a);
      const k = Math.max(1, Math.ceil(sorted.length / 3));
      p = 0.5 * mean(vp) + 0.5 * mean(sorted.slice(0, k));
      spread = stdev(vp);
    } else {
      p = vp[0];
      if (tiles.length) {
        const best = tiles.reduce((a, b) => ((b.p ?? 0) > (a.p ?? 0) ? b : a));
        const tp = best.p ?? 0;
        p = Math.max(p, 0.9 * tp);
        if (tp >= thr.sus && vp[0] < thr.sus) partialSign = `사진의 ${TILE_NAMES[best.tile] || '일부분'} 부분에서 AI 흔적이 더 많이 보여요.`;
      }
    }
  }
  const score = looked ? displayScore(p, thr) : 0;
  const margin = Math.abs(p - 0.5);
  const confidence: AIResult['confidence'] = !looked ? 'low'
    : margin >= 0.35 && spread < 0.2 ? 'high'
    : margin < 0.15 || spread > 0.3 ? 'low' : 'medium';

  const ai_signs: string[] = [];
  const real_signs: string[] = [];
  for (const l of labels) ai_signs.push(`화면에 "${l}" 표시가 있어요.`);
  if (looked && score >= 60) {
    ai_signs.push('폰 안 AI 판별 모델이 AI로 만든 사진·영상과 비슷하다고 봐요.');
    if (kind === 'video') {
      const high = views.filter(s => s.p !== null && displayScore(s.p, thr) >= 65).length;
      if (high) ai_signs.push(`${views.length}개 장면 중 ${high}개에서 흔적이 높게 나왔어요.`);
    }
  }
  if (partialSign) ai_signs.push(partialSign);
  if (looked && score < 25 && confidence === 'high') real_signs.push('AI 판별 모델이 찾은 흔적이 적어요.');

  let summary = '';
  if (labels.length) summary = '플랫폼이나 만든 사람이 AI로 만든 콘텐츠라고 표시했어요.';
  else if (looked && score >= 85) summary = 'AI로 만들었을 가능성이 높아요.';
  else if (looked && score >= 60) summary = 'AI로 만들었을 수 있어요. 한 번 더 확인해 보세요.';
  if (scam.level === 'danger') summary = `${summary ? summary + ' ' : ''}돈을 보내거나 앱을 깔기 전에 꼭 가족과 상의하세요.`;

  return {
    frames: views.map(s => {
      const sc = looked && s.p !== null ? displayScore(s.p, thr) : null;
      return { score: sc, sign: sc !== null && sc >= 65 ? 'AI 흔적이 많이 보여요.' : '' };
    }),
    ai_score: score,
    confidence,
    ai_signs,
    real_signs,
    text_seen: text.slice(0, 300),
    scam: { level: scam.level, flags: scam.flags, reasons: [] },
    summary,
    labels,
    model: looked,
    modelVersion,
  };
}
