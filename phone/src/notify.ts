import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import type { Reminder } from './core';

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
