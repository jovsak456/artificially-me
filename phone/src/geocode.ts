import * as Location from 'expo-location';
import { pickNearest, searchQueries } from './core';

export interface FoundPlace {
  latitude: number;
  longitude: number;
  /** Readable address, e.g. "1200 Main St, Springfield". */
  label: string;
}

async function whereAmI(): Promise<{ latitude: number; longitude: number } | null> {
  try {
    const perm = await Location.getForegroundPermissionsAsync();
    if (!perm.granted) return null;
    const pos = (await Location.getLastKnownPositionAsync()) ?? (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }));
    return pos ? { latitude: pos.coords.latitude, longitude: pos.coords.longitude } : null;
  } catch {
    return null;
  }
}

function describe(a: Location.LocationGeocodedAddress | undefined): string {
  if (!a) return '';
  const street = [a.streetNumber, a.street].filter(Boolean).join(' ');
  return [a.name && a.name !== street && a.name !== a.streetNumber ? a.name : '', street, a.city].filter(Boolean).join(', ');
}

/**
 * Find an address or a place name with the iPhone's own geocoder, preferring results
 * near the user. Returns null if nothing matches.
 */
export async function findPlace(query: string): Promise<FoundPlace | null> {
  const here = await whereAmI();
  let city: string | null = null;
  let region: string | null = null;
  if (here) {
    try {
      const [addr] = await Location.reverseGeocodeAsync(here);
      city = addr?.city ?? null;
      region = addr?.region ?? null;
    } catch {}
  }
  const candidates: { latitude: number; longitude: number }[] = [];
  for (const q of searchQueries(query, city, region)) {
    try {
      candidates.push(...(await Location.geocodeAsync(q)));
    } catch {}
    if (candidates.length) break;
  }
  const best = pickNearest(candidates, here);
  if (!best) return null;
  let label = '';
  try {
    label = describe((await Location.reverseGeocodeAsync(best))[0]);
  } catch {}
  return { latitude: best.latitude, longitude: best.longitude, label: label || query.trim() };
}
