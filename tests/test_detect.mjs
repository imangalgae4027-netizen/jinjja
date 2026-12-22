// detect.js 단위 테스트: 가짜 파일을 바이트로 직접 만들어서 분류 결과를 확인해요.
import { inspect } from '../prototype/detect.js';
import zlib from 'node:zlib';
import { randomBytes } from 'node:crypto';

const enc = new TextEncoder();
const cat = (...parts) => {
  const arrs = parts.map(p => (typeof p === 'string' ? enc.encode(p) : p instanceof Uint8Array ? p : new Uint8Array(p)));
  const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
  let o = 0; for (const a of arrs) { out.set(a, o); o += a.length; }
  return out;
};
const be32 = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le32 = n => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];

// ---- JPEG ----
const jpegSeg = (marker, payload) => { const p = typeof payload === 'string' ? enc.encode(payload) : payload; const len = p.length + 2; return cat([0xff, marker, (len >> 8) & 255, len & 255], p); };
const jpeg = (segs, scan = randomBytes(2000)) => cat([0xff, 0xd8], ...segs, [0xff, 0xda, 0x00, 0x08, 1, 2, 3, 4, 5, 6], scan, [0xff, 0xd9]);
const xmp = dst => `http://ns.adobe.com/xap/1.0/\0<x:xmpmeta><rdf:Description Iptc4xmpExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/${dst}"/></x:xmpmeta>`;

// ---- PNG ----
const pngChunk = (type, data) => { const d = typeof data === 'string' ? enc.encode(data) : data; return cat(be32(d.length), type, d, [0, 0, 0, 0]); };
const png = chunks => cat([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], pngChunk('IHDR', new Uint8Array(13)), ...chunks, pngChunk('IDAT', randomBytes(3000)), pngChunk('IEND', new Uint8Array()));

// ---- WebP ----
const webp = chunks => { const body = cat('WEBP', ...chunks); return cat('RIFF', le32(body.length), body); };
const riffChunk = (type, data) => { const d = enc.encode(data); return cat(type, le32(d.length), d, d.length & 1 ? [0] : []); };

// ---- MP4 ----
const box = (type, ...payload) => { const p = cat(...payload); return cat(be32(p.length + 8), type, p); };
const C2PA_UUID = Uint8Array.from(Buffer.from('d8fec3d61b0e483c92975828877ec481', 'hex'));

const reader = bytes => async (s, e) => bytes.subarray(s, Math.min(e, bytes.length));
const run = (bytes, mime = '') => inspect(reader(bytes), bytes.length, mime, '');

const cases = [
  ['JPEG + XMP "AI로 만듦"', jpeg([jpegSeg(0xe1, xmp('trainedAlgorithmicMedia'))]), 'ai'],
  ['JPEG + XMP "일부 AI 합성"', jpeg([jpegSeg(0xe1, xmp('compositeWithTrainedAlgorithmicMedia'))]), 'partial'],
  ['JPEG + XMP "카메라 촬영"', jpeg([jpegSeg(0xe1, xmp('digitalCapture'))]), 'camera'],
  ['JPEG + C2PA(APP11) + OpenAI', jpeg([jpegSeg(0xeb, cat('JP', [0, 0, 0, 0, 0, 1], 'jumb', 'jumdc2pa\0', '{"claim_generator":"ChatGPT","issuer":"OpenAI"}'))]), 'ai'],
  ['JPEG, 화면 데이터에만 AI 단어(무시해야 함)', jpeg([jpegSeg(0xe0, 'JFIF\0')], cat(randomBytes(500), 'trainedAlgorithmicMedia OpenAI Midjourney', randomBytes(500))), 'none'],
  ['PNG + Stable Diffusion 설정값', png([pngChunk('tEXt', 'parameters\0a cat on the moon\nNegative prompt: blurry\nSteps: 20, Sampler: Euler a, CFG scale: 7, Seed: 1234')]), 'ai'],
  ['PNG + ComfyUI 작업 기록', png([pngChunk('tEXt', 'prompt\0{"3":{"class_type":"KSampler","inputs":{}}}')]), 'ai'],
  ['PNG + 압축된 zTXt "Made with AI"', png([pngChunk('zTXt', cat('Description\0', [0], zlib.deflateSync(Buffer.from('Made with AI by someone'))))]), 'sus'],
  ['PNG + 압축된 iTXt XMP 합성 기록', png([pngChunk('iTXt', cat('XML:com.adobe.xmp\0', [1, 0], '\0', '\0', zlib.deflateSync(Buffer.from(xmp('compositeWithTrainedAlgorithmicMedia')))))]), 'partial'],
  ['PNG, 기록 없음', png([]), 'none'],
  ['WebP + XMP "AI로 만듦"', webp([riffChunk('VP8 ', 'xxxx'), riffChunk('XMP ', xmp('trainedAlgorithmicMedia'))]), 'ai'],
  ['MP4 + C2PA uuid 상자 + OpenAI', cat(box('ftyp', 'isom', be32(0), 'isommp42'), box('uuid', C2PA_UUID, 'c2pa manifest claim_generator OpenAI Sora'), box('mdat', randomBytes(5000))), 'ai'],
  ['MP4, mdat 안에만 AI 단어(무시해야 함)', cat(box('ftyp', 'isom', be32(0), 'isommp42'), box('moov', box('mvhd', new Uint8Array(100)), box('udta', box('\u00a9too', 'Lavf60.3.100'))), box('mdat', cat(randomBytes(500), 'OpenAI trainedAlgorithmicMedia Midjourney c2pa', randomBytes(500)))), 'none'],
  ['MP4, stbl 표 안의 단어(무시해야 함)', cat(box('ftyp', 'isom', be32(0), 'isommp42'), box('moov', box('trak', box('mdia', box('minf', box('stbl', box('stsz', 'Midjourney OpenAI'))))))), 'none'],
  ['MOV + udta XMP에 합성 기록', cat(box('ftyp', 'qt  ', be32(0), 'qt  '), box('moov', box('udta', box('XMP_', xmp('compositeWithTrainedAlgorithmicMedia'))))), 'partial'],
  ['MP4 + ISO meta 상자 안 AI 문구', cat(box('ftyp', 'isom', be32(0), 'isom'), box('moov', box('meta', be32(0), box('hdlr', new Uint8Array(24)), box('ilst', box('\u00a9cmt', 'AI-generated video'))))), 'sus'],
  ['사진 키워드에 Runway·Gemini(오탐이면 안 됨)', jpeg([jpegSeg(0xe1, 'http://ns.adobe.com/xap/1.0/\0<dc:subject>Runway, Gemini, fashion</dc:subject>')]), 'none'],
];

let fail = 0;
for (const [name, bytes, want] of cases) {
  const r = await run(bytes);
  const ok = r.level === want;
  if (!ok) fail++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} -> ${r.level} (기대: ${want}) | 도구: ${r.tools.join(',') || '-'} | C2PA: ${r.hasC2PA}`);
}
console.log(fail ? `\n${fail}개 실패` : `\n${cases.length}개 모두 통과`);
process.exit(fail ? 1 : 0);
