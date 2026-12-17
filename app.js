// Planner — v0.9: notes, checklist and location
import { watchUser, signIn, signOutUser, watchTasks, addTask, updateTask, setDone, setChecked, moveTask, removeTask, watchSeries, createSeries, stopSeries } from './firebase.js?v=0.9.0';
import { describe, ruleFrom, sameRule, ordinal } from './repeat.js?v=0.9.0';

const APP_VERSION = 'v0.9.0'; // keep in step with the ?v= stamps in index.html and CACHE_VERSION in sw.js
const $ = (id) => document.getElementById(id);

// ---------- Dates and times ----------
const pad = (n) => String(n).padStart(2, '0');
const toISODate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromISO = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
const todayISO = () => toISODate(new Date());
const addDays = (iso, n) => { const d = fromISO(iso); d.setDate(d.getDate() + n); return toISODate(d); };
const mondayOf = (iso) => { const d = fromISO(iso); const dow = (d.getDay() + 6) % 7; d.setDate(d.getDate() - dow); return toISODate(d); };
const toHours = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h + m / 60; };
const nowHours = () => { const n = new Date(); return n.getHours() + n.getMinutes() / 60; };

function longDate(iso) { return fromISO(iso).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' }); }
function shortDate(iso) {
  const diff = Math.round((fromISO(iso) - fromISO(todayISO())) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  return fromISO(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}
function prettyTime(hhmm) {
  if (!hhmm) return '';
  let [h, m] = hhmm.split(':').map(Number);
  const ap = h >= 12 ? 'pm' : 'am';
  h = h % 12 || 12;
  return m ? `${h}:${pad(m)}${ap}` : `${h}${ap}`;
}
function clockLabel(hours) { const h = Math.floor(hours), m = Math.floor((hours - h) * 60); return `${h % 12 || 12}:${pad(m)}`; }
function duration(mins) { const h = Math.floor(mins / 60), m = mins % 60; return h && m ? `${h}h ${m}m` : h ? `${h}h` : `${m}m`; }
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ---------- Notes and checklist ----------
// Lines starting with "-" are checklist items; every other line is a plain note.
function noteLines(notes) {
  return (notes || '').split('\n').map((line) => {
    const m = line.match(/^\s*-\s*(.*)$/);
    return m ? { item: true, text: m[1].trim() } : { item: false, text: line };
  }).filter((l) => (l.item ? l.text : true));
}
const checklistItems = (notes) => noteLines(notes).filter((l) => l.item).map((l) => l.text);
function checklistCount(t) {
  const items = checklistItems(t.notes);
  if (!items.length) return null;
  const ticked = items.filter((x) => (t.checked || []).includes(x)).length;
  return { ticked, total: items.length };
}
// A link that opens the place in Google Maps (the app if installed, otherwise the website)
const mapsUrl = (place) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`;

// Small markers for a task's extras, e.g. " · 📍 Tiong Bahru Market · ☑ 2/5"
function extrasText(t, { withPlace = true } = {}) {
  const bits = [];
  if (t.location) bits.push(withPlace ? `📍 ${t.location}` : '📍');
  const c = checklistCount(t);
  if (c) bits.push(`☑ ${c.ticked}/${c.total}`);
  else if (t.notes) bits.push('📝');
  return bits.length ? ' · ' + bits.join(' · ') : '';
}

$('version').textContent = APP_VERSION;

// ---------- Dial geometry (7am to 11pm) ----------
const CX = 175, CY = 150, START = 7, END = 23, MIN_LEN = 0.5;
const LANES = [{ r: 108, w: 20 }, { r: 84, w: 12 }, { r: 68, w: 8 }]; // overlaps move inwards
const R = LANES[0].r;
const ns = 'http://www.w3.org/2000/svg';
const CAT_COLOURS = { work: '#2F6FEB', personal: '#E0483F', health: '#0E8F6A' };

function angleFor(hour) { const h = Math.min(Math.max(hour, START), END); return 10 + ((h - START) / (END - START)) * 340; }
function pointAt(hour, radius) { const a = (angleFor(hour) - 90) * Math.PI / 180; return [CX + radius * Math.cos(a), CY + radius * Math.sin(a)]; }
function arcPath(from, to, radius = R) {
  const [x1, y1] = pointAt(from, radius), [x2, y2] = pointAt(to, radius);
  const large = angleFor(to) - angleFor(from) > 180 ? 1 : 0;
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} A ${radius} ${radius} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}
function svgEl(tag, attrs, text) {
  const el = document.createElementNS(ns, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text != null) el.textContent = text;
  return el;
}
const endOf = (t) => (t.end ? Math.max(toHours(t.end), toHours(t.start)) : toHours(t.start) + MIN_LEN);

function ringSpan(task) {
  const s = toHours(task.start), e = endOf(task);
  let from, to, pinned = null;
  if (e <= START) { from = START; to = START + MIN_LEN; pinned = 'early'; }
  else if (s >= END) { from = END - MIN_LEN; to = END; pinned = 'late'; }
  else {
    from = Math.max(s, START); to = Math.min(e, END);
    if (to - from < MIN_LEN) { to = Math.min(from + MIN_LEN, END); from = to - MIN_LEN; }
  }
  return { from, to, pinned };
}
function assignLanes(spans) {
  const laneEnds = [];
  return spans.map((sp) => {
    let lane = laneEnds.findIndex((end) => end <= sp.from + 1e-6);
    if (lane === -1) lane = Math.min(laneEnds.length, LANES.length - 1);
    laneEnds[lane] = Math.max(laneEnds[lane] ?? 0, sp.to);
    return lane;
  });
}

// ---------- State ----------
let user = null;
let stopTasks = null;
let stopSeriesWatch = null;
let allTasks = [];
let seriesById = {};   // repeat rules, by series ID
let syncState = { pending: false };
let selected = todayISO();          // the day shown on the dial
let monthCursor = selected.slice(0, 7); // 'YYYY-MM' shown in month view
let monthPick = selected;           // the date picked in month view
let view = 'day';                   // 'day' | 'month'

const sortKey = (t) => t.date + (t.anytime ? '~' : t.start || '');
const byKey = (a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0);
const tasksOn = (iso) => allTasks.filter((t) => t.date === iso);
const isTimed = (t) => !t.anytime && !!t.start;

// How full a day is: timed hours, plus half an hour per anytime task (a full ring = 8 hours)
function dayLoad(iso) {
  return tasksOn(iso).reduce((h, t) => h + (isTimed(t) ? endOf(t) - toHours(t.start) || MIN_LEN : MIN_LEN), 0);
}
function miniRing(size, stroke, load, numText, numColor, weight) {
  const r = size / 2 - stroke / 2 - 1, c = 2 * Math.PI * r;
  const svg = svgEl('svg', { width: size, height: size, viewBox: `0 0 ${size} ${size}`, 'aria-hidden': 'true' });
  svg.append(
    svgEl('circle', { cx: size / 2, cy: size / 2, r, fill: 'none', stroke: '#E2EAF5', 'stroke-width': stroke }),
    svgEl('circle', { cx: size / 2, cy: size / 2, r, fill: 'none', stroke: '#2F6FEB', 'stroke-width': stroke, 'stroke-linecap': 'round', 'stroke-dasharray': `${(Math.min(load / 8, 1) * c).toFixed(1)} ${c.toFixed(1)}`, transform: `rotate(-90 ${size / 2} ${size / 2})` })
  );
  if (load === 0) svg.lastChild.setAttribute('stroke', 'none');
  if (numText != null) svg.append(svgEl('text', { x: size / 2, y: size / 2 + 0.5, 'font-size': 12, 'font-weight': weight, fill: numColor, 'text-anchor': 'middle', 'dominant-baseline': 'middle', 'font-family': 'Sora, sans-serif' }, numText));
  return svg;
}

// ---------- Header ----------
function renderHeader() {
  const today = todayISO();
  if (view === 'month') {
    $('date').textContent = 'Month view';
    $('heading').textContent = 'Plan ahead';
  } else {
    $('date').textContent = (selected === today ? 'Today · ' : '') + longDate(selected);
    $('heading').textContent = selected === today ? 'Your day' : selected < today ? 'Looking back' : 'Plan ahead';
  }
  $('todayBtn').hidden = view === 'day' && selected === today;
  $('monthBtn').setAttribute('aria-label', view === 'month' ? 'Back to day view' : 'Month view');
  $('monthBtn').classList.toggle('on', view === 'month');
}

// ---------- Week strip ----------
function renderWeek() {
  const today = todayISO();
  const mon = mondayOf(selected);
  const buttons = [];
  for (let i = 0; i < 7; i++) {
    const iso = addDays(mon, i);
    const d = fromISO(iso);
    const b = document.createElement('button');
    b.className = 'wday' + (iso === selected ? ' sel' : '') + (iso === today ? ' today' : '') + (iso < today ? ' past' : '');
    b.setAttribute('aria-label', `${longDate(iso)}, ${plural(tasksOn(iso).length, 'task')}`);
    if (iso === selected) b.setAttribute('aria-current', 'date');
    const dow = document.createElement('span'); dow.className = 'dow'; dow.textContent = 'MTWTFSS'[i];
    const num = document.createElement('span'); num.className = 'num'; num.textContent = d.getDate();
    b.append(dow, miniRing(28, 4, dayLoad(iso)), num);
    b.addEventListener('click', () => selectDay(iso));
    buttons.push(b);
  }
  $('weekDays').replaceChildren(...buttons);
}

// ---------- Dial ----------
function drawDial(timed) {
  const today = todayISO();
  const isToday = selected === today;
  const now = isToday ? nowHours() : selected < today ? 24 : 0; // past days are fully "gone"
  const awake = isToday && now >= START && now <= END;
  const parts = [svgEl('path', { d: arcPath(START, END), fill: 'none', stroke: '#D5E2F2', 'stroke-width': 20, 'stroke-linecap': 'round' })];
  if (isToday && now > START) parts.push(svgEl('path', { d: arcPath(START, Math.min(now, END)), fill: 'none', stroke: '#F3F7FC', 'stroke-width': 20, 'stroke-linecap': 'round' }));

  const spans = timed.map(ringSpan);
  const lanes = assignLanes(spans);
  timed.forEach((t, i) => {
    const { from, to } = spans[i];
    const lane = LANES[lanes[i]];
    const opacity = t.done ? 0.3 : endOf(t) <= now ? 0.5 : 1;
    const gap = Math.min(0.06, (to - from) / 4);
    const arc = svgEl('path', { d: arcPath(from + gap, to - gap, lane.r), fill: 'none', stroke: CAT_COLOURS[t.category] || '#9FB3CF', 'stroke-width': lane.w, 'stroke-linecap': 'round', opacity });
    arc.appendChild(svgEl('title', {}, `${t.title}, ${prettyTime(t.start)}${t.end ? '–' + prettyTime(t.end) : ''}`));
    parts.push(arc);
  });

  for (const [h, text] of [[7, '7am'], [11, '11am'], [15, '3pm'], [19, '7pm'], [23, '11pm']]) {
    if (awake && Math.abs(h - now) < 1.3) continue;
    const [x, y] = pointAt(h, R + 24);
    parts.push(svgEl('text', { x: x.toFixed(1), y: y.toFixed(1), 'font-size': 11, fill: '#4A5D7A', 'text-anchor': 'middle', 'dominant-baseline': 'middle', 'font-family': 'Sora, sans-serif' }, text));
  }
  if (awake) {
    const [ix, iy] = pointAt(now, R - 14), [ox, oy] = pointAt(now, R + 12);
    parts.push(svgEl('line', { x1: ix.toFixed(1), y1: iy.toFixed(1), x2: ox.toFixed(1), y2: oy.toFixed(1), stroke: '#0B2545', 'stroke-width': 4, 'stroke-linecap': 'round' }));
    const [px, py] = pointAt(now, R + 30);
    parts.push(svgEl('rect', { x: (px - 22).toFixed(1), y: (py - 11).toFixed(1), width: 44, height: 22, rx: 11, fill: '#0B2545' }));
    parts.push(svgEl('text', { x: px.toFixed(1), y: (py + 0.5).toFixed(1), 'font-size': 11, 'font-weight': 700, fill: '#FFFFFF', 'text-anchor': 'middle', 'dominant-baseline': 'middle', 'font-family': 'Sora, sans-serif' }, clockLabel(now)));
  }
  $('dial').replaceChildren(...parts);
  $('dial').setAttribute('aria-label', `Dial of ${longDate(selected)}, 7am to 11pm, ${plural(timed.length, 'scheduled task')}`);
}

function drawCentre(timed, anytime) {
  const today = todayISO();
  let kicker, title, sub;
  if (selected === today) {
    const now = nowHours();
    const open = timed.filter((t) => !t.done);
    const current = open.find((t) => toHours(t.start) <= now && endOf(t) > now);
    const next = open.find((t) => toHours(t.start) > now);
    if (current) { kicker = 'Now'; title = current.title; sub = current.end ? `until ${prettyTime(current.end)}` : 'happening now'; }
    else if (next) { kicker = 'Next up'; title = next.title; sub = `in ${duration(Math.max(1, Math.round((toHours(next.start) - now) * 60)))}`; }
    else if (timed.length || anytime.length) {
      const anyLeft = anytime.filter((t) => !t.done).length;
      kicker = 'All clear'; title = 'Nothing else scheduled';
      sub = anyLeft ? `${plural(anyLeft, 'anytime task')} left` : 'Enjoy the rest of your day';
    } else { kicker = 'Free day'; title = 'Nothing planned'; sub = 'Tap + to add a task'; }
  } else {
    const all = timed.concat(anytime);
    const done = all.filter((t) => t.done).length;
    if (!all.length) { kicker = selected < today ? 'Past day' : 'Free day'; title = 'Nothing planned'; sub = selected < today ? '' : 'Tap + to add a task'; }
    else if (selected < today) { kicker = 'Past day'; title = `${done} of ${all.length} done`; sub = done < all.length ? 'See the banner to move the rest' : 'All done'; }
    else {
      kicker = 'Planned'; title = plural(all.length, 'task');
      sub = timed.length ? `first at ${prettyTime(timed[0].start)}` : plural(anytime.length, 'anytime task');
    }
  }
  $('cKicker').textContent = kicker;
  $('cTitle').textContent = title;
  $('cSub').textContent = sub;
}

// ---------- Lists ----------
const ICON_TICK = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

function confirmDelete(t) { if (confirm(`Delete "${t.title}"?`)) removeTask(user.uid, t.id); }

function taskRow(t, { pinned = null, past = false } = {}) {
  const li = document.createElement('li');
  li.className = 'task' + (t.done ? ' done' : '') + (past ? ' past' : '');
  const tick = document.createElement('button');
  tick.className = 'tick';
  tick.setAttribute('aria-label', (t.done ? 'Mark not done: ' : 'Mark done: ') + t.title);
  tick.innerHTML = '<span>' + (t.done ? ICON_TICK : '') + '</span>';
  tick.addEventListener('click', () => setDone(user.uid, t.id, !t.done));
  // The rest of the row opens the editor
  const open = document.createElement('button');
  open.className = 'open';
  open.setAttribute('aria-label', `Edit: ${t.title}`);
  const info = document.createElement('div'); info.className = 'info';
  const title = document.createElement('div'); title.className = 'title'; title.textContent = t.title;
  const meta = document.createElement('div'); meta.className = 'meta';
  meta.textContent = [prettyTime(t.start), prettyTime(t.end)].filter(Boolean).join('–') + (t.notify ? ' · Reminder on' : '');
  if (t.seriesId) { const rep = document.createElement('span'); rep.className = 'rep'; rep.textContent = ' · ↻ Repeats'; meta.appendChild(rep); }
  const extras = extrasText(t);
  if (extras) { const ex = document.createElement('span'); ex.className = 'extra'; ex.textContent = extras; meta.appendChild(ex); }
  if (pinned) { const tag = document.createElement('span'); tag.className = 'tag'; tag.textContent = pinned === 'early' ? 'before 7am' : 'after 11pm'; meta.appendChild(tag); }
  info.append(title, meta);
  const dot = document.createElement('span'); dot.className = 'dot'; dot.style.background = CAT_COLOURS[t.category] || '#9FB3CF';
  open.append(info, dot);
  open.addEventListener('click', () => openSheet(t));
  li.append(tick, open);
  return li;
}
function anytimeChip(t) {
  const chip = document.createElement('div'); chip.className = 'chip' + (t.done ? ' done' : '');
  const tick = document.createElement('button'); tick.className = 'chip-tick';
  tick.setAttribute('aria-label', (t.done ? 'Mark not done: ' : 'Mark done: ') + t.title);
  const ring = document.createElement('span'); ring.className = 'ring';
  tick.append(ring);
  tick.addEventListener('click', () => setDone(user.uid, t.id, !t.done));
  const open = document.createElement('button'); open.className = 'chip-open';
  open.textContent = (t.seriesId ? '↻ ' : '') + t.title + extrasText(t, { withPlace: false }).replace(/ · /g, ' ');
  open.setAttribute('aria-label', `Edit: ${t.title}`);
  open.addEventListener('click', () => openSheet(t));
  chip.append(tick, open);
  return chip;
}
// ---------- Missed tasks ----------
// Repeating tasks are left out on purpose: there's another one coming anyway
const missedTasks = () => allTasks.filter((t) => t.date < todayISO() && !t.done && !t.seriesId).sort(byKey);

function renderMissedBanner() {
  const n = missedTasks().length;
  $('missedBanner').hidden = n === 0;
  $('missedText').textContent = `${plural(n, 'task')} from earlier ${n === 1 ? "wasn't" : "weren't"} done`;
}

function renderMissedList() {
  const list = missedTasks();
  if (!list.length) { $('missedDialog').close(); return; }
  const today = todayISO();
  $('missedList').replaceChildren(...list.map((t) => {
    const li = document.createElement('li'); li.className = 'missed-item';
    const title = document.createElement('div'); title.className = 't'; title.textContent = t.title;
    const when = document.createElement('div'); when.className = 'w';
    when.textContent = `${shortDate(t.date)} · ${t.anytime || !t.start ? 'Anytime' : prettyTime(t.start)}`;
    const actions = document.createElement('div'); actions.className = 'missed-actions';
    const btn = (label, fn, quiet) => { const b = document.createElement('button'); b.className = 'mini-btn' + (quiet ? ' quiet' : ''); b.textContent = label; b.addEventListener('click', fn); return b; };
    const picker = document.createElement('input'); picker.type = 'date'; picker.min = today; picker.hidden = true;
    picker.setAttribute('aria-label', `New date for ${t.title}`);
    picker.addEventListener('change', () => { if (picker.value) moveTask(user.uid, t, picker.value); });
    actions.append(
      btn('Today', () => moveTask(user.uid, t, today)),
      btn('Tomorrow', () => moveTask(user.uid, t, addDays(today, 1))),
      btn('Pick a date', () => { picker.hidden = false; picker.focus(); if (picker.showPicker) { try { picker.showPicker(); } catch (_) { /* some browsers need a direct tap */ } } }),
      btn('Done', () => setDone(user.uid, t.id, true), true),
      btn('Let go', () => confirmDelete(t), true),
      picker
    );
    li.append(title, when, actions);
    return li;
  }));
}

$('missedBanner').addEventListener('click', () => { renderMissedList(); $('missedDialog').showModal(); });
$('closeMissed').addEventListener('click', () => $('missedDialog').close());
$('moveAllBtn').addEventListener('click', () => {
  const today = todayISO();
  missedTasks().forEach((t) => moveTask(user.uid, t, today));
});

// ---------- Month view ----------
function renderMonth() {
  const today = todayISO();
  const [y, m] = monthCursor.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  $('monthTitle').textContent = first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  const lead = (first.getDay() + 6) % 7;
  const daysIn = new Date(y, m, 0).getDate();
  const cells = [];
  for (let i = 0; i < lead; i++) { const s = document.createElement('span'); s.className = 'mday out'; cells.push(s); }
  for (let d = 1; d <= daysIn; d++) {
    const iso = `${y}-${pad(m)}-${pad(d)}`;
    const b = document.createElement('button');
    b.className = 'mday' + (iso === monthPick ? ' sel' : '') + (iso < today ? ' past' : '');
    b.setAttribute('aria-label', `${longDate(iso)}, ${plural(tasksOn(iso).length, 'task')}`);
    if (iso === monthPick) b.setAttribute('aria-pressed', 'true');
    const isToday = iso === today;
    b.append(miniRing(36, 3, dayLoad(iso), String(d), isToday ? '#2F6FEB' : '#0B2545', isToday || iso === monthPick ? 700 : 500));
    b.addEventListener('click', () => { monthPick = iso; renderMonth(); });
    cells.push(b);
  }
  $('monthGrid').replaceChildren(...cells);

  // Picked day summary
  const tasks = tasksOn(monthPick).sort(byKey);
  $('pickTitle').textContent = shortDate(monthPick) === 'Today' ? 'Today' : longDate(monthPick);
  const load = dayLoad(monthPick);
  $('pickHours').textContent = tasks.length ? `${Math.round(load * 10) / 10}h planned` : 'Free';
  $('pickList').replaceChildren(...tasks.map((t) => {
    const li = document.createElement('li'); if (t.done) li.className = 'done';
    const dot = document.createElement('span'); dot.className = 'dot'; dot.style.cssText = `width:10px;height:10px;border-radius:3px;flex:none;background:${CAT_COLOURS[t.category] || '#9FB3CF'}`;
    const tt = document.createElement('span'); tt.className = 't'; tt.textContent = t.title;
    const w = document.createElement('span'); w.className = 'w'; w.textContent = isTimed(t) ? prettyTime(t.start) : 'Anytime';
    const btn = document.createElement('button');
    btn.setAttribute('aria-label', `Edit: ${t.title}`);
    btn.append(dot, tt, w);
    btn.addEventListener('click', () => openSheet(t));
    li.append(btn);
    return li;
  }));
  $('pickEmpty').hidden = tasks.length > 0;
}
function shiftMonth(n) {
  const [y, m] = monthCursor.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  monthCursor = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  const today = todayISO();
  monthPick = today.startsWith(monthCursor) ? today : `${monthCursor}-01`;
  renderMonth();
}
$('prevMonth').addEventListener('click', () => shiftMonth(-1));
$('nextMonth').addEventListener('click', () => shiftMonth(1));
$('openDayBtn').addEventListener('click', () => { selected = monthPick; setView('day'); });

// ---------- Render everything ----------
function render() {
  renderHeader();
  renderMissedBanner();
  if (view === 'month') { renderMonth(); return; }
  const today = todayISO();
  const dayTasks = tasksOn(selected);
  const timed = dayTasks.filter(isTimed).sort(byKey);
  const anytime = dayTasks.filter((t) => !isTimed(t));
  const now = selected === today ? nowHours() : selected < today ? 24 : 0;

  renderWeek();
  drawDial(timed);
  drawCentre(timed, anytime);
  $('schedList').replaceChildren(...timed.map((t) => taskRow(t, { pinned: ringSpan(t).pinned, past: endOf(t) <= now })));
  $('schedEmpty').hidden = timed.length > 0;
  $('anyList').replaceChildren(...anytime.map(anytimeChip));
  $('anyEmpty').hidden = anytime.length > 0;
  if ($('missedDialog').open) renderMissedList();
}

function selectDay(iso) { selected = iso; render(); }
function setView(v) {
  view = v;
  if (v === 'month') { monthPick = selected; monthCursor = selected.slice(0, 7); }
  $('signedInView').hidden = v !== 'day';
  $('monthView').hidden = v !== 'month';
  $('addBtn').hidden = false;
  window.scrollTo(0, 0);
  render();
}

$('prevWeek').addEventListener('click', () => selectDay(addDays(selected, -7)));
$('nextWeek').addEventListener('click', () => selectDay(addDays(selected, 7)));
$('todayBtn').addEventListener('click', () => { selected = todayISO(); setView('day'); });
$('monthBtn').addEventListener('click', () => setView(view === 'month' ? 'day' : 'month'));

// Swipe sideways on the dial to change day (up/down still scrolls the page)
let touch = null;
$('dialWrap').addEventListener('touchstart', (e) => { const p = e.changedTouches[0]; touch = { x: p.clientX, y: p.clientY }; }, { passive: true });
$('dialWrap').addEventListener('touchend', (e) => {
  if (!touch) return;
  const p = e.changedTouches[0];
  const dx = p.clientX - touch.x, dy = p.clientY - touch.y;
  touch = null;
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) selectDay(addDays(selected, dx < 0 ? 1 : -1));
}, { passive: true });

// Keep the hand and countdown moving, and roll over at midnight
let lastDay = todayISO();
setInterval(() => {
  const today = todayISO();
  if (today !== lastDay) { if (selected === lastDay) selected = today; lastDay = today; }
  if (user) render();
}, 30 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && user) render(); });

// ---------- Status line ----------
function updateStatus() {
  if (!user) { $('status').textContent = navigator.onLine ? 'Signed out' : 'Offline'; return; }
  $('status').textContent = !navigator.onLine ? 'Offline · saved on this device' : syncState.pending ? 'Syncing…' : 'Synced';
}
window.addEventListener('online', updateStatus);
window.addEventListener('offline', updateStatus);

// ---------- Views and sign-in ----------
function show(state) {
  $('loadingView').hidden = state !== 'loading';
  $('signedOutView').hidden = state !== 'out';
  const signedIn = state === 'in';
  $('signedInView').hidden = !signedIn || view !== 'day';
  $('monthView').hidden = !signedIn || view !== 'month';
  $('topActions').hidden = !signedIn;
  $('signOutBtn').hidden = !signedIn;
  $('addBtn').hidden = !signedIn;
}

watchUser((u) => {
  user = u;
  if (stopTasks) { stopTasks(); stopTasks = null; }
  if (stopSeriesWatch) { stopSeriesWatch(); stopSeriesWatch = null; }
  allTasks = [];
  seriesById = {};
  if (!u) { view = 'day'; show('out'); $('heading').textContent = 'Your day'; $('date').textContent = longDate(todayISO()); updateStatus(); return; }
  show('in');
  render();
  stopSeriesWatch = watchSeries(u.uid, (list) => { seriesById = Object.fromEntries(list.map((x) => [x.id, x])); });
  stopTasks = watchTasks(u.uid, (tasks, meta) => {
    if (tasks === null) {
      $('schedEmpty').hidden = false;
      $('schedEmpty').textContent = meta.error === 'permission-denied' ? 'Access denied. Check the Firestore security rules.' : `Couldn't load tasks (${meta.error}).`;
      return;
    }
    allTasks = tasks;
    syncState = meta;
    $('schedEmpty').textContent = 'Nothing scheduled. Tap + to add a task.';
    updateStatus();
    render();
  });
});
$('date').textContent = longDate(todayISO());

$('signInBtn').addEventListener('click', async () => {
  $('signInError').hidden = true;
  try { await signIn(); } catch (err) {
    $('signInError').textContent = `Sign-in failed (${err.code || err.message}). Check your internet, then try again.`;
    $('signInError').hidden = false;
  }
});
$('signOutBtn').addEventListener('click', () => signOutUser());

// ---------- Add / edit sheet ----------
const sheet = $('taskSheet');
const LENGTHS = ['15', '30', '60', '120'];
let form = null;     // what the sheet currently shows
let editing = null;  // the task being edited, or null when adding

const minutesOf = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
const hhmmOf = (mins) => `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`;

function nextHalfHour() {
  const n = new Date();
  const mins = Math.ceil((n.getHours() * 60 + n.getMinutes() + 1) / 30) * 30;
  return hhmmOf(Math.min(mins, 23 * 60 + 30)); // latest suggestion is 11:30pm
}

// The end time the form will save
function formEnd() {
  if (form.anytime || !form.start) return '';
  if (form.len === 'custom') return form.end;
  return hhmmOf(Math.min(minutesOf(form.start) + Number(form.len), 23 * 60 + 59)); // never past midnight
}

// ---------- Repeat options in the sheet ----------
function repeatFormFrom(series, iso) {
  const base = { repeat: 'never', mstyle: 'date', customDays: [fromISO(iso).getDay()], endMode: 'never', endDate: '' };
  if (!series || !series.rule) return base;
  const r = series.rule;
  const map = { daily: 'daily', weekdays: 'weekdays', weekly: 'weekly', custom: 'custom', monthlyDate: 'monthly', monthlyNth: 'monthly' };
  return {
    repeat: map[r.freq] || 'never',
    mstyle: r.freq === 'monthlyNth' ? 'nth' : 'date',
    customDays: r.days ? [...r.days] : base.customDays,
    endMode: series.endDate ? 'date' : 'never',
    endDate: series.endDate || ''
  };
}

// The rule the sheet currently describes (null = doesn't repeat)
function formRule() {
  if (form.repeat === 'never') return null;
  const key = form.repeat === 'monthly' ? (form.mstyle === 'nth' ? 'monthlyNth' : 'monthlyDate') : form.repeat;
  return ruleFrom(key, form.date, form.customDays);
}
const formEndDate = () => (form.repeat !== 'never' && form.endMode === 'date' && form.endDate ? form.endDate : null);

function paintRepeat() {
  setPressed('repeatChips', 'rep', form.repeat);
  const d = fromISO(form.date);
  const dowName = d.toLocaleDateString('en-GB', { weekday: 'long' });
  $('repeatChips').querySelector('[data-rep="weekly"]').textContent = `Weekly (${dowName.slice(0, 3)})`;
  $('mDateBtn').textContent = `On the ${ordinal(d.getDate())}`;
  $('mNthBtn').textContent = `On the ${ordinal(Math.ceil(d.getDate() / 7))} ${dowName}`;
  $('monthlyChips').hidden = form.repeat !== 'monthly';
  setPressed('monthlyChips', 'mstyle', form.mstyle);
  $('dayToggles').hidden = form.repeat !== 'custom';
  for (const b of $('dayToggles').querySelectorAll('.day')) b.setAttribute('aria-pressed', String(form.customDays.includes(Number(b.dataset.dow))));
  $('endsBlock').hidden = form.repeat === 'never';
  setPressed('endChips', 'end', form.endMode);
  $('fEndDate').hidden = form.endMode !== 'date' || form.repeat === 'never';

  const rule = formRule();
  let text = rule ? describe(rule) : '';
  if (rule && form.repeat === 'monthly') text += ' (skips months without one)';
  if (rule && formEndDate()) text += `, until ${shortDate(formEndDate())}`;
  $('repeatSummary').textContent = text;
  $('repeatSummary').hidden = !text;
}

$('repeatChips').addEventListener('click', (e) => { const b = e.target.closest('.pick'); if (b) { form.repeat = b.dataset.rep; paintSheet(); } });
$('monthlyChips').addEventListener('click', (e) => { const b = e.target.closest('.pick'); if (b) { form.mstyle = b.dataset.mstyle; paintSheet(); } });
$('dayToggles').addEventListener('click', (e) => {
  const b = e.target.closest('.day'); if (!b) return;
  const dow = Number(b.dataset.dow);
  form.customDays = form.customDays.includes(dow) ? form.customDays.filter((x) => x !== dow) : [...form.customDays, dow];
  paintSheet();
});
$('endChips').addEventListener('click', (e) => {
  const b = e.target.closest('.pick'); if (!b) return;
  form.endMode = b.dataset.end;
  if (form.endMode === 'date' && !form.endDate) { form.endDate = addDays(form.date, 28); $('fEndDate').value = form.endDate; }
  paintSheet();
});
$('fEndDate').addEventListener('change', () => { form.endDate = $('fEndDate').value; paintSheet(); });

// "Only this occurrence" or "This and all future occurrences"? Resolves to 'one', 'future' or null (cancel).
function askScope(kind) {
  const dlg = $('scopeDialog');
  $('scopeTitle').textContent = kind === 'delete' ? 'Delete a repeating task' : 'Change a repeating task';
  $('scopeText').textContent = kind === 'delete'
    ? 'Delete just this day, or this day and every one after it? Earlier days stay as they are.'
    : 'Apply your changes to just this day, or to this day and every one after it?';
  $('scopeOne').textContent = kind === 'delete' ? 'Delete only this occurrence' : 'Only this occurrence';
  $('scopeFuture').textContent = kind === 'delete' ? 'Delete this and all future occurrences' : 'This and all future occurrences';
  return new Promise((resolve) => {
    const onClick = (e) => {
      const b = e.target.closest('[data-scope]'); if (!b) return;
      cleanup(); dlg.close(); resolve(b.dataset.scope === 'cancel' ? null : b.dataset.scope);
    };
    const onCancel = () => { cleanup(); resolve(null); };
    const cleanup = () => { dlg.removeEventListener('click', onClick); dlg.removeEventListener('cancel', onCancel); };
    dlg.addEventListener('click', onClick);
    dlg.addEventListener('cancel', onCancel);
    dlg.showModal();
  });
}

// Copies of a series on or after a date (the ones "this and all future" replaces)
const copiesFrom = (seriesId, iso) => allTasks.filter((t) => t.seriesId === seriesId && t.date >= iso).map((t) => t.id);

function openSheet(task = null) {
  editing = task;
  const today = todayISO();
  const baseDay = view === 'month' ? monthPick : selected;
  if (task) {
    let len = 'custom';
    if (task.start && task.end) {
      const diff = String(minutesOf(task.end) - minutesOf(task.start));
      if (LENGTHS.includes(diff)) len = diff;
    }
    form = {
      title: task.title, date: task.date, anytime: !!task.anytime || !task.start,
      start: task.start || nextHalfHour(), len, end: task.end || '',
      category: task.category || 'work', notify: !!task.notify, before: String(task.notifyBefore ?? 10),
      location: task.location || '', notes: task.notes || '', checked: [...(task.checked || [])],
      ...repeatFormFrom(task.seriesId ? seriesById[task.seriesId] : null, task.date)
    };
  } else {
    const date = baseDay < today ? today : baseDay;
    form = {
      title: '', date, anytime: false,
      start: date === today ? nextHalfHour() : '09:00', len: '60', end: '',
      category: 'work', notify: false, before: '10',
      location: '', notes: '', checked: [],
      ...repeatFormFrom(null, date)
    };
  }
  $('sheetTitle').textContent = task ? 'Edit task' : 'New task';
  $('deleteBtn').hidden = !task;
  $('formError').hidden = true;
  $('fTitle').value = form.title;
  $('fDate').value = form.date;
  $('fStart').value = form.start;
  $('fEnd').value = form.end;
  $('fAnytime').checked = form.anytime;
  $('fNotify').checked = form.notify;
  $('fDate').hidden = true;
  $('fLocation').value = form.location;
  $('fNotes').value = form.notes;
  $('fEndDate').hidden = form.endMode !== 'date';
  $('fEndDate').value = form.endDate;
  // A copy whose repeat rule hasn't loaded yet (e.g. first open offline) can only be edited on its own
  $('repeatGroup').hidden = !!(task && task.seriesId && !seriesById[task.seriesId]);
  paintSheet();
  sheet.showModal();
  if (!task) $('fTitle').focus();
  // Opening a task with a checklist (e.g. groceries) jumps straight to the list
  else if (checklistItems(form.notes).length) requestAnimationFrame(() => $('checklist').scrollIntoView({ block: 'center' }));
}

function setPressed(containerId, attr, value) {
  for (const b of $(containerId).querySelectorAll('.pick')) b.setAttribute('aria-pressed', String(b.dataset[attr] === value));
}

function paintSheet() {
  const today = todayISO(), tomorrow = addDays(today, 1);
  const dateKey = form.date === today ? 'today' : form.date === tomorrow ? 'tomorrow' : 'pick';
  setPressed('dateChips', 'date', dateKey);
  const pickBtn = $('dateChips').querySelector('[data-date="pick"]');
  pickBtn.textContent = dateKey === 'pick' && form.date ? shortDate(form.date) : 'Pick a date';
  if (dateKey === 'pick' && !$('fDate').hidden) $('fDate').value = form.date;

  $('timeGroup').hidden = form.anytime;
  $('remindGroup').hidden = form.anytime;
  setPressed('lenChips', 'len', form.len);
  $('endField').hidden = form.len !== 'custom';
  setPressed('catChips', 'cat', form.category);
  if (!$('repeatGroup').hidden) paintRepeat();
  paintExtras();
  setPressed('beforeChips', 'before', form.before);
  $('beforeChips').classList.toggle('off', !form.notify);

  // "2pm – 3pm" summary
  const end = formEnd();
  $('timeSummary').textContent = form.start ? (end ? `${prettyTime(form.start)} – ${prettyTime(end)}` : `Starts ${prettyTime(form.start)}`) : '';

  // Overlap warning (never blocks saving)
  const warn = $('overlapWarn');
  warn.hidden = true;
  if (!form.anytime && form.start) {
    const s = minutesOf(form.start);
    const e = end ? minutesOf(end) : s + 30;
    const clashes = tasksOn(form.date).filter((t) => isTimed(t) && (!editing || t.id !== editing.id)).filter((t) => {
      const ts = minutesOf(t.start), te = t.end ? minutesOf(t.end) : ts + 30;
      return ts < e && s < te;
    });
    if (clashes.length) {
      const first = clashes[0];
      warn.textContent = `Overlaps with ${first.title} (${prettyTime(first.start)}${first.end ? '–' + prettyTime(first.end) : ''})` +
        (clashes.length > 1 ? ` and ${plural(clashes.length - 1, 'other task')}` : '');
      warn.hidden = false;
    }
  }
}

// Location button and the live checklist under the notes box
function paintExtras() {
  const place = form.location.trim();
  $('mapsBtn').hidden = !place;
  if (place) $('mapsBtn').href = mapsUrl(place);

  const lines = noteLines(form.notes);
  const hasItems = lines.some((l) => l.item);
  $('checklist').hidden = !hasItems;
  if (!hasItems) { $('checklist').replaceChildren(); return; }
  $('checklist').replaceChildren(...lines.filter((l) => l.item || l.text.trim()).map((l) => {
    const li = document.createElement('li');
    if (!l.item) { li.className = 'note-line'; li.textContent = l.text; return li; }
    const b = document.createElement('button');
    b.type = 'button';
    const on = form.checked.includes(l.text);
    b.setAttribute('aria-pressed', String(on));
    b.innerHTML = '<span class="box">' + (on ? ICON_TICK : '') + '</span>';
    const text = document.createElement('span'); text.className = 'item-text'; text.textContent = l.text;
    b.appendChild(text);
    b.addEventListener('click', () => {
      form.checked = on ? form.checked.filter((x) => x !== l.text) : [...form.checked, l.text];
      // On a saved task, ticks save at once, so they stick even if you close without saving
      if (editing) {
        const keep = form.checked.filter((x) => checklistItems(editing.notes).includes(x));
        editing.checked = keep;
        setChecked(user.uid, editing.id, keep).catch((err) => console.warn('Tick not saved:', err));
      }
      paintExtras();
    });
    li.appendChild(b);
    return li;
  }));
}
$('fLocation').addEventListener('input', () => { form.location = $('fLocation').value; paintExtras(); });
$('fNotes').addEventListener('input', () => { form.notes = $('fNotes').value; paintExtras(); });

// Chip taps
$('dateChips').addEventListener('click', (e) => {
  const b = e.target.closest('.pick'); if (!b) return;
  const today = todayISO();
  if (b.dataset.date === 'today') { form.date = today; $('fDate').hidden = true; }
  else if (b.dataset.date === 'tomorrow') { form.date = addDays(today, 1); $('fDate').hidden = true; }
  else {
    $('fDate').hidden = false;
    $('fDate').value = form.date;
    $('fDate').focus();
    if ($('fDate').showPicker) { try { $('fDate').showPicker(); } catch (_) { /* some browsers need a direct tap */ } }
  }
  paintSheet();
});
$('fDate').addEventListener('change', () => { if ($('fDate').value) { form.date = $('fDate').value; paintSheet(); } });
$('lenChips').addEventListener('click', (e) => {
  const b = e.target.closest('.pick'); if (!b) return;
  form.len = b.dataset.len;
  if (form.len === 'custom' && !form.end && form.start) { form.end = hhmmOf(Math.min(minutesOf(form.start) + 60, 23 * 60 + 59)); $('fEnd').value = form.end; }
  paintSheet();
});
$('catChips').addEventListener('click', (e) => { const b = e.target.closest('.pick'); if (b) { form.category = b.dataset.cat; paintSheet(); } });
$('beforeChips').addEventListener('click', (e) => { const b = e.target.closest('.pick'); if (b) { form.before = b.dataset.before; paintSheet(); } });
$('fTitle').addEventListener('input', () => { form.title = $('fTitle').value; });
$('fStart').addEventListener('input', () => { form.start = $('fStart').value; paintSheet(); });
$('fEnd').addEventListener('input', () => { form.end = $('fEnd').value; paintSheet(); });
$('fAnytime').addEventListener('change', () => { form.anytime = $('fAnytime').checked; paintSheet(); });
$('fNotify').addEventListener('change', () => { form.notify = $('fNotify').checked; paintSheet(); });

$('sheetCancel').addEventListener('click', () => sheet.close());
$('deleteBtn').addEventListener('click', async () => {
  if (!editing) return;
  const series = editing.seriesId ? seriesById[editing.seriesId] : null;
  if (series) {
    const scope = await askScope('delete');
    if (!scope) return;
    if (scope === 'one') removeTask(user.uid, editing.id);
    else stopSeries(user.uid, series, editing.date, copiesFrom(series.id, editing.date)).catch((err) => alert(`Couldn't delete (${err.code || err.message}).`));
    sheet.close();
    return;
  }
  if (confirm(`Delete "${editing.title}"?`)) { removeTask(user.uid, editing.id); sheet.close(); }
});

$('taskForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  form.title = $('fTitle').value;
  const end = formEnd();
  const rule = $('repeatGroup').hidden ? null : formRule();
  const endDate = formEndDate();
  let problem = '';
  if (!form.title.trim()) problem = 'Give the task a name.';
  else if (!form.date) problem = 'Pick a date.';
  else if (!form.anytime && !form.start) problem = 'Pick a start time, or switch on "Anytime".';
  else if (!form.anytime && end && end <= form.start) problem = 'The end time must be after the start time.';
  else if (rule && rule.freq === 'custom' && !rule.days.length) problem = 'Pick at least one day to repeat on.';
  else if (endDate && endDate < form.date) problem = 'The repeat end date must be on or after the task date.';
  if (problem) { $('formError').textContent = problem; $('formError').hidden = false; return; }

  const items = checklistItems(form.notes);
  const task = {
    title: form.title, date: form.date, category: form.category,
    anytime: form.anytime, start: form.start, end,
    notify: form.notify, notifyBefore: form.before,
    location: form.location, notes: form.notes,
    checked: form.checked.filter((x) => items.includes(x)) // forget ticks for items you removed
  };
  const fail = (err) => alert(`Couldn't save (${err.code || err.message}).`);
  const series = editing && editing.seriesId ? seriesById[editing.seriesId] : null;

  if (!editing) {
    (rule ? createSeries(user.uid, task, rule, endDate) : addTask(user.uid, task)).catch(fail);
  } else if (!series) {
    // A one-off task (or a copy whose rule isn't loaded): setting Repeat turns it into a series
    if (rule && !editing.seriesId) createSeries(user.uid, task, rule, endDate, { deleteIds: [editing.id] }).catch(fail);
    else updateTask(user.uid, editing, task, { checked: task.checked }).catch(fail);
  } else if (!rule) {
    // Repeat switched to Never: this day becomes a normal task and the repeats after it stop
    const later = copiesFrom(series.id, plusDay(editing.date)).filter((id) => id !== editing.id);
    stopSeries(user.uid, series, plusDay(editing.date), later).catch(fail);
    updateTask(user.uid, editing, task, { seriesId: null, checked: task.checked }).catch(fail);
  } else {
    const ruleChanged = !sameRule(rule, series.rule) || (endDate || null) !== (series.endDate || null);
    const scope = ruleChanged ? 'future' : await askScope('edit');
    if (!scope) return; // cancelled: keep the sheet open
    if (scope === 'one') updateTask(user.uid, editing, task, { checked: task.checked }).catch(fail);
    else createSeries(user.uid, task, rule, endDate, { replace: { series, fromIso: editing.date }, deleteIds: copiesFrom(series.id, editing.date) }).catch(fail);
  }
  sheet.close(); // already saved on this device; it syncs in the background
  if (view === 'day' && form.date !== selected) selectDay(form.date);
});
const plusDay = (iso) => addDays(iso, 1);

$('addBtn').addEventListener('click', () => openSheet());

// ---------- Service worker (install + offline + update banner) ----------
if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller; // false on the very first install
  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('sw.js');
      // When a newer version finishes installing, offer a one-tap reload
      reg.addEventListener('updatefound', () => {
        const worker = reg.installing;
        if (!worker) return;
        worker.addEventListener('statechange', () => {
          if (worker.state === 'activated' && hadController) $('updateBanner').hidden = false;
        });
      });
      // Check for updates whenever the app comes back to the front
      document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
    } catch (err) {
      console.warn('Service worker failed to register:', err);
    }
  });
}
$('updateBanner').addEventListener('click', () => location.reload());
