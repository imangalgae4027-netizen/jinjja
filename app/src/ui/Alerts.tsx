// Alerts.tsx — 항상 살펴보기가 띄운 최근 알림. '맞아요/아니에요'를 누르면 이 폰의 AI가 배워요.
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { alertFeedback, clearAlerts, type Alert } from '../ai/monitor';
import { shadow, type Palette } from './theme';

const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return '방금';
  if (m < 60) return `${m}분 전`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}시간 전` : `${Math.round(h / 24)}일 전`;
};

export function AlertList({ p, alerts, onChanged }: { p: Palette; alerts: Alert[]; onChanged: () => void }) {
  if (alerts.length === 0) return null;
  return (
    <View style={[s.card, shadow, { backgroundColor: p.card }]}>
      <Text style={[s.h2, { color: p.ink }]} accessibilityRole="header">최근 알림</Text>
      {alerts.slice(0, 10).map(a => (
        <View key={a.id} style={[s.alert, { borderColor: a.danger ? p.red : p.rule }]}>
          <View style={s.top}>
            {a.thumb ? <Image source={{ uri: a.thumb }} style={s.thumb} /> : <View style={[s.thumb, { backgroundColor: p.greybg }]} />}
            <View style={s.flex}>
              <Text style={[s.title, { color: a.danger ? p.red : p.ink }]}>{a.title}</Text>
              <Text style={[s.small, { color: p.sub }]}>{ago(a.t)} · {a.text}</Text>
            </View>
          </View>
          {a.why ? <Text style={[s.why, { color: p.ink, backgroundColor: p.soft }]}>왜 알렸나요? {a.why}</Text> : null}
          {a.fb === null ? (
            <View style={s.fb}>
              <Text style={[s.small, { color: p.ink }]}>확실히 아시면 알려 주세요. 이 폰의 AI가 배워요.</Text>
              <View style={s.fbRow}>
                <Pressable onPress={async () => { await alertFeedback(a.id, 1); onChanged(); }} style={({ pressed }) => [s.fbBtn, { borderColor: p.rule }, pressed && s.pressed]} accessibilityRole="button">
                  <Text style={[s.fbText, { color: p.ink }]}>AI 맞아요</Text>
                </Pressable>
                <Pressable onPress={async () => { await alertFeedback(a.id, 0); onChanged(); }} style={({ pressed }) => [s.fbBtn, { borderColor: p.rule }, pressed && s.pressed]} accessibilityRole="button">
                  <Text style={[s.fbText, { color: p.ink }]}>아니에요</Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <Text style={[s.small, { color: p.sub }]}>알려 주셔서 고마워요. 배웠어요.</Text>
          )}
        </View>
      ))}
      <Text style={[s.small, { color: p.sub }]}>알림 기록은 14일 동안, 최근 50개까지만 남아요.</Text>
      <Pressable onPress={() => { clearAlerts(); onChanged(); }} style={({ pressed }) => [s.btn, { borderColor: p.rule }, pressed && s.pressed]} accessibilityRole="button">
        <Text style={[s.btnText, { color: p.sub }]}>알림 기록 지우기</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  flex: { flex: 1 },
  card: { borderRadius: 24, padding: 18, marginTop: 16 },
  h2: { fontSize: 21, fontWeight: '800', marginBottom: 4 },
  alert: { borderRadius: 16, borderWidth: 1.5, padding: 12, marginTop: 10 },
  top: { flexDirection: 'row', gap: 12, alignItems: 'center' },
  title: { fontSize: 17, fontWeight: '800' },
  small: { fontSize: 15, lineHeight: 22, marginTop: 6 },
  thumb: { width: 54, height: 96, borderRadius: 10 },
  why: { fontSize: 15, lineHeight: 22, marginTop: 10, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8 },
  fb: { marginTop: 6 },
  fbRow: { flexDirection: 'row', gap: 10, marginTop: 8 },
  fbBtn: { flex: 1, minHeight: 48, borderRadius: 14, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  fbText: { fontSize: 17, fontWeight: '700' },
  btn: { marginTop: 12, minHeight: 50, borderRadius: 14, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  btnText: { fontSize: 17, fontWeight: '700' },
  pressed: { opacity: 0.85 },
});
