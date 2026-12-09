import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { Followup, Place } from './core';

const KIND_LABEL: Record<Followup['kind'], string> = { task: 'To do', plan: 'Plan', info: 'Note' };

/**
 * Tasks, plans and details from texts, with their times and places, so nothing gets missed.
 * Tick to mark done; plans can be added to the calendar. Hidden when there are none.
 */
export function Followups({
  followups,
  contact,
  places,
  inCalendar,
  onDone,
  onAddToCalendar,
}: {
  followups: Followup[];
  contact: string;
  places: Place[];
  inCalendar: string[];
  onDone: (id: string) => void;
  onAddToCalendar: (f: Followup) => void;
}) {
  if (!followups.length) return null;
  const placeName = (id: string) => places.find((p) => p.id === id)?.name;
  const timeText = (due: string) => {
    const m = due.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
    if (!m) return due;
    const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
    return d.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  };
  // Soonest first; items without a time after.
  const sorted = [...followups].sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'));
  return (
    <View style={styles.card}>
      <Text style={styles.h2}>Don't miss</Text>
      {sorted.map((f) => {
        const where = [f.where, f.placeId && placeName(f.placeId) && placeName(f.placeId) !== f.where ? placeName(f.placeId) : '']
          .filter(Boolean)
          .join(' · ');
        return (
          <View key={f.id} style={styles.row}>
            <Pressable onPress={() => onDone(f.id)} hitSlop={10} style={styles.tick} accessibilityLabel={`Mark "${f.text}" done`}>
              <Text style={styles.tickText}>✓</Text>
            </Pressable>
            <View style={{ flex: 1 }}>
              <Text style={styles.text}>
                <Text style={styles.kind}>{KIND_LABEL[f.kind]} · </Text>
                {f.text}
              </Text>
              {f.source === 'note' ? (
                <Text style={styles.from}>your note{f.from ? ` · ${f.from}` : ''}</Text>
              ) : f.from ? (
                <Text style={styles.from}>from {f.from}{f.source === 'email' ? ' · email' : ' · texts'}</Text>
              ) : null}
              {f.due ? <Text style={styles.detail}>🕒 {timeText(f.due)}</Text> : null}
              {where ? <Text style={styles.detail}>📍 {where}</Text> : null}
              {f.kind === 'plan' && f.due ? (
                inCalendar.includes(f.id) ? (
                  <Text style={styles.muted}>In your calendar</Text>
                ) : (
                  <Pressable onPress={() => onAddToCalendar(f)} hitSlop={6}>
                    <Text style={styles.link}>+ Add to calendar</Text>
                  </Pressable>
                )
              ) : null}
            </View>
          </View>
        );
      })}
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
  kind: { color: '#667085', fontWeight: '600' },
  detail: { fontSize: 14, color: '#344054', marginTop: 3 },
  from: { fontSize: 13, color: '#667085', marginTop: 2 },
  muted: { color: '#667085', fontSize: 13, marginTop: 4 },
  link: { color: '#1570EF', fontSize: 14, marginTop: 4 },
});
