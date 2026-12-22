// detect.js
// 파일 안에 남은 '출처 기록'을 읽어서 AI로 만들었다는 흔적이 있는지 분류해요.
// - JPEG: APP 세그먼트(EXIF, XMP, C2PA가 들어가는 APP11), 주석
// - PNG: tEXt / iTXt / zTXt / eXIf / caBX(C2PA) 청크
// - WebP: EXIF / XMP / C2PA 청크
// - MP4·MOV(ISO BMFF): C2PA·XMP uuid 상자, moov 안의 메타데이터(샘플 표 stbl은 건너뜀)
// 영상·사진의 실제 화면 데이터는 읽지 않아요. 짧은 영어 단어가 압축 데이터 안에서
// 우연히 맞아떨어지는 오탐을 막으려고, 메타데이터 구역만 골라서 검사해요.
// 브라우저(File/Blob)와 Node(테스트) 양쪽에서 돌아가요.

const C2PA_UUID = 'd8fec3d61b0e483c92975828877ec481';
const XMP_UUID = 'be7acfcb97a942e89c71999491e3afac';
const MB = 1 << 20;

// AI 콘텐츠만 만드는 서비스 이름(genOnly)과, AI 편집 기능 이름을 구분해요.
// 사진 키워드나 사람 이름과 겹치기 쉬운 짧은 단어(Runway, Gemini, Sora 등)는
// 더 긴 표기만 찾거나 genOnly를 끄고, 'Google'처럼 카메라 회사이기도 한 이름은 넣지 않아요.
const TOOLS = [
  { re: /DALL[\u00B7\-\u2010 ]?E/i, name: 'DALL·E(OpenAI)', genOnly: true },
  { re: /OpenAI/i, name: 'OpenAI', genOnly: true },
  { re: /ChatGPT/i, name: 'ChatGPT', genOnly: true },
  { re: /(^|[^A-Za-z])Sora([^A-Za-z]|$)/, name: 'Sora(OpenAI)', genOnly: false },
  { re: /Midjourney/i, name: 'Midjourney', genOnly: true },
  { re: /Stable[ _-]?Diffusion|(^|[^A-Za-z])SDXL([^A-Za-z]|$)/i, name: 'Stable Diffusion', genOnly: true },
  { re: /ComfyUI/i, name: 'ComfyUI', genOnly: true },
  { re: /NovelAI/i, name: 'NovelAI', genOnly: true },
  { re: /Adobe[ _]Firefly/i, name: 'Adobe Firefly', genOnly: true },
  { re: /Nano ?Banana|SynthID|Google AI|(^|[^A-Za-z])Imagen ?[234]([^0-9]|$)|Gemini (app|AI|Flash|Pro|[0-9])/, name: 'Google AI', genOnly: true },
  { re: /Google Veo|(^|[^A-Za-z])Veo ?[23]([^A-Za-z0-9]|$)/, name: 'Google Veo', genOnly: true },
  { re: /Runway ?ML|Runway Gen-?[0-9]/i, name: 'Runway', genOnly: true },
  { re: /Kling ?AI|Kuaishou/i, name: 'Kling', genOnly: true },
  { re: /Hailuo|MiniMax/i, name: 'Hailuo(MiniMax)', genOnly: true },
  { re: /Pika ?Labs|pika\.art/i, name: 'Pika', genOnly: true },
  { re: /Luma ?AI|Dream Machine/i, name: 'Luma', genOnly: true },
  { re: /Ideogram/i, name: 'Ideogram', genOnly: true },
  { re: /Leonardo[. ]?Ai/i, name: 'Leonardo.Ai', genOnly: true },
  { re: /Bing Image Creator|Image Creator from (Microsoft|Designer)|Microsoft Designer/i, name: 'Microsoft 이미지 생성', genOnly: true },
  { re: /Meta AI|Imagine(d)? with (Meta|AI)/i, name: 'Meta AI', genOnly: true },
  { re: /(^|[^A-Za-z])Grok([^A-Za-z]|$)/, name: 'Grok(xAI)', genOnly: true },
  { re: /FLUX\.1|Black Forest Labs/i, name: 'FLUX', genOnly: true },
  { re: /Synthesia|HeyGen|(^|[^A-Za-z])D-ID([^A-Za-z]|$)/, name: 'AI 아바타 서비스', genOnly: true },
  { re: /ElevenLabs/i, name: 'ElevenLabs(AI 음성)', genOnly: true },
  { re: /Generative (Fill|Expand|Remove)/i, name: 'Adobe 생성형 채우기', genOnly: false },
  { re: /Magic Editor|Edited with Google AI|Reimagine/i, name: 'Google 포토 AI 편집', genOnly: false },
  { re: /Generative edit|생성형 편집|Galaxy AI/i, name: '갤럭시 AI 편집', genOnly: false },
];

const AI_PHRASES = /AI[- ]generated|Generated (by|with) AI|Made with AI|Created (by|with) AI|AI 생성|AI로 생성|인공지능으로 생성/i;

// ---------- 공개 함수 ----------

export async function inspectBlob(blob) {
  const read = async (start, end) =>
    new Uint8Array(await blob.slice(start, Math.min(end, blob.size)).arrayBuffer());
  return inspect(read, blob.size, blob.type || '', blob.name || '');
}

export async function inspect(read, size, mime = '', name = '') {
  const head = await read(0, Math.min(size, 64));
  const kind = sniff(head, mime, name);
  let segs = [];
  try {
    if (kind === 'jpeg') segs = await jpegSegments(read, size);
    else if (kind === 'png') segs = await pngChunks(read, size);
    else if (kind === 'webp') segs = await webpChunks(read, size);
    else if (kind === 'bmff') segs = await bmffBoxes(read, size);
    else segs = [{ label: 'head', bytes: await read(0, Math.min(size, MB)) }];
  } catch (e) {
    // 파일 구조가 깨져 있어도 읽은 데까지는 검사해요.
  }
  const texts = [];
  for (const s of segs) texts.push(await segText(s));
  return classify(kind, segs, texts);
}

// ---------- 파일 종류 알아내기 ----------

export function sniff(b, mime = '', name = '') {
  const s = (i, n) => String.fromCharCode(...b.subarray(i, i + n));
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpeg';
  if (b[0] === 0x89 && s(1, 3) === 'PNG') return 'png';
  if (s(0, 4) === 'RIFF' && s(8, 4) === 'WEBP') return 'webp';
  if (s(4, 4) === 'ftyp') return 'bmff';
  if (s(0, 4) === 'GIF8') return 'gif';
  const m = (mime + ' ' + name).toLowerCase();
  if (/mp4|mov|quicktime|heic|heif|avif|3gp|m4v/.test(m)) return 'bmff';
  return 'other';
}

// ---------- 구조 읽기 ----------

async function jpegSegments(read, size) {
  const b = await read(0, Math.min(size, 16 * MB));
  const out = [];
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) break;
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    if (m === 0xd9 || m === 0xda) break; // 여기부터는 화면 데이터
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2) break;
    const start = i + 4, end = Math.min(b.length, i + 2 + len);
    if ((m >= 0xe0 && m <= 0xef) || m === 0xfe) {
      out.push({ label: m === 0xfe ? 'COM' : 'APP' + (m - 0xe0), bytes: b.subarray(start, end) });
    }
    i += 2 + len;
  }
  return out;
}

async function pngChunks(read, size) {
  const b = await read(0, Math.min(size, 64 * MB));
  const keep = new Set(['tEXt', 'iTXt', 'zTXt', 'eXIf', 'caBX']);
  const out = [];
  let i = 8;
  while (i + 8 <= b.length) {
    const len = u32(b, i);
    const type = str(b, i + 4, 4);
    const start = i + 8, end = start + len;
    if (end > b.length) break;
    if (keep.has(type)) out.push({ label: type, bytes: b.subarray(start, end) });
    if (type === 'IEND') break;
    i = end + 4;
  }
  return out;
}

async function webpChunks(read, size) {
  const b = await read(0, Math.min(size, 64 * MB));
  const skip = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF']);
  const out = [];
  let i = 12;
  while (i + 8 <= b.length) {
    const type = str(b, i, 4);
    const len = (b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) | (b[i + 7] << 24)) >>> 0;
    const start = i + 8, end = Math.min(b.length, start + len);
    if (!skip.has(type)) out.push({ label: type.trim(), bytes: b.subarray(start, end) });
    i = start + len + (len & 1);
  }
  return out;
}

async function bmffBoxes(read, size) {
  const out = [];
  let off = 0, guard = 0;
  while (off + 8 <= size && guard++ < 2000) {
    const h = await read(off, off + 16);
    let len = u32(h, 0);
    const type = str(h, 4, 4);
    let hdr = 8;
    if (len === 1) { len = u32(h, 8) * 4294967296 + u32(h, 12); hdr = 16; }
    else if (len === 0) len = size - off;
    if (len < hdr) break;
    if (type === 'uuid') {
      const id = hex(await read(off + hdr, off + hdr + 16));
      const n = Math.min(len - hdr - 16, 32 * MB);
      const body = await read(off + hdr + 16, off + hdr + 16 + n);
      out.push({ label: id === C2PA_UUID ? 'c2pa-uuid' : id === XMP_UUID ? 'xmp-uuid' : 'uuid', bytes: body });
    } else if (type === 'moov' || type === 'meta') {
      const n = Math.min(len - hdr, 48 * MB);
      collectBoxes(await read(off + hdr, off + hdr + n), type, out, 0);
    } else if (!['mdat', 'free', 'skip', 'wide', 'ftyp', 'pnot'].includes(type) && len - hdr <= 4 * MB) {
      out.push({ label: type, bytes: await read(off + hdr, off + len) });
    }
    off += len;
  }
  return out;
}

const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'edts', 'dinf', 'udta', 'meta', 'ilst', 'iprp', 'ipco']);

function collectBoxes(b, parent, out, depth) {
  let i = 0;
  // ISO의 meta 상자는 앞에 버전·플래그 4바이트가 있어요(QuickTime의 meta는 없어요).
  if (parent === 'meta' && b.length >= 12 && u32(b, 0) === 0 && isType(str(b, 8, 4))) i = 4;
  while (i + 8 <= b.length && depth < 8) {
    let len = u32(b, i);
    const type = str(b, i + 4, 4);
    let hdr = 8;
    if (len === 1 && i + 16 <= b.length) { len = u32(b, i + 8) * 4294967296 + u32(b, i + 12); hdr = 16; }
    else if (len === 0) len = b.length - i;
    if (len < hdr || i + len > b.length) break;
    const body = b.subarray(i + hdr, i + len);
    if (type === 'stbl') { /* 샘플 표: 숫자뿐이라 건너뜀 */ }
    else if (type === 'uuid' && body.length >= 16) {
      const id = hex(body.subarray(0, 16));
      out.push({ label: id === C2PA_UUID ? 'c2pa-uuid' : id === XMP_UUID ? 'xmp-uuid' : 'uuid', bytes: body.subarray(16) });
    } else if (CONTAINERS.has(type)) collectBoxes(body, type, out, depth + 1);
    else if (body.length <= MB) out.push({ label: type, bytes: body });
    i += len;
  }
}

// ---------- 글자로 바꾸기 ----------

async function segText(seg) {
  const b = seg.bytes;
  try {
    if (seg.label === 'zTXt') {
      const k = b.indexOf(0);
      return latin1(b.subarray(0, k)) + '\n' + utf8(await inflate(b.subarray(k + 2)));
    }
    if (seg.label === 'iTXt') {
      const k = b.indexOf(0);
      const compressed = b[k + 1] === 1;
      const lang = b.indexOf(0, k + 3);
      const trans = b.indexOf(0, lang + 1);
      const text = b.subarray(trans + 1);
      return latin1(b.subarray(0, k)) + '\n' + utf8(compressed ? await inflate(text) : text);
    }
  } catch (e) { /* 압축 풀기 실패: 아래에서 원본 그대로 검사 */ }
  return utf8(b);
}

async function inflate(bytes) {
  if (typeof DecompressionStream === 'undefined') return bytes;
  const ds = new DecompressionStream('deflate');
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// ---------- 분류 ----------

export function classify(kind, segs, texts) {
  const all = texts.join('\n');
  const items = [];
  const tools = [];

  const hasC2PA = segs.some(s => ['caBX', 'c2pa-uuid', 'C2PA'].includes(s.label)) || /c2pa/.test(all);
  const composite = /compositeWithTrainedAlgorithmicMedia/.test(all) || /compositeSynthetic/.test(all);
  const fullAI = /trainedAlgorithmicMedia/.test(all); // 대문자 T로 시작하는 composite와 구분
  const algo = /(^|[^A-Za-z])algorithmicMedia/.test(all);
  const enhanced = /algorithmicallyEnhanced/.test(all);
  const camera = /digitalCapture|computationalCapture|negativeFilm|positiveFilm|compositeCapture/.test(all);
  const screen = /screenCapture/.test(all);
  const sdParams = /Steps:\s*\d+/.test(all) && /Sampler:/.test(all) && /CFG scale/i.test(all);
  const comfy = /"class_type"\s*:\s*"/.test(all) || /KSampler/.test(all);
  const phrase = AI_PHRASES.test(all);

  let genStrong = false, editTool = false;
  for (const t of TOOLS) {
    if (t.re.test(all)) {
      if (!tools.includes(t.name)) tools.push(t.name);
      if (t.genOnly && hasC2PA) genStrong = true;
      if (!t.genOnly) editTool = true;
    }
  }

  // 합성 기록이 있으면 '일부만 AI'로 봐요. 합성 재료 하나에 trainedAlgorithmicMedia가
  // 붙어 있어도 사진 전체를 AI로 만들었다는 뜻은 아니기 때문이에요.
  let level = 'none';
  if (composite) level = 'partial';
  else if (fullAI || sdParams || comfy || genStrong) level = 'ai';
  else if (tools.length || phrase || algo || editTool) level = 'sus';
  else if (camera) level = 'camera';

  if (composite) items.push({ tone: 'red', text: "파일 안에 '일부를 AI로 만들어 합성했다'는 표준 기록이 있어요." });
  else if (fullAI) items.push({ tone: 'red', text: "파일 안에 'AI로 만들었다'는 표준 기록(IPTC 디지털 소스 유형)이 있어요." });
  if (sdParams) items.push({ tone: 'red', text: 'AI 그림 프로그램(Stable Diffusion)의 설정값이 들어 있어요.' });
  if (comfy) items.push({ tone: 'red', text: 'AI 그림 프로그램(ComfyUI)의 작업 기록이 들어 있어요.' });
  if (tools.length) items.push({ tone: genStrong ? 'red' : 'amber', text: '기록에 AI 도구 이름이 보여요: ' + tools.join(', ') });
  if (phrase) items.push({ tone: 'amber', text: "'AI로 생성' 같은 문구가 기록에 들어 있어요." });
  if (algo && !fullAI) items.push({ tone: 'amber', text: '컴퓨터 프로그램으로 만들었다는 기록이 있어요.' });
  if (enhanced) items.push({ tone: 'info', text: 'AI 같은 프로그램으로 화질을 보정했다는 기록이 있어요.' });
  if (hasC2PA) items.push({ tone: 'info', text: '콘텐츠 자격증명(C2PA) 기록이 들어 있어요. 기록의 전자 서명이 진짜인지까지는 확인하지 않았어요.' });
  if (camera && level === 'camera') items.push({ tone: 'info', text: '카메라로 찍었다는 기록이 있어요. 이런 기록은 고칠 수 있어서 참고만 하세요.' });
  if (screen) items.push({ tone: 'info', text: '화면을 캡처한 파일이라는 기록이 있어요.' });
  if (!items.length) items.push({ tone: 'info', text: '파일 안에 AI 관련 기록이 없어요. 카톡으로 주고받거나 화면 녹화를 하면 이런 기록은 보통 지워져요.' });

  return { kind, level, hasC2PA, tools, items, segments: segs.length };
}

// ---------- 작은 도구 ----------

function u32(b, i) { return ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3]; }
function str(b, i, n) { let s = ''; for (let k = 0; k < n && i + k < b.length; k++) s += String.fromCharCode(b[i + k]); return s; }
function hex(b) { return Array.from(b, x => x.toString(16).padStart(2, '0')).join(''); }
function isType(t) { return /^[A-Za-z0-9 ©_]{4}$/.test(t); }
function latin1(b) { let s = ''; for (const x of b) s += String.fromCharCode(x); return s; }
const dec = new TextDecoder('utf-8');
function utf8(b) { return dec.decode(b); }
