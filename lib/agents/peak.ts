/**
 * DeepSeek bills twice as much in its peak windows, and the pool is spent twice as fast. The windows are fixed in UTC:
 * 01:00 to 04:00 and 06:00 to 10:00, Monday to Friday. In Central Standard Time that is 7 to 10 PM Sunday to Thursday and
 * midnight to 4 AM Monday to Friday; during daylight time the Central clock reads an hour later. Pure, and in UTC so the
 * same answer holds on the server and in the browser.
 */

/** Peak windows as [from, to) UTC hours, Monday to Friday UTC. */
export const PEAK_WINDOWS: readonly (readonly [number, number])[] = [
  [1, 4],
  [6, 10],
];

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const isWeekdayUtc = (d: Date) => d.getUTCDay() >= 1 && d.getUTCDay() <= 5;

export function isPeak(at: Date): boolean {
  if (!isWeekdayUtc(at)) return false;
  const hour = at.getUTCHours() + at.getUTCMinutes() / 60;
  return PEAK_WINDOWS.some(([from, to]) => hour >= from && hour < to);
}

/** The first moment at or after `at` that is off-peak. */
export function nextOffPeak(at: Date): Date {
  if (!isPeak(at)) return at;
  const day = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
  const hour = at.getUTCHours() + at.getUTCMinutes() / 60;
  const window = PEAK_WINDOWS.find(([from, to]) => hour >= from && hour < to)!;
  return new Date(day + window[1] * HOUR_MS);
}

/** The first moment at or after `at` that is peak, for the line "Off-peak until 7:00 PM". */
export function nextPeak(at: Date): Date {
  if (isPeak(at)) return at;
  const day = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
  for (let offset = 0; offset < 8; offset += 1) {
    const base = day + offset * DAY_MS;
    if (!isWeekdayUtc(new Date(base))) continue;
    for (const [from] of PEAK_WINDOWS) {
      const start = base + from * HOUR_MS;
      if (start > at.getTime()) return new Date(start);
    }
  }
  return new Date(day + 8 * DAY_MS);
}
