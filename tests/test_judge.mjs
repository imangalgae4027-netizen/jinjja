// judge.js 단위 테스트: 판정 합치기, Claude 답 정리, 요청문 크기
import { buildPrompt, normalizeAI, combine, shareText, speechText, band } from '../prototype/judge.js';

let fail = 0;
const check = (name, cond, extra = '') => { if (!cond) fail++; console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra ? ' | ' + extra : ''}`); };

const metaNone = { level: 'none', items: [{ tone: 'info', text: '파일 안에 AI 관련 기록이 없어요.' }], tools: [] };
const metaAI = { level: 'ai', items: [{ tone: 'red', text: "파일 안에 'AI로 만들었다'는 표준 기록이 있어요." }], tools: ['OpenAI'] };
const metaSus = { level: 'sus', items: [{ tone: 'amber', text: '기록에 AI 도구 이름이 보여요: Sora(OpenAI)' }], tools: ['Sora(OpenAI)'] };

// 1) 요청문
const p = buildPrompt({ kind: 'video', duration: 24.6, times: [2, 7, 12, 17, 22], meta: metaNone });
check('영상 요청문에 장면 시간이 들어감', p.includes('5번 0:22') && p.includes('0:25'), `${p.length}자`);
check('요청문 크기가 한도(256KiB)보다 훨씬 작음', new TextEncoder().encode(p).length < 20000);
const pi = buildPrompt({ kind: 'image', tiles: 4, meta: metaAI });
check('사진 요청문은 frames를 비워 달라고 함', pi.includes('"frames": []') && pi.includes('2~5번'));

// 2) Claude 답 정리: 이상한 값도 안전하게
const raw = { frames: [{ n: 2, score: '88', sign: '손가락이 여섯 개예요' }, { n: 1, score: 10 }, { n: 3, score: 250 }], ai_score: 'abc', confidence: 'very', ai_signs: ['a', '', null, 'b'], scam: { level: 'weird', flags: ['invest', 'hack'], reasons: [] }, summary: 42 };
const n = normalizeAI(raw, 4);
check('장면 번호(n)로 점수를 맞춤', n.frames[0].score === 10 && n.frames[1].score === 88 && n.frames[1].sign === '손가락이 여섯 개예요');
check('0~100 밖의 점수는 잘라냄', n.frames[2].score === 100);
check('없는 장면은 null', n.frames[3].score === null);
check('전체 점수가 없으면 장면 최고점으로', n.ai_score === 100);
check('모르는 확신도는 low', n.confidence === 'low');
check('빈 이유는 버림', n.ai_signs.length === 2);
check('모르는 사기 신호는 버리고 level을 추정', n.scam.flags.join() === 'invest' && n.scam.level === 'caution');
check('배열이나 null은 거절', normalizeAI(null, 3) === null && normalizeAI([1, 2], 3) === null);

// 3) 판정 합치기
const aiLow = normalizeAI({ frames: [], ai_score: 15, confidence: 'medium', scam: { level: 'none', flags: [], reasons: [] } }, 0);
const aiMid = normalizeAI({ frames: [], ai_score: 50, confidence: 'medium' }, 0);
const aiHigh = normalizeAI({ frames: [], ai_score: 80, confidence: 'high', ai_signs: ['장면마다 얼굴이 달라져요'] }, 0);
const aiScam = normalizeAI({ frames: [], ai_score: 20, scam: { level: 'caution', flags: ['contact', 'invest'], reasons: [] } }, 0);

const r1 = combine({ meta: metaAI, ai: aiLow, kind: 'image' });
check('파일 기록이 AI면 장면 점수가 낮아도 빨강', r1.level === 'ai' && r1.tone === 'red');
const r2 = combine({ meta: metaNone, ai: aiHigh, kind: 'image' });
check('장면 점수 60 이상이면 주황', r2.level === 'sus' && r2.sub === '장면마다 얼굴이 달라져요');
const r3 = combine({ meta: metaNone, ai: aiMid, kind: 'image' });
check('애매한 점수는 "AI라고 하기엔 부족" + 진짜라는 뜻 아님', r3.level === 'none' && r3.sub.includes('진짜라는 뜻은 아니에요'));
const r4 = combine({ meta: metaNone, ai: aiLow, kind: 'image' });
check('낮은 점수도 "진짜"라고 하지 않음', r4.level === 'none' && !/진짜예요|안전해요/.test(r4.title + r4.sub));
const r5 = combine({ meta: metaNone, ai: null, aiNote: '로그인 필요', kind: 'image' });
check('장면 분석이 없으면 판단 어렵다고 말함', r5.title === '파일 기록에는 AI 흔적이 없어요' && r5.sub.includes('판단하기 어려워요'));
const r6 = combine({ meta: metaSus, ai: aiLow, kind: 'image' });
check('도구 이름만 보이면 주황', r6.level === 'sus');
const r7 = combine({ meta: metaNone, ai: aiScam, kind: 'image' });
check('투자 권유는 "위험"으로 올리고 이유를 채움', r7.scam?.level === 'danger' && r7.scam.reasons.length === 2);
const r8 = combine({ meta: metaNone, ai: normalizeAI({ frames: [{ n: 1, score: 20 }, { n: 2, score: 70 }], ai_score: 70 }, 2), kind: 'video', duration: 10, times: [2.5, 7.5] });
check('영상은 장면별 점수가 시간과 짝지어짐', r8.frames.length === 2 && r8.frames[1].score === 70 && r8.frames[1].t === 7.5);

// 4) 가족에게 보낼 글·읽을 글
const share = shareText(r8);
check('공유 글에 장면별 결과와 주의 문구', share.includes('0:08 높음') && share.includes('100% 정확하지 않아요'), share.split('\n').length + '줄');
check('읽을 글은 2,000자 이하', speechText(r7).length <= 2000 && speechText(r7).includes('돈 얘기가 나와요'));
check('점수 구간', band(39).key === 'lo' && band(40).key === 'mid' && band(65).key === 'hi' && band(null).key === 'na');

console.log(fail ? `\n${fail}개 실패` : '\n모두 통과');
process.exit(fail ? 1 : 0);
