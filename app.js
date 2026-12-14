// Planner — step 5: week strip, month view and missed tasks
import { watchUser, signIn, signOutUser, watchTasks, addTask, setDone, moveTask, removeTask } from './firebase.js';

const APP_VERSION = 'v0.5.0'; // keep in step with CACHE_VERSION in sw.js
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
let allTasks = [];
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
const ICON_BIN = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>';
const ICON_X = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

function confirmDelete(t) { if (confirm(`Delete "${t.title}"?`)) removeTask(user.uid, t.id); }

function taskRow(t, { pinned = null, past = false } = {}) {
  const li = document.createElement('li');
  li.className = 'task' + (t.done ? ' done' : '') + (past ? ' past' : '');
  const tick = document.createElement('button');
  tick.className = 'tick';
  tick.setAttribute('aria-label', (t.done ? 'Mark not done: ' : 'Mark done: ') + t.title);
  tick.innerHTML = '<span>' + (t.done ? ICON_TICK : '') + '</span>';
  tick.addEventListener('click', () => setDone(user.uid, t.id, !t.done));
  const info = document.createElement('div'); info.className = 'info';
  const title = document.createElement('div'); title.className = 'title'; title.textContent = t.title;
  const meta = document.createElement('div'); meta.className = 'meta';
  meta.textContent = [prettyTime(t.start), prettyTime(t.end)].filter(Boolean).join('–') + (t.notify ? ' · Reminder on' : '');
  if (pinned) { const tag = document.createElement('span'); tag.className = 'tag'; tag.textContent = pinned === 'early' ? 'before 7am' : 'after 11pm'; meta.appendChild(tag); }
  info.append(title, meta);
  const dot = document.createElement('span'); dot.className = 'dot'; dot.style.background = CAT_COLOURS[t.category] || '#9FB3CF';
  const del = document.createElement('button'); del.className = 'del'; del.setAttribute('aria-label', 'Delete: ' + t.title); del.innerHTML = ICON_BIN;
  del.addEventListener('click', () => confirmDelete(t));
  li.append(tick, info, dot, del);
  return li;
}
function anytimeChip(t) {
  const chip = document.createElement('div'); chip.className = 'chip' + (t.done ? ' done' : '');
  const main = document.createElement('button'); main.className = 'chip-main';
  main.setAttribute('aria-label', (t.done ? 'Mark not done: ' : 'Mark done: ') + t.title);
  const ring = document.createElement('span'); ring.className = 'ring';
  const text = document.createElement('span'); text.className = 'chip-text'; text.textContent = t.title;
  main.append(ring, text);
  main.addEventListener('click', () => setDone(user.uid, t.id, !t.done));
  const del = document.createElement('button'); del.className = 'chip-del'; del.setAttribute('aria-label', 'Delete: ' + t.title); del.innerHTML = ICON_X;
  del.addEventListener('click', () => confirmDelete(t));
  chip.append(main, del);
  return chip;
}

// ---------- Missed tasks ----------
const missedTasks = () => allTasks.filter((t) => t.date < todayISO() && !t.done).sort(byKey);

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
    li.append(dot, tt, w);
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
  allTasks = [];
  if (!u) { view = 'day'; show('out'); $('heading').textContent = 'Your day'; $('date').textContent = longDate(todayISO()); updateStatus(); return; }
  show('in');
  render();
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

// ---------- Add task (temporary form; the real screen comes in step 6) ----------
const dialog = $('addDialog');
function syncFormState() { const a = $('fAnytime').checked; $('timeRow').hidden = a; $('notifyRow').hidden = a; }
$('fAnytime').addEventListener('change', syncFormState);

$('addBtn').addEventListener('click', () => {
  $('addForm').reset();
  const day = view === 'month' ? monthPick : selected;
  $('fDate').value = day < todayISO() ? todayISO() : day; // new tasks never land in the past by default
  $('formError').hidden = true;
  syncFormState();
  dialog.showModal();
  $('fTitle').focus();
});
$('closeAdd').addEventListener('click', () => dialog.close());

$('addForm').addEventListener('submit', (e) => {
  e.preventDefault();
  $('formError').hidden = true;
  const task = {
    title: $('fTitle').value, date: $('fDate').value, category: $('fCat').value,
    anytime: $('fAnytime').checked, start: $('fStart').value, end: $('fEnd').value,
    notify: $('fNotify').checked, notifyBefore: $('fBefore').value
  };
  let problem = '';
  if (!task.title.trim()) problem = 'Give the task a name.';
  else if (!task.date) problem = 'Pick a date.';
  else if (!task.anytime && !task.start) problem = 'Pick a start time, or tick "Anytime".';
  else if (!task.anytime && task.end && task.end <= task.start) problem = 'The end time must be after the start time.';
  if (problem) { $('formError').textContent = problem; $('formError').hidden = false; return; }
  addTask(user.uid, task).catch((err) => alert(`Couldn't save (${err.code || err.message}).`));
  dialog.close();
});

// ---------- Service worker (install + offline) ----------
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch((err) => console.warn('Service worker failed to register:', err));
  });
}
