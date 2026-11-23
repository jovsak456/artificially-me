import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import * as Notifications from 'expo-notifications';
import { localDate, shouldAutoPlayBriefing, type Place, type Settings } from './core';
import { fetchBriefing } from './briefing';
import { say, stopSpeaking } from './speech';
import { appendLog, loadBriefingPlayed, saveBriefingPlayed } from './storage';

/** Morning briefing card: plays automatically once each morning, or on demand. */
export function Briefing({ settings, places, trackingOn }: { settings: Settings; places: Place[]; trackingOn: boolean }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const play = useCallback(
    async (refresh = false) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      const result = await fetchBriefing(settings, places, trackingOn, refresh);
      setText(result.text);
      setBusy(false);
      if (!result.ok) await appendLog(`Morning briefing didn't load: ${result.text}`);
      await stopSpeaking();
      // Count today's briefing as played only once it has actually been spoken, so an
      // interrupted or failed one plays again next time Beatrix opens.
      await say(result.text, settings);
      busyRef.current = false;
      if (result.ok) {
        await saveBriefingPlayed(localDate(new Date()));
        await appendLog('Played your morning briefing');
      }
    },
    [settings, places, trackingOn],
  );

  // Play once each morning when the app comes to the front, or when the notification is tapped.
  useEffect(() => {
    const maybeAutoPlay = async () => {
      if (shouldAutoPlayBriefing(new Date(), settings, await loadBriefingPlayed())) void play();
    };
    void maybeAutoPlay();
    const appSub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void maybeAutoPlay();
    });
    return () => {
      appSub.remove();
    };
  }, [settings, play]);

  // Tapping the morning notification plays the briefing, including when the tap opened Beatrix
  // from closed (the hook also reports that launch tap; the ref stops repeats).
  const lastTap = Notifications.useLastNotificationResponse();
  const handledTap = useRef('');
  useEffect(() => {
    if (!lastTap?.notification.request.content.data?.briefing) return;
    const id = lastTap.notification.request.identifier + lastTap.notification.date;
    if (handledTap.current === id) return;
    handledTap.current = id;
    void play();
  }, [lastTap, play]);

  if (!settings.briefingEnabled) return null;

  return (
    <View style={styles.card}>
      <Text style={styles.h2}>Morning briefing</Text>
      {text ? <Text style={styles.text}>{text}</Text> : <Text style={styles.muted}>Every morning at {settings.briefingTime}, Beatrix sums up your day ahead.</Text>}
      <View style={styles.row}>
        <Pressable style={styles.btn} onPress={() => play()} disabled={busy}>
          {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.btnText}>▶︎ {text ? 'Play again' : "Hear today's briefing"}</Text>}
        </Pressable>
        {text && !busy ? (
          <Pressable onPress={() => play(true)} hitSlop={8}>
            <Text style={styles.link}>Refresh</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: '#fff', borderRadius: 12, padding: 14, marginBottom: 10, borderWidth: 1, borderColor: '#E4E7EC' },
  h2: { fontSize: 18, fontWeight: '600', marginBottom: 6 },
  text: { fontSize: 15, lineHeight: 21, color: '#101828' },
  muted: { color: '#667085', fontSize: 13 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 16, marginTop: 12 },
  btn: { backgroundColor: '#1570EF', paddingHorizontal: 16, paddingVertical: 10, borderRadius: 8, minWidth: 120, alignItems: 'center' },
  btnText: { color: '#fff', fontWeight: '600', fontSize: 15 },
  link: { color: '#1570EF', fontSize: 15 },
});
