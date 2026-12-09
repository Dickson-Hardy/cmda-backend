/** Nigeria is UTC+1 all year (no daylight saving). */
const WAT_OFFSET_MS = 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** When a status set now should disappear, or null for "never". */
export function statusExpiry(clearAfter?: 'today' | 'week' | 'never', now = new Date()): Date | null {
  if (clearAfter === 'today') {
    const local = new Date(now.getTime() + WAT_OFFSET_MS);
    local.setUTCHours(23, 59, 59, 999);
    return new Date(local.getTime() - WAT_OFFSET_MS);
  }
  if (clearAfter === 'week') return new Date(now.getTime() + WEEK_MS);
  return null;
}

export function isStatusExpired(user: { statusExpiresAt?: Date | string | null }, now = new Date()): boolean {
  return !!user?.statusExpiresAt && new Date(user.statusExpiresAt).getTime() <= now.getTime();
}

/** Mongo filter for users whose status has not expired. */
export const activeStatusFilter = () => ({
  $or: [{ statusExpiresAt: null }, { statusExpiresAt: { $gt: new Date() } }],
});
