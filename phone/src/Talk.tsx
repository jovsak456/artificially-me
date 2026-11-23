import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from 'expo-speech-recognition';
import { activeHistory, type ChatTurn, type Place, type Settings, type BeatrixAction } from './core';
import { askBeatrix } from './ask';
import { say, stopSpeaking } from './speech';
import { loadChat, saveChat } from './storage';

type Phase = 'idle' | 'listening' | 'thinking';

/** Push-to-talk conversation with Beatrix. */
export function Talk({
  settings,
  places,
  trackingOn,
  onActions,
  onHoldChange,
  onAnswered,
}: {
  settings: Settings;
  places: Place[];
  trackingOn: boolean;
  /** Apply Beatrix's reminder changes; resolves with notes about anything that couldn't be done. */
  onActions: (actions: BeatrixAction[]) => Promise<string[]>;
  onHoldChange?: (holding: boolean) => void;
  onAnswered?: () => void;
}) {
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [phase, setPhase] = useState<Phase>('idle');
  const [heard, setHeard] = useState('');
  const [typed, setTyped] = useState('');
  const [privateMode, setPrivateMode] = useState(false);
  const heardRef = useRef('');
  const turnsRef = useRef<ChatTurn[]>([]);
  const holdingRef = useRef(false);
  const listeningRef = useRef(false);

  useEffect(() => {
    loadChat().then((t) => {
      turnsRef.current = t;
      setTurns(t);
    });
  }, []);

  const send = useCallback(
    async (text: string) => {
      const question = text.trim();
      if (!question) return;
      setPhase('thinking');
      const before = turnsRef.current;
      const userTurn: ChatTurn = { role: 'user', text: question, at: Date.now() };
      const withUser = [...activeHistory(before, Date.now()), userTurn];
      turnsRef.current = withUser;
      setTurns(withUser);

      const answer = await askBeatrix(question, before, settings, { places, trackingOn, private: privateMode });
      let reply = answer.reply;
      if (answer.actions.length) {
        const notes = await onActions(answer.actions).catch(() => ["Something went wrong saving that change."]);
        if (notes.length) reply = `${reply} ${notes.join(' ')}`;
      }
      const withReply = [...withUser, { role: 'assistant' as const, text: reply, at: Date.now() }];
      turnsRef.current = withReply;
      setTurns(withReply);
      void saveChat(withReply);
      setPhase('idle');
      onAnswered?.();
      void say(reply, settings);
    },
    [settings, places, trackingOn, onActions, privateMode, onAnswered],
  );

  useSpeechRecognitionEvent('result', (e) => {
    const text = e.results[0]?.transcript ?? '';
    heardRef.current = text;
    setHeard(text);
  });
  useSpeechRecognitionEvent('end', () => {
    listeningRef.current = false;
    const text = heardRef.current;
    heardRef.current = '';
    setHeard('');
    if (text.trim()) void send(text);
    else setPhase((p) => (p === 'listening' ? 'idle' : p));
  });
  useSpeechRecognitionEvent('error', (e) => {
    if (e.error === 'no-speech' || e.error === 'aborted') return;
    listeningRef.current = false;
    setPhase('idle');
    Alert.alert("Beatrix couldn't hear you", e.message || e.error);
  });

  const startListening = async () => {
    if (phase !== 'idle') return;
    holdingRef.current = true;
    const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!perm.granted) {
      holdingRef.current = false;
      Alert.alert(
        'Microphone needed',
        'Allow microphone and speech recognition for Beatrix in iPhone Settings → Beatrix.',
      );
      return;
    }
    // Released before the permission prompt finished: don't start recording.
    if (!holdingRef.current) return;
    await stopSpeaking();
    heardRef.current = '';
    setHeard('');
    setPhase('listening');
    listeningRef.current = true;
    ExpoSpeechRecognitionModule.start({
      lang: 'en-US',
      interimResults: true,
      addsPunctuation: true,
      continuous: true,
      // Her names, so "Bee, …" isn't heard as "be" or "B".
      contextualStrings: ['Beatrix', 'Bee'],
    });
  };

  const stopListening = () => {
    holdingRef.current = false;
    if (listeningRef.current) {
      listeningRef.current = false;
      ExpoSpeechRecognitionModule.stop();
    }
  };

  const recent = turns.slice(-6);

  return (
    <View style={styles.card}>
      <Text style={styles.h2}>Talk to Beatrix</Text>

      {recent.length === 0 ? (
        <Text style={styles.muted}>Hold the button and ask anything. Beatrix answers out loud.</Text>
      ) : (
        recent.map((t, i) => (
          <Text key={`${t.at}-${i}`} style={t.role === 'user' ? styles.you : styles.smith}>
            <Text style={styles.who}>{t.role === 'user' ? 'You  ' : 'Beatrix  '}</Text>
            {t.text}
          </Text>
        ))
      )}

      {phase === 'listening' ? <Text style={styles.heard}>{heard || 'Listening…'}</Text> : null}
      {phase === 'thinking' ? (
        <View style={styles.thinking}>
          <ActivityIndicator />
          <Text style={styles.muted}>  Beatrix is thinking…</Text>
        </View>
      ) : null}

      {/* A raw touch responder instead of Pressable: it refuses to hand the touch to the
          scrolling page, so sliding your finger while talking doesn't cut you off. */}
      <View
        onStartShouldSetResponder={() => phase !== 'thinking'}
        onResponderTerminationRequest={() => false}
        onResponderGrant={() => {
          onHoldChange?.(true);
          void startListening();
        }}
        onResponderRelease={() => {
          onHoldChange?.(false);
          stopListening();
        }}
        onResponderTerminate={() => {
          onHoldChange?.(false);
          stopListening();
        }}
        style={[styles.talk, phase === 'listening' ? styles.talkOn : null, phase === 'thinking' ? { opacity: 0.5 } : null]}
        accessibilityRole="button"
        accessibilityLabel="Hold to talk to Beatrix"
      >
        <Text style={styles.talkText}>{phase === 'listening' ? 'Release to send' : 'Hold to talk'}</Text>
      </View>

      <View style={styles.typeRow}>
        <TextInput
          style={styles.input}
          value={typed}
          onChangeText={setTyped}
          placeholder="…or type a question"
          returnKeyType="send"
          onSubmitEditing={() => {
            const q = typed;
            setTyped('');
            void send(q);
          }}
          editable={phase === 'idle'}
        />
      </View>
      <View style={styles.privateRow}>
        <Text style={styles.muted}>
          {privateMode ? "Private: this conversation won't go in Beatrix's journal" : 'Private conversation'}
        </Text>
        <Switch value={privateMode} onValueChange={setPrivateMode} />
      </View>
      {turns.length ? (
        <Pressable
          onPress={() => {
            turnsRef.current = [];
            setTurns([]);
            void saveChat([]);
          }}
        >
          <Text style={styles.link}>New conversation</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: '#fff', borderRadius: 12, padding: 14, marginBottom: 10, borderWidth: 1, borderColor: '#E4E7EC' },
  h2: { fontSize: 18, fontWeight: '600', marginBottom: 6 },
  muted: { color: '#667085', fontSize: 13 },
  who: { fontWeight: '600', color: '#344054' },
  you: { fontSize: 15, marginTop: 6, color: '#344054' },
  smith: { fontSize: 15, marginTop: 6, color: '#101828' },
  heard: { fontSize: 15, marginTop: 8, fontStyle: 'italic', color: '#1570EF' },
  thinking: { flexDirection: 'row', alignItems: 'center', marginTop: 8 },
  talk: { marginTop: 14, backgroundColor: '#1570EF', borderRadius: 28, paddingVertical: 16, alignItems: 'center' },
  talkOn: { backgroundColor: '#D92D20' },
  talkText: { color: '#fff', fontSize: 17, fontWeight: '600' },
  typeRow: { marginTop: 10 },
  input: { borderWidth: 1, borderColor: '#D0D5DD', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15 },
  link: { color: '#1570EF', fontSize: 14, marginTop: 10 },
  privateRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 10, gap: 8 },
});
