// MonitorCard.tsx — (안드로이드) 보고 있는 화면 항상 살펴보기 + 최근 알림
import { useEffect, useState } from 'react';
import { Image, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import type { MonitorState } from '../../modules/jinjja-native';
import {
  alertFeedback, badgeOn, clearAlerts, notificationsAllowed, openWatchSettings, setBadge, startMonitoring, stopMonitoring,
  type Alert, type StartResult,
} from '../ai/monitor';
import type { Palette } from './theme';

const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return '방금';
  if (m < 60) return `${m}분 전`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}시간 전` : `${Math.round(h / 24)}일 전`;
};

// 켜기 전에 꼭 보여 주는 안내 화면(Google Play 규칙: 따로 된 화면에서, 무엇을 보고 어떻게 쓰는지 알리고 동의를 받아요)
const SEE = [
  '몇 초마다(보통 3초) 지금 화면을 한 장 봐요.',
  '지금 앞에 떠 있는 앱 이름을 봐요. 홈 화면과 설정, 이 앱에서는 쉬어요.',
];
const USE = [
  '화면에 사진이나 영상이 있으면 휴대폰 안의 AI로 AI로 만든 흔적을 살펴보고, 화면 구석 표시와 알림으로 알려 드려요.',
  '본 화면은 저장하지 않고 바로 버려요. 휴대폰 밖으로 보내지 않아요.',
  'AI 흔적이 강해서 알림이 뜬 장면만 작은 사진으로 이 휴대폰에 남겨요(14일, 50개까지). 앱에서 언제든 지울 수 있어요.',
  "'함께 배우기'를 켠 경우에만, 알림 장면에서 만든 숫자 요약값(원래 화면으로 되돌릴 수 없어요)을 AI 학습용으로 보내요.",
  '다른 앱을 대신 누르거나 조작하지 않아요.',
];
const STEPS = "열린 화면에서 '설치된 앱'(또는 '설치된 서비스') → '진짜일까 자동 살펴보기' → 켜기 → '허용'을 누르고, 이 앱으로 돌아와 주세요.";
const RESTRICTED = "'제한된 설정'이라며 켜지지 않으면: 휴대폰 설정 → 애플리케이션 → 진짜일까 → 오른쪽 위 ⋮ → '제한된 설정 허용'을 누른 뒤 다시 켜 주세요.";

export function MonitorCard({ p, st, onChanged, flush }: { p: Palette; st: MonitorState; onChanged: () => void; flush?: boolean }) {
  const [need, setNeed] = useState<StartResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [badge, setBadgeState] = useState(badgeOn());
  const [notif, setNotif] = useState(true);
  const [guided, setGuided] = useState(false);

  useEffect(() => {
    if (st.running && need === 'access') setNeed(null);
    notificationsAllowed().then(setNotif);
  }, [st.running, need]);

  const start = async () => {
    setBusy(true);
    const r = await startMonitoring();
    setBusy(false);
    setNeed(r === 'ok' ? null : r);
    onChanged();
  };

  const agree = () => {
    setNeed(null);
    setGuided(true);
    if (!openWatchSettings()) setNeed('unsupported');
  };

  const status = st.running
    ? `켜져 있어요 · 살펴본 장면 ${st.scans}개 · 알림 ${st.alerts}개`
    : st.enabled ? '켜는 중이에요' : '꺼져 있어요';

  return (
    <View style={[s.card, flush && s.flush, { backgroundColor: p.soft }]}>
      <Text style={[s.h2, { color: p.ink }]}>보고 있는 화면{'\n'}항상 살펴보기</Text>
      <View style={[s.status, { backgroundColor: st.running ? p.acc : p.greybg }]}>
        <Text style={[s.statusText, { color: st.running ? p.on : p.ink }]}>{status}</Text>
      </View>

      {st.running ? (
        <>
          <View style={s.row}>
            <Text style={[s.body, s.flex, { color: p.ink }]}>화면 구석에 표시 보이기</Text>
            <Switch
              value={badge}
              onValueChange={v => { setBadgeState(v); setBadge(v); }}
              trackColor={{ true: p.acc, false: p.rule }}
              accessibilityLabel="화면 구석에 표시 보이기"
            />
          </View>
          <Text style={[s.small, { color: p.sub }]}>
            표시는 손가락으로 끌어서 옮길 수 있고, 누르면 이 앱이 열려요. 잠금을 풀어도, 휴대폰을 다시 켜도 계속 살펴봐요.
          </Text>
          {!notif ? (
            <Text style={[s.small, { color: p.red }]}>
              알림이 꺼져 있어서, 강하게 의심될 때 알림은 띄우지 못해요. 화면 구석 표시는 그대로 보여요. 휴대폰 설정 → 애플리케이션 → 진짜일까 → 알림에서 켤 수 있어요.
            </Text>
          ) : null}
          <Pressable onPress={() => { stopMonitoring(); setTimeout(onChanged, 600); }} style={[s.btn, { borderColor: p.acc }]} accessibilityRole="button">
            <Text style={[s.btnText, { color: p.acc }]}>끄기</Text>
          </Pressable>
        </>
      ) : (
        <Pressable onPress={start} disabled={busy} style={[s.btn, { backgroundColor: p.acc, borderColor: p.acc }]} accessibilityRole="button">
          <Text style={[s.btnText, { color: p.on }]}>{busy ? '준비하는 중…' : '켜기'}</Text>
        </Pressable>
      )}

      {guided && !st.running ? (
        <View style={[s.box, { backgroundColor: p.card, borderColor: p.acc }]}>
          <Text style={[s.body, { color: p.ink }]}>{STEPS}</Text>
          <Text style={[s.small, { color: p.sub }]}>{RESTRICTED}</Text>
        </View>
      ) : null}
      <Modal visible={need === 'access'} animationType="slide" onRequestClose={() => setNeed(null)}>
        <ScrollView style={{ backgroundColor: p.bg }} contentContainerStyle={s.modal}>
          <Text style={[s.mTitle, { color: p.ink }]} accessibilityRole="header">항상 살펴보기를 켜기 전에 읽어 주세요</Text>
          <Text style={[s.body, { color: p.ink }]}>진짜일까는 이 기능에 안드로이드 '접근성'을 써요. 그래서 무엇을 보고 어떻게 쓰는지 먼저 알려 드려요.</Text>
          <Text style={[s.h3, s.mHead, { color: p.ink }]}>무엇을 보나요</Text>
          {SEE.map(t => <Text key={t} style={[s.body, s.li, { color: p.ink }]}>• {t}</Text>)}
          <Text style={[s.h3, s.mHead, { color: p.ink }]}>어떻게 쓰나요</Text>
          {USE.map(t => <Text key={t} style={[s.body, s.li, { color: p.ink }]}>• {t}</Text>)}
          <Text style={[s.h3, s.mHead, { color: p.ink }]}>켜는 방법</Text>
          <Text style={[s.body, { color: p.ink }]}>{STEPS}</Text>
          <Text style={[s.small, { color: p.sub }]}>{RESTRICTED}</Text>
          <Pressable onPress={agree} style={[s.btn, { backgroundColor: p.acc, borderColor: p.acc }]} accessibilityRole="button">
            <Text style={[s.btnText, { color: p.on }]}>동의하고 접근성 설정 열기</Text>
          </Pressable>
          <Pressable onPress={() => setNeed(null)} style={[s.btn, { borderColor: p.rule }]} accessibilityRole="button">
            <Text style={[s.btnText, { color: p.sub }]}>동의하지 않아요</Text>
          </Pressable>
          <Text style={[s.small, { color: p.sub }]}>동의하지 않아도 사진·영상을 직접 골라 검사하는 기능은 그대로 쓸 수 있어요.</Text>
        </ScrollView>
      </Modal>
      {need === 'model' ? (
        <Text style={[s.body, s.gap, { color: p.red }]}>AI 모델이 있어야 살펴볼 수 있어요. 아래 'AI 모델' 칸에서 먼저 받아 주세요. 받으면 바로 살펴보기 시작해요.</Text>
      ) : null}
      {need === 'unsupported' ? (
        <Text style={[s.body, s.gap, { color: p.red }]}>이 휴대폰에서는 쓸 수 없어요(안드로이드 11 이상 필요). 사진·영상은 아래에서 직접 골라 검사할 수 있어요.</Text>
      ) : null}

      <Text style={[s.small, { color: p.sub }]}>
        몇 초마다 화면을 한 장 보고, 사진이나 영상이 있으면 휴대폰 안에서 AI 흔적을 살펴봐요. 다른 앱이 느려지지 않게 같은 영상은 12초에 한 번만 살펴봐요. 결과는 화면 구석에 '흔적 적어요 · 의심 · AI 같아요'로 늘 보여 드려요. 화면은 저장하거나 보내지 않아요.
      </Text>
    </View>
  );
}

export function AlertList({ p, alerts, onChanged }: { p: Palette; alerts: Alert[]; onChanged: () => void }) {
  if (alerts.length === 0) return null;
  return (
    <View style={[s.card, { backgroundColor: p.soft }]}>
      <Text style={[s.h3, { color: p.ink }]}>최근 알림</Text>
      {alerts.slice(0, 10).map(a => (
        <View key={a.id} style={[s.alert, { backgroundColor: p.card, borderColor: a.danger ? p.red : p.rule }]}>
          <View style={s.alertTop}>
            {a.thumb ? <Image source={{ uri: a.thumb }} style={s.thumb} /> : <View style={[s.thumb, { backgroundColor: p.greybg }]} />}
            <View style={s.flex}>
              <Text style={[s.alertTitle, { color: a.danger ? p.red : p.ink }]}>{a.title}</Text>
              <Text style={[s.small, { color: p.sub }]}>{ago(a.t)} · {a.text}</Text>
            </View>
          </View>
          {a.fb === null ? (
            <View style={s.fb}>
              <Text style={[s.small, { color: p.ink }]}>확실히 아시면 알려 주세요. 이 폰의 AI가 배워요.</Text>
              <View style={s.fbRow}>
                <Pressable onPress={async () => { await alertFeedback(a.id, 1); onChanged(); }} style={[s.fbBtn, { borderColor: p.acc }]} accessibilityRole="button">
                  <Text style={[s.fbText, { color: p.acc }]}>AI 맞아요</Text>
                </Pressable>
                <Pressable onPress={async () => { await alertFeedback(a.id, 0); onChanged(); }} style={[s.fbBtn, { borderColor: p.acc }]} accessibilityRole="button">
                  <Text style={[s.fbText, { color: p.acc }]}>아니에요</Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <Text style={[s.small, { color: p.sub }]}>알려 주셔서 고마워요. 배웠어요.</Text>
          )}
        </View>
      ))}
      <Text style={[s.small, { color: p.sub }]}>알림 기록은 14일 동안, 최근 50개까지만 남아요.</Text>
      <Pressable onPress={() => { clearAlerts(); onChanged(); }} style={[s.btn, { borderColor: p.rule }]} accessibilityRole="button">
        <Text style={[s.btnText, { color: p.sub }]}>알림 기록 지우기</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  card: { borderRadius: 18, padding: 18, marginHorizontal: 18, marginTop: 24 },
  flush: { marginHorizontal: 0, marginTop: 4 },
  h2: { fontSize: 24, lineHeight: 31, fontWeight: '900', marginBottom: 10 },
  h3: { fontSize: 19, fontWeight: '900', marginBottom: 4 },
  body: { fontSize: 17, lineHeight: 26 },
  small: { fontSize: 15, lineHeight: 22, marginTop: 8 },
  gap: { marginTop: 10 },
  li: { marginTop: 6 },
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', marginTop: 14, gap: 10 },
  status: { borderRadius: 12, padding: 12 },
  statusText: { fontSize: 17, fontWeight: '700' },
  btn: { marginTop: 14, minHeight: 58, borderRadius: 14, borderWidth: 2, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  btnText: { fontSize: 19, fontWeight: '700' },
  box: { borderRadius: 16, borderWidth: 2, padding: 16, marginTop: 14 },
  modal: { padding: 22, paddingTop: 48, paddingBottom: 40 },
  mTitle: { fontSize: 26, lineHeight: 34, fontWeight: '900', marginBottom: 12 },
  mHead: { marginTop: 22 },
  alert: { borderRadius: 14, borderWidth: 2, padding: 12, marginTop: 10 },
  alertTop: { flexDirection: 'row', gap: 12, alignItems: 'center' },
  alertTitle: { fontSize: 17, fontWeight: '900' },
  thumb: { width: 56, height: 100, borderRadius: 8 },
  fb: { marginTop: 8 },
  fbRow: { flexDirection: 'row', gap: 10, marginTop: 8 },
  fbBtn: { flex: 1, minHeight: 50, borderRadius: 12, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  fbText: { fontSize: 17, fontWeight: '700' },
});
