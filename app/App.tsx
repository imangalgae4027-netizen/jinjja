// App.tsx — 진짜일까 앱 (모두 휴대폰 안에서, 무료)
// 첫 화면: ① 항상 살펴보기 상태 카드(안드로이드) ② 사진·영상 직접 검사 ③ 최근 알림 ④ 설정과 정보
// 직접 검사: 사진·영상 고르기(또는 다른 앱에서 '공유'로 보내기)
//   → ① 파일 기록 검사 → ② 장면 뽑기 → ③ 폰 안 AI 모델 + 글자 읽기 → ④ 판정 합치기 → ⑤ 결과
//   → 확실한 정답이 있으면 이 폰의 AI가 스스로 배워요.
// 어떤 오류가 나도 앱이 꺼지지 않게: 화면 오류는 Safe가, 그 밖의 오류는 errors.ts가 받아서 기록해요.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Linking as RNLinking, Platform, Pressable, ScrollView, Share, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';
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
import { installGlobalHandler, onFatal, record, safely } from './src/ai/errors';
import { flushContrib, learn, syncFromMonitor, syncHead } from './src/ai/learn';
import { MODEL_URL, checkForUpdate, getModelState, installPending, loadLocal, onModelState, type ModelState } from './src/ai/models';
import { checkEngineOnce } from './src/ai/engine';
import {
  GUIDE_RESTART, engineState, giveConsent, markProblemsSeen, monitorAvailable, monitorState, newProblems, notificationsAllowed, openAppInfo, resetEngine,
  openWatchSettings, problemText, readAlerts, restrictedLikely, startMonitoring, stopMonitoring, writeConfig, type Alert, type Problem,
} from './src/ai/monitor';
import { combine, shareText, speechText, type Verdict } from './src/core/judge';
import type { MetaResult } from './src/core/detect';
import { privacyUrl } from './src/core/links';
import { shadow, usePalette, type Palette } from './src/ui/theme';
import { ResultCard } from './src/ui/ResultCard';
import { WorkCard, type Steps } from './src/ui/WorkCard';
import { AlertList } from './src/ui/Alerts';
import { ConsentModal, EngineCard, ProblemCard, StatusCard, phaseOf } from './src/ui/Home';
import { Settings } from './src/ui/Settings';
import { Safe } from './src/ui/Safe';

installGlobalHandler();

// Expo Go 앱으로 시험할 때는 '공유로 보내기'(네이티브 기능)를 끄고, 고르기만 써요.
const IN_EXPO_GO = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

// 개인정보 처리방침(앱 안에서도 열 수 있어야 해요)
const PRIVACY_URL = privacyUrl(process.env.EXPO_PUBLIC_PRIVACY_URL, MODEL_URL);
const VERSION = Constants.expoConfig?.version ?? '';

type Picked = { uri: string; name: string; mime: string; width?: number | null; height?: number | null; durationMs?: number | null };
type Phase =
  | { kind: 'idle' }
  | { kind: 'working'; name: string; steps: Steps }
  | { kind: 'result'; r: Verdict; thumbs: string[]; an: Analysis | null; auto: string };

export default function App() {
  const [gen, setGen] = useState(0);
  const [fatal, setFatal] = useState('');
  useEffect(() => { onFatal(msg => setFatal(msg)); return () => onFatal(null); }, []);
  const restart = () => { setFatal(''); setGen(g => g + 1); };
  return (
    <SafeAreaProvider>
      <Safe key={gen} fallback={(msg, reset) => <Recover msg={msg} onRestart={() => { reset(); restart(); }} />}>
        {fatal ? <Recover msg={fatal} onRestart={restart} /> : <Main />}
      </Safe>
    </SafeAreaProvider>
  );
}

// 오류가 나도 앱을 끄지 않고 보여 주는 화면
function Recover({ msg, onRestart }: { msg: string; onRestart: () => void }) {
  const p = usePalette();
  return (
    <SafeAreaView style={[s.safe, { backgroundColor: p.bg }]}>
      <View style={s.recover}>
        <Text style={[s.recoverTitle, { color: p.ink }]}>잠깐 문제가 생겼어요</Text>
        <Text style={[s.body, { color: p.sub }]}>항상 살펴보기는 따로 돌아서 계속 살펴보고 있어요. 아래 버튼을 누르면 화면을 다시 불러와요.</Text>
        <Pressable onPress={onRestart} style={({ pressed }) => [s.primary, { backgroundColor: p.acc }, pressed && s.pressed]} accessibilityRole="button">
          <Text style={[s.primaryText, { color: p.on }]}>다시 불러오기</Text>
        </Pressable>
        <Pressable
          onPress={() => { Share.share({ message: `진짜일까 ${VERSION} 화면 오류\n${msg.slice(0, 3000)}` }).catch(() => {}); }}
          style={({ pressed }) => [s.secondary, { borderColor: p.rule }, pressed && s.pressed]}
          accessibilityRole="button"
        >
          <Text style={[s.secondaryText, { color: p.ink }]}>오류 내용 보내기</Text>
        </Pressable>
      </View>
    </SafeAreaView>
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
  const [notif, setNotif] = useState(true);
  const [consent, setConsent] = useState(false);
  const [starting, setStarting] = useState(false);
  const [tried, setTried] = useState(false);
  const [stopping, setStopping] = useState(0);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [engineResting, setEngineResting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [, setTick] = useState(0);
  const busy = useRef(false);
  const ctl = useRef<AbortController | null>(null);
  const scroll = useRef<ScrollViewInstance>(null);
  const alertsY = useRef(0);
  const enabledAt = useRef(0);
  const restricted = useMemo(() => restrictedLikely(), []);
  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntent({ disabled: IN_EXPO_GO });
  const url = Linking.useURL();

  // 감시 서비스·학습 상태 새로 보기(가벼워서 몇 초마다 해도 괜찮아요)
  const refresh = useCallback(() => {
    safely('sync', () => { syncFromMonitor(); });
    const st = monitorState();
    if (st.enabled && !st.running && !st.paused) { if (!enabledAt.current) enabledAt.current = Date.now(); } else enabledAt.current = 0;
    if (st.running) setTried(false);
    setMon(st);
    setEngineResting(!!engineState()?.broken);
    setAlerts(readAlerts());
    setTick(t => t + 1);
  }, []);

  // 처음 켤 때: 받아 둔 모델 확인 → 새 모델 확인(이틀에 한 번, 와이파이면 저절로 받기) → 예시 배우기 → 익명 기여 보내기
  useEffect(() => {
    // 모델이 준비되거나 바뀔 때마다 감시 서비스가 쓰는 판정 기준(head.json)도 바로 맞춰 둬요.
    const off = onModelState(m => {
      setModel(m);
      syncHead();
      // 모델이 준비되면(설치 뒤·새 모델 뒤 한 번) 이 휴대폰에서 AI 엔진이 제대로 도는지 점검해요.
      if (m.ready && !m.busy) setTimeout(() => { checkEngineOnce().then(() => { setProblems(newProblems()); setTick(t => t + 1); }).catch(() => {}); }, 2500);
    });
    (async () => {
      try {
        await loadLocal();
        writeConfig();
        refresh();
        setProblems(newProblems());
        notificationsAllowed().then(setNotif).catch(() => {});
        await checkForUpdate({ auto: true });
        flushContrib();
      } catch (e) {
        record('start', e);
      }
    })();
    const app = AppState.addEventListener('change', st => {
      if (st === 'active') { refresh(); flushContrib(); notificationsAllowed().then(setNotif).catch(() => {}); }
    });
    const subs = Native ? [
      Native.addListener('onAlert', refresh),
      Native.addListener('onFeedback', refresh),
      Native.addListener('onLearn', refresh),
      Native.addListener('onMonitor', refresh),
    ] : [];
    return () => { off(); app.remove(); subs.forEach(x => x.remove()); };
  }, [refresh]);

  // 앱이 앞에 있는 동안은 몇 초마다 상태를 봐요(설정에서 켜고 돌아오면 바로 '지켜보고 있어요'로 바뀌게).
  useEffect(() => {
    if (!monitorAvailable) return;
    const t = setInterval(() => { if (AppState.currentState === 'active') refresh(); }, 2500);
    return () => clearInterval(t);
  }, [refresh]);

  // 끄기를 누른 뒤 쉬기로 바뀔 때까지(보통 바로, 최대 15초) '끄는 중'으로 보여요.
  useEffect(() => {
    if (stopping && (!mon.running || !mon.enabled || mon.paused || Date.now() - stopping > 15000)) setStopping(0);
  }, [mon, stopping]);

  // 알림·화면 구석 표시에서 앱을 열었을 때: jinjja://alert/<id> → 알림 기록, jinjja://monitor → 맨 위
  useEffect(() => {
    if (!url) return;
    if (url.includes('alert/')) setTimeout(() => scroll.current?.scrollTo({ y: Math.max(0, alertsY.current - 12), animated: true }), 400);
    else if (url.includes('monitor')) setTimeout(() => scroll.current?.scrollTo({ y: 0, animated: true }), 300);
  }, [url]);

  const start = async () => {
    if (starting) return;
    setStarting(true);
    try {
      const m = getModelState();
      if (!m.ready && !m.busy && !m.pending) checkForUpdate().catch(() => {});
      const r = await startMonitoring();
      if (r === 'consent') setConsent(true);
      else if (r === 'access') setTried(true);
      else if (r === 'stuck') openWatchSettings(GUIDE_RESTART);
    } catch (e) {
      record('start-monitor', e);
    } finally {
      setStarting(false);
      refresh();
    }
  };

  const agree = () => {
    giveConsent();
    setConsent(false);
    setTimeout(start, 250);
  };

  const stop = () => {
    stopMonitoring();
    setStopping(Date.now());
    setTimeout(refresh, 800);
  };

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
    setTimeout(() => scroll.current?.scrollTo({ y: 0, animated: true }), 50);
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
      const views = shots.filter(x => x.tile === 0);
      const times = views.map(x => x.t ?? 0);
      show({ frames: shots.length ? 'done' : 'fail', ai: shots.length ? 'doing' : 'fail' }, { frames: shots.length ? `${views.length}장` : '실패' });

      // ③ 폰 안 AI 분석
      let an: Analysis | null = null;
      if (shots.length) {
        ctl.current = new AbortController();
        try {
          an = await analyzeShots(kind, shots, (i, n) => show({}, { ai: `${i}/${n}` }), ctl.current.signal);
          if (ctl.current.signal.aborted) aiNote = '분석을 멈췄어요. 살펴본 장면까지만 보여 드려요.';
        } catch (e) {
          record('analyze', e);
          aiNote = '폰 안 AI 분석이 중간에 멈췄어요. 다시 해 주세요.';
        } finally {
          ctl.current = null;
          try { Native?.forgetImage?.(); } catch { /* 이미 놓았어요 */ }
        }
      }
      if (an && !an.embeds.length && an.engineError && !aiNote) {
        aiNote = an.engineError === 'engine_broken'
          ? '이 휴대폰에서 AI 엔진이 여러 번 멈춰서 쉬고 있어요. 이번에는 파일 기록과 화면 글자만 살펴봤어요.'
          : an.engineError === 'no_model'
            ? 'AI 모델을 아직 받지 않아서 파일 기록과 화면 글자만 살펴봤어요.'
            : 'AI 엔진이 잠깐 멈췄다가 다시 켜졌어요. 한 번 더 검사해 주세요.';
        setProblems(newProblems());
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
          auto = '화면의 AI 표시로 정답이 확실해서, 이 폰의 AI가 이 장면을 배웠어요.';
        } else if (meta?.level === 'camera') {
          teachSet(an, kind, 0).forEach(e => xs.push({ e, y: 0, src: 'camera' }));
        }
        if (!xs.length) auto = '';
        // 결과를 먼저 보여 주고, 배우기(1초쯤 걸릴 수 있어요)는 바로 뒤에 해요.
        if (xs.length) setTimeout(() => safely('learn', () => { learn(xs); flushContrib(); setTick(t => t + 1); }), 60);
      }
      setPhase({ kind: 'result', r, thumbs: isVideo ? views.map(x => x.uri) : [f.uri], an, auto });
    } catch (e) {
      record('run', e);
      setPhase({ kind: 'idle' });
      setNotice('검사하다 문제가 생겼어요. 다른 사진이나 영상으로 다시 해 주세요.');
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
    try {
      const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], quality: 1, allowsEditing: false });
      if (res.canceled || !res.assets?.length) return;
      const a = res.assets[0];
      const video = a.type === 'video';
      run({ uri: a.uri, name: a.fileName ?? (video ? '영상' : '사진'), mime: a.mimeType ?? (video ? 'video/mp4' : 'image/jpeg'), width: a.width, height: a.height, durationMs: a.duration ?? null });
    } catch (e) {
      record('pick', e);
      setNotice('사진·영상을 열지 못했어요. 다시 한 번 골라 주세요.');
    }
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
    setTimeout(() => safely('teach', () => { learn(xs); flushContrib(); setTick(t => t + 1); }), 60);
  };

  const sendProblems = () => {
    Share.share({ message: problemText(problems, `앱 버전 ${VERSION}`) }).catch(() => {});
  };

  const retryEngine = async () => {
    if (retrying) return;
    setRetrying(true);
    try { await resetEngine(); } finally { setRetrying(false); refresh(); }
  };

  const stuckMs = enabledAt.current ? Date.now() - enabledAt.current : 0;
  const mphase = stopping ? 'stopping' : phaseOf(mon, stuckMs);

  return (
    <SafeAreaView style={[s.safe, { backgroundColor: p.bg }]} edges={['top', 'left', 'right', 'bottom']}>
      <StatusBar style="auto" />
      <ScrollView ref={scroll} style={{ backgroundColor: p.bg }} contentContainerStyle={s.scroll}>
        <View style={s.header}>
          <View style={[s.logo, { backgroundColor: p.acc }]}><Text style={[s.logoText, { color: p.on }]}>진</Text></View>
          <View style={s.flex}>
            <Text style={[s.brand, { color: p.ink }]} accessibilityRole="header">진짜일까</Text>
            <Text style={[s.tag, { color: p.sub }]}>AI로 만든 사진·영상, 휴대폰이 먼저 알려 드려요</Text>
          </View>
        </View>

        <ProblemCard p={p} list={problems} onSend={sendProblems} onClose={() => { markProblemsSeen(); setProblems([]); }} />
        {engineResting ? <EngineCard p={p} busy={retrying} onSend={sendProblems} onRetry={retryEngine} /> : null}

        {monitorAvailable ? (
          <StatusCard
            p={p} st={mon} phase={mphase} model={model} notif={notif} busy={starting} tried={tried && mphase === 'off'} restricted={restricted}
            onStart={start} onStop={stop} onRestart={() => openWatchSettings(GUIDE_RESTART)}
            onGetModel={() => { installPending().catch(() => {}); }}
            onRetryModel={() => { checkForUpdate({ force: true }).catch(() => {}); }}
            onNotif={() => { RNLinking.openSettings().catch(() => {}); }}
            onAppInfo={() => { openAppInfo(); }}
          />
        ) : null}

        <CheckCard p={p} primary={!monitorAvailable} onPick={pick} busy={phase.kind === 'working'} />
        {notice ? <Text style={[s.notice, { backgroundColor: p.amberbg, color: p.ink }]}>{notice}</Text> : null}

        {phase.kind === 'working' ? (
          <View style={s.gap}>
            <WorkCard p={p} name={phase.name} steps={phase.steps} onStop={phase.steps.ai === 'doing' ? () => ctl.current?.abort() : undefined} />
          </View>
        ) : phase.kind === 'result' ? (
          <View style={s.gap}>
            <ResultCard
              p={p}
              r={phase.r}
              thumbs={phase.thumbs}
              speaking={speaking}
              onListen={() => listen(phase.r)}
              onShare={() => share(phase.r)}
              onAgain={pick}
              canTeach={!!phase.an?.embeds.length}
              taught={taught}
              autoLearned={phase.auto}
              onTeach={teach}
            />
          </View>
        ) : null}

        {monitorAvailable ? (
          <View onLayout={e => { alertsY.current = e.nativeEvent.layout.y; }}>
            <AlertList p={p} alerts={alerts} onChanged={refresh} />
          </View>
        ) : null}

        {Platform.OS === 'ios' ? (
          <View style={[s.iosNote, shadow, { backgroundColor: p.card }]}>
            <Text style={[s.body, { color: p.ink }]}>아이폰은 운영체제가 다른 앱 화면을 자동으로 보지 못하게 막아 둬서, 영상은 화면 녹화 후 공유로 보내 검사해 주세요.</Text>
          </View>
        ) : null}

        <Settings p={p} model={model} onChanged={refresh} monitor={monitorAvailable} privacyUrl={PRIVACY_URL} />
        <Text style={[s.small, s.center, s.foot, { color: p.sub }]}>진짜일까 {VERSION} · 모두 휴대폰 안에서 살펴봐요</Text>
      </ScrollView>
      <ConsentModal p={p} visible={consent} onAgree={agree} onCancel={() => setConsent(false)} />
    </SafeAreaView>
  );
}

// 사진·영상 직접 검사 카드
function CheckCard({ p, primary, onPick, busy }: { p: Palette; primary: boolean; onPick: () => void; busy: boolean }) {
  return (
    <View style={[s.card, shadow, { backgroundColor: p.card }]}>
      <Text style={[s.h2, { color: p.ink }]}>사진·영상 직접 검사</Text>
      <Text style={[s.body, { color: p.sub }]}>갤러리에서 골라 검사해요. 다른 앱에서 '공유' → 진짜일까를 눌러도 돼요. 메신저로 받은 영상은 먼저 휴대폰에 저장해 주세요.</Text>
      <Pressable
        onPress={onPick}
        disabled={busy}
        style={({ pressed }) => [primary ? s.primary : s.secondary, primary ? { backgroundColor: p.acc } : { borderColor: p.acc }, pressed && s.pressed, busy && s.dim]}
        accessibilityRole="button"
        accessibilityLabel="사진이나 영상 고르기"
      >
        <Text style={[primary ? s.primaryText : s.secondaryText, { color: primary ? p.on : p.acc }]}>{busy ? '살펴보는 중…' : '사진·영상 고르기'}</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1 },
  flex: { flex: 1 },
  // 태블릿·가로 화면에서도 읽기 좋게 가운데에 너비를 맞춰요(안드로이드 16부터 큰 화면은 세로 고정이 풀려요).
  scroll: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 40, width: '100%', maxWidth: 720, alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 14, marginTop: 4 },
  logo: { width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  logoText: { fontSize: 22, fontWeight: '900' },
  brand: { fontSize: 24, fontWeight: '900' },
  tag: { fontSize: 14, lineHeight: 20, marginTop: 1 },
  card: { borderRadius: 24, padding: 18, marginTop: 16 },
  h2: { fontSize: 21, fontWeight: '800', marginBottom: 6 },
  body: { fontSize: 17, lineHeight: 26 },
  small: { fontSize: 15, lineHeight: 22 },
  center: { textAlign: 'center', marginTop: 10 },
  foot: { marginTop: 24 },
  gap: { marginTop: 16 },
  primary: { minHeight: 62, borderRadius: 18, alignItems: 'center', justifyContent: 'center', marginTop: 16, paddingHorizontal: 16 },
  primaryText: { fontSize: 21, fontWeight: '800' },
  secondary: { minHeight: 58, borderRadius: 18, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', marginTop: 16, paddingHorizontal: 16 },
  secondaryText: { fontSize: 19, fontWeight: '800' },
  pressed: { opacity: 0.85 },
  dim: { opacity: 0.6 },
  notice: { fontSize: 16, lineHeight: 24, padding: 14, borderRadius: 16, marginTop: 12, overflow: 'hidden' },
  iosNote: { borderRadius: 24, padding: 18, marginTop: 16 },
  recover: { flex: 1, padding: 24, justifyContent: 'center' },
  recoverTitle: { fontSize: 27, fontWeight: '800', marginBottom: 10 },
});
