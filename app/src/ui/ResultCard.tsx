// ResultCard.tsx — 검사 결과 카드: 신호등 판정, 돈 얘기 경고, 장면별 막대, 자세히 보기, 알려 주기(배우기), 버튼
import { useState } from 'react';
import { Image, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { band, fmtTime, type Verdict } from '../core/judge';
import type { Palette } from './theme';

interface Props {
  r: Verdict;
  p: Palette;
  thumbs: string[];
  example?: boolean;
  speaking: boolean;
  onListen: () => void;
  onShare: () => void;
  onAgain: () => void;
  canTeach?: boolean;            // 폰 안 AI가 장면을 살펴봐서 배울 수 있어요
  taught?: 0 | 1 | null;         // 이미 알려 주신 답
  autoLearned?: string;          // 저절로 배운 이유(파일 기록, AI 표시 등)
  onTeach?: (y: 0 | 1) => void;
}

export function ResultCard({ r, p, thumbs, example, speaking, onListen, onShare, onAgain, canTeach, taught, autoLearned, onTeach }: Props) {
  const [open, setOpen] = useState(false);
  const toneInk = r.tone === 'red' ? p.red : r.tone === 'amber' ? p.amber : p.grey;
  const toneBg = r.tone === 'red' ? p.redbg : r.tone === 'amber' ? p.amberbg : p.greybg;
  const barColor = { lo: p.lo, mid: p.mid, hi: p.hi, na: p.na };
  const conf = r.ai ? { low: '낮아요', medium: '보통이에요', high: '높아요' }[r.ai.confidence] : '';
  const call = (n: string) => Linking.openURL(`tel:${n}`).catch(() => {});

  return (
    <View style={[s.card, { backgroundColor: p.card }]}>
      <Text style={[s.ex, { color: p.sub }]}>
        {example ? '예시 화면이에요. 사진이나 영상을 고르면 이 자리에 결과가 나와요.' : r.name ? `검사한 파일: ${r.name}` : ' '}
      </Text>

      <View style={[s.verdict, { backgroundColor: toneBg }]} accessible accessibilityRole="summary">
        <View style={[s.lamp, { backgroundColor: toneInk }]}>
          <Text style={[s.lampText, { color: p.card }]}>{r.tone === 'grey' ? '?' : '!'}</Text>
        </View>
        <View style={s.flex}>
          <Text style={[s.title, { color: r.tone === 'grey' ? p.ink : toneInk }]}>{r.title}</Text>
          <Text style={[s.body, { color: p.ink }]}>{r.sub}</Text>
        </View>
      </View>

      {r.scam && (
        <View style={[s.scam, { borderColor: r.scam.level === 'danger' ? p.red : p.amber }]}>
          <Text style={[s.scamTitle, { color: r.scam.level === 'danger' ? p.red : p.amber }]}>
            {r.scam.level === 'danger' ? '돈 얘기가 나와요. 조심하세요' : '조심할 내용이 있어요'}
          </Text>
          {r.scam.reasons.map((x, i) => <Text key={i} style={[s.body, { color: p.ink }]}>• {x}</Text>)}
          <Text style={[s.body, s.gap, { color: p.ink }]}>돈을 보내거나, 앱을 깔거나, 링크를 누르기 전에 꼭 가족에게 먼저 물어보세요.</Text>
          <View style={s.calls}>
            <Pressable onPress={() => call('112')} style={[s.callBtn, { borderColor: p.red }]} accessibilityRole="button" accessibilityLabel="112 경찰에 전화하기">
              <Text style={[s.callNum, { color: p.red }]}>112</Text><Text style={[s.small, { color: p.ink }]}>경찰</Text>
            </Pressable>
            <Pressable onPress={() => call('1332')} style={[s.callBtn, { borderColor: p.red }]} accessibilityRole="button" accessibilityLabel="1332 금융감독원에 전화하기">
              <Text style={[s.callNum, { color: p.red }]}>1332</Text><Text style={[s.small, { color: p.ink }]}>금융감독원</Text>
            </Pressable>
          </View>
        </View>
      )}

      {r.kind === 'video' && r.frames.length > 0 && (
        <View style={s.section}>
          <Text style={[s.h3, { color: p.ink }]}>장면별로 보면</Text>
          <Text style={[s.small, { color: p.sub }]}>막대가 길수록 AI 흔적이 많이 보인 장면이에요.</Text>
          {r.frames.map((f, i) => {
            const b = band(f.score);
            const w = f.score === null ? 100 : Math.max(4, f.score);
            return (
              <View key={i} style={s.row} accessible accessibilityLabel={`${fmtTime(f.t)} 장면, AI 흔적 ${b.label}. ${f.sign}`}>
                <View style={s.rowTop}>
                  <View style={[s.thumb, { backgroundColor: p.greybg }]}>
                    {thumbs[i] ? <Image source={{ uri: thumbs[i] }} style={s.thumbImg} /> : null}
                  </View>
                  <Text style={[s.time, { color: p.ink }]}>{fmtTime(f.t)}</Text>
                  <View style={[s.bar, { backgroundColor: p.greybg }]}>
                    <View style={[s.fill, { width: `${w}%`, backgroundColor: barColor[b.key] }]} />
                  </View>
                  <Text style={[s.lv, { color: p.ink }]}>{b.label}</Text>
                </View>
                {f.sign ? <Text style={[s.small, s.sign, { color: p.sub }]}>{f.sign}</Text> : null}
              </View>
            );
          })}
        </View>
      )}
      {r.kind === 'image' && thumbs[0] ? <Image source={{ uri: thumbs[0] }} style={s.shot} resizeMode="contain" /> : null}

      {r.aiNote ? <Text style={[s.note, { backgroundColor: p.greybg, color: p.ink }]}>{r.aiNote}</Text> : null}

      <Pressable onPress={() => setOpen(!open)} style={[s.more, { borderTopColor: p.rule }]} accessibilityRole="button" accessibilityState={{ expanded: open }}>
        <Text style={[s.moreText, { color: p.acc }]}>{open ? '자세히 보기 닫기' : '자세히 보기'}</Text>
      </Pressable>
      {open && (
        <View>
          <Text style={[s.h4, { color: p.ink }]}>파일 기록</Text>
          {r.meta.items.map((i, k) => <Text key={k} style={[s.body, { color: p.ink }]}>• {i.text}</Text>)}
          {r.ai && r.ai.ai_signs.length > 0 && <Text style={[s.h4, { color: p.ink }]}>AI로 보이는 이유</Text>}
          {r.ai?.ai_signs.map((x, k) => <Text key={k} style={[s.body, { color: p.ink }]}>• {x}</Text>)}
          {r.ai && r.ai.real_signs.length > 0 && <Text style={[s.h4, { color: p.ink }]}>실제 촬영으로 보이는 이유</Text>}
          {r.ai?.real_signs.map((x, k) => <Text key={k} style={[s.body, { color: p.ink }]}>• {x}</Text>)}
          {r.ai?.text_seen ? <><Text style={[s.h4, { color: p.ink }]}>화면에서 읽은 글자</Text><Text style={[s.body, { color: p.ink }]}>{r.ai.text_seen}</Text></> : null}
          {r.ai && (
            <>
              <Text style={[s.h4, { color: p.ink }]}>폰 안 AI 분석</Text>
              {r.ai.model !== false ? (
                <Text style={[s.body, { color: p.ink }]}>AI 흔적 점수 {r.ai.ai_score}점(100점 만점), 확신 정도 {conf}.{r.ai.modelVersion ? ` 모델 ${r.ai.modelVersion}` : ''}</Text>
              ) : (
                <Text style={[s.body, { color: p.ink }]}>AI 모델이 없어서 화면 글자만 살펴봤어요.</Text>
              )}
              {r.ai.summary ? <Text style={[s.body, { color: p.ink }]}>{r.ai.summary}</Text> : null}
            </>
          )}
        </View>
      )}

      {!example && autoLearned ? <Text style={[s.small, s.gap, { color: p.sub }]}>{autoLearned}</Text> : null}
      {!example && canTeach && onTeach ? (
        taught === null || taught === undefined ? (
          <View style={[s.teach, { borderColor: p.rule }]}>
            <Text style={[s.h4, { color: p.ink }]}>확실히 아시면 알려 주세요</Text>
            <Text style={[s.small, { color: p.sub }]}>예: 만든 사람이 AI라고 밝혔거나, 직접 찍은 사진·영상인 경우. 이 폰의 AI가 배워서 다음에 더 잘 맞혀요.</Text>
            <View style={s.teachRow}>
              <Pressable onPress={() => onTeach(1)} style={[s.teachBtn, { borderColor: p.acc }]} accessibilityRole="button">
                <Text style={[s.teachText, { color: p.acc }]}>AI로 만든 거예요</Text>
              </Pressable>
              <Pressable onPress={() => onTeach(0)} style={[s.teachBtn, { borderColor: p.acc }]} accessibilityRole="button">
                <Text style={[s.teachText, { color: p.acc }]}>직접 찍은 거예요</Text>
              </Pressable>
            </View>
          </View>
        ) : (
          <Text style={[s.small, s.gap, { color: p.sub }]}>{taught === 1 ? '"AI로 만든 것"으로 배웠어요. 고마워요.' : '"직접 찍은 것"으로 배웠어요. 고마워요.'}</Text>
        )
      ) : null}

      <View style={s.acts}>
        <Pressable onPress={onListen} style={[s.btn, { backgroundColor: p.acc, borderColor: p.acc }]} accessibilityRole="button">
          <Text style={[s.btnText, { color: p.on }]}>{speaking ? '그만 듣기' : '소리로 듣기'}</Text>
        </Pressable>
        <Pressable onPress={onShare} style={[s.btn, { borderColor: p.acc }]} accessibilityRole="button">
          <Text style={[s.btnText, { color: p.acc }]}>가족에게 보내기</Text>
        </Pressable>
        <Pressable onPress={onAgain} style={[s.btn, { borderColor: p.acc }]} accessibilityRole="button">
          <Text style={[s.btnText, { color: p.acc }]}>다른 파일 검사하기</Text>
        </Pressable>
      </View>

      <Text style={[s.small, s.gap, { color: p.sub }]}>
        구글 AI로 만든 영상인지는 제미나이 앱에서 한 번 더 확인할 수 있어요. 같은 파일을 올리고 "구글 AI로 만든 거야?"라고 물어보세요.{' '}
        <Text style={{ color: p.acc, fontWeight: '700' }} onPress={() => Linking.openURL('https://gemini.google.com/app').catch(() => {})}>제미나이 열기</Text>
      </Text>
    </View>
  );
}

const s = StyleSheet.create({
  flex: { flex: 1 },
  card: { borderRadius: 24, padding: 20, shadowColor: '#000', shadowOpacity: 0.06, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 2 },
  ex: { fontSize: 15, marginBottom: 12 },
  verdict: { flexDirection: 'row', gap: 14, padding: 16, borderRadius: 16, alignItems: 'flex-start' },
  lamp: { width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center' },
  lampText: { fontSize: 28, fontWeight: '900' },
  title: { fontSize: 26, fontWeight: '900', lineHeight: 32, marginBottom: 6 },
  body: { fontSize: 18, lineHeight: 28 },
  gap: { marginTop: 10 },
  scam: { marginTop: 14, padding: 16, borderRadius: 16, borderWidth: 3 },
  scamTitle: { fontSize: 22, fontWeight: '900', marginBottom: 8 },
  calls: { flexDirection: 'row', gap: 10, marginTop: 12 },
  callBtn: { flex: 1, minHeight: 64, borderWidth: 2, borderRadius: 14, alignItems: 'center', justifyContent: 'center', paddingVertical: 6 },
  callNum: { fontSize: 26, fontWeight: '900' },
  section: { marginTop: 18 },
  h3: { fontSize: 20, fontWeight: '900' },
  h4: { fontSize: 17, fontWeight: '900', marginTop: 14, marginBottom: 4 },
  small: { fontSize: 15, lineHeight: 22 },
  row: { marginTop: 10 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  thumb: { width: 56, height: 36, borderRadius: 8, overflow: 'hidden' },
  thumbImg: { width: '100%', height: '100%' },
  time: { width: 44, fontSize: 17, fontWeight: '700', fontVariant: ['tabular-nums'] },
  bar: { flex: 1, height: 16, borderRadius: 8, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: 8 },
  lv: { width: 48, fontSize: 15, fontWeight: '700', textAlign: 'right' },
  sign: { marginLeft: 66, marginTop: 2 },
  shot: { width: '100%', height: 260, marginTop: 16, borderRadius: 12 },
  note: { marginTop: 14, padding: 12, borderRadius: 12, fontSize: 16, lineHeight: 24, overflow: 'hidden' },
  more: { marginTop: 18, borderTopWidth: 1, minHeight: 52, justifyContent: 'center' },
  moreText: { fontSize: 18, fontWeight: '700' },
  acts: { gap: 10, marginTop: 16 },
  teach: { marginTop: 16, borderTopWidth: 1, paddingTop: 6 },
  teachRow: { flexDirection: 'row', gap: 10, marginTop: 10 },
  teachBtn: { flex: 1, minHeight: 56, borderRadius: 14, borderWidth: 2, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  teachText: { fontSize: 17, fontWeight: '700', textAlign: 'center' },
  btn: { minHeight: 56, borderRadius: 16, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  btnText: { fontSize: 19, fontWeight: '700' },
});
