// ModelCard.tsx — 폰 안 AI 모델 상태, 받기, 스스로 배운 것, 익명 학습 참여
import { useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { mb } from '../core/manifest';
import { LEARN_URL, forgetAll, learnedCount, setContribute, settings } from '../ai/learn';
import { MODEL_URL, checkForUpdate, installPending, type ModelState } from '../ai/models';
import { engineCheckLine, lastEngineCheck } from '../ai/engine';
import { hasNative } from '../ai/store';
import { shadow, type Palette } from './theme';

export function ModelCard({ p, m, onChanged }: { p: Palette; m: ModelState; onChanged: () => void }) {
  const [share, setShare] = useState(() => (hasNative ? settings().contribute : false));
  const [sure, setSure] = useState(false);
  const learned = hasNative && m.ready ? learnedCount() : 0;
  const chk = hasNative && m.ready ? lastEngineCheck() : null;

  let status: string;
  if (!hasNative) status = 'Expo Go 시험 앱에서는 AI 모델을 쓸 수 없어요. 진짜일까 앱으로 설치하면 돼요.';
  else if (m.busy) status = m.busy;
  else if (m.ready) status = `준비됐어요 · 버전 ${m.version}`;
  else if (!MODEL_URL) status = '모델 주소가 아직 설정되지 않았어요(EXPO_PUBLIC_MODEL_URL).';
  else if (m.pending) status = '아직 AI 모델을 받지 않았어요.';
  else status = '아직 AI 모델이 없어요. 인터넷에 연결하고 아래 버튼을 눌러 주세요.';

  return (
    <View style={[s.card, shadow, { backgroundColor: p.card }]}>
      <Text style={[s.h2, { color: p.ink }]}>폰 안 AI 모델</Text>
      <Text style={[s.body, { color: p.ink }]}>{status}</Text>
      {m.error ? <Text style={[s.body, s.gap, { color: p.red }]}>{m.error}</Text> : null}
      {chk ? <Text style={[s.small, { color: chk.ok ? p.sub : p.red }]}>{engineCheckLine(chk)}</Text> : null}

      {hasNative && m.pending && !m.busy ? (
        <Pressable onPress={async () => { await installPending(); onChanged(); }} style={[s.btn, { backgroundColor: p.acc, borderColor: p.acc }]} accessibilityRole="button">
          <Text style={[s.btnText, { color: p.on }]}>
            {m.pending.plan.backbone ? `AI 모델 받기 (${mb(m.pending.manifest.backbone.bytes)})` : '새 판정 모델 받기'}
          </Text>
        </Pressable>
      ) : null}
      {hasNative && m.pending?.plan.backbone && !m.busy ? (
        <Text style={[s.small, { color: p.sub }]}>와이파이가 아니면 데이터 요금이 나올 수 있어요. 와이파이에 연결하면 저절로 받아요.</Text>
      ) : null}
      {hasNative && MODEL_URL && !m.pending && !m.busy ? (
        <Pressable onPress={async () => { await checkForUpdate({ force: true }); onChanged(); }} style={[s.btn, { borderColor: p.acc }]} accessibilityRole="button">
          <Text style={[s.btnText, { color: p.acc }]}>{m.ready ? '새 모델 확인하기' : 'AI 모델 받기'}</Text>
        </Pressable>
      ) : null}

      {hasNative && m.ready ? (
        <>
          <Text style={[s.h3, { color: p.ink }]}>스스로 배우기</Text>
          <Text style={[s.body, { color: p.ink }]}>이 폰에서 배운 장면 {learned}개</Text>
          <Text style={[s.small, { color: p.sub }]}>
            파일에 AI 기록이 있거나, 화면에 'AI 정보' 같은 표시가 있거나, 직접 알려 주시면 이 폰의 AI가 그 장면을 배워요. 매주 새 모델도 받아요.
          </Text>
          {LEARN_URL ? (
            <View style={s.row}>
              <View style={s.flex}>
                <Text style={[s.body, { color: p.ink }]}>모두와 함께 배우기(익명)</Text>
                <Text style={[s.small, { color: p.sub }]}>
                  켜면 사진은 보내지 않고, 사진을 숫자로 바꾼 요약값과 정답, 이 앱에서 만든 무작위 번호만 보내요. 이름·전화번호·위치는 보내지 않고, 보낸 자료는 180일 뒤 지워져요. 언제든 끌 수 있어요.
                </Text>
              </View>
              <Switch value={share} onValueChange={v => { setShare(v); setContribute(v); }} accessibilityLabel="모두와 함께 배우기" />
            </View>
          ) : null}
          {learned > 0 ? (
            <Pressable
              onPress={() => { if (!sure) { setSure(true); return; } forgetAll(); setSure(false); onChanged(); }}
              style={[s.btn, { borderColor: sure ? p.red : p.rule }]}
              accessibilityRole="button"
            >
              <Text style={[s.btnText, { color: sure ? p.red : p.sub }]}>{sure ? '한 번 더 누르면 모두 지워요' : '이 폰에서 배운 것 지우기'}</Text>
            </Pressable>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  card: { borderRadius: 24, padding: 18, marginTop: 12 },
  h2: { fontSize: 19, fontWeight: '800', marginBottom: 6 },
  h3: { fontSize: 17, fontWeight: '800', marginTop: 18, marginBottom: 4 },
  body: { fontSize: 16, lineHeight: 24 },
  small: { fontSize: 15, lineHeight: 22, marginTop: 6 },
  gap: { marginTop: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 14 },
  flex: { flex: 1 },
  btn: { marginTop: 14, minHeight: 52, borderRadius: 14, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  btnText: { fontSize: 17, fontWeight: '700' },
});
