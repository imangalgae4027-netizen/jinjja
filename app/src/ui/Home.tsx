// Home.tsx — 첫 화면의 큰 상태 카드(항상 살펴보기), 켜기 전 안내, 멈췄을 때 안내, 문제 알림
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { MonitorState } from '../../modules/jinjja-native';
import { mb } from '../core/manifest';
import type { ModelState } from '../ai/models';
import { isEngineProblem, problemLabel, type Problem } from '../ai/monitor';
import { shadow, type Palette } from './theme';

// 밀리초 → '1.4' 같은 초(소수 한 자리)
const secs = (ms: number) => (Math.max(0, ms) / 1000).toFixed(1);

export type Phase = 'off' | 'starting' | 'stopping' | 'on' | 'stuck';

// 화면 상태를 하나로 정리해요. stuckMs: 접근성은 켜졌는데 돌지 않은 시간
export function phaseOf(st: MonitorState, stuckMs: number): Phase {
  if (st.running) return 'on';
  if (st.paused) return 'off'; // 앱에서 꺼 둔 상태(접근성은 켜져 있어서 켜기만 누르면 돼요)
  if (st.enabled) return stuckMs >= 8000 ? 'stuck' : 'starting';
  return 'off';
}

function pct(busy: string): number | null {
  const m = /(\d{1,3})%/.exec(busy);
  return m ? Math.min(100, Number(m[1])) : null;
}

export function StatusCard({
  p, st, phase, model, notif, busy, tried, restricted,
  onStart, onStop, onRestart, onGetModel, onRetryModel, onNotif, onAppInfo,
}: {
  p: Palette; st: MonitorState; phase: Phase; model: ModelState; notif: boolean; busy: boolean;
  tried: boolean; restricted: boolean;
  onStart: () => void; onStop: () => void; onRestart: () => void; onGetModel: () => void; onRetryModel: () => void;
  onNotif: () => void; onAppInfo: () => void;
}) {
  const look = {
    on: { dot: p.green, halo: p.greenbg, title: '지켜보고 있어요', sub: '어떤 앱을 보든 화면 구석에 AI 판단을 보여 드려요. 강하게 의심되면 알림도 와요.' },
    starting: { dot: p.acc, halo: p.accSoft, title: '켜는 중이에요', sub: '잠시만 기다려 주세요.' },
    stopping: { dot: p.na, halo: p.greybg, title: '끄는 중이에요', sub: '몇 초 걸려요.' },
    stuck: { dot: p.amber, halo: p.amberbg, title: '살펴보기가 멈춰 있어요', sub: "앱이 갑자기 꺼지면 휴대폰이 살펴보기를 멈춰 둬요. 설정에서 '진짜일까 자동 살펴보기'를 껐다가 다시 켜 주세요." },
    off: st.paused
      ? { dot: p.na, halo: p.greybg, title: '꺼져 있어요', sub: '켜기만 누르면 바로 다시 지켜봐요. 휴대폰 설정에 다시 갈 필요 없어요.' }
      : { dot: p.na, halo: p.greybg, title: '꺼져 있어요', sub: '켜 두면 유튜브·틱톡·인스타그램 등 어떤 앱을 보든, 화면 구석에 AI 판단을 계속 보여 드려요.' },
  }[phase];
  const progress = model.busy ? pct(model.busy) : null;

  return (
    <View style={[s.card, shadow, { backgroundColor: p.card }]}>
      <View style={s.top}>
        <View style={[s.halo, { backgroundColor: look.halo }]}>
          <View style={[s.dot, { backgroundColor: look.dot }]} />
        </View>
        <View style={s.flex}>
          <Text style={[s.kicker, { color: p.sub }]}>보고 있는 화면 항상 살펴보기</Text>
          <Text style={[s.title, { color: phase === 'stuck' ? p.amber : p.ink }]} accessibilityRole="header">{look.title}</Text>
        </View>
      </View>
      <Text style={[s.body, { color: p.sub }]}>{look.sub}</Text>

      {phase === 'on' ? (
        <View style={s.chips}>
          <View style={[s.chip, { backgroundColor: p.greybg }]}><Text style={[s.chipText, { color: p.ink }]}>살펴본 장면 {st.scans}</Text></View>
          <View style={[s.chip, { backgroundColor: p.greybg }]}><Text style={[s.chipText, { color: p.ink }]}>알림 {st.alerts}</Text></View>
          {st.sceneMs ? (
            <View style={[s.chip, { backgroundColor: p.greybg }]}><Text style={[s.chipText, { color: p.ink }]}>새 영상 첫 표시 {secs(st.sceneMs)}초</Text></View>
          ) : null}
          {st.inferMs ? (
            <View style={[s.chip, { backgroundColor: p.greybg }]}><Text style={[s.chipText, { color: p.ink }]}>AI 계산 {secs(st.inferMs)}초</Text></View>
          ) : null}
        </View>
      ) : null}

      {/* AI 모델 상태: 없으면 살펴볼 수 없어서 여기서 바로 받게 해요 */}
      {model.busy ? (
        <View style={[s.box, { backgroundColor: p.accSoft }]}>
          <Text style={[s.boxText, { color: p.ink }]}>{model.busy}</Text>
          {progress !== null ? (
            <View style={[s.bar, { backgroundColor: p.card }]}><View style={[s.fill, { width: `${progress}%`, backgroundColor: p.acc }]} /></View>
          ) : null}
        </View>
      ) : !model.ready ? (
        <View style={[s.box, { backgroundColor: p.amberbg }]}>
          <Text style={[s.boxText, { color: p.ink }]}>
            {model.pending ? `AI 모델을 받아야 살펴볼 수 있어요${model.pending.plan.backbone ? ` (${mb(model.pending.manifest.backbone.bytes)})` : ''}.` : model.error ? model.error : 'AI 모델을 아직 받지 않았어요.'}
          </Text>
          <Pressable onPress={model.pending ? onGetModel : onRetryModel} style={({ pressed }) => [s.smallBtn, { backgroundColor: p.acc }, pressed && s.pressed]} accessibilityRole="button">
            <Text style={[s.smallBtnText, { color: p.on }]}>지금 받기</Text>
          </Pressable>
          {model.pending?.plan.backbone ? <Text style={[s.note, { color: p.sub }]}>와이파이에 연결하면 저절로 받아요. 데이터로 받으면 요금이 나올 수 있어요.</Text> : null}
        </View>
      ) : null}

      {phase === 'on' && !notif ? (
        <View style={[s.box, { backgroundColor: p.greybg }]}>
          <Text style={[s.boxText, { color: p.ink }]}>알림이 꺼져 있어요. 화면 구석 표시는 그대로 보이지만, 강하게 의심될 때 알림은 못 띄워요.</Text>
          <Pressable onPress={onNotif} style={({ pressed }) => [s.smallBtn, { backgroundColor: p.card, borderColor: p.rule, borderWidth: 1.5 }, pressed && s.pressed]} accessibilityRole="button">
            <Text style={[s.smallBtnText, { color: p.ink }]}>알림 켜기</Text>
          </Pressable>
        </View>
      ) : null}

      {phase === 'off' ? (
        <Pressable onPress={onStart} disabled={busy} style={({ pressed }) => [s.primary, { backgroundColor: p.acc }, pressed && s.pressed]} accessibilityRole="button">
          <Text style={[s.primaryText, { color: p.on }]}>{busy ? '준비하는 중…' : '켜기'}</Text>
        </Pressable>
      ) : phase === 'stuck' ? (
        <Pressable onPress={onRestart} style={({ pressed }) => [s.primary, { backgroundColor: p.amber }, pressed && s.pressed]} accessibilityRole="button">
          <Text style={[s.primaryText, { color: '#fff' }]}>설정에서 다시 켜기</Text>
        </Pressable>
      ) : phase === 'on' ? (
        <Pressable onPress={onStop} style={({ pressed }) => [s.secondary, { borderColor: p.rule }, pressed && s.pressed]} accessibilityRole="button">
          <Text style={[s.secondaryText, { color: p.sub }]}>끄기</Text>
        </Pressable>
      ) : null}

      {/* 설정에 다녀왔는데 아직 안 켜졌으면 무엇을 누르면 되는지 보여 줘요 */}
      {phase === 'off' && tried && !st.paused ? (
        <View style={[s.help, { borderColor: p.rule }]}>
          <Text style={[s.helpTitle, { color: p.ink }]}>아직 안 켜졌어요</Text>
          {['켜기를 누르면 휴대폰 설정의 접근성 화면이 열려요.', "'설치된 앱'(또는 '설치된 서비스')을 눌러요.", "'진짜일까 자동 살펴보기'를 켜고 '허용'을 눌러요."].map((t, i) => (
            <View key={t} style={s.stepRow}>
              <View style={[s.stepNum, { backgroundColor: p.accSoft }]}><Text style={[s.stepNumText, { color: p.acc }]}>{i + 1}</Text></View>
              <Text style={[s.stepText, { color: p.ink }]}>{t}</Text>
            </View>
          ))}
          {restricted ? (
            <>
              <Text style={[s.note, { color: p.ink }]}>
                '제한된 설정' 창이 떴다면, 아래 버튼으로 앱 정보를 열고 오른쪽 위 ⋮ → '제한된 설정 허용'을 누른 뒤 다시 켜기를 눌러 주세요. 플레이 스토어로 설치하면 이 창은 안 나와요.
              </Text>
              <Pressable onPress={onAppInfo} style={({ pressed }) => [s.smallBtn, { backgroundColor: p.card, borderColor: p.rule, borderWidth: 1.5 }, pressed && s.pressed]} accessibilityRole="button">
                <Text style={[s.smallBtnText, { color: p.ink }]}>앱 정보 열기</Text>
              </Pressable>
            </>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

// 처음 켤 때 한 번 보여 주는 안내(구글 플레이 규칙: 따로 된 화면, 무엇을 보고 어떻게 쓰는지, 동의 받기)
export function ConsentModal({ p, visible, onAgree, onCancel }: { p: Palette; visible: boolean; onAgree: () => void; onCancel: () => void }) {
  const items: [string, string][] = [
    ['무엇을 보나요', '1~3초마다, 그리고 화면을 넘길 때 지금 보고 있는 화면을 한 장 보고, 어떤 앱이 앞에 떠 있는지 봐요. 새 사진·영상이 뜰 때만 AI가 자세히 살펴봐요. 홈 화면·설정·이 앱에서는 쉬어요.'],
    ['어떻게 쓰나요', "화면에 사진이나 영상이 있으면 휴대폰 안의 AI로 AI 흔적을 살펴보고, 화면 속 글자에서 'AI 생성' 같은 표시와 송금·투자 권유 문구를 찾아요. 결과는 화면 구석 표시와 알림으로 알려 드려요."],
    ['밖으로 보내나요', '아니요. 본 화면은 저장하지 않고 바로 버려요. 알림이 뜬 장면만 작은 사진으로 이 휴대폰에 14일 동안(50개까지) 남고, 앱에서 언제든 지울 수 있어요.'],
    ['다른 앱을 조작하나요', '아니요. 다른 앱을 대신 누르거나 조작하지 않고, 다른 앱의 화면 구조(입력한 글 등)를 읽어 가지 않아요.'],
  ];
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onCancel}>
      {/* 화면 끝까지 그리는 휴대폰(안드로이드 15+)에서도 위 상태 표시줄·아래 내비게이션 바에 가리지 않게 */}
      <SafeAreaView style={{ flex: 1, backgroundColor: p.bg }} edges={['top', 'bottom', 'left', 'right']}>
      <ScrollView style={{ backgroundColor: p.bg }} contentContainerStyle={s.modal}>
        <Text style={[s.mKicker, { color: p.acc }]}>항상 살펴보기</Text>
        <Text style={[s.mTitle, { color: p.ink }]} accessibilityRole="header">켜기 전에 알려 드려요</Text>
        <Text style={[s.body, { color: p.sub }]}>이 기능은 안드로이드 '접근성'을 써요. 그래서 무엇을 보고 어떻게 쓰는지 먼저 알려 드려요.</Text>
        {items.map(([h, t]) => (
          <View key={h} style={[s.mItem, { backgroundColor: p.card }]}>
            <Text style={[s.mItemTitle, { color: p.ink }]}>{h}</Text>
            <Text style={[s.body, { color: p.sub }]}>{t}</Text>
          </View>
        ))}
        <Text style={[s.note, { color: p.ink }]}>동의하면 휴대폰 설정이 열려요. '설치된 앱' → '진짜일까 자동 살펴보기' → 켜기 → '허용'을 누른 뒤 이 앱으로 돌아오면 돼요.</Text>
        <Pressable onPress={onAgree} style={({ pressed }) => [s.primary, { backgroundColor: p.acc }, pressed && s.pressed]} accessibilityRole="button">
          <Text style={[s.primaryText, { color: p.on }]}>동의하고 켜기</Text>
        </Pressable>
        <Pressable onPress={onCancel} style={({ pressed }) => [s.secondary, { borderColor: p.rule }, pressed && s.pressed]} accessibilityRole="button">
          <Text style={[s.secondaryText, { color: p.sub }]}>나중에 할게요</Text>
        </Pressable>
        <Text style={[s.note, { color: p.sub }]}>동의하지 않아도 사진·영상을 직접 골라 검사하는 기능은 그대로 쓸 수 있어요.</Text>
      </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

// 지난번에 앱이나 살펴보기가 갑자기 꺼졌으면 알려 주고, 원인을 보낼 수 있게 해요.
export function ProblemCard({ p, list, onSend, onClose }: { p: Palette; list: Problem[]; onSend: () => void; onClose: () => void }) {
  if (!list.length) return null;
  return (
    <View style={[s.problem, { backgroundColor: p.amberbg }]}>
      <Text style={[s.helpTitle, { color: p.ink }]}>지난번에 갑자기 꺼진 적이 있어요</Text>
      {list.slice(0, 3).map(x => (
        <Text key={`${x.t}${x.process}`} style={[s.note, { color: p.ink }]}>• {new Date(x.t).toLocaleString()} · {problemLabel(x)}</Text>
      ))}
      {list.some(isEngineProblem) ? (
        <Text style={[s.note, { color: p.ink }]}>AI 엔진은 앱과 따로 돌아서, 엔진이 멈춰도 앱과 항상 살펴보기는 꺼지지 않아요. 엔진은 다른 방식으로 스스로 다시 켜졌어요.</Text>
      ) : null}
      <Text style={[s.note, { color: p.sub }]}>'원인 보내기'를 누르면 오류 내용이 담긴 글이 만들어져요. Claude에게 붙여 주시면 바로 고칠 수 있어요. 사진이나 화면은 들어가지 않아요.</Text>
      <View style={s.row2}>
        <Pressable onPress={onSend} style={({ pressed }) => [s.smallBtn, s.flex, { backgroundColor: p.acc }, pressed && s.pressed]} accessibilityRole="button">
          <Text style={[s.smallBtnText, { color: p.on }]}>원인 보내기</Text>
        </Pressable>
        <Pressable onPress={onClose} style={({ pressed }) => [s.smallBtn, s.flex, { backgroundColor: p.card, borderColor: p.rule, borderWidth: 1.5 }, pressed && s.pressed]} accessibilityRole="button">
          <Text style={[s.smallBtnText, { color: p.ink }]}>닫기</Text>
        </Pressable>
      </View>
    </View>
  );
}

// AI 엔진이 이 휴대폰에서 여러 번 멈춰 쉬고 있을 때. 원인을 보내거나 다시 해 볼 수 있어요.
export function EngineCard({ p, onRetry, onSend, busy }: { p: Palette; onRetry: () => void; onSend: () => void; busy: boolean }) {
  return (
    <View style={[s.problem, { backgroundColor: p.amberbg }]}>
      <Text style={[s.helpTitle, { color: p.ink }]}>AI 엔진이 쉬고 있어요</Text>
      <Text style={[s.note, { color: p.ink }]}>이 휴대폰에서 AI 엔진이 여러 번 멈춰서 잠시 쉬게 했어요. 그동안에도 사진 속 'AI 표시'와 파일 기록은 계속 살펴봐요.</Text>
      <Text style={[s.note, { color: p.sub }]}>'원인 보내기'로 Claude에게 보내 주시면 고칠게요. 새 AI 모델이 오면 저절로 다시 해 봐요.</Text>
      <View style={s.row2}>
        <Pressable onPress={onSend} style={({ pressed }) => [s.smallBtn, s.flex, { backgroundColor: p.acc }, pressed && s.pressed]} accessibilityRole="button">
          <Text style={[s.smallBtnText, { color: p.on }]}>원인 보내기</Text>
        </Pressable>
        <Pressable onPress={onRetry} disabled={busy} style={({ pressed }) => [s.smallBtn, s.flex, { backgroundColor: p.card, borderColor: p.rule, borderWidth: 1.5 }, (pressed || busy) && s.pressed]} accessibilityRole="button">
          <Text style={[s.smallBtnText, { color: p.ink }]}>{busy ? '다시 켜는 중' : '다시 해 보기'}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  flex: { flex: 1 },
  card: { borderRadius: 26, padding: 20 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 10 },
  halo: { width: 58, height: 58, borderRadius: 29, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 26, height: 26, borderRadius: 13 },
  kicker: { fontSize: 14, fontWeight: '700', letterSpacing: 0.2, marginBottom: 2 },
  title: { fontSize: 27, lineHeight: 33, fontWeight: '800' },
  body: { fontSize: 17, lineHeight: 26 },
  chips: { flexDirection: 'row', gap: 8, marginTop: 14, flexWrap: 'wrap' },
  chip: { borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 },
  chipText: { fontSize: 15, fontWeight: '700' },
  box: { borderRadius: 16, padding: 14, marginTop: 14 },
  boxText: { fontSize: 16, lineHeight: 24, fontWeight: '600' },
  bar: { height: 10, borderRadius: 5, overflow: 'hidden', marginTop: 10 },
  fill: { height: '100%', borderRadius: 5 },
  primary: { minHeight: 62, borderRadius: 18, alignItems: 'center', justifyContent: 'center', marginTop: 18, paddingHorizontal: 16 },
  primaryText: { fontSize: 21, fontWeight: '800' },
  secondary: { minHeight: 54, borderRadius: 16, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', marginTop: 16, paddingHorizontal: 16 },
  secondaryText: { fontSize: 18, fontWeight: '700' },
  smallBtn: { minHeight: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginTop: 10, paddingHorizontal: 14 },
  smallBtnText: { fontSize: 17, fontWeight: '700' },
  pressed: { opacity: 0.85 },
  note: { fontSize: 15, lineHeight: 22, marginTop: 10 },
  help: { borderTopWidth: 1, marginTop: 18, paddingTop: 14 },
  helpTitle: { fontSize: 18, fontWeight: '800', marginBottom: 4 },
  stepRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginTop: 10 },
  stepNum: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  stepNumText: { fontSize: 15, fontWeight: '800' },
  stepText: { flex: 1, fontSize: 16, lineHeight: 24 },
  problem: { borderRadius: 20, padding: 16, marginTop: 14 },
  row2: { flexDirection: 'row', gap: 10 },
  modal: { padding: 22, paddingTop: 44, paddingBottom: 40 },
  mKicker: { fontSize: 15, fontWeight: '800', marginBottom: 4 },
  mTitle: { fontSize: 28, lineHeight: 36, fontWeight: '800', marginBottom: 10 },
  mItem: { borderRadius: 18, padding: 16, marginTop: 12 },
  mItemTitle: { fontSize: 18, fontWeight: '800', marginBottom: 4 },
});
