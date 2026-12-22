// WorkCard.tsx — 검사하는 동안 보여 주는 단계 카드
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import type { Palette } from './theme';

export type StepState = 'wait' | 'doing' | 'done' | 'fail';
export interface Steps { meta: StepState; frames: StepState; ai: StepState; note: { meta: string; frames: string; ai: string } }

const LABELS: [keyof Omit<Steps, 'note'>, string][] = [
  ['meta', '파일 기록 살펴보기'],
  ['frames', '장면 뽑기'],
  ['ai', '폰 안 AI가 살펴보기'],
];

export function WorkCard({ p, name, steps, onStop }: { p: Palette; name: string; steps: Steps; onStop?: () => void }) {
  return (
    <View style={[s.card, { backgroundColor: p.card }]} accessibilityLiveRegion="polite">
      <Text style={[s.title, { color: p.ink }]}>살펴보는 중이에요</Text>
      <Text style={[s.small, { color: p.sub }]}>파일: {name}</Text>
      {LABELS.map(([key, label]) => {
        const st = steps[key];
        return (
          <View key={key} style={s.row}>
            <View style={s.icon}>
              {st === 'doing' ? <ActivityIndicator color={p.acc} size="large" /> : (
                <View style={[s.dot, { borderColor: st === 'wait' ? p.na : st === 'fail' ? p.mid : p.acc, backgroundColor: st === 'done' ? p.acc : st === 'fail' ? p.mid : 'transparent' }]} />
              )}
            </View>
            <Text style={[s.label, { color: st === 'wait' ? p.sub : p.ink }]}>{label}</Text>
            <Text style={[s.small, { color: p.sub }]}>{steps.note[key]}</Text>
          </View>
        );
      })}
      <Text style={[s.small, s.gap, { color: p.sub }]}>모두 휴대폰 안에서 살펴봐요. 보통 몇 초에서 30초쯤 걸려요.</Text>
      {onStop && (
        <Pressable onPress={onStop} style={[s.btn, { borderColor: p.acc }]} accessibilityRole="button">
          <Text style={[s.btnText, { color: p.acc }]}>멈추기</Text>
        </Pressable>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  card: { borderRadius: 22, padding: 20, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 18, shadowOffset: { width: 0, height: 10 }, elevation: 6 },
  title: { fontSize: 26, fontWeight: '900', marginBottom: 4 },
  small: { fontSize: 15, lineHeight: 22 },
  gap: { marginTop: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 16 },
  icon: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 28, height: 28, borderRadius: 14, borderWidth: 3 },
  label: { flex: 1, fontSize: 19 },
  btn: { marginTop: 18, minHeight: 56, borderRadius: 14, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  btnText: { fontSize: 19, fontWeight: '700' },
});
