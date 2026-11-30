// Date helpers. All dates are ISO "YYYY-MM-DD" strings and all arithmetic is
// done in UTC so results never shift with the viewer's timezone.

export type ISODate = string;

const DAY_MS = 86_400_000;

export function parseISO(s: ISODate): Date {
  return new Date(`${s}T00:00:00Z`);
}

export function toISO(d: Date): ISODate {
  return d.toISOString().slice(0, 10);
}

/** The viewer's local calendar date, as an ISODate. */
export function localToday(): ISODate {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

export function addDays(s: ISODate, n: number): ISODate {
  return toISO(new Date(parseISO(s).getTime() + n * DAY_MS));
}

/** Whole days from a to b (positive when b is later). */
export function diffDays(a: ISODate, b: ISODate): number {
  return Math.round((parseISO(b).getTime() - parseISO(a).getTime()) / DAY_MS);
}

/** 0 = Sunday … 6 = Saturday */
export function dayOfWeek(s: ISODate): number {
  return parseISO(s).getUTCDay();
}

/** Monday of the week containing s. */
export function startOfWeek(s: ISODate): ISODate {
  const dow = dayOfWeek(s);
  return addDays(s, dow === 0 ? -6 : 1 - dow);
}

/** Inclusive list of dates from a to b. */
export function rangeDays(a: ISODate, b: ISODate): ISODate[] {
  const out: ISODate[] = [];
  for (let d = a; d <= b; d = addDays(d, 1)) out.push(d);
  return out;
}

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Thu 3 Dec" */
export function formatShort(s: ISODate): string {
  const d = parseISO(s);
  return `${DOW[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
}

/** "3 Dec" */
export function formatDayMonth(s: ISODate): string {
  const d = parseISO(s);
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
}

/** "today", "tomorrow", "in 5 days", "2 days ago" */
export function relativeDay(today: ISODate, s: ISODate): string {
  const n = diffDays(today, s);
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  if (n === -1) return "yesterday";
  return n > 0 ? `in ${n} days` : `${-n} days ago`;
}
