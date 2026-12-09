import { activeStatusFilter, isStatusExpired, statusExpiry } from './status-expiry';

describe('status expiry', () => {
  it('"today" ends at 23:59:59.999 Nigeria time (UTC+1)', () => {
    // 20:00 WAT on 9 Dec 2026
    const now = new Date('2026-12-09T19:00:00.000Z');
    expect(statusExpiry('today', now)?.toISOString()).toBe('2026-12-09T22:59:59.999Z');
  });

  it('"today" late at night stays on the same Nigerian day', () => {
    // 23:30 WAT on 9 Dec 2026 is 22:30 UTC
    const now = new Date('2026-12-09T22:30:00.000Z');
    expect(statusExpiry('today', now)?.toISOString()).toBe('2026-12-09T22:59:59.999Z');
  });

  it('"today" just after midnight Nigeria time uses the new day', () => {
    // 00:30 WAT on 10 Dec 2026 is 23:30 UTC on 9 Dec
    const now = new Date('2026-12-09T23:30:00.000Z');
    expect(statusExpiry('today', now)?.toISOString()).toBe('2026-12-10T22:59:59.999Z');
  });

  it('"week" adds seven days and "never" has no expiry', () => {
    const now = new Date('2026-12-09T10:00:00.000Z');
    expect(statusExpiry('week', now)?.toISOString()).toBe('2026-12-16T10:00:00.000Z');
    expect(statusExpiry('never', now)).toBeNull();
    expect(statusExpiry(undefined, now)).toBeNull();
  });

  it('detects expired statuses', () => {
    const now = new Date('2026-12-09T10:00:00.000Z');
    expect(isStatusExpired({ statusExpiresAt: new Date('2026-12-09T09:59:59Z') }, now)).toBe(true);
    expect(isStatusExpired({ statusExpiresAt: new Date('2026-12-09T10:00:01Z') }, now)).toBe(false);
    expect(isStatusExpired({ statusExpiresAt: null }, now)).toBe(false);
    expect(isStatusExpired({}, now)).toBe(false);
  });

  it('filter keeps statuses with no expiry or a future one', () => {
    const filter = activeStatusFilter();
    expect(filter.$or[0]).toEqual({ statusExpiresAt: null });
    expect(filter.$or[1].statusExpiresAt.$gt).toBeInstanceOf(Date);
  });
});
