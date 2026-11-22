import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { parseClock, type Reminder, type Settings } from './core';

const CHANNEL_ID = 'arrival-reminders';

// Show reminders even while the app is open.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

export async function ensureNotificationPermission(): Promise<boolean> {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: 'Arrival reminders',
      importance: Notifications.AndroidImportance.HIGH,
      vibrationPattern: [0, 250, 250, 250],
    });
  }
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) return true;
  const asked = await Notifications.requestPermissionsAsync();
  return asked.granted;
}

export async function showReminder(r: Reminder): Promise<void> {
  await Notifications.scheduleNotificationAsync({
    content: { title: r.title, body: r.body, sound: true },
    trigger: Platform.OS === 'android' ? { channelId: CHANNEL_ID } : null,
  });
}

const BRIEFING_ID = 'smith-briefing';

/** (Re)schedule the daily "your briefing is ready" notification to match the settings. */
export async function scheduleBriefing(settings: Settings): Promise<void> {
  try {
    await Notifications.cancelScheduledNotificationAsync(BRIEFING_ID);
  } catch {
    // Nothing scheduled yet.
  }
  const time = parseClock(settings.briefingTime);
  if (!settings.briefingEnabled || !time) return;
  await Notifications.scheduleNotificationAsync({
    identifier: BRIEFING_ID,
    content: {
      title: 'Good morning',
      body: 'Smith has your briefing ready. Tap to hear it.',
      data: { briefing: true },
      sound: true,
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DAILY,
      hour: time.hour,
      minute: time.minute,
      ...(Platform.OS === 'android' ? { channelId: CHANNEL_ID } : {}),
    },
  });
}
