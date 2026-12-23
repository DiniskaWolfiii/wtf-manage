const TEST_EMAIL_COOLDOWN_MS = 30 * 1000;
const MAX_COOLDOWN_ENTRIES = 500;

const globalForTestEmailCooldown = globalThis as unknown as {
  testEmailCooldownMap?: Map<string, number>;
};

function getCooldownMap(): Map<string, number> {
  if (!globalForTestEmailCooldown.testEmailCooldownMap) {
    globalForTestEmailCooldown.testEmailCooldownMap = new Map<string, number>();
  }
  return globalForTestEmailCooldown.testEmailCooldownMap;
}

function pruneCooldowns(map: Map<string, number>, now: number): void {
  for (const [uid, ts] of map.entries()) {
    if (now - ts >= TEST_EMAIL_COOLDOWN_MS) {
      map.delete(uid);
    }
  }
  while (map.size >= MAX_COOLDOWN_ENTRIES) {
    const oldest = map.keys().next().value;
    if (!oldest) break;
    map.delete(oldest);
  }
}

/**
 * Atomically checks and acquires the per-user test email cooldown slot.
 * Returns 0 if acquired, or the remaining cooldown in seconds if rate-limited.
 */
export function tryAcquireTestEmailSlot(userId: string): number {
  const map = getCooldownMap();
  const now = Date.now();
  pruneCooldowns(map, now);

  const lastSent = map.get(userId);
  if (lastSent && now - lastSent < TEST_EMAIL_COOLDOWN_MS) {
    return Math.ceil((TEST_EMAIL_COOLDOWN_MS - (now - lastSent)) / 1000);
  }
  map.set(userId, now);
  return 0;
}
