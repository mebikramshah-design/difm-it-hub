// SLA policy engine: due dates on the business calendar (or 24×7), and the "On hold" pause.
import { get, getSetting, setSetting, sqlTime } from './db.js';
import { addMinutes, minutesBetween, validTimeZone } from './sla-calc.js';

export const DEFAULT_CALENDAR = { tz: 'Asia/Dubai', days: [1, 2, 3, 4, 5], start: '08:00', end: '17:00', holidays: [] };
const toMs = (s) => new Date(String(s).replace(' ', 'T') + (String(s).endsWith('Z') ? '' : 'Z')).getTime();
const toSql = (ms) => sqlTime(new Date(ms));

export function calendar() {
  try { return { ...DEFAULT_CALENDAR, ...JSON.parse(getSetting('sla.calendar') || '{}') }; } catch { return { ...DEFAULT_CALENDAR }; }
}
export function saveCalendar(input) {
  const tz = String(input.tz || '').trim();
  if (!validTimeZone(tz)) throw new Error('Unknown time zone');
  const days = [...new Set((input.days || []).map(Number))].filter((d) => d >= 0 && d <= 6).sort();
  if (!days.length) throw new Error('Choose at least one working day');
  const t = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!t.test(input.start) || !t.test(input.end) || input.start >= input.end) throw new Error('Working hours must be like 08:00 to 17:00, with the end after the start');
  const holidays = [];
  for (const line of String(input.holidays || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    const m = line.match(/^(\d{4}-\d{2}-\d{2})\s*(.*)$/);
    if (!m || Number.isNaN(Date.parse(m[1]))) throw new Error(`Holiday lines must start with a date like 2026-12-02: "${line}"`);
    holidays.push({ date: m[1], name: m[2].slice(0, 80) });
  }
  holidays.sort((a, b) => a.date.localeCompare(b.date));
  const cal = { tz, days, start: input.start, end: input.end, holidays };
  setSetting('sla.calendar', JSON.stringify(cal));
  return cal;
}

export const policy = (priority) => get('SELECT * FROM sla_policies WHERE priority = ?', priority);

/** Due dates for a ticket created at createdSql, plus any time it has already spent paused. */
export function dueDates(createdSql, priority, pausedMinutes = 0) {
  const p = policy(priority);
  const cal = calendar();
  const biz = !!p.business_hours;
  const base = toMs(createdSql);
  const shift = (ms) => (pausedMinutes ? addMinutes(ms, pausedMinutes, cal, biz) : ms);
  return {
    response_due: toSql(shift(addMinutes(base, p.response_hours * 60, cal, biz))),
    resolve_due: toSql(shift(addMinutes(base, p.resolve_hours * 60, cal, biz))),
  };
}

/**
 * Status changes: entering "On hold" stops the SLA clock; leaving it pushes the due dates back by the time spent paused
 * (counted on the same clock as the policy). Mutates `data` (the ticket update).
 */
export function applyPause(t, newStatus, data, nowSql) {
  if (newStatus === t.status) return;
  if (newStatus === 'on_hold' && !t.sla_paused_at) { data.sla_paused_at = nowSql; return; }
  if (t.status === 'on_hold' && t.sla_paused_at) {
    const p = policy(data.priority || t.priority);
    const cal = calendar();
    const biz = !!p.business_hours;
    const paused = minutesBetween(toMs(t.sla_paused_at), toMs(nowSql), cal, biz);
    data.sla_paused_at = null;
    data.sla_paused_minutes = (t.sla_paused_minutes || 0) + paused;
    if (paused > 0) {
      if (!t.first_response_at && t.response_due) data.response_due = toSql(addMinutes(toMs(data.response_due || t.response_due), paused, cal, biz));
      if (t.resolve_due) data.resolve_due = toSql(addMinutes(toMs(data.resolve_due || t.resolve_due), paused, cal, biz));
      data.sla_notified_at = null;
    }
  }
}

export function describeCalendar(cal = calendar()) {
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const d = cal.days;
  const contiguous = d.every((x, i) => i === 0 || x === d[i - 1] + 1);
  const days = contiguous && d.length > 2 ? `${names[d[0]]}–${names[d[d.length - 1]]}` : d.map((x) => names[x]).join(', ');
  return `${days} ${cal.start}–${cal.end} (${cal.tz})`;
}
