/**
 * MomoX NewsWire v1.0 — UTC Time, Quiet Hours & Scheduling Utilities
 */

const HHMM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function nowUtcIso(now: Date = new Date()): string {
  return now.toISOString();
}

export function startOfUtcDayIso(now: Date = new Date()): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
  return d.toISOString();
}

export function addHoursIso(now: Date, hours: number): string {
  return new Date(now.getTime() + hours * 3_600_000).toISOString();
}

export function addSecondsIso(now: Date, seconds: number): string {
  return new Date(now.getTime() + seconds * 1_000).toISOString();
}

export function isValidUtcHHMM(value: string): boolean {
  return HHMM_REGEX.test(value.trim());
}

function parseMinutesSinceMidnight(hhmm: string): number | null {
  const match = HHMM_REGEX.exec(hhmm.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours * 60 + minutes;
}

/**
 * Checks whether `now` (in UTC) falls within [startHHMM, endHHMM).
 * Supports both same-day windows (e.g. 13:00–17:00) and overnight windows (e.g. 22:00–06:00).
 */
export function isWithinQuietHours(
  startHHMM: string | null,
  endHHMM: string | null,
  now: Date = new Date(),
): boolean {
  if (!startHHMM || !endHHMM) return false;
  const start = parseMinutesSinceMidnight(startHHMM);
  const end = parseMinutesSinceMidnight(endHHMM);
  if (start === null || end === null || start === end) return false;

  const current = now.getUTCHours() * 60 + now.getUTCMinutes();
  if (start < end) {
    return current >= start && current < end;
  }
  // Overnight wrap-around (e.g. 22:00 to 06:00 UTC)
  return current >= start || current < end;
}

/**
 * Returns true if enough time (`intervalMinutes`) has elapsed since `lastRunIso`.
 */
export function isIntervalDue(
  lastRunIso: string | null,
  intervalMinutes: number,
  now: Date = new Date(),
): boolean {
  if (!lastRunIso) return true;
  const lastMs = Date.parse(lastRunIso);
  if (Number.isNaN(lastMs)) return true;
  // Allow a 15-second tolerance for Cloudflare cron jitter
  const elapsedMs = now.getTime() - lastMs;
  return elapsedMs >= intervalMinutes * 60_000 - 15_000;
}

/**
 * Returns true if the 72-hour (or custom interval) branding message is due.
 */
export function isBrandingDue(
  lastBrandingSentIso: string | null,
  intervalHours: number,
  now: Date = new Date(),
): boolean {
  if (!lastBrandingSentIso) return true;
  const lastMs = Date.parse(lastBrandingSentIso);
  if (Number.isNaN(lastMs)) return true;
  const elapsedMs = now.getTime() - lastMs;
  return elapsedMs >= intervalHours * 3_600_000;
}

/**
 * Formats a UTC ISO string into a clean human-readable UTC timestamp for Telegram posts.
 * Example: "20 Dec 2026, 14:30 UTC"
 */
export function formatUtcForPost(isoDate: string | null): string {
  const ms = isoDate ? Date.parse(isoDate) : NaN;
  const date = Number.isNaN(ms) ? new Date() : new Date(ms);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const day = String(date.getUTCDate()).padStart(2, '0');
  const mon = months[date.getUTCMonth()] ?? 'Jan';
  const year = date.getUTCFullYear();
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  return `${day} ${mon} ${year}, ${hh}:${mm} UTC`;
}

/**
 * Safely parses RFC 822 / RFC 2822 / ISO 8601 feed dates into UTC ISO-8601.
 * Rejects dates more than 24 hours in the future (clock skew / bogus feed dates).
 */
export function parseFeedDate(raw: string | null | undefined, now: Date = new Date()): string | null {
  if (!raw || !raw.trim()) return null;
  const ms = Date.parse(raw.trim());
  if (Number.isNaN(ms)) return null;
  const maxFutureMs = now.getTime() + 24 * 3_600_000;
  if (ms > maxFutureMs) {
    return now.toISOString();
  }
  return new Date(ms).toISOString();
}
