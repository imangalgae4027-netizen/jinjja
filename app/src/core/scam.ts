// scam.ts — 화면에서 읽은 글자로 두 가지를 찾아요. (모두 폰 안에서, 무료)
//   1) 플랫폼 AI 표시: 인스타그램 'AI 정보', 유튜브 '변경되었거나 합성된 콘텐츠', 틱톡 'AI 생성' 같은 표시
//   2) 돈을 노리는 문구: 투자 권유, 송금, 앱 설치, 링크, 대출, 개인정보 요구 등
// 안드로이드 감시 서비스도 같은 목록을 써요(앱이 config.json으로 넘겨줘요). 그래서 정규식은
// 자바스크립트와 자바(코틀린) 양쪽에서 똑같이 동작하는 쉬운 문법만 써요.

export type ScamFlag = 'invest' | 'money' | 'app' | 'link' | 'contact' | 'urgent' | 'gov' | 'prize' | 'loan' | 'personal';

// 플랫폼·법에 따른 AI 표시 문구 (띄어쓰기·대소문자는 무시하고 비교해요)
export const AI_LABELS: string[] = [
  'AI 정보', 'AI info',
  '변경되었거나 합성된 콘텐츠', '변경되거나 합성된 콘텐츠', '합성되거나 변경된 콘텐츠', '변경 또는 합성된 콘텐츠', 'Altered or synthetic content',
  'AI 생성 콘텐츠', 'AI 생성물', 'AI로 생성', 'AI로 만든 콘텐츠', 'AI로 제작', '인공지능으로 생성', '인공지능 생성',
  // 틱톡: 자동 표시 'AI 생성', 크리에이터 표시 '크리에이터가 AI 생성으로 라벨 지정함'
  'AI 생성', '크리에이터가 AI 생성으로 라벨 지정함',
  'AI-generated', 'AI generated', 'Made with AI', 'Creator labeled as AI-generated', 'Made with Google AI',
  'Imagined with AI', 'AI生成',
];

// AI 영상·사진 생성기가 화면에 남기는 워터마크 글자. 안드로이드 감시 서비스(Rules.kt DEFAULT_MARKS)와 같아요.
// 한 줄이 워터마크 글자'만'일 때만 맞다고 봐요(@아이디는 빼고 봐요). 그래서 'Lo veo'(스페인어 문장) 같은 건 세지 않아요.
export const AI_MARKS: { name: string; keys: string[] }[] = [
  { name: 'Sora', keys: ['sora', 'sora2', 'openaisora'] },
  { name: 'Veo', keys: ['veo', 'veo2', 'veo3', 'veo31', 'googleveo'] },
  { name: 'Kling', keys: ['kling', 'klingai', '可灵', '可灵ai'] },
  { name: 'Hailuo', keys: ['hailuo', 'hailuoai', '海螺ai'] },
  { name: 'Vidu', keys: ['vidu', 'viduai'] },
  { name: 'PixVerse', keys: ['pixverse', 'pixverseai'] },
  { name: 'Pika', keys: ['pika', 'pikaart'] },
  { name: 'Jimeng', keys: ['jimeng', 'jimengai', '即梦', '即梦ai', 'dreamina'] },
  { name: 'Runway', keys: ['runwayml', 'runwaygen3', 'runwaygen4'] },
  { name: 'Luma', keys: ['lumaai', 'dreammachine', 'lumadreammachine'] },
  { name: 'HeyGen', keys: ['heygen'] },
  { name: 'Synthesia', keys: ['synthesia'] },
  { name: 'Hedra', keys: ['hedra'] },
  { name: 'Grok Imagine', keys: ['grokimagine'] },
];

export const SCAM_PATTERNS: Record<ScamFlag, string> = {
  invest: '(투자|수익률|수익\\s*보장|원금\\s*보장|리딩\\s*방|주식\\s*추천|종목\\s*추천|코인|비트코인|가상\\s*(화폐|자산)|급등주|고수익|월\\s*\\d+\\s*%|\\d+\\s*배\\s*수익)',
  money: '(송금|입금|계좌\\s*(번호|이체)|이체|보내\\s*주세요|선입금|수수료\\s*(입금|납부)|보증금\\s*입금)',
  app: '(앱\\s*을?\\s*(설치|다운)|어플\\s*을?\\s*(설치|다운)|\\.apk|apk\\s*파일|원격\\s*(앱|제어|지원)|팀뷰어|애니데스크)',
  link: '(링크\\s*를?\\s*(클릭|눌러|접속)|https?://|bit\\.ly|me2\\.kr|아래\\s*주소|프로필\\s*링크)',
  contact: '(카톡\\s*(으로)?\\s*(문의|상담|연락)|오픈\\s*채팅|텔레그램|상담\\s*신청|전화\\s*주세요|문자\\s*주세요|01[016789]-?\\d{3,4}-?\\d{4})',
  urgent: '(오늘만|선착순|마감\\s*임박|지금\\s*바로|한정\\s*(수량|인원)|긴급|즉시\\s*(지급|입금))',
  gov: '(정부\\s*지원금|재난\\s*지원금|국가\\s*지원금|지원금\\s*(신청|대상|지급)|환급금|정책\\s*자금)',
  prize: '(당첨|경품|무료\\s*증정|추첨\\s*을?\\s*통해)',
  loan: '(대출|저금리|대환|한도\\s*조회|무직자|신용\\s*등급\\s*상관)',
  personal: '(주민\\s*(등록)?\\s*번호|비밀\\s*번호|인증\\s*번호|OTP|보안\\s*카드|신분증\\s*(사진|촬영|사본))',
};

const HARD: ScamFlag[] = ['invest', 'money', 'app', 'link', 'loan', 'personal'];
const COMPILED = Object.entries(SCAM_PATTERNS).map(([k, src]) => [k as ScamFlag, new RegExp(src, 'i')] as const);

const squash = (s: string) => s.replace(/\s+/g, '').toLowerCase();
const LABELS = AI_LABELS.map(l => ({ text: l, key: squash(l) }));

// 줄 단위로 비교해요. 표시는 보통 짧은 한 줄이라, 긴 문장 속 단어는 세지 않아요.
export function findLabels(lines: string[]): string[] {
  const out: string[] = [];
  for (const raw of lines) {
    const line = squash(raw);
    if (!line) continue;
    for (const l of LABELS) {
      const slack = l.key.length < 8 ? 6 : 14;
      if (line.includes(l.key) && line.length <= l.key.length + slack && !out.includes(l.text)) out.push(l.text);
    }
  }
  return out;
}

const HANDLE = /@[A-Za-z0-9_.]+/g;
const MARK_SEP = /[|·•:\-–—_*#©®™.,]/g;
export const markKey = (line: string) => squash(String(line || '').replace(HANDLE, ' ').replace(MARK_SEP, ' '));

// 워터마크: 줄 전체가 생성기 이름(과 @아이디)일 때만. 예: 'Sora @minsu', 'KLING AI', 'Veo'
export function findMarks(lines: string[]): string[] {
  const out: string[] = [];
  for (const raw of lines) {
    const k = markKey(raw);
    if (!k || k.length > 24) continue;
    for (const m of AI_MARKS) if (m.keys.includes(k) && !out.includes(m.name)) out.push(m.name);
  }
  return out;
}

export interface ScamResult {
  level: 'none' | 'caution' | 'danger';
  flags: ScamFlag[];
}

export function scamCheck(text: string): ScamResult {
  const t = String(text || '');
  const flags = COMPILED.filter(([, re]) => re.test(t)).map(([k]) => k);
  if (!flags.length) return { level: 'none', flags };
  const hard = flags.some(f => HARD.includes(f));
  const danger = flags.includes('personal') || (hard && flags.length >= 2) || (flags.includes('invest') && flags.includes('contact'));
  return { level: danger ? 'danger' : 'caution', flags };
}

// 안드로이드 감시 서비스에 넘겨줄 설정 일부
export function rulesForNative() {
  return { aiLabels: AI_LABELS, aiMarks: AI_MARKS, scam: SCAM_PATTERNS, hard: HARD };
}
