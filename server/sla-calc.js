// Business-hours calendar maths (pure functions, no database). Times are epoch milliseconds (UTC).
// cal = { tz: 'Asia/Dubai', days: [1..5] (0 = Sunday), start: '08:00', end: '17:00', holidays: [{ date: 'YYYY-MM-DD', name }] }

const fmtCache = new Map();
function fmt(tz) {
  if (!fmtCache.has(tz)) {
    fmtCache.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
    }));
  }
  return fmtCache.get(tz);
}
const WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
/** Local calendar parts of an instant in a time zone. */
export function parts(ms, tz) {
  const o = {};
  for (const p of fmt(tz).formatToParts(new Date(ms))) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour, mi: +o.minute, s: +o.second, wd: WD[o.weekday] };
}
const offset = (ms, tz) => { const p = parts(ms, tz); return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000; };
/** The instant when the local wall-clock time in tz is y-m-d h:mi. */
export function zonedToUtc(y, m, d, h, mi, tz) {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let ms = guess - offset(guess, tz);
  const o2 = offset(ms, tz);
  if (guess - o2 !== ms) ms = guess - o2; // DST edge
  return ms;
}
export const validTimeZone = (tz) => { try { fmt(tz); return true; } catch { return false; } };
const hm = (s) => s.split(':').map(Number);
const dateKey = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const nextDay = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d + 1)); return [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()]; };

/** Working window [start, end) for the local day containing ms, or null if it's not a working day. */
function windowFor(y, m, d, wd, cal, holidays) {
  if (!cal.days.includes(wd) || holidays.has(dateKey(y, m, d))) return null;
  const [sh, sm] = hm(cal.start), [eh, em] = hm(cal.end);
  return [zonedToUtc(y, m, d, sh, sm, cal.tz), zonedToUtc(y, m, d, eh, em, cal.tz)];
}

/** Add working minutes to a start time. */
export function addBusinessMinutes(startMs, minutes, cal) {
  const holidays = new Set((cal.holidays || []).map((h) => h.date));
  let remaining = minutes;
  let cur = startMs;
  for (let i = 0; i < 3700; i++) { // ~10 years max
    const p = parts(cur, cal.tz);
    const w = windowFor(p.y, p.m, p.d, p.wd, cal, holidays);
    if (w) {
      if (cur < w[0]) cur = w[0];
      if (cur < w[1]) {
        const avail = (w[1] - cur) / 60000;
        if (remaining <= avail) return cur + remaining * 60000;
        remaining -= avail;
      }
    }
    const [y, m, d] = nextDay(p.y, p.m, p.d);
    cur = zonedToUtc(y, m, d, 0, 0, cal.tz);
  }
  return cur;
}

/** Working minutes between two instants. */
export function businessMinutesBetween(aMs, bMs, cal) {
  if (bMs <= aMs) return 0;
  const holidays = new Set((cal.holidays || []).map((h) => h.date));
  let total = 0;
  let cur = aMs;
  for (let i = 0; i < 3700 && cur < bMs; i++) {
    const p = parts(cur, cal.tz);
    const w = windowFor(p.y, p.m, p.d, p.wd, cal, holidays);
    if (w) total += Math.max(0, Math.min(bMs, w[1]) - Math.max(cur, w[0])) / 60000;
    const [y, m, d] = nextDay(p.y, p.m, p.d);
    cur = zonedToUtc(y, m, d, 0, 0, cal.tz);
  }
  return Math.round(total);
}

/** Add minutes using either the business calendar or the plain 24×7 clock. */
export const addMinutes = (ms, minutes, cal, business) => (business ? addBusinessMinutes(ms, minutes, cal) : ms + minutes * 60000);
export const minutesBetween = (a, b, cal, business) => (business ? businessMinutesBetween(a, b, cal) : Math.max(0, Math.round((b - a) / 60000)));
