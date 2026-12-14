// Planner — repeat rules (v0.8)
// Pure date logic, no Firebase. The same rules are copied into the Apps Script (Code.gs) top-up.
//
// A rule looks like one of:
//   { freq: 'daily' }
//   { freq: 'weekdays' }                       Mon–Fri
//   { freq: 'weekly', days: [3] }              0 = Sun … 6 = Sat
//   { freq: 'custom', days: [1, 3, 5] }
//   { freq: 'monthlyDate', dayOfMonth: 31 }    skips months without that date
//   { freq: 'monthlyNth', nth: 3, weekday: 3 } "3rd Wednesday"; skips months without one

export const WINDOW_DAYS = 56; // create copies 8 weeks ahead

const pad = (n) => String(n).padStart(2, '0');
export const isoOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const dateOf = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
export const plusDays = (iso, n) => { const d = dateOf(iso); d.setDate(d.getDate() + n); return isoOf(d); };

export function occursOn(rule, iso) {
  const d = dateOf(iso);
  const dow = d.getDay();
  const dom = d.getDate();
  switch (rule.freq) {
    case 'daily': return true;
    case 'weekdays': return dow >= 1 && dow <= 5;
    case 'weekly':
    case 'custom': return (rule.days || []).includes(dow);
    case 'monthlyDate': return dom === rule.dayOfMonth;
    case 'monthlyNth': return dow === rule.weekday && Math.ceil(dom / 7) === rule.nth;
    default: return false;
  }
}

/** Every date from `from` to `to` (inclusive) that the rule lands on. */
export function datesBetween(rule, from, to) {
  const out = [];
  for (let iso = from; iso <= to; iso = plusDays(iso, 1)) if (occursOn(rule, iso)) out.push(iso);
  return out;
}

/** The dates a series should have created up to now, given what it already made. */
export function windowFor(series, todayIso) {
  const from = [series.startDate, plusDays(series.generatedUntil || plusDays(series.startDate, -1), 1)].sort().pop();
  let to = plusDays(todayIso, WINDOW_DAYS);
  if (series.endDate && series.endDate < to) to = series.endDate;
  return { from, to };
}

/** The task ID for one copy: fixed, so the app and the script can never make the same day twice. */
export const occurrenceId = (seriesId, iso) => `${seriesId}_${iso.replace(/-/g, '')}`;

// ---------- Words ----------
const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const ordinal = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');

/** Short description, e.g. "Every Mon, Wed, Fri" or "Monthly on the 3rd Wednesday". */
export function describe(rule) {
  if (!rule) return '';
  switch (rule.freq) {
    case 'daily': return 'Every day';
    case 'weekdays': return 'Every weekday';
    case 'weekly': return `Every ${DOW[rule.days[0]]}`;
    case 'custom': {
      const order = [1, 2, 3, 4, 5, 6, 0];
      return 'Every ' + order.filter((d) => rule.days.includes(d)).map((d) => DOW_SHORT[d]).join(', ');
    }
    case 'monthlyDate': return `Monthly on the ${ordinal(rule.dayOfMonth)}`;
    case 'monthlyNth': return `Monthly on the ${ordinal(rule.nth)} ${DOW[rule.weekday]}`;
    default: return '';
  }
}

/** Rule built from the sheet's choice and the task's date. */
export function ruleFrom(choice, iso, customDays) {
  const d = dateOf(iso);
  switch (choice) {
    case 'daily': return { freq: 'daily' };
    case 'weekdays': return { freq: 'weekdays' };
    case 'weekly': return { freq: 'weekly', days: [d.getDay()] };
    case 'custom': return { freq: 'custom', days: [...customDays].sort() };
    case 'monthlyDate': return { freq: 'monthlyDate', dayOfMonth: d.getDate() };
    case 'monthlyNth': return { freq: 'monthlyNth', nth: Math.ceil(d.getDate() / 7), weekday: d.getDay() };
    default: return null;
  }
}

export const sameRule = (a, b) => JSON.stringify(a || null) === JSON.stringify(b || null);
