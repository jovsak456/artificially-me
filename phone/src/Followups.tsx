import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { Followup, Place } from './core';

/** Open requests from texts, with a tick to mark each done. Hidden when there are none. */
export function Followups({
  followups,
  contact,
  places,
  onDone,
}: {
  followups: Followup[];
  contact: string;
  places: Place[];
  onDone: (id: string) => void;
}) {
  if (!followups.length) return null;
  const placeName = (id: string) => places.find((p) => p.id === id)?.name;
  const dueText = (due: string) => {
    const [d, t] = due.split('T');
    const date = new Date(`${d}T${t ?? '00:00'}`);
    return Number.isNaN(date.getTime())
      ? due
      : date.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  };
  return (
    <View style={styles.card}>
      <Text style={styles.h2}>{contact ? `From ${contact}` : 'From your texts'}</Text>
      {followups.map((f) => (
        <View key={f.id} style={styles.row}>
          <Pressable onPress={() => onDone(f.id)} hitSlop={10} style={styles.tick} accessibilityLabel={`Mark "${f.text}" done`}>
            <Text style={styles.tickText}>✓</Text>
          </Pressable>
          <View style={{ flex: 1 }}>
            <Text style={styles.text}>{f.text}</Text>
            {f.due || (f.placeId && placeName(f.placeId)) ? (
              <Text style={styles.muted}>
                {[f.due ? dueText(f.due) : '', f.placeId && placeName(f.placeId) ? `at ${placeName(f.placeId)}` : ''].filter(Boolean).join(' · ')}
              </Text>
            ) : null}
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: '#fff', borderRadius: 12, padding: 14, marginBottom: 10, borderWidth: 1, borderColor: '#E4E7EC' },
  h2: { fontSize: 18, fontWeight: '600', marginBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 8 },
  tick: { width: 28, height: 28, borderRadius: 14, borderWidth: 1.5, borderColor: '#12B76A', alignItems: 'center', justifyContent: 'center' },
  tickText: { color: '#12B76A', fontSize: 15, fontWeight: '700' },
  text: { fontSize: 15, color: '#101828' },
  muted: { color: '#667085', fontSize: 13, marginTop: 2 },
});
