/**
 * Central Single Source of Truth for selectable profile options (`species` and `languages`).
 *
 * To add, rename, or remove selectable options in both the UI dropdowns and server-side
 * allowlist validation, edit `SPECIES_OPTIONS` or `LANGUAGE_OPTIONS` here.
 */

export const SPECIES_OPTIONS = [
  'Arctic Fox',
  'Badger',
  'Bat',
  'Bear',
  'Beaver',
  'Bird / Avian',
  'Boar',
  'Bull / Cow',
  'Bunny / Rabbit',
  'Cat / Feline',
  'Cheetah',
  'Cougar / Puma',
  'Coyote',
  'Crow / Raven',
  'Deer / Cervine',
  'Dingo',
  'Dog / Canine',
  'Dolphin',
  'Dragon',
  'Dutch Angel Dragon',
  'Ferret',
  'Fox',
  'Frog / Amphibian',
  'Goat',
  'Gryphon',
  'Hedgehog',
  'Horse / Equine',
  'Husky / Dog',
  'Hyena',
  'Jackal',
  'Kangaroo',
  'Kitsune',
  'Leopard',
  'Lion',
  'Lizard / Reptile',
  'Lynx',
  'Maned Wolf',
  'Mouse / Rat',
  'Opossum',
  'Orca / Whale',
  'Otter',
  'Owl',
  'Panda',
  'Panther',
  'Penguin',
  'Polar Bear',
  'Protogen',
  'Raccoon',
  'Red Panda',
  'Reindeer / Caribou',
  'Sergal',
  'Shark',
  'Sheep',
  'Shiba Inu',
  'Skunk',
  'Snow Leopard',
  'Squirrel',
  'Tiger',
  'Wickerbeast',
  'Wolf',
  'Wolverine',
  'Other',
] as const;

export const LANGUAGE_OPTIONS = [
  'German',
  'English',
  'French',
  'Dutch',
  'Polish',
  'Czech',
  'Slovak',
  'Hungarian',
  'Italian',
  'Spanish',
  'Portuguese',
  'Danish',
  'Swedish',
  'Norwegian',
  'Finnish',
  'Russian',
  'Ukrainian',
  'Turkish',
  'Arabic',
  'Japanese',
  'Mandarin Chinese',
  'Korean',
  'German Sign Language (DGS)',
  'American Sign Language (ASL)',
  'International Sign',
] as const;

export type ProfileSpecies = (typeof SPECIES_OPTIONS)[number];
export type ProfileLanguage = (typeof LANGUAGE_OPTIONS)[number];

export const MAX_PROFILE_LANGUAGES = 15;
const MAX_RAW_SPECIES_LENGTH = 128;
const MAX_RAW_LANGUAGES_STRING_LENGTH = 4096;
const MAX_RAW_LANGUAGES_ITEMS = 64;

export const SPECIES_SET: ReadonlySet<string> = new Set<string>(SPECIES_OPTIONS);
export const LANGUAGE_SET: ReadonlySet<string> = new Set<string>(LANGUAGE_OPTIONS);

/**
 * Normalize a stored species value against the fixed allowlist.
 * Returns `''` when unset or unknown so the UI cleanly displays `—` instead of invalid free text.
 */
export function normalizeSpecies(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > MAX_RAW_SPECIES_LENGTH) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return SPECIES_SET.has(trimmed) ? trimmed : '';
}

/**
 * Normalize stored language attribute values (Keycloak `string[]`, JSON array, or comma-separated string)
 * against the fixed allowlist, preserving order and deduplicating.
 */
export function normalizeLanguages(raw: unknown): string[] {
  let items: unknown[] = [];

  if (Array.isArray(raw)) {
    items = raw.slice(0, MAX_RAW_LANGUAGES_ITEMS);
  } else if (typeof raw === 'string') {
    const trimmed = raw.slice(0, MAX_RAW_LANGUAGES_STRING_LENGTH).trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          items = parsed.slice(0, MAX_RAW_LANGUAGES_ITEMS);
        }
      } catch {
        items = trimmed.split(',', MAX_RAW_LANGUAGES_ITEMS);
      }
    } else {
      items = trimmed.split(',', MAX_RAW_LANGUAGES_ITEMS);
    }
  } else {
    return [];
  }

  const seen = new Set<string>();
  const clean: string[] = [];

  for (const entry of items) {
    if (typeof entry !== 'string') continue;
    const boundedEntry = entry.slice(0, MAX_RAW_LANGUAGES_STRING_LENGTH);
    const directCandidate = boundedEntry.trim();
    if (directCandidate && LANGUAGE_SET.has(directCandidate)) {
      if (!seen.has(directCandidate)) {
        seen.add(directCandidate);
        clean.push(directCandidate);
        if (clean.length >= MAX_PROFILE_LANGUAGES) {
          return clean;
        }
      }
      continue;
    }
    for (const part of boundedEntry.split(',', MAX_RAW_LANGUAGES_ITEMS)) {
      const candidate = part.trim();
      if (!candidate || !LANGUAGE_SET.has(candidate) || seen.has(candidate)) {
        continue;
      }
      seen.add(candidate);
      clean.push(candidate);
      if (clean.length >= MAX_PROFILE_LANGUAGES) {
        return clean;
      }
    }
  }

  return clean;
}
