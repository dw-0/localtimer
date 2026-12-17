/**
 * The rounding engine (ticket 02): pure, no Angular, no DI, no side effects.
 * A user-facing setting rounds tracked time to a billable increment; the
 * result is stored as a historical snapshot on the entry (see
 * `migrations/0010_billed_time.sql`) together with the rate it was computed
 * under, so the UI can tell a stale snapshot from a fresh one.
 */

export type RoundingMode = "up" | "down" | "nearest";

/**
 * Rounds `seconds` to a multiple of `incrementMin` minutes per `mode`.
 * - "up": ceil to the next multiple.
 * - "down": floor to the previous multiple.
 * - "nearest": closest multiple; an exact tie (halfway) rounds UP.
 * Floor rule: never return 0 when seconds > 0 (a sub-increment task bills as
 * one increment). seconds <= 0 -> 0.
 * Uses integer arithmetic (no floating point) so ties are exact.
 */
export function roundBilled(
  seconds: number,
  incrementMin: number,
  mode: RoundingMode,
): number {
  if (seconds <= 0) return 0;
  const inc = incrementMin * 60;
  let r: number;
  if (mode === "up") {
    const q = Math.floor(seconds / inc);
    const rem = seconds % inc;
    r = rem === 0 ? q * inc : (q + 1) * inc;
  } else if (mode === "down") {
    r = Math.floor(seconds / inc) * inc;
  } else {
    const q = Math.floor(seconds / inc);
    const rem = seconds % inc;
    // `>=` makes an exact tie (halfway) round up.
    r = rem * 2 >= inc ? (q + 1) * inc : q * inc;
  }
  // Floor rule: a sub-increment task bills as one increment, never 0.
  if (r === 0 && seconds > 0) r = inc;
  return r;
}

/** The rate in force (increment minutes + mode), or null when rounding is off. */
export interface RoundingRate {
  increment: number;
  mode: RoundingMode;
}

/** A billable increment is a whole number of minutes above zero. */
export function isBillableIncrement(increment: number): boolean {
  return Number.isInteger(increment) && increment > 0;
}

/**
 * The rate in force from the settings values, or null when rounding is off or
 * the increment is not a positive integer. Views feed it the AppSettings
 * signals; `RoundingService.currentRate()` feeds it decoded settings-table
 * values (`undefined` = unset or corrupt, which is never billable).
 */
export function rateFromSettings(
  enabled: boolean,
  increment: number | undefined,
  mode: RoundingMode,
): RoundingRate | null {
  if (!enabled) return null;
  if (increment === undefined || !isBillableIncrement(increment)) return null;
  return { increment, mode };
}

/**
 * The billable seconds for a set of entries — one group, the groups of one
 * day, or a single entry — under `rate`: the exact durations are summed and
 * rounded ONCE. Rounding each member first and summing the results would
 * double-count every member's round-up and the sub-increment floor (a
 * 3-second entry would bill a whole increment inside the group total).
 * `null` when `rate` is null (rounding off): there is nothing to round, and
 * the views hide the rounded figure instead of showing an exact total.
 */
export function billedSecondsFor(
  entries: { duration: number }[],
  rate: RoundingRate | null,
): number | null {
  if (rate === null) return null;
  return roundBilled(
    entries.reduce((sum, e) => sum + e.duration, 0),
    rate.increment,
    rate.mode,
  );
}

/**
 * The seconds Jira receives as timeSpentSeconds for a set of entries: the
 * exact total rounded once under `rate`, or the exact total when rounding is
 * off — a value is always produced, unlike {@link billedSecondsFor} whose
 * null means "rounding off".
 */
export function billedSecondsForJira(
  entries: { duration: number }[],
  rate: RoundingRate | null,
): number {
  return (
    billedSecondsFor(entries, rate) ??
    entries.reduce((sum, e) => sum + e.duration, 0)
  );
}

/**
 * An entry is stale when its stored rate != the current rate AND its billed
 * value is not NULL. A NULL billed (rounding off / not yet computed) is never
 * stale. A null current rate (rounding off) is never stale (nothing to
 * compare).
 */
export function isStale(
  entry: {
    billed: number | null;
    billedIncrement: number | null;
    billedMode: RoundingMode | null;
  },
  current: RoundingRate | null,
): boolean {
  if (entry.billed === null) return false;
  if (current === null) return false;
  if (entry.billedIncrement === null || entry.billedMode === null) return false;
  return (
    entry.billedIncrement !== current.increment ||
    entry.billedMode !== current.mode
  );
}
