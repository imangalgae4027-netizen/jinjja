// MonitorCard.tsx — (안드로이드) 유튜브·인스타그램 볼 때 자동으로 살펴보기 + 알림 기록
import { useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import type { MonitorState } from '../../modules/jinjja-native';
import { alertFeedback, clearAlerts, openUsageSettings, startMonitoring, stopMonitoring, type Alert, type StartResult } from '../ai/monitor';
import type { Palette } from './theme';

const NEED: Record<Exclude<StartResult, 'ok'>, string> = {
  notifications: '알림을 허용해야 AI 영상을 알려 드릴 수 있어요. 휴대폰 설정 → 애플리케이션 → 진짜일까 → 알림에서 켜 주세요.',
  usage: "다음 화면에서 '진짜일까'를 찾아 '사용 정보 접근 허용'을 켜 주세요. 지금 보는 앱이 유튜브·인스타그램인지 알기 위해서만 써요.",
  model: '먼저 위에서 AI 모델을 받아 주세요.',
  denied: "화면 녹화를 허락해야 켤 수 있어요. 다시 눌러서 '시작'을 골라 주세요.",
  unsupported: '이 휴대폰에서는 자동 살펴보기를 쓸 수 없어요(안드로이드 10 이상 필요).',
};

const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return '방금';
  if (m < 60) return `${m}분 전`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}시간 전` : `${Math.round(h / 24)}일 전`;
};

export function MonitorCard({ p, st, alerts, onChanged }: { p: Palette; st: MonitorState; alerts: Alert[]; onChanged: () => void }) {
  const [need, setNeed] = useState<StartResult | null>(null);
  const [busy, setBusy] = useState(false);

  const start = async () => {
    setBusy(true);
    const r = await startMonitoring();
    setBusy(false);
    setNeed(r === 'ok' ? null : r);
    if (r === 'usage') openUsageSettings();
    onChanged();
  };

  return (
    <View style={[s.card, { backgroundColor: p.soft }]}>
      <Text style={[s.h2, { color: p.ink }]}>유튜브·인스타그램 볼 때{'\n'}자동으로 살펴보기</Text>
      <View style={[s.status, { backgroundColor: st.running ? p.acc : p.greybg }]}>
        <Text style={[s.statusText, { color: st.running ? p.on : p.ink }]}>
          {st.running ? `켜져 있어요 · 살펴본 장면 ${st.scans}개 · 알림 ${st.alerts}개` : st.reason ? `꺼져 있어요 · ${st.reason}` : '꺼져 있어요'}
        </Text>
      </View>
      {st.running ? (
        <Pressable onPress={() => { stopMonitoring(); setTimeout(onChanged, 500); }} style={[s.btn, { borderColor: p.acc }]} accessibilityRole="button">
          <Text style={[s.btnText, { color: p.acc }]}>끄기</Text>
        </Pressable>
      ) : (
        <Pressable onPress={start} disabled={busy} style={[s.btn, { backgroundColor: p.acc, borderColor: p.acc }]} accessibilityRole="button">
          <Text style={[s.btnText, { color: p.on }]}>{busy ? '준비하는 중…' : st.reason ? '다시 켜기' : '켜기'}</Text>
        </Pressable>
      )}
      {need ? <Text style={[s.body, s.gap, { color: p.red }]}>{NEED[need as Exclude<StartResult, 'ok'>]}</Text> : null}
      {need === 'usage' ? (
        <Pressable onPress={openUsageSettings} style={[s.btn, { borderColor: p.acc }]} accessibilityRole="button">
          <Text style={[s.btnText, { color: p.acc }]}>설정 열기</Text>
        </Pressable>
      ) : null}
      <Text style={[s.small, { color: p.sub }]}>
        켜면 3초에 한 번 화면을 보고, 새 장면일 때만 휴대폰 안에서 살펴봐요. 화면은 저장하거나 보내지 않아요. 알림이 뜬 장면만 작은 사진으로 이 폰에 남겨요.
      </Text>
      <Text style={[s.small, { color: p.sub }]}>휴대폰을 잠그면 멈춰요. 그때 뜨는 알림을 누르면 다시 켤 수 있어요.</Text>

      {alerts.length > 0 && (
        <View style={s.list}>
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
      )}
    </View>
  );
}

const s = StyleSheet.create({
  card: { borderRadius: 18, padding: 18, marginHorizontal: 18, marginTop: 24 },
  h2: { fontSize: 24, lineHeight: 31, fontWeight: '900', marginBottom: 10 },
  h3: { fontSize: 19, fontWeight: '900', marginBottom: 4 },
  body: { fontSize: 17, lineHeight: 26 },
  small: { fontSize: 15, lineHeight: 22, marginTop: 6 },
  gap: { marginTop: 10 },
  flex: { flex: 1 },
  status: { borderRadius: 12, padding: 12 },
  statusText: { fontSize: 17, fontWeight: '700' },
  btn: { marginTop: 14, minHeight: 58, borderRadius: 14, borderWidth: 2, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  btnText: { fontSize: 19, fontWeight: '700' },
  list: { marginTop: 20 },
  alert: { borderRadius: 14, borderWidth: 2, padding: 12, marginTop: 10 },
  alertTop: { flexDirection: 'row', gap: 12, alignItems: 'center' },
  alertTitle: { fontSize: 17, fontWeight: '900' },
  thumb: { width: 56, height: 100, borderRadius: 8 },
  fb: { marginTop: 8 },
  fbRow: { flexDirection: 'row', gap: 10, marginTop: 8 },
  fbBtn: { flex: 1, minHeight: 50, borderRadius: 12, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  fbText: { fontSize: 17, fontWeight: '700' },
});
