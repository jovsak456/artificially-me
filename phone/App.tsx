import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import * as Location from 'expo-location';

import {
  DEFAULT_SETTINGS,
  MAX_REGIONS,
  buildSignal,
  clampRadius,
  isMonitored,
  newPlace,
  regionsFor,
  validateHubUrl,
  normalizeHubUrl,
  VOICE_PREVIEW,
  PITCH_RANGE,
  RATE_RANGE,
  clampVoice,
  parseClock,
  CLOUD_VOICES,
  smsUrl,
  looksLikeNumber,
  type TextWhen,
  type Followup,
  followupEvent,
  applyActions,
  type Place,
  type Settings,
  type BeatrixAction,
  type VoiceOption,
} from './src/core';
import {
  ensureLocationPermission,
  isMonitoringActive,
  onDataChanged,
  startMonitoring,
  stopMonitoring,
} from './src/geofence';
import { ensureNotificationPermission, scheduleBriefing } from './src/notify';
import { Briefing } from './src/Briefing';
import { applyCalendarActions } from './src/calendar';
import { resolveRecipient } from './src/contacts';
import { findPlace } from './src/geocode';
import { completeFollowup, loadAddedToCalendar, loadFollowups, markAddedToCalendar, syncFollowups } from './src/followups';
import { Followups } from './src/Followups';
import * as Notifications from 'expo-notifications';
import { Linking } from 'react-native';
import { flushOutbox, postSignal } from './src/signals';
import { ensureBeatrixVoice, listVoices, say, stopSpeaking } from './src/speech';
import { Talk } from './src/Talk';
import {
  appendLog,
  clearLog,
  loadLog,
  loadMonitoring,
  loadOutbox,
  loadPlaces,
  loadSettings,
  savePlaces,
  saveSettings,
  type LogEntry,
} from './src/storage';

type View_ = { kind: 'home' } | { kind: 'edit'; place: Place; isNew: boolean } | { kind: 'settings' };

export default function App() {
  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <StatusBar style="dark" />
        <Main />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

function Main() {
  const [view, setView] = useState<View_>({ kind: 'home' });
  const [places, setPlaces] = useState<Place[]>([]);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [queued, setQueued] = useState(0);
  const [monitoring, setMonitoring] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [followups, setFollowups] = useState<Followup[]>([]);
  const [inCalendar, setInCalendar] = useState<string[]>([]);
  const [contact, setContact] = useState('');

  // A tapped "Text Sam?" notification opens Messages with the text filled in. The hook also
  // catches the tap that launched the app from closed; the ref stops it being handled twice.
  const lastResponse = Notifications.useLastNotificationResponse();
  const handledResponse = useRef('');
  useEffect(() => {
    if (!lastResponse) return;
    const id = lastResponse.notification.request.identifier + lastResponse.notification.date;
    if (handledResponse.current === id) return;
    handledResponse.current = id;
    const sms = lastResponse.notification.request.content.data?.sms as { to?: string; message?: string } | undefined;
    if (sms?.to && sms.message) void Linking.openURL(smsUrl(sms.to, sms.message));
  }, [lastResponse]);
  // While the Talk button is held, the page must not scroll (scrolling steals the touch).
  const [holdingTalk, setHoldingTalk] = useState(false);

  const reload = useCallback(async () => {
    const [p, s, l, o, active] = await Promise.all([
      loadPlaces(),
      loadSettings(),
      loadLog(),
      loadOutbox(),
      isMonitoringActive(),
    ]);
    setPlaces(p);
    setSettings(s);
    setLog(l);
    setQueued(o.length);
    setMonitoring(active);
    const f = await loadFollowups();
    setFollowups(f.followups);
    setInCalendar(await loadAddedToCalendar());
    setContact(f.contact);
    setLoaded(true);
    return { places: p, settings: s, active };
  }, []);

  // Requests from texts: fetch from the hub (at most once a minute), and re-arm geofences
  // when the set of places with requests changes.
  const lastSync = useRef(0);
  const syncNow = useCallback(async (s: Settings, p: Place[], force = false) => {
    if (!force && Date.now() - lastSync.current < 60_000) return;
    lastSync.current = Date.now();
    const before = new Set((await loadFollowups()).followups.map((f) => f.placeId).filter(Boolean));
    const data = await syncFollowups(s, p);
    if (!data) return;
    setFollowups(data.followups);
    setContact(data.contact);
    const after = new Set(data.followups.map((f) => f.placeId).filter(Boolean));
    const changed = before.size !== after.size || [...after].some((id) => !before.has(id));
    if (changed && (await isMonitoringActive())) await startMonitoring(p).catch(() => 0);
  }, []);

  // Initial load, plus refresh when returning to the app or when the background task changes data.
  useEffect(() => {
    (async () => {
      const { places: p, settings: s, active } = await reload();
      // If the OS dropped our geofences (reboot, app update) but the user wanted them on, re-arm.
      if (!active && (await loadMonitoring()) && regionsFor(p).length > 0) {
        try {
          await startMonitoring(p);
        } catch {}
      }
      await flushOutbox(s);
      await scheduleBriefing(s).catch(() => {});
      // One-time switch to Beatrix's British voice (Serena Premium if downloaded).
      const withVoice = await ensureBeatrixVoice(s);
      if (withVoice) {
        await saveSettings(withVoice);
        setSettings(withVoice);
      }
      await syncNow(withVoice ?? s, p, true);
      await reload();
    })();
    const sub = AppState.addEventListener('change', async (st) => {
      if (st === 'active') {
        const { settings: s, places: p } = await reload();
        await flushOutbox(s);
        await syncNow(s, p);
        await reload();
      }
    });
    const off = onDataChanged(() => void reload());
    return () => {
      sub.remove();
      off();
    };
  }, [reload, syncNow]);

  const persistPlaces = async (next: Place[]) => {
    setPlaces(next);
    await savePlaces(next);
    if (monitoring) {
      const n = await startMonitoring(next);
      setMonitoring(n > 0);
    }
  };

  // Beatrix changed reminders by voice: apply to the latest saved places and re-arm geofences.
  const applyBeatrixActions = async (actions: BeatrixAction[]): Promise<string[]> => {
    let here: { latitude: number; longitude: number } | null = null;
    if (actions.some((a) => a.type === 'add_place' && !a.query)) {
      try {
        const perm = await Location.requestForegroundPermissionsAsync();
        if (perm.granted) {
          const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
          here = { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
        }
      } catch {
        here = null;
      }
    }
    const calendarNotes = await applyCalendarActions(settings, actions);
    // Texts: look the person up in Contacts to get their number.
    const resolved: BeatrixAction[] = [];
    for (const a of actions) {
      if (a.type === 'set_text' && a.when !== 'off') {
        const r = await resolveRecipient(a.recipient);
        resolved.push(r ? { ...a, number: r.number, name: r.name } : a);
      } else if (a.type === 'add_place' && a.query) {
        const found = await findPlace(a.query);
        resolved.push(found ? { ...a, latitude: found.latitude, longitude: found.longitude } : a);
      } else resolved.push(a);
    }
    const placeActions = resolved.filter((a) => a.type !== 'add_event');
    if (!placeActions.length) return calendarNotes;
    const { places: next, notes } = applyActions(await loadPlaces(), placeActions, here);
    notes.push(...calendarNotes);
    await persistPlaces(next);
    await appendLog(`Beatrix updated your places (${actions.length} change${actions.length === 1 ? '' : 's'})`);
    await reload();
    return notes;
  };

  const toggleMonitoring = async (on: boolean) => {
    setBusy(true);
    try {
      if (!on) {
        await stopMonitoring();
        await appendLog('Monitoring stopped');
      } else {
        if (regionsFor(places).length === 0) {
          Alert.alert('Nothing to watch', 'Add a place with a task or a signal first.');
          return;
        }
        const perm = await ensureLocationPermission();
        if (!perm.ok) {
          Alert.alert('Permission needed', perm.reason);
          return;
        }
        await ensureNotificationPermission();
        const n = await startMonitoring(places);
        await appendLog(`Monitoring ${n} place(s)`);
      }
    } catch (e) {
      Alert.alert('Could not change monitoring', String(e));
    } finally {
      await reload();
      setBusy(false);
    }
  };

  const addHere = async () => {
    setBusy(true);
    try {
      const fg = await Location.requestForegroundPermissionsAsync();
      if (!fg.granted) {
        Alert.alert('Permission needed', 'Allow location access to add your current position.');
        return;
      }
      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      setView({
        kind: 'edit',
        isNew: true,
        place: newPlace({ latitude: pos.coords.latitude, longitude: pos.coords.longitude }),
      });
    } catch (e) {
      Alert.alert('No location fix', String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!loaded) {
    return (
      <View style={styles.center}>
        <ActivityIndicator />
      </View>
    );
  }

  if (view.kind === 'edit') {
    return (
      <PlaceEditor
        initial={view.place}
        isNew={view.isNew}
        onCancel={() => setView({ kind: 'home' })}
        onSave={async (p) => {
          const next = view.isNew ? [...places, p] : places.map((x) => (x.id === p.id ? p : x));
          await persistPlaces(next);
          setView({ kind: 'home' });
        }}
        onDelete={async () => {
          await persistPlaces(places.filter((x) => x.id !== view.place.id));
          setView({ kind: 'home' });
        }}
      />
    );
  }

  if (view.kind === 'settings') {
    return (
      <SettingsScreen
        initial={settings}
        onBack={() => setView({ kind: 'home' })}
        onSave={async (s) => {
          await saveSettings(s);
          setSettings(s);
          if (s.briefingEnabled) await ensureNotificationPermission();
          await scheduleBriefing(s).catch(() => {});
          await flushOutbox(s);
          await reload();
          setView({ kind: 'home' });
        }}
      />
    );
  }

  // Older versions logged internal noise (ignored repeats, cooldowns); hide it.
  const visibleLog = log.filter((e) => !/^Ignored |suppressed \(cooldown\)|signal queued|reminder shown$/.test(e.text) && !/^(Arrived at|Left) [^:]+$/.test(e.text));
  const watched = regionsFor(places).length;
  const overLimit = places.filter(isMonitored).length > MAX_REGIONS;

  return (
    <ScrollView contentContainerStyle={styles.page} scrollEnabled={!holdingTalk} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" automaticallyAdjustKeyboardInsets>
      <View style={styles.rowBetween}>
        <Text style={styles.h1}>Beatrix</Text>
        <Pressable onPress={() => setView({ kind: 'settings' })} hitSlop={10}>
          <Text style={styles.link}>Settings</Text>
        </Pressable>
      </View>

      <Briefing settings={settings} places={places} trackingOn={monitoring} />

      <Followups
        followups={followups}
        contact={contact}
        places={places}
        inCalendar={inCalendar}
        onAddToCalendar={async (f) => {
          const event = followupEvent(f);
          if (!event) return;
          const notes = await applyCalendarActions(settings, [event]);
          if (notes.length) {
            Alert.alert('Not added', notes.join(' '));
            return;
          }
          await markAddedToCalendar(f.id);
          setInCalendar((ids) => [...ids, f.id]);
        }}
        onDone={async (id) => {
          setFollowups((list) => list.filter((f) => f.id !== id));
          if (!(await completeFollowup(settings, id))) Alert.alert("Couldn't reach the hub", 'Try ticking it off again in a moment.');
        }}
      />

      <Talk
        settings={settings}
        places={places}
        trackingOn={monitoring}
        onActions={applyBeatrixActions}
        onAnswered={() => void syncNow(settings, places, true)}
        onHoldChange={setHoldingTalk}
      />

      <View style={[styles.card, monitoring ? styles.cardOn : null]}>
        <View style={styles.rowBetween}>
          <View style={{ flex: 1 }}>
            <Text style={styles.h2}>{monitoring ? 'Tracking is on' : 'Tracking is off'}</Text>
            <Text style={styles.muted}>
              {monitoring
                ? `Watching ${watched} place(s), even when the app is closed.`
                : 'Turn on to get reminders and send signals.'}
            </Text>
          </View>
          {busy ? <ActivityIndicator /> : <Switch value={monitoring} onValueChange={toggleMonitoring} />}
        </View>
        {!settings.hubUrl && places.some((p) => p.signalOnLeave || p.signalOnArrive) ? (
          <Text style={styles.warn}>No hub address set — signals won't be sent. Open Settings.</Text>
        ) : null}
        {queued > 0 ? <Text style={styles.warn}>{queued} signal(s) waiting to be delivered.</Text> : null}
        {overLimit ? (
          <Text style={styles.warn}>Only the first {MAX_REGIONS} active places can be watched at once.</Text>
        ) : null}
      </View>

      <View style={styles.rowBetween}>
        <Text style={styles.h2}>Places</Text>
        <Pressable style={styles.btn} onPress={addHere} disabled={busy}>
          <Text style={styles.btnText}>+ Add my location</Text>
        </Pressable>
      </View>
      <Pressable
        onPress={() => setView({ kind: 'edit', isNew: true, place: newPlace({ latitude: 0, longitude: 0 }) })}
      >
        <Text style={[styles.link, { marginBottom: 8 }]}>…or find an address or place</Text>
      </Pressable>

      {places.length === 0 ? (
        <Text style={styles.muted}>
          No places yet. Stand at a spot (home, office, shop) and tap “Add my location”.
        </Text>
      ) : (
        places.map((p) => (
          <Pressable key={p.id} style={styles.card} onPress={() => setView({ kind: 'edit', isNew: false, place: p })}>
            <View style={styles.rowBetween}>
              <Text style={styles.h3}>{p.name}</Text>
              <Text style={styles.muted}>{p.enabled ? `${p.radius} m` : 'paused'}</Text>
            </View>
            {p.task ? <Text style={styles.task}>📝 {p.task}</Text> : null}
            <Text style={styles.muted}>{describe(p)}</Text>
          </Pressable>
        ))
      )}

      <View style={[styles.rowBetween, { marginTop: 16 }]}>
        <Text style={styles.h2}>Activity</Text>
        {log.length ? (
          <Pressable
            onPress={async () => {
              await clearLog();
              await reload();
            }}
          >
            <Text style={styles.link}>Clear</Text>
          </Pressable>
        ) : null}
      </View>
      {visibleLog.length === 0 ? <Text style={styles.muted}>Nothing yet.</Text> : null}
      {visibleLog.slice(0, 20).map((e, i) => (
        <Text key={i} style={styles.logLine}>
          <Text style={styles.muted}>{formatTime(e.at)} </Text>
          {e.text}
        </Text>
      ))}
    </ScrollView>
  );
}

function describe(p: Place): string {
  const parts: string[] = [];
  if (p.remindOnArrive && p.task.trim()) parts.push(p.remindOnce ? 'remind once on arrival' : 'remind on arrival');
  if (p.signalOnArrive) parts.push('signal on arrival');
  if (p.signalOnLeave) parts.push('signal when leaving');
  if (p.textWhen && p.textTo && p.textMessage) parts.push(`text ${p.textToName || p.textTo} when ${p.textWhen === 'arrive' ? 'arriving' : 'leaving'}`);
  return parts.length ? parts.join(' · ') : 'Nothing set up — add a task or a signal';
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  return `${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

function PlaceEditor(props: {
  initial: Place;
  isNew: boolean;
  onSave: (p: Place) => void;
  onCancel: () => void;
  onDelete: () => void;
}) {
  const [p, setP] = useState(props.initial);
  const [coords, setCoords] = useState(
    props.initial.latitude || props.initial.longitude
      ? `${props.initial.latitude.toFixed(6)}, ${props.initial.longitude.toFixed(6)}`
      : '',
  );
  const [radius, setRadius] = useState(String(props.initial.radius));
  const set = (patch: Partial<Place>) => setP((x) => ({ ...x, ...patch }));

  const [recipient, setRecipient] = useState(props.initial.textToName || props.initial.textTo || '');
  const [search, setSearch] = useState('');
  const [searching, setSearching] = useState(false);
  const [found, setFound] = useState('');

  const runSearch = async () => {
    if (!search.trim()) return;
    setSearching(true);
    const place = await findPlace(search);
    setSearching(false);
    if (!place) {
      setFound('');
      Alert.alert('Not found', `Couldn't find "${search.trim()}". Try adding the street or city.`);
      return;
    }
    setCoords(`${place.latitude.toFixed(6)}, ${place.longitude.toFixed(6)}`);
    setFound(place.label);
    if (!p.name.trim() || p.name === 'New place') set({ name: search.trim().split(',')[0] });
  };
  const textWhen: TextWhen = p.textWhen ?? '';

  const save = async () => {
    const m = coords.match(/^\s*(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)\s*$/);
    const lat = m ? Number(m[1]) : NaN;
    const lng = m ? Number(m[2]) : NaN;
    if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) {
      Alert.alert('Invalid coordinates', 'Use "latitude, longitude", e.g. 52.3702, 4.8952');
      return;
    }
    if (!p.name.trim()) {
      Alert.alert('Name needed', 'Give this place a name.');
      return;
    }
    let text: Partial<Place> = { textWhen: '' };
    if (textWhen) {
      const who = recipient.trim();
      if (!who || !(p.textMessage ?? '').trim()) {
        Alert.alert('Text not complete', 'Add who to text and the message, or set the text to Off.');
        return;
      }
      // Unchanged since last save: keep the number we already found.
      const unchanged = who === (props.initial.textToName || props.initial.textTo) && props.initial.textTo;
      const found = unchanged ? { number: props.initial.textTo, name: props.initial.textToName } : await resolveRecipient(who);
      if (!found) {
        Alert.alert('Not found', `No phone number for "${who}" in your Contacts. Check the name, or type the number instead.`);
        return;
      }
      text = { textWhen, textTo: found.number, textToName: looksLikeNumber(who) ? '' : found.name, textMessage: (p.textMessage ?? '').trim() };
    }
    props.onSave({ ...p, ...text, name: p.name.trim(), latitude: lat, longitude: lng, radius: clampRadius(Number(radius)) });
  };

  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" automaticallyAdjustKeyboardInsets>
      <Text style={styles.h1}>{props.isNew ? 'New place' : 'Edit place'}</Text>

      <Field label="Name">
        <TextInput style={styles.input} value={p.name} onChangeText={(name) => set({ name })} placeholder="Home" />
      </Field>
      <Field label="Find an address or place">
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <TextInput
            style={[styles.input, { flex: 1 }]}
            value={search}
            onChangeText={setSearch}
            placeholder="e.g. Target on Main Street, or 12 Elm St"
            returnKeyType="search"
            onSubmitEditing={runSearch}
          />
          <Pressable style={styles.btn} onPress={runSearch} disabled={searching}>
            {searching ? <ActivityIndicator color="#fff" /> : <Text style={styles.btnText}>Find</Text>}
          </Pressable>
        </View>
        {found ? <Text style={[styles.muted, { marginTop: 6 }]}>📍 {found}</Text> : null}
      </Field>
      <Field label="Coordinates (latitude, longitude)">
        <TextInput
          style={styles.input}
          value={coords}
          onChangeText={setCoords}
          placeholder="52.3702, 4.8952"
          autoCapitalize="none"
        />
      </Field>
      <Field label="Radius in metres (100–5000; 150+ works best)">
        <TextInput style={styles.input} value={radius} onChangeText={setRadius} keyboardType="number-pad" />
      </Field>
      <Field label="Task to remember here">
        <TextInput
          style={[styles.input, { minHeight: 70 }]}
          value={p.task}
          onChangeText={(task) => set({ task })}
          placeholder="Pick up the package"
          multiline
        />
      </Field>

      <Toggle label="Remind me of the task when I arrive" value={p.remindOnArrive} onChange={(v) => set({ remindOnArrive: v })} />
      <Toggle
        label="…only once, then clear the task"
        value={p.remindOnce}
        onChange={(v) => set({ remindOnce: v })}
        disabled={!p.remindOnArrive}
      />
      <Toggle label="Send a signal when I leave" value={p.signalOnLeave} onChange={(v) => set({ signalOnLeave: v })} />
      <Toggle label="Send a signal when I arrive" value={p.signalOnArrive} onChange={(v) => set({ signalOnArrive: v })} />
      <Toggle label="Active" value={p.enabled} onChange={(v) => set({ enabled: v })} />

      <Text style={[styles.h2, { marginTop: 20 }]}>Text someone</Text>
      <View style={[styles.rowBetween, { justifyContent: 'flex-start' }]}>
        {(
          [
            ['', 'Off'],
            ['arrive', 'When I arrive'],
            ['leave', 'When I leave'],
          ] as [TextWhen, string][]
        ).map(([value, label]) => (
          <Pressable
            key={value || 'off'}
            onPress={() => set({ textWhen: value })}
            style={[styles.pill, textWhen === value ? styles.pillOn : null]}
          >
            <Text style={[styles.pillText, textWhen === value ? styles.pillTextOn : null]}>{label}</Text>
          </Pressable>
        ))}
      </View>
      {textWhen ? (
        <>
          <Field label="Who (a name from Contacts, or a phone number)">
            <TextInput style={styles.input} value={recipient} onChangeText={setRecipient} placeholder="Sam" autoCorrect={false} />
          </Field>
          <Field label="Message">
            <TextInput
              style={styles.input}
              value={p.textMessage ?? ''}
              onChangeText={(textMessage) => set({ textMessage })}
              placeholder="I'm here"
            />
          </Field>
          <Text style={styles.muted}>
            You'll get a notification; tap it and Messages opens with the text ready. Apple only lets you send it yourself.
          </Text>
        </>
      ) : null}

      <View style={[styles.rowBetween, { marginTop: 20 }]}>
        <Pressable style={[styles.btn, styles.btnGhost]} onPress={props.onCancel}>
          <Text style={[styles.btnText, styles.btnGhostText]}>Cancel</Text>
        </Pressable>
        <Pressable style={styles.btn} onPress={save}>
          <Text style={styles.btnText}>Save</Text>
        </Pressable>
      </View>
      {!props.isNew ? (
        <Pressable
          style={{ marginTop: 24, alignSelf: 'center' }}
          onPress={() =>
            Alert.alert('Delete place?', p.name, [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Delete', style: 'destructive', onPress: props.onDelete },
            ])
          }
        >
          <Text style={styles.danger}>Delete place</Text>
        </Pressable>
      ) : null}
    </ScrollView>
  );
}

function SettingsScreen(props: { initial: Settings; onSave: (s: Settings) => void; onBack: () => void }) {
  const [s, setS] = useState(props.initial);
  const [testing, setTesting] = useState(false);
  const [voices, setVoices] = useState<VoiceOption[] | null>(null);
  const [showAllVoices, setShowAllVoices] = useState(false);
  const set = (patch: Partial<Settings>) => setS((x) => ({ ...x, ...patch }));

  useEffect(() => {
    listVoices().then(setVoices);
    return () => {
      void stopSpeaking();
    };
  }, []);

  const preview = async (override?: Partial<Settings>) => {
    await stopSpeaking();
    void say(VOICE_PREVIEW, { ...s, ...override });
  };
  const step = (key: 'voicePitch' | 'voiceRate', delta: number) => {
    const range = key === 'voicePitch' ? PITCH_RANGE : RATE_RANGE;
    set({ [key]: clampVoice(s[key] + delta, range) });
  };
  const usVoices = (voices ?? []).filter((v) => v.language === 'en-GB');
  const shownVoices = showAllVoices ? voices ?? [] : usVoices.length ? usVoices : voices ?? [];

  const validate = () => {
    const err = validateHubUrl(s.hubUrl);
    if (err) Alert.alert('Invalid hub address', err);
    if (!err && !parseClock(s.briefingTime)) {
      Alert.alert('Invalid briefing time', 'Use 24-hour time like 07:30 or 18:45.');
      return false;
    }
    return !err;
  };

  const test = async () => {
    if (!validate() || !s.hubUrl.trim()) return;
    setTesting(true);
    const fake = newPlace({ id: 'test', name: 'Test place', latitude: 0, longitude: 0, task: 'This is a test' });
    const ok = await postSignal(buildSignal('leaving', fake, s, Date.now()), s);
    setTesting(false);
    Alert.alert(ok ? 'Delivered ✅' : 'Failed ❌', ok ? 'The hub accepted the test signal.' : 'Check the URL, token and that the hub is reachable from your phone.');
  };

  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" automaticallyAdjustKeyboardInsets>
      <Text style={styles.h1}>Settings</Text>

      <Text style={styles.h2}>Beatrix's voice</Text>
      <Toggle
        label="Speak reminders out loud"
        value={s.speakReminders}
        onChange={(v) => set({ speakReminders: v })}
      />
      <Text style={[styles.label, { marginTop: 14 }]}>Voice</Text>
      <View style={styles.card}>
        {CLOUD_VOICES.map((v) => (
          <VoiceRow
            key={v.id}
            label={v.label.split(':')[0]}
            detail={v.label.split(':')[1]?.trim() ?? ''}
            selected={s.cloudVoice === v.id}
            onPress={() => {
              set({ cloudVoice: v.id });
              void preview({ cloudVoice: v.id });
            }}
          />
        ))}
        <VoiceRow
          label="iPhone voice"
          detail="Works offline; choose one below"
          selected={s.cloudVoice === ''}
          onPress={() => {
            set({ cloudVoice: '' });
            void preview({ cloudVoice: '' });
          }}
        />
      </View>
      <Text style={styles.muted}>
        The named voices come from your hub (Cloudflare). When the hub can't be reached, Beatrix uses the iPhone voice.
      </Text>

      {s.cloudVoice === '' ? (
      <>
      <Text style={[styles.label, { marginTop: 14 }]}>iPhone voice</Text>
      <Text style={styles.muted}>
        For the most natural iPhone voices, download an Enhanced or Premium English (US) voice in iPhone Settings → Accessibility →
        Read &amp; Speak → Voices, then come back here.
      </Text>
      {voices === null ? (
        <ActivityIndicator />
      ) : (
        <View style={styles.card}>
          <VoiceRow
            label="System default"
            detail="en-US"
            selected={s.voiceId === ''}
            onPress={() => {
              set({ voiceId: '' });
              void preview({ voiceId: '' });
            }}
          />
          {shownVoices.map((v) => (
            <VoiceRow
              key={v.identifier}
              label={v.name}
              detail={`${v.tier} · ${v.language}`}
              selected={s.voiceId === v.identifier}
              onPress={() => {
                set({ voiceId: v.identifier });
                void preview({ voiceId: v.identifier });
              }}
            />
          ))}
          {voices.length > usVoices.length && usVoices.length > 0 ? (
            <Pressable onPress={() => setShowAllVoices((x) => !x)} style={{ paddingTop: 10 }}>
              <Text style={styles.link}>{showAllVoices ? 'Show British English only' : 'Show all English voices'}</Text>
            </Pressable>
          ) : null}
        </View>
      )}

      <Stepper label="Pitch" value={s.voicePitch} onMinus={() => step('voicePitch', -0.05)} onPlus={() => step('voicePitch', 0.05)} />
      <Stepper label="Speed" value={s.voiceRate} onMinus={() => step('voiceRate', -0.05)} onPlus={() => step('voiceRate', 0.05)} />
      </>
      ) : null}

      <Pressable style={[styles.btn, styles.btnGhost, { marginTop: 12 }]} onPress={() => preview()}>
        <Text style={[styles.btnText, styles.btnGhostText]}>▶︎ Hear Beatrix</Text>
      </Pressable>

      <Text style={[styles.h2, { marginTop: 24 }]}>Calendar</Text>
      <Toggle
        label="Let Beatrix see my calendar and add events"
        value={s.calendarEnabled}
        onChange={(v) => set({ calendarEnabled: v })}
      />
      <Text style={styles.muted}>
        Beatrix reads the next 7 days from the calendars on this iPhone (iCloud, Google, Outlook…) with each question and in the
        morning briefing. Events are sent to your hub and Claude to answer, and aren't stored.
      </Text>

      <Text style={[styles.h2, { marginTop: 24 }]}>Morning briefing</Text>
      <Toggle label="Daily briefing" value={s.briefingEnabled} onChange={(v) => set({ briefingEnabled: v })} />
      <Field label="Time (24-hour, e.g. 07:30)">
        <TextInput
          style={styles.input}
          value={s.briefingTime}
          onChangeText={(briefingTime) => set({ briefingTime })}
          placeholder="07:30"
          keyboardType="numbers-and-punctuation"
          editable={s.briefingEnabled}
        />
      </Field>
      <Toggle
        label="Read it aloud when I first open Beatrix that morning"
        value={s.briefingAutoPlay}
        onChange={(v) => set({ briefingAutoPlay: v })}
        disabled={!s.briefingEnabled}
      />

      <Text style={[styles.h2, { marginTop: 24 }]}>Beatrix hub</Text>
      <Text style={styles.muted}>
        The hub is Beatrix's brain: it answers your questions and receives your leaving and arriving signals.
      </Text>
      <Field label="Hub address">
        <TextInput
          style={styles.input}
          value={s.hubUrl}
          onChangeText={(hubUrl) => set({ hubUrl })}
          placeholder="https://smith-hub.your-name.workers.dev"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
        />
      </Field>
      <Field label="Hub token (the SMITH_TOKEN passphrase)">
        <TextInput
          style={styles.input}
          value={s.authToken}
          onChangeText={(authToken) => set({ authToken })}
          placeholder="passphrase"
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry
        />
      </Field>
      <Field label="Device name (shown to the hub)">
        <TextInput style={styles.input} value={s.deviceName} onChangeText={(deviceName) => set({ deviceName })} />
      </Field>

      <Pressable style={[styles.btn, styles.btnGhost, { marginTop: 8 }]} onPress={test} disabled={testing}>
        <Text style={[styles.btnText, styles.btnGhostText]}>{testing ? 'Checking…' : 'Test hub connection'}</Text>
      </Pressable>

      <View style={[styles.rowBetween, { marginTop: 20 }]}>
        <Pressable style={[styles.btn, styles.btnGhost]} onPress={props.onBack}>
          <Text style={[styles.btnText, styles.btnGhostText]}>Cancel</Text>
        </Pressable>
        <Pressable style={styles.btn} onPress={() => validate() && props.onSave({ ...s, hubUrl: normalizeHubUrl(s.hubUrl) })}>
          <Text style={styles.btnText}>Save</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

function VoiceRow(props: { label: string; detail: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={props.onPress} style={[styles.rowBetween, styles.voiceRow]}>
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 15, fontWeight: props.selected ? '600' : '400' }}>{props.label}</Text>
        <Text style={styles.muted}>{props.detail}</Text>
      </View>
      <Text style={{ fontSize: 18, color: '#1570EF' }}>{props.selected ? '✓' : ''}</Text>
    </Pressable>
  );
}

function Stepper(props: { label: string; value: number; onMinus: () => void; onPlus: () => void }) {
  return (
    <View style={[styles.rowBetween, styles.toggle]}>
      <Text style={{ flex: 1, fontSize: 15 }}>{props.label}</Text>
      <Pressable style={styles.stepBtn} onPress={props.onMinus} hitSlop={6}>
        <Text style={styles.stepText}>−</Text>
      </Pressable>
      <Text style={{ width: 48, textAlign: 'center', fontSize: 15 }}>{props.value.toFixed(2)}</Text>
      <Pressable style={styles.stepBtn} onPress={props.onPlus} hitSlop={6}>
        <Text style={styles.stepText}>+</Text>
      </Pressable>
    </View>
  );
}

function Field(props: { label: string; children: React.ReactNode }) {
  return (
    <View style={{ marginTop: 14 }}>
      <Text style={styles.label}>{props.label}</Text>
      {props.children}
    </View>
  );
}

function Toggle(props: { label: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <View style={[styles.rowBetween, styles.toggle, props.disabled ? { opacity: 0.4 } : null]}>
      <Text style={{ flex: 1, fontSize: 15 }}>{props.label}</Text>
      <Switch value={props.value} onValueChange={props.onChange} disabled={props.disabled} />
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#F6F7F9' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  page: { padding: 16, paddingBottom: 48 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  h1: { fontSize: 24, fontWeight: '700', marginBottom: 12 },
  h2: { fontSize: 18, fontWeight: '600', marginVertical: 8 },
  h3: { fontSize: 16, fontWeight: '600' },
  muted: { color: '#667085', fontSize: 13, marginTop: 2 },
  warn: { color: '#B54708', fontSize: 13, marginTop: 8 },
  task: { fontSize: 15, marginTop: 6 },
  link: { color: '#1570EF', fontSize: 15 },
  danger: { color: '#D92D20', fontSize: 15 },
  card: {
    backgroundColor: '#fff',
    borderRadius: 12,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#E4E7EC',
  },
  cardOn: { borderColor: '#12B76A', backgroundColor: '#ECFDF3' },
  label: { fontSize: 13, color: '#344054', marginBottom: 6, fontWeight: '500' },
  input: {
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#D0D5DD',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
  },
  toggle: { paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#E4E7EC' },
  btn: { backgroundColor: '#1570EF', paddingHorizontal: 16, paddingVertical: 10, borderRadius: 8 },
  btnText: { color: '#fff', fontWeight: '600', fontSize: 15, textAlign: 'center' },
  btnGhost: { backgroundColor: 'transparent', borderWidth: 1, borderColor: '#D0D5DD' },
  btnGhostText: { color: '#344054' },
  logLine: { fontSize: 13, paddingVertical: 3 },
  pill: { borderWidth: 1, borderColor: '#D0D5DD', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6 },
  pillOn: { borderColor: '#1570EF', backgroundColor: '#EFF8FF' },
  pillText: { fontSize: 14, color: '#344054' },
  pillTextOn: { color: '#1570EF', fontWeight: '600' },
  voiceRow: { paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#E4E7EC' },
  stepBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#D0D5DD',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepText: { fontSize: 20, color: '#344054' },
});
