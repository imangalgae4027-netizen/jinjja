// app.js — '진짜일까' 시제품의 화면 동작
// 순서: ① 파일 기록 검사(detect.js) → ② 장면 뽑기 → ③ Claude에게 장면 분석 요청
//       → ④ 판정 합치기(judge.js) → ⑤ 결과 보여 주기(소리로 듣기, 복사해서 보내기)
import { inspectBlob } from './detect.js';
import { buildPrompt, normalizeAI, combine, shareText, speechText, band, fmtTime } from './judge.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

const fileInput = $('#file');
const drop = $('#drop');
const out = $('#result');

let sample = null, limits = null, tts = null, speaking = false;
let ctl = null, busy = false;
let current = null;   // 지금 화면에 보이는 결과(plain JSON)
let isExample = true;
let thumbs = [];      // 이번 검사에서 뽑은 장면 미리보기(blob URL)

// 처음 화면에 보이는 예시 결과. index.html의 예시 카드와 같은 내용이에요.
const EXAMPLE = {
  v: 1, level: 'sus', tone: 'amber', title: 'AI로 만든 흔적이 보여요', sub: '장면마다 얼굴 모양이 조금씩 달라져요.',
  scam: { level: 'danger', reasons: ['유명인이 주식 투자를 권하는 광고예요.', '전화번호로 연락하라고 해요.', '"오늘만 무료"라며 재촉해요.'] },
  kind: 'video', duration: 24, name: '예시 영상',
  frames: [
    { t: 2, score: 18, sign: '' }, { t: 7, score: 34, sign: '배경 글자가 조금 뭉개져 있어요.' },
    { t: 12, score: 78, sign: '손가락이 여섯 개처럼 보여요.' }, { t: 17, score: 71, sign: '얼굴 경계가 흐려요.' },
    { t: 22, score: 44, sign: '' },
  ],
  meta: { items: [{ tone: 'info', text: '파일 안에 AI 관련 기록이 없어요. 카톡으로 주고받거나 화면 녹화를 하면 이런 기록은 보통 지워져요.' }], tools: [] },
  ai: { ai_score: 72, confidence: 'medium', ai_signs: ['장면마다 얼굴 모양이 조금씩 달라져요.', '손가락 수가 이상한 장면이 있어요.'], real_signs: [], text_seen: '', summary: 'AI로 만든 투자 광고일 수 있어요. 돈을 보내기 전에 꼭 가족과 상의하세요.' },
  aiNote: '',
};

const ERR = {
  not_granted: 'AI 분석을 허락하지 않으셔서 파일 기록만 살펴봤어요.',
  sampling_disabled: '이 계정에서는 AI 분석을 쓸 수 없어서 파일 기록만 살펴봤어요.',
  rate_limited: '지금은 AI 분석 요청이 많아요. 잠시 뒤에 다시 올려 주세요.',
  session_expired: 'Claude에 다시 로그인한 뒤 올려 주세요.',
  image_rejected: '장면 사진을 보내지 못했어요. 다른 파일로 해 주세요.',
  images_unavailable: '이 화면에서는 장면 사진을 보낼 수 없어서 파일 기록만 살펴봤어요.',
  refused: '이 장면은 분석할 수 없었어요. 파일 기록만 보여 드려요.',
  cancelled: '분석을 멈췄어요. 파일 기록만 보여 드려요.',
  invalid_json: 'AI 분석 답을 읽지 못해서 파일 기록만 보여 드려요. 다시 올리면 다시 분석해요.',
  empty_completion: 'AI 분석 답이 비어 있었어요. 다시 올려 주세요.',
};
const HIDE_CODES = ['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled', 'capability_removed'];

// ---------- Claude 기능 켜기 (없으면 파일 기록 검사만 해요) ----------

(async () => {
  try { sample = (await window.claude?.use?.('sample')) ?? null; } catch { sample = null; }
  if (sample) { try { limits = await sample.limits(); } catch { limits = null; } }
})();

(async () => {
  try { tts = (await window.claude?.use?.('tts')) ?? null; } catch { tts = null; }
  if (tts) {
    try { tts.onState(({ state }) => { speaking = state === 'speaking' || state === 'paused'; syncListen(); }); } catch { /* 상태 알림이 없어도 읽기는 돼요 */ }
  }
  syncListen();
})();

// ---------- 결과 그리기 ----------

function render(r, example = false) {
  current = r;
  isExample = example;
  const li = a => a.map(x => `<li>${esc(x)}</li>`).join('');
  const p = [];
  p.push(`<article class="card t-${esc(r.tone)}">`);
  if (example) p.push('<p class="ex">예시 화면이에요. 사진이나 영상을 올리면 이 자리에 결과가 나와요.</p>');
  else if (r.name) p.push(`<p class="ex">검사한 파일: ${esc(r.name)}</p>`);
  p.push(`<div class="verdict"><span class="lamp" aria-hidden="true">${r.tone === 'grey' ? '?' : '!'}</span><div><h2>${esc(r.title)}</h2><p>${esc(r.sub)}</p></div></div>`);

  if (r.scam) {
    const danger = r.scam.level === 'danger';
    p.push(`<div class="scam ${danger ? 'danger' : 'caution'}"><h3>${danger ? '돈 얘기가 나와요. 조심하세요' : '조심할 내용이 있어요'}</h3><ul>${li(r.scam.reasons)}</ul>`
      + '<p>돈을 보내거나, 앱을 깔거나, 링크를 누르기 전에 꼭 가족에게 먼저 물어보세요.</p>'
      + '<p class="tel">사기 같으면 <b>112</b> 경찰, <b>1332</b> 금융감독원</p></div>');
  }

  if (r.kind === 'video' && r.frames.length) {
    p.push('<div class="tl"><h3>장면별로 보면</h3><p class="cap">막대가 길수록 AI 흔적이 많이 보인 장면이에요.</p><ol>');
    r.frames.forEach((f, i) => {
      const b = band(f.score);
      const w = f.score === null ? 100 : Math.max(4, Number(f.score) || 0);
      const img = thumbs[i] ? `<img src="${esc(thumbs[i])}" alt="">` : '';
      p.push(`<li><span class="th">${img}</span><span class="tm">${fmtTime(f.t)}</span><span class="bar"><i class="${b.key}" style="width:${w}%"></i></span><span class="lv">${b.label}</span>${f.sign ? `<span class="sg">${esc(f.sign)}</span>` : ''}</li>`);
    });
    p.push('</ol></div>');
  } else if (r.kind === 'image' && thumbs[0]) {
    p.push(`<figure class="shot"><img src="${esc(thumbs[0])}" alt="검사한 사진"></figure>`);
  }

  if (r.aiNote) p.push(`<p class="note">${esc(r.aiNote)}</p>`);

  p.push('<details class="more"><summary>자세히 보기</summary>');
  p.push(`<h4>파일 기록</h4><ul>${li(r.meta.items.map(i => i.text))}</ul>`);
  if (r.ai) {
    if (r.ai.ai_signs.length) p.push(`<h4>AI로 보이는 이유</h4><ul>${li(r.ai.ai_signs)}</ul>`);
    if (r.ai.real_signs.length) p.push(`<h4>실제 촬영으로 보이는 이유</h4><ul>${li(r.ai.real_signs)}</ul>`);
    if (r.ai.text_seen) p.push(`<h4>화면에서 읽은 글자</h4><p>${esc(r.ai.text_seen)}</p>`);
    const conf = { low: '낮아요', medium: '보통이에요', high: '높아요' }[r.ai.confidence] || '낮아요';
    p.push(`<h4>AI 분석</h4><p>AI 흔적 점수 ${Number(r.ai.ai_score) || 0}점(100점 만점), 확신 정도 ${conf}.</p>`);
    if (r.ai.summary) p.push(`<p>${esc(r.ai.summary)}</p>`);
  }
  p.push('</details>');

  p.push('<div class="acts"><button type="button" class="main" data-act="listen" hidden>소리로 듣기</button>'
    + '<button type="button" data-act="copy">결과 복사하기</button>'
    + '<button type="button" data-act="again">다른 파일 검사하기</button></div><p class="done" role="status"></p>');
  p.push('<p class="gem">구글 AI로 만든 영상인지는 제미나이 앱에서 한 번 더 확인할 수 있어요. 같은 파일을 올리고 "구글 AI로 만든 거야?"라고 물어보세요. '
    + '<a href="https://gemini.google.com/app" target="_blank" rel="noopener">제미나이 열기</a></p>');
  p.push('</article>');
  out.innerHTML = p.join('');
  syncListen();
}

function showWork(name) {
  out.innerHTML = `<article class="card work"><h2>살펴보는 중이에요</h2><p class="ex">파일: ${esc(name)}</p><ol class="steps">`
    + '<li data-s="meta" data-state="doing"><span class="ic"></span><span>파일 기록 살펴보기</span><span class="st"></span></li>'
    + '<li data-s="frames" data-state="wait"><span class="ic"></span><span>장면 뽑기</span><span class="st"></span></li>'
    + '<li data-s="ai" data-state="wait"><span class="ic"></span><span>AI가 장면 살펴보기</span><span class="st"></span></li></ol>'
    + '<p class="cap">AI 분석은 보통 30초에서 1분쯤 걸려요.</p>'
    + '<button type="button" class="ghost" data-act="stop" hidden>멈추기</button></article>';
}

function step(name, state, text = '') {
  const li = out.querySelector(`[data-s="${name}"]`);
  if (!li) return;
  li.dataset.state = state;
  const st = li.querySelector('.st');
  if (st) st.textContent = text;
}

// ---------- 검사 전체 흐름 ----------

async function run(file) {
  if (busy || !file) return;
  busy = true;
  try {
    thumbs.forEach(u => URL.revokeObjectURL(u));
    thumbs = [];
    const name = file.name || '이름 없는 파일';
    const isVideo = /^video\//.test(file.type) || /\.(mp4|mov|m4v|3gp|webm|mkv)$/i.test(name);
    const kind = isVideo ? 'video' : 'image';
    showWork(name);
    out.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });

    // ① 파일 기록
    let meta;
    try { meta = await inspectBlob(file); }
    catch { meta = { level: 'none', items: [{ tone: 'info', text: '파일 기록을 읽지 못했어요.' }], tools: [] }; }
    step('meta', 'done', ['ai', 'partial', 'sus'].includes(meta.level) ? 'AI 기록 있음' : 'AI 기록 없음');

    // ② 장면 뽑기
    step('frames', 'doing');
    let shots = [], duration = 0, aiNote = '';
    try {
      if (isVideo) {
        const v = await videoFrames(file, maxImages(), (i, n) => step('frames', 'doing', `${i}/${n}장`));
        shots = v.frames;
        duration = v.duration;
      } else {
        shots = await imageShots(file);
      }
    } catch {
      aiNote = isVideo
        ? '이 영상은 화면에서 열 수 없었어요. 휴대폰 화면 녹화 파일(MP4)이나 캡처 사진으로 다시 올려 주세요.'
        : '이 사진은 화면에서 열 수 없었어요. 캡처한 JPG나 PNG 사진으로 다시 올려 주세요.';
    }
    const views = shots.filter(s => !s.tile);
    thumbs = views.map(s => s.url);
    step('frames', shots.length ? 'done' : 'fail', shots.length ? `${views.length}장` : '실패');

    // ③ Claude 장면 분석
    let ai = null;
    if (shots.length) {
      if (!sample) aiNote = 'AI 장면 분석은 Claude에 로그인한 화면에서만 돼요. 이번에는 파일 기록만 살펴봤어요.';
      else if (!limits?.images) aiNote = '이 화면에서는 장면 사진을 Claude에게 보낼 수 없어요. 이번에는 파일 기록만 살펴봤어요.';
      else {
        step('ai', 'doing');
        try {
          ai = await askClaude(shots, { kind, duration, meta });
          if (!ai) aiNote = 'AI 분석 답을 읽지 못했어요. 다시 올려 주세요.';
        } catch (e) {
          aiNote = ERR[e?.code] || 'AI 분석이 중간에 끊겼어요. 다시 올려 주세요.';
          if (HIDE_CODES.includes(e?.code)) sample = null;
          if (e?.code === 'images_unavailable') limits = null;
        }
      }
    }
    step('ai', ai ? 'done' : 'fail');

    // ④ 판정 합치기 → ⑤ 보여 주기
    render(combine({ meta, ai, aiNote, kind, duration, times: views.map(s => s.t), name }));
  } finally {
    busy = false;
  }
}

function maxImages() {
  return Math.max(1, Math.min(10, limits?.images?.maxCount || 10));
}

async function askClaude(shots, ctx) {
  const send = shots.slice(0, limits?.images?.maxCount || shots.length);
  const views = send.filter(s => !s.tile);
  const tiles = send.length - views.length;
  const prompt = buildPrompt({ kind: ctx.kind, duration: ctx.duration, times: views.map(s => s.t), tiles, meta: ctx.meta });
  ctl = new AbortController();
  const stopBtn = out.querySelector('[data-act="stop"]');
  if (stopBtn) stopBtn.hidden = false;
  const t0 = Date.now();
  const timer = setInterval(() => step('ai', 'doing', `${Math.round((Date.now() - t0) / 1000)}초`), 1000);
  try {
    const raw = await sample.json(prompt, { images: send.map(s => s.blob), modelTier: 'complex', signal: ctl.signal });
    return normalizeAI(raw, ctx.kind === 'video' ? views.length : 0);
  } finally {
    clearInterval(timer);
    ctl = null;
    if (stopBtn) stopBtn.hidden = true;
  }
}

// ---------- 장면 뽑기 ----------

function once(el, ev, ms) {
  return new Promise((resolve, reject) => {
    const end = ok => () => {
      clearTimeout(timer);
      el.removeEventListener(ev, onOk);
      el.removeEventListener('error', onBad);
      ok ? resolve() : reject(new Error(ev));
    };
    const onOk = end(true), onBad = end(false);
    const timer = setTimeout(onBad, ms);
    el.addEventListener(ev, onOk, { once: true });
    el.addEventListener('error', onBad, { once: true });
  });
}

async function videoFrames(file, max, onProgress) {
  const url = URL.createObjectURL(file);
  const v = document.createElement('video');
  v.muted = true; v.defaultMuted = true; v.playsInline = true; v.preload = 'auto';
  v.setAttribute('muted', ''); v.setAttribute('playsinline', ''); v.setAttribute('webkit-playsinline', '');
  const loaded = once(v, 'loadedmetadata', 15000);
  v.src = url;
  try {
    await loaded;
    let d = v.duration;
    if (!Number.isFinite(d) || d <= 0) {          // 길이가 안 잡히는 녹화 파일
      const p = once(v, 'seeked', 6000);
      v.currentTime = 1e6;
      await p.catch(() => {});
      d = v.duration;
    }
    if (!Number.isFinite(d) || d <= 0) d = 0;
    if (v.readyState < 2) await once(v, 'loadeddata', 10000).catch(() => {});
    try { await v.play(); v.pause(); } catch { /* 아이폰은 한 번 재생해야 장면이 그려지기도 해요 */ }

    // 2.5초마다 한 장, 최소 4장(짧은 영상은 1초에 한 장), 최대 max장
    const n = d <= 0 ? 1 : d < 4 ? Math.max(1, Math.ceil(d)) : Math.min(max, Math.max(4, Math.round(d / 2.5)));
    const frames = [];
    for (let i = 0; i < n; i++) {
      const t = d > 0 ? Math.min(Math.max(0, d - 0.15), ((i + 0.5) * d) / n) : 0;
      await seekTo(v, t);
      const shot = await grab(v, 1280, null, true, true);
      if (shot) frames.push({ t, ...shot });
      onProgress?.(i + 1, n);
    }
    if (!frames.length) throw new Error('no frames');
    return { frames, duration: d };
  } finally {
    v.removeAttribute('src');
    try { v.load(); } catch { /* 정리만 하는 단계 */ }
    URL.revokeObjectURL(url);
  }
}

async function seekTo(v, t) {
  if (Math.abs(v.currentTime - t) > 0.02) {
    const p = once(v, 'seeked', 8000);
    v.currentTime = t;
    await p.catch(() => {});
  }
  await new Promise(resolve => {
    let fired = false;
    const fin = () => { if (!fired) { fired = true; resolve(); } };
    if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(fin);
    setTimeout(fin, 250);
  });
}

async function imageShots(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const full = await grab(img, 1600, null, true, false);
    if (!full) throw new Error('decode');
    const shots = [{ t: null, ...full }];
    // 큰 사진은 네 조각으로 크게 확대해서 함께 보내요. 손가락·글자 같은 작은 흔적을 보기 위해서예요.
    const W = img.naturalWidth, H = img.naturalHeight;
    if (Math.max(W, H) >= 1400) {
      const tw = Math.round(W * 0.55), th = Math.round(H * 0.55);
      for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const rect = { sx: x ? W - tw : 0, sy: y ? H - th : 0, sw: tw, sh: th };
        const tile = await grab(img, 1280, rect, false, false);
        if (tile) shots.push({ t: null, tile: true, ...tile });
      }
    }
    return shots;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function grab(src, maxSide, rect, withUrl, checkBlank) {
  const W = src.videoWidth || src.naturalWidth, H = src.videoHeight || src.naturalHeight;
  if (!W || !H) return null;
  const { sx, sy, sw, sh } = rect || { sx: 0, sy: 0, sw: W, sh: H };
  const k = Math.min(1, maxSide / Math.max(sw, sh));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(sw * k));
  c.height = Math.max(1, Math.round(sh * k));
  const g = c.getContext('2d');
  const draw = () => g.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
  draw();
  if (checkBlank && blank(c)) { await sleep(300); draw(); if (blank(c)) return null; }
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.86));
  if (!blob) return null;
  return { blob, url: withUrl ? URL.createObjectURL(blob) : '' };
}

function blank(c) {
  try {
    const t = document.createElement('canvas');
    t.width = t.height = 12;
    const g = t.getContext('2d');
    g.drawImage(c, 0, 0, 12, 12);
    const d = g.getImageData(0, 0, 12, 12).data;
    let max = 0;
    for (let i = 0; i < d.length; i += 4) max = Math.max(max, d[i], d[i + 1], d[i + 2]);
    return max < 6;
  } catch { return false; }
}

// ---------- 버튼: 듣기, 복사, 다시 ----------

function syncListen() {
  const b = out.querySelector('[data-act="listen"]');
  if (!b) return;
  b.hidden = !tts;
  b.textContent = speaking ? '그만 듣기' : '소리로 듣기';
}

async function listen() {
  if (!tts || !current) return;
  if (speaking) { try { tts.stop(); } catch { /* 이미 끝났어요 */ } return; }
  try {
    await tts.speak(speechText(current), { rate: 0.9, language: 'ko' });
  } catch (e) {
    if (e?.code === 'not_granted') { tts = null; syncListen(); }
  }
}

async function copyResult() {
  const text = shareText(current);
  const msg = out.querySelector('.done');
  try {
    await navigator.clipboard.writeText(text);
    if (msg) msg.textContent = '복사했어요. 카카오톡 대화창을 길게 눌러 붙여 넣으세요.';
  } catch {
    let box = out.querySelector('.copybox');
    if (!box) {
      box = document.createElement('textarea');
      box.className = 'copybox';
      box.readOnly = true;
      box.setAttribute('aria-label', '보낼 결과 글');
      msg?.after(box);
    }
    box.value = text;
    box.focus();
    box.select();
    if (msg) msg.textContent = '아래 글을 길게 눌러 전체 선택한 뒤 복사하세요.';
  }
}

out.addEventListener('click', e => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const act = b.dataset.act;
  if (act === 'stop') ctl?.abort();
  else if (act === 'again') fileInput.click();
  else if (act === 'copy' && current) copyResult();
  else if (act === 'listen') listen();
});

fileInput.addEventListener('change', () => {
  const f = fileInput.files?.[0];
  fileInput.value = '';
  if (f) run(f);
});

['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => { const f = e.dataTransfer?.files?.[0]; if (f) run(f); });

// ---------- 새 버전이 올라와도 마지막 결과 유지 ----------

const hot = window.claude?.hot;
hot?.snapshot?.(() => ({ result: isExample ? null : current }));
const start = d => {
  if (d?.result?.v === 1) render(d.result);
  else { current = EXAMPLE; isExample = true; syncListen(); }
};
hot?.ready ? hot.ready(start) : start(hot?.data ?? {});
