// 앱 핵심 로직 시험: 파일 기록 검사(detect.ts)와 판정 합치기(judge.ts)
// 실행: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { inspect, utf8 } from '../src/core/detect';
import { combine, planTimes, tileRects, shareText, speechText, band, type AIResult } from '../src/core/judge';

const enc = new TextEncoder();
type Part = string | Uint8Array | number[];
const cat = (...parts: Part[]) => {
  const arrs = parts.map(p => (typeof p === 'string' ? enc.encode(p) : p instanceof Uint8Array ? p : new Uint8Array(p)));
  const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
  let o = 0;
  for (const a of arrs) { out.set(a, o); o += a.length; }
  return out;
};
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const seg = (marker: number, payload: string | Uint8Array) => {
  const p = typeof payload === 'string' ? enc.encode(payload) : payload;
  return cat([0xff, marker, ((p.length + 2) >> 8) & 255, (p.length + 2) & 255], p);
};
const jpeg = (segs: Uint8Array[], scan: Uint8Array = randomBytes(1000)) => cat([0xff, 0xd8], ...segs, [0xff, 0xda, 0, 8, 1, 2, 3, 4, 5, 6], scan, [0xff, 0xd9]);
const xmp = (dst: string) => `http://ns.adobe.com/xap/1.0/\0<rdf:Description Iptc4xmpExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/${dst}"/>`;
const pngChunk = (type: string, data: string) => { const d = enc.encode(data); return cat(be32(d.length), type, d, [0, 0, 0, 0]); };
const png = (chunks: Uint8Array[]) => cat([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], pngChunk('IHDR', '\0'.repeat(13)), ...chunks, pngChunk('IEND', ''));
const box = (type: string, ...payload: Part[]) => { const p = cat(...payload); return cat(be32(p.length + 8), type, p); };
const C2PA_UUID = Uint8Array.from(Buffer.from('d8fec3d61b0e483c92975828877ec481', 'hex'));
const run = (b: Uint8Array) => inspect(async (s, e) => b.subarray(s, Math.min(e, b.length)), b.length);

test('파일 기록: AI 표준 기록, 합성, 카메라', async () => {
  assert.equal((await run(jpeg([seg(0xe1, xmp('trainedAlgorithmicMedia'))]))).level, 'ai');
  assert.equal((await run(jpeg([seg(0xe1, xmp('compositeWithTrainedAlgorithmicMedia'))]))).level, 'partial');
  assert.equal((await run(jpeg([seg(0xe1, xmp('digitalCapture'))]))).level, 'camera');
});

test('파일 기록: C2PA + OpenAI는 AI, 화면 데이터 속 글자는 무시', async () => {
  const c2pa = await run(jpeg([seg(0xeb, cat('JP', [0, 0, 0, 0, 0, 1], 'jumb', 'jumdc2pa\0', '{"claim_generator":"ChatGPT"}'))]));
  assert.equal(c2pa.level, 'ai');
  assert.ok(c2pa.hasC2PA);
  const noise = await run(jpeg([seg(0xe0, 'JFIF\0')], cat(randomBytes(300), 'trainedAlgorithmicMedia OpenAI', randomBytes(300))));
  assert.equal(noise.level, 'none');
});

test('파일 기록: PNG 설정값, MP4 상자, 사진 키워드 오탐 방지', async () => {
  assert.equal((await run(png([pngChunk('tEXt', 'parameters\0cat\nSteps: 20, Sampler: Euler a, CFG scale: 7')]))).level, 'ai');
  const mp4 = cat(box('ftyp', 'isom', be32(0), 'isom'), box('uuid', C2PA_UUID, 'c2pa OpenAI'), box('mdat', randomBytes(2000)));
  assert.equal((await run(mp4)).level, 'ai');
  const hidden = cat(box('ftyp', 'isom', be32(0), 'isom'), box('moov', box('udta', box('\u00a9too', 'Lavf'))), box('mdat', cat('OpenAI Midjourney c2pa', randomBytes(500))));
  assert.equal((await run(hidden)).level, 'none');
  assert.equal((await run(jpeg([seg(0xe1, 'http://ns.adobe.com/xap/1.0/\0<dc:subject>Runway, Gemini</dc:subject>')]))).level, 'none');
});

test('UTF-8 해석', () => {
  assert.equal(utf8(enc.encode('DALL·E 한글 테스트')), 'DALL·E 한글 테스트');
});

test('장면 시간 계획과 사진 조각', () => {
  assert.deepEqual(planTimes(0), [0]);
  assert.equal(planTimes(2).length, 2);
  assert.equal(planTimes(6).length, 4);
  assert.equal(planTimes(30).length, 10);
  assert.equal(planTimes(300, 10).length, 10);
  assert.ok(planTimes(30).every(t => t >= 0 && t <= 29.85));
  assert.equal(tileRects(1000, 800).length, 0);
  const r = tileRects(2000, 1000);
  assert.equal(r.length, 4);
  assert.deepEqual(r[3], { originX: 900, originY: 450, width: 1100, height: 550 });
});

const ai = (over: Partial<AIResult> = {}): AIResult => ({
  frames: [], ai_score: 20, confidence: 'medium', ai_signs: [], real_signs: [], text_seen: '',
  scam: { level: 'none', flags: [], reasons: [] }, summary: '', ...over,
});
const metaNone = { kind: 'jpeg', level: 'none' as const, hasC2PA: false, tools: [], segments: 1, items: [{ tone: 'info' as const, text: '기록 없음' }] };
const metaAI = { ...metaNone, level: 'ai' as const, items: [{ tone: 'red' as const, text: 'AI 기록' }] };

test('판정: 파일 기록 > 장면 점수, "진짜"라고 말하지 않기', () => {
  assert.equal(combine({ meta: metaAI, ai: ai() }).level, 'ai');
  assert.equal(combine({ meta: metaNone, ai: ai({ ai_score: 75, ai_signs: ['얼굴이 달라져요'] }) }).sub, '얼굴이 달라져요');
  const low = combine({ meta: metaNone, ai: ai({ ai_score: 10 }) });
  assert.equal(low.level, 'none');
  assert.ok(!/진짜예요|안전해요/.test(low.title + low.sub));
  const noAI = combine({ meta: metaNone, ai: null, aiNote: '서버 없음' });
  assert.equal(noAI.title, '파일 기록에는 AI 흔적이 없어요');
});

test('판정: 사기 신호와 영상 장면', () => {
  const r = combine({ meta: metaNone, ai: ai({ scam: { level: 'caution', flags: ['invest'], reasons: [] }, frames: [{ score: 80, sign: '손' }] }), kind: 'video', times: [3], duration: 6 });
  assert.equal(r.scam?.level, 'danger');
  assert.equal(r.scam?.reasons[0], '투자나 주식·코인을 권해요');
  assert.deepEqual(r.frames, [{ t: 3, score: 80, sign: '손' }]);
  assert.match(shareText(r), /0:03 높음/);
  assert.ok(speechText(r).length <= 2000);
  assert.equal(band(64).key, 'mid');
});

test('개인정보 처리방침 주소: 직접 정한 주소 > 모델 주소에서 만들기 > 아이디를 안 바꿨으면 숨기기', async () => {
  const { privacyUrl } = await import('../src/core/links');
  const model = 'https://github.com/someone/jinjja/releases/latest/download/manifest.json';
  assert.equal(privacyUrl(undefined, model), 'https://github.com/someone/jinjja/blob/main/PRIVACY.md');
  assert.equal(privacyUrl('  https://example.org/privacy  ', model), 'https://example.org/privacy');
  assert.equal(privacyUrl('http://insecure.example', model), 'https://github.com/someone/jinjja/blob/main/PRIVACY.md');
  assert.equal(privacyUrl('', 'https://github.com/여기에-GitHub-아이디/jinjja/releases/latest/download/manifest.json'), '');
  assert.equal(privacyUrl(undefined, ''), '');
});
