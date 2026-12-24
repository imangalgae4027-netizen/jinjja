// App.tsx — 진짜일까 앱 (모두 휴대폰 안에서, 무료)
// 안드로이드: 한 번 켜 두면 어떤 앱을 보든 화면을 계속 살펴보고, 화면 구석 표시와 알림으로 알려요(MonitorCard).
// 직접 검사: 사진·영상 고르기(또는 다른 앱에서 '공유'로 보내기)
//   → ① 파일 기록 검사 → ② 장면 뽑기 → ③ 폰 안 AI 모델 + 글자 읽기 → ④ 판정 합치기 → ⑤ 결과
//   → 확실한 정답이 있으면 이 폰의 AI가 스스로 배워요.
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform, Pressable, ScrollView, Share, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import * as Speech from 'expo-speech';
import * as Linking from 'expo-linking';
import { useShareIntent } from 'expo-share-intent';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Native, type MonitorState } from './modules/jinjja-native';
import { inspectFile } from './src/media/reader';
import { imageShots, videoShots, type Shot } from './src/media/frames';
import { analyzeShots, teachSet, type Analysis } from './src/ai/analyze';
import { flushContrib, learn, syncFromMonitor } from './src/ai/learn';
import { MODEL_URL, checkForUpdate, getModelState, loadLocal, onModelState, type ModelState } from './src/ai/models';
import { monitorAvailable, monitorState, readAlerts, writeConfig, type Alert } from './src/ai/monitor';
import { combine, shareText, speechText, type Verdict } from './src/core/judge';
import type { MetaResult } from './src/core/detect';
import { privacyUrl } from './src/core/links';
import { usePalette, type Palette } from './src/ui/theme';
import { ResultCard } from './src/ui/ResultCard';
import { WorkCard, type Steps } from './src/ui/WorkCard';
import { ModelCard } from './src/ui/ModelCard';
import { AlertList, MonitorCard } from './src/ui/MonitorCard';

// Expo Go 앱으로 시험할 때는 '공유로 보내기'(네이티브 기능)를 끄고, 고르기만 써요.
const IN_EXPO_GO = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

// 개인정보 처리방침(앱 안에서도 열 수 있어야 해요)
const PRIVACY_URL = privacyUrl(process.env.EXPO_PUBLIC_PRIVACY_URL, MODEL_URL);

type Picked = { uri: string; name: string; mime: string; width?: number | null; height?: number | null; durationMs?: number | null };
type Phase =
  | { kind: 'idle' }
  | { kind: 'working'; name: string; steps: Steps }
  | { kind: 'result'; r: Verdict; thumbs: string[]; an: Analysis | null; auto: string };

// 처음 화면에 보이는 예시 결과
const EXAMPLE: Verdict = {
  v: 1, level: 'sus', tone: 'amber', title: 'AI로 만든 흔적이 보여요', sub: '폰 안 AI 판별 모델이 AI로 만든 사진·영상과 비슷하다고 봐요.',
  scam: { level: 'danger', reasons: ['투자나 주식·코인을 권해요', '전화나 카톡으로 연락하라고 해요', '"오늘만", "선착순"처럼 재촉해요'] },
  kind: 'video', duration: 24, name: '예시 영상',
  frames: [
    { t: 2, score: 18, sign: '' }, { t: 7, score: 34, sign: '' },
    { t: 12, score: 78, sign: 'AI 흔적이 많이 보여요.' }, { t: 17, score: 71, sign: 'AI 흔적이 많이 보여요.' },
    { t: 22, score: 44, sign: '' },
  ],
  meta: { items: [{ tone: 'info', text: '파일 안에 AI 관련 기록이 없어요. 카톡으로 주고받거나 화면 녹화를 하면 이런 기록은 보통 지워져요.' }], tools: [] },
  ai: { ai_score: 72, confidence: 'medium', ai_signs: ['폰 안 AI 판별 모델이 AI로 만든 사진·영상과 비슷하다고 봐요.', '5개 장면 중 2개에서 흔적이 높게 나왔어요.'], real_signs: [], text_seen: '', summary: 'AI로 만들었을 수 있어요. 한 번 더 확인해 보세요. 돈을 보내거나 앱을 깔기 전에 꼭 가족과 상의하세요.', labels: [], model: true, modelVersion: '' },
  aiNote: '',
};

export default function App() {
  return (
    <SafeAreaProvider>
      <Main />
    </SafeAreaProvider>
  );
}

function Main() {
  const p = usePalette();
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [speaking, setSpeaking] = useState(false);
  const [notice, setNotice] = useState('');
  const [model, setModel] = useState<ModelState>(getModelState());
  const [mon, setMon] = useState<MonitorState>(monitorState());
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [taught, setTaught] = useState<0 | 1 | null>(null);
  const [tick, setTick] = useState(0);
  const busy = useRef(false);
  const ctl = useRef<AbortController | null>(null);
  const scroll = useRef<ScrollViewInstance>(null);
  const alertsY = useRef(0);
  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntent({ disabled: IN_EXPO_GO });
  const url = Linking.useURL();

  // 감시 서비스·학습 상태 새로 보기
  const refresh = useCallback(() => {
    syncFromMonitor();
    setMon(monitorState());
    setAlerts(readAlerts());
    setTick(t => t + 1);
  }, []);

  // 처음 켤 때: 받아 둔 모델 불러오기 → 새 모델 확인(이틀에 한 번) → 감시 서비스가 모은 예시 배우기 → 익명 기여 보내기
  useEffect(() => {
    const off = onModelState(setModel);
    (async () => {
      await loadLocal();
      writeConfig();
      refresh();
      await checkForUpdate({ auto: true });
      flushContrib();
    })();
    const app = AppState.addEventListener('change', st => { if (st === 'active') { refresh(); flushContrib(); } });
    const subs = Native ? [
      Native.addListener('onAlert', refresh),
      Native.addListener('onFeedback', refresh),
      Native.addListener('onLearn', refresh),
      Native.addListener('onMonitor', refresh),
    ] : [];
    return () => { off(); app.remove(); subs.forEach(s => s.remove()); };
  }, [refresh]);

  // 알림·화면 구석 표시에서 앱을 열었을 때: jinjja://alert/<id> → 알림 기록, jinjja://monitor → 맨 위(항상 살펴보기)
  useEffect(() => {
    if (!url) return;
    if (url.includes('alert/')) setTimeout(() => scroll.current?.scrollTo({ y: Math.max(0, alertsY.current - 12), animated: true }), 400);
    else if (url.includes('monitor')) setTimeout(() => scroll.current?.scrollTo({ y: 0, animated: true }), 300);
  }, [url]);

  const run = useCallback(async (f: Picked) => {
    if (busy.current) return;
    busy.current = true;
    setNotice('');
    setTaught(null);
    Speech.stop();
    setSpeaking(false);
    const name = f.name || '이름 없는 파일';
    const isVideo = f.mime.startsWith('video/') || /\.(mp4|mov|m4v|3gp|webm|mkv)$/i.test(name);
    const kind = isVideo ? 'video' : 'image';
    let steps: Steps = { meta: 'doing', frames: 'wait', ai: 'wait', note: { meta: '', frames: '', ai: '' } };
    const show = (patch: Partial<Omit<Steps, 'note'>>, note: Partial<Steps['note']> = {}) => {
      steps = { ...steps, ...patch, note: { ...steps.note, ...note } };
      setPhase({ kind: 'working', name, steps });
    };
    show({});
    try {
      // ① 파일 기록
      let meta: MetaResult | null = null;
      try { meta = await inspectFile(f.uri, f.mime, name); } catch { meta = null; }
      const found = !!meta && ['ai', 'partial', 'sus'].includes(meta.level);
      show({ meta: 'done', frames: 'doing' }, { meta: found ? 'AI 기록 있음' : 'AI 기록 없음' });

      // ② 장면 뽑기
      let shots: Shot[] = [];
      let duration = 0;
      let aiNote = '';
      try {
        if (isVideo) {
          const v = await videoShots(f.uri, (f.durationMs ?? 0) / 1000, 10, (i, n) => show({}, { frames: `${i}/${n}장` }));
          shots = v.shots;
          duration = v.duration;
        } else {
          shots = await imageShots(f.uri, f.width, f.height);
        }
      } catch {
        aiNote = isVideo
          ? '이 영상에서 장면을 뽑지 못했어요. 화면 녹화 파일(MP4)로 다시 해 주세요.'
          : '이 사진을 열지 못했어요. 캡처한 사진으로 다시 해 주세요.';
      }
      const views = shots.filter(s => s.tile === 0);
      const times = views.map(s => s.t ?? 0);
      show({ frames: shots.length ? 'done' : 'fail', ai: shots.length ? 'doing' : 'fail' }, { frames: shots.length ? `${views.length}장` : '실패' });

      // ③ 폰 안 AI 분석
      let an: Analysis | null = null;
      if (shots.length) {
        ctl.current = new AbortController();
        try {
          an = await analyzeShots(kind, shots, (i, n) => show({}, { ai: `${i}/${n}` }), ctl.current.signal);
          if (ctl.current.signal.aborted) aiNote = '분석을 멈췄어요. 살펴본 장면까지만 보여 드려요.';
        } catch {
          aiNote = '폰 안 AI 분석이 중간에 멈췄어요. 다시 해 주세요.';
        } finally {
          ctl.current = null;
        }
      }
      if (!Native) aiNote = aiNote || 'Expo Go 시험 앱이라 파일 기록만 살펴봤어요. 진짜일까 앱으로 설치하면 폰 안 AI가 장면도 살펴봐요.';

      // ④ 판정 합치기
      const r = combine({ meta, ai: an?.ai ?? null, aiNote, kind, duration, times, name });

      // ⑤ 정답이 확실하면 스스로 배우기
      let auto = '';
      if (an && an.embeds.length) {
        const xs: Parameters<typeof learn>[0] = [];
        if (meta?.level === 'ai' || meta?.level === 'partial') {
          teachSet(an, kind, 1).forEach(e => xs.push({ e, y: 1, src: 'meta' }));
          auto = '파일 기록으로 AI라는 게 확실해서, 이 폰의 AI가 이 장면을 배웠어요.';
        } else if (an.ai.labels?.length) {
          teachSet(an, kind, 1).forEach(e => xs.push({ e, y: 1, src: 'platform' }));
          auto = "화면의 AI 표시로 정답이 확실해서, 이 폰의 AI가 이 장면을 배웠어요.";
        } else if (meta?.level === 'camera') {
          teachSet(an, kind, 0).forEach(e => xs.push({ e, y: 0, src: 'camera' }));
        }
        if (!xs.length) auto = '';
        // 결과를 먼저 보여 주고, 배우기(1초쯤 걸릴 수 있어요)는 바로 뒤에 해요.
        setTimeout(() => { learn(xs); flushContrib(); setTick(t => t + 1); }, 60);
      }
      setPhase({ kind: 'result', r, thumbs: isVideo ? views.map(s => s.uri) : [f.uri], an, auto });
    } finally {
      busy.current = false;
    }
  }, []);

  // 다른 앱에서 '공유'로 보낸 사진·영상
  useEffect(() => {
    if (!hasShareIntent) return;
    const file = shareIntent.files?.[0];
    if (file) {
      run({ uri: file.path, name: file.fileName, mime: file.mimeType, width: file.width, height: file.height, durationMs: file.duration });
    } else if (shareIntent.webUrl || shareIntent.text) {
      setNotice('링크는 아직 검사할 수 없어요. 영상은 화면 녹화를, 사진은 캡처를 해서 보내 주세요.');
    }
    resetShareIntent();
  }, [hasShareIntent, shareIntent, resetShareIntent, run]);

  const pick = async () => {
    if (busy.current) return;
    const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], quality: 1, allowsEditing: false });
    if (res.canceled || !res.assets?.length) return;
    const a = res.assets[0];
    const video = a.type === 'video';
    run({ uri: a.uri, name: a.fileName ?? (video ? '영상' : '사진'), mime: a.mimeType ?? (video ? 'video/mp4' : 'image/jpeg'), width: a.width, height: a.height, durationMs: a.duration ?? null });
  };

  const listen = (r: Verdict) => {
    if (speaking) { Speech.stop(); setSpeaking(false); return; }
    setSpeaking(true);
    const done = () => setSpeaking(false);
    Speech.speak(speechText(r), { language: 'ko-KR', rate: 0.9, onDone: done, onStopped: done, onError: done });
  };

  const share = (r: Verdict) => { Share.share({ message: shareText(r) }).catch(() => {}); };

  const teach = (y: 0 | 1) => {
    if (phase.kind !== 'result' || !phase.an) return;
    const xs = teachSet(phase.an, phase.r.kind, y).map(e => ({ e, y, src: 'user' as const }));
    setTaught(y);
    setTimeout(() => { learn(xs); flushContrib(); setTick(t => t + 1); }, 60);
  };

  const shown = phase.kind === 'result' ? phase.r : EXAMPLE;

  return (
    <SafeAreaView style={[s.safe, { backgroundColor: p.hero }]} edges={['top', 'left', 'right']}>
      <StatusBar style="light" />
      <ScrollView ref={scroll} style={{ backgroundColor: p.bg }} contentContainerStyle={s.scroll}>
        <View style={[s.hero, { backgroundColor: p.hero }]}>
          <Text style={s.brand} accessibilityRole="header">진짜일까</Text>
          {monitorAvailable ? (
            <>
              <Text style={s.h1}>보고 있는 화면,{'\n'}진짜일까?</Text>
              <Text style={s.lead}>켜 두면 유튜브·틱톡·인스타그램·카톡 등 어떤 앱을 보든, 화면 구석의 작은 표시가 AI 흔적을 계속 알려 드려요. 모두 휴대폰 안에서 살펴봐요.</Text>
              <MonitorCard p={p} st={mon} onChanged={refresh} flush />
              <Text style={s.section}>사진·영상을 직접 골라 검사하기</Text>
              <Pressable onPress={pick} style={({ pressed }) => [s.pick, s.pick2, pressed && s.pressed]} accessibilityRole="button" accessibilityLabel="사진이나 영상 고르기">
                <Text style={[s.pickText, s.pickText2]}>사진·영상 고르기</Text>
              </Pressable>
            </>
          ) : (
            <>
              <Text style={s.h1}>이 사진·영상,{'\n'}진짜일까?</Text>
              <Text style={s.lead}>고르시면 AI로 만들었는지, 돈을 노리는 내용인지 쉬운 말로 알려 드려요. 모두 휴대폰 안에서 살펴봐요.</Text>
              <Pressable onPress={pick} style={({ pressed }) => [s.pick, pressed && s.pressed]} accessibilityRole="button" accessibilityLabel="사진이나 영상 고르기">
                <Text style={s.pickText}>사진·영상 고르기</Text>
              </Pressable>
            </>
          )}
          <Text style={s.hint}>갤러리나 다른 앱에서 '공유'를 누르고 진짜일까를 골라도 바로 검사해요. 메신저로 받은 영상은 먼저 휴대폰에 저장해 주세요.</Text>
          {notice ? <Text style={s.notice}>{notice}</Text> : null}
          <View style={s.cardWrap}>
            {phase.kind === 'working' ? (
              <WorkCard p={p} name={phase.name} steps={phase.steps} onStop={phase.steps.ai === 'doing' ? () => ctl.current?.abort() : undefined} />
            ) : (
              <ResultCard
                p={p}
                r={shown}
                thumbs={phase.kind === 'result' ? phase.thumbs : []}
                example={phase.kind === 'idle'}
                speaking={speaking}
                onListen={() => listen(shown)}
                onShare={() => share(shown)}
                onAgain={pick}
                canTeach={phase.kind === 'result' && !!phase.an?.embeds.length}
                taught={taught}
                autoLearned={phase.kind === 'result' ? phase.auto : ''}
                onTeach={teach}
              />
            )}
          </View>
        </View>
        <ModelCard key={`m${tick}`} p={p} m={model} onChanged={refresh} />
        {monitorAvailable ? (
          <View onLayout={e => { alertsY.current = e.nativeEvent.layout.y; }}>
            <AlertList p={p} alerts={alerts} onChanged={refresh} />
          </View>
        ) : null}
        {Platform.OS === 'ios' ? (
          <View style={[s.iosNote, { backgroundColor: p.soft }]}>
            <Text style={[s.body, { color: p.ink }]}>아이폰은 운영체제가 다른 앱 화면을 자동으로 보지 못하게 막아 둬서, 영상은 화면 녹화 후 공유로 보내 검사해 주세요.</Text>
          </View>
        ) : null}
        <About p={p} />
      </ScrollView>
    </SafeAreaView>
  );
}

const WAYS: [string, string][] = [
  ['파일 기록', "파일 안에 'AI로 만들었다'는 기록(C2PA 등)이 있는지 봐요. 있으면 가장 확실해요."],
  ['폰 안 AI 모델', '휴대폰 안의 AI 판별 모델이 장면마다 AI로 만든 사진·영상과 얼마나 비슷한지 봐요. 사진은 밖으로 보내지 않아요.'],
  ['AI 표시 찾기', "화면에 'AI 정보'처럼 플랫폼이 붙인 표시가 있는지 글자를 읽어 확인해요."],
  ['돈 얘기 확인', '화면 글자에 투자, 송금, 앱 설치 권유가 있으면 AI인지와 상관없이 알려 드려요.'],
  ['스스로 배우기', '정답이 확실한 장면이 생길 때마다 이 폰의 AI가 배우고, 매주 새로 학습한 모델도 받아요.'],
  ['가족과 상의', '결과를 자녀에게 보내 보세요. 마지막 안전장치예요.'],
];

function About({ p }: { p: Palette }) {
  return (
    <View>
      <View style={s.band}>
        <Text style={[s.h2, { color: p.ink }]}>여섯 가지로 살펴봐요</Text>
        <Text style={[s.body, { color: p.sub }]}>한 가지만 보면 틀리기 쉬워서, 여러 가지를 함께 봐요.</Text>
        {WAYS.map(([t, d]) => (
          <View key={t} style={[s.way, { backgroundColor: p.soft }]}>
            <Text style={[s.wayTitle, { color: p.ink }]}>{t}</Text>
            <Text style={[s.body, { color: p.sub }]}>{d}</Text>
          </View>
        ))}
        <Text style={[s.honest, { color: p.acc }]}>어떤 방법도 100% 맞히지는 못해요. 그래서 진짜일까는 "진짜예요"라고 말하지 않아요.</Text>
      </View>
      <View style={[s.band, { backgroundColor: p.soft }]}>
        <Text style={[s.h2, { color: p.ink }]}>알아 두세요</Text>
        {[
          '사진과 영상은 휴대폰 밖으로 나가지 않아요. 분석은 모두 휴대폰 안에서 해요.',
          '링크는 아직 검사할 수 없어요. 영상은 화면 녹화를, 사진은 캡처를 해서 골라 주세요.',
          '목소리가 AI인지는 아직 살펴보지 못해요.',
          '사기가 의심되면 112(경찰), 1332(금융감독원), 118(한국인터넷진흥원)에 전화하세요.',
        ].map(x => <Text key={x} style={[s.body, s.li, { color: p.ink }]}>• {x}</Text>)}
        {PRIVACY_URL ? (
          <Pressable onPress={() => { Linking.openURL(PRIVACY_URL).catch(() => {}); }} accessibilityRole="link" style={s.link}>
            <Text style={[s.body, s.linkText, { color: p.acc }]}>개인정보 처리방침 보기</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1 },
  scroll: { paddingBottom: 32 },
  hero: { paddingHorizontal: 18, paddingTop: 16, paddingBottom: 28 },
  brand: { color: '#fff', fontSize: 22, fontWeight: '900', marginBottom: 18 },
  h1: { color: '#fff', fontSize: 38, lineHeight: 44, fontWeight: '900', marginBottom: 14 },
  lead: { color: 'rgba(255,255,255,0.92)', fontSize: 19, lineHeight: 29, marginBottom: 22 },
  pick: { minHeight: 72, borderRadius: 20, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20 },
  pressed: { opacity: 0.85, transform: [{ translateY: 2 }] },
  pickText: { color: '#0b5d63', fontSize: 23, fontWeight: '900' },
  pick2: { minHeight: 64, backgroundColor: 'transparent', borderWidth: 2, borderColor: '#fff' },
  pickText2: { color: '#fff', fontSize: 21 },
  section: { color: '#fff', fontSize: 21, fontWeight: '900', marginTop: 28, marginBottom: 12 },
  hint: { color: 'rgba(255,255,255,0.85)', fontSize: 16, lineHeight: 24, marginTop: 14 },
  notice: { color: '#fff', backgroundColor: 'rgba(0,0,0,0.25)', fontSize: 17, lineHeight: 26, padding: 12, borderRadius: 12, marginTop: 12, overflow: 'hidden' },
  cardWrap: { marginTop: 24 },
  iosNote: { borderRadius: 18, padding: 18, marginHorizontal: 18, marginTop: 24 },
  band: { paddingHorizontal: 18, paddingVertical: 28 },
  h2: { fontSize: 28, fontWeight: '900', marginBottom: 6 },
  body: { fontSize: 17, lineHeight: 26 },
  way: { borderRadius: 16, padding: 16, marginTop: 12 },
  wayTitle: { fontSize: 20, fontWeight: '900', marginBottom: 4 },
  honest: { fontSize: 22, lineHeight: 30, fontWeight: '900', marginTop: 22 },
  li: { marginTop: 10 },
  link: { marginTop: 18, minHeight: 44, justifyContent: 'center' },
  linkText: { fontWeight: '700', textDecorationLine: 'underline' },
});
