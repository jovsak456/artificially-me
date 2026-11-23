import * as Notifications from 'expo-notifications';

// The Expo project this app belongs to (app.json → extra.eas.projectId).
const PROJECT_ID = '3fe1d0fa-3bc4-4c16-84f5-9ddba99d0adc';

/**
 * This iPhone's push address for the hub, or '' if notifications aren't allowed or
 * push isn't available (e.g. on a build without push set up).
 */
export async function pushToken(): Promise<string> {
  try {
    const perm = await Notifications.getPermissionsAsync();
    if (!perm.granted) return '';
    return (await Notifications.getExpoPushTokenAsync({ projectId: PROJECT_ID })).data;
  } catch {
    return '';
  }
}
