import { Contact, ContactField, getPermissionsAsync, requestPermissionsAsync } from 'expo-contacts';
import { looksLikeNumber } from './core';

/** Prefer mobile numbers, which can receive texts. */
const MOBILE = /mobile|iphone|cell/i;

/**
 * Turn what Beatrix heard ("Sam", "+1 555…") into a phone number using the iPhone's Contacts.
 * Returns null if no contact with a phone number matches (or access was refused).
 */
export async function resolveRecipient(recipient: string): Promise<{ number: string; name: string } | null> {
  const who = recipient.trim();
  if (!who) return null;
  if (looksLikeNumber(who)) return { number: who, name: who };
  try {
    let perm = await getPermissionsAsync();
    if (!perm.granted && perm.canAskAgain) perm = await requestPermissionsAsync();
    if (!perm.granted) return null;
    const matches = await Contact.getAllDetails([ContactField.FULL_NAME, ContactField.PHONES] as const, { name: who, limit: 10 });
    for (const c of matches) {
      const phones = (c.phones ?? []).filter((p) => p.number);
      const best = phones.find((p) => MOBILE.test(p.label ?? '')) ?? phones[0];
      if (best?.number) return { number: best.number, name: c.fullName || who };
    }
    return null;
  } catch {
    return null;
  }
}
