// Planner — step 4: the Day Dial
import { watchUser, signIn, signOutUser, watchTasks, addTask, setDone, removeTask } from './firebase.js';

const APP_VERSION = 'v0.4.0'; // keep in step with CACHE_VERSION in sw.js
const $ = (id) => document.getElementById(id);

// ---------- Dates and times ----------
const pad = (n) => String(n).padStart(2, '0');
const toISODate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayISO = () => toISODate(new Date());
const toHours = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h + m / 60; };
const nowHours = () => { const n = new Date(); return n.getHours() + n.getMinutes() / 60; };

function prettyDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const diff = Math.round((date - new Date(new Date().toDateString())) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  return date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}
function prettyTime(hhmm) {
  if (!hhmm) return '';
  let [h, m] = hhmm.split(':').map(Number);
  const ap = h >= 12 ? 'pm' : 'am';
  h = h % 12 || 12;
  return m ? `${h}:${pad(m)}${ap}` : `${h}${ap}`;
}
function clockLabel(hours) {
  const h = Math.floor(hours), m = Math.floor((hours - h) * 60);
  return `${h % 12 || 12}:${pad(m)}`;
}
function duration(mins) {
  const h = Math.floor(mins / 60), m = mins % 60;
  if (h && m) return `${h}h ${m}m`;
  return h ? `${h}h` : `${m}m`;
}

function updateDateLine() {
  $('date').textContent = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' });
}
updateDateLine();
$('version').textContent = APP_VERSION;

// ---------- Dial geometry (7am to 11pm) ----------
const CX = 175, CY = 150, START = 7, END = 23, MIN_LEN = 0.5;
const LANES = [ // outer ring first; overlapping tasks move inwards
  { r: 108, w: 20 },
  { r: 84, w: 12 },
  { r: 68, w: 8 }
];
const R = LANES[0].r;
const ns = 'http://www.w3.org/2000/svg';
const CAT_COLOURS = { work: '#2F6FEB', personal: '#E0483F', health: '#0E8F6A' };

function angleFor(hour) {
  const h = Math.min(Math.max(hour, START), END);
  return 10 + ((h - START) / (END - START)) * 340;
}
function pointAt(hour, radius) {
  const a = (angleFor(hour) - 90) * Math.PI / 180;
  return [CX + radius * Math.cos(a), CY + radius * Math.sin(a)];
}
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

// Where a task sits on the ring: clamped to 7am–11pm, at least 30 minutes long.
// Tasks fully outside the range are pinned to the nearest edge.
function ringSpan(task) {
  const s = toHours(task.start);
  const e = task.end ? Math.max(toHours(task.end), s) : s + MIN_LEN;
  let from, to, pinned = null;
  if (e <= START) { from = START; to = START + MIN_LEN; pinned = 'early'; }
  else if (s >= END) { from = END - MIN_LEN; to = END; pinned = 'late'; }
  else {
    from = Math.max(s, START); to = Math.min(e, END);
    if (to - from < MIN_LEN) { to = Math.min(from + MIN_LEN, END); from = to - MIN_LEN; }
  }
  return { from, to, pinned };
}

// Put overlapping tasks on inner lanes so every task stays visible
function assignLanes(spans) {
  const laneEnds = [];
  return spans.map((sp) => {
    let lane = laneEnds.findIndex((end) => end <= sp.from + 1e-6);
    if (lane === -1) { lane = Math.min(laneEnds.length, LANES.length - 1); }
    laneEnds[lane] = Math.max(laneEnds[lane] ?? 0, sp.to);
    return lane;
  });
}

// ---------- State ----------
let user = null;
let stopTasks = null;
let allTasks = [];
let syncState = { pending: false };

// ---------- Drawing the dial ----------
function drawDial(timed) {
  const svg = $('dial');
  const now = nowHours();
  const awake = now >= START && now <= END;
  const parts = [];

  // Base ring and faded past
  parts.push(svgEl('path', { d: arcPath(START, END), fill: 'none', stroke: '#D5E2F2', 'stroke-width': 20, 'stroke-linecap': 'round' }));
  if (now > START) {
    parts.push(svgEl('path', { d: arcPath(START, Math.min(now, END)), fill: 'none', stroke: '#F3F7FC', 'stroke-width': 20, 'stroke-linecap': 'round' }));
  }

  // Task arcs
  const spans = timed.map(ringSpan);
  const lanes = assignLanes(spans);
  timed.forEach((t, i) => {
    const { from, to } = spans[i];
    const lane = LANES[lanes[i]];
    const isPast = (t.end ? toHours(t.end) : toHours(t.start) + MIN_LEN) <= now;
    const opacity = t.done ? 0.3 : isPast ? 0.5 : 1;
    // Trim the ends a touch so neighbouring tasks don't merge into one
    const gap = Math.min(0.06, (to - from) / 4);
    const arc = svgEl('path', {
      d: arcPath(from + gap, to - gap, lane.r), fill: 'none',
      stroke: CAT_COLOURS[t.category] || '#9FB3CF', 'stroke-width': lane.w, 'stroke-linecap': 'round', opacity
    });
    arc.appendChild(svgEl('title', {}, `${t.title}, ${prettyTime(t.start)}${t.end ? '–' + prettyTime(t.end) : ''}`));
    parts.push(arc);
  });

  // Hour labels outside the ring (hidden near the "now" label so they don't clash)
  for (const [h, text] of [[7, '7am'], [11, '11am'], [15, '3pm'], [19, '7pm'], [23, '11pm']]) {
    if (awake && Math.abs(h - now) < 1.3) continue;
    const [x, y] = pointAt(h, R + 24);
    parts.push(svgEl('text', { x: x.toFixed(1), y: y.toFixed(1), 'font-size': 11, fill: '#4A5D7A', 'text-anchor': 'middle', 'dominant-baseline': 'middle', 'font-family': 'Sora, sans-serif' }, text));
  }

  // "You are here" marker and time label
  if (awake) {
    const [ix, iy] = pointAt(now, R - 14), [ox, oy] = pointAt(now, R + 12);
    parts.push(svgEl('line', { x1: ix.toFixed(1), y1: iy.toFixed(1), x2: ox.toFixed(1), y2: oy.toFixed(1), stroke: '#0B2545', 'stroke-width': 4, 'stroke-linecap': 'round' }));
    const [px, py] = pointAt(now, R + 30);
    parts.push(svgEl('rect', { x: (px - 22).toFixed(1), y: (py - 11).toFixed(1), width: 44, height: 22, rx: 11, fill: '#0B2545' }));
    parts.push(svgEl('text', { x: px.toFixed(1), y: (py + 0.5).toFixed(1), 'font-size': 11, 'font-weight': 700, fill: '#FFFFFF', 'text-anchor': 'middle', 'dominant-baseline': 'middle', 'font-family': 'Sora, sans-serif' }, clockLabel(now)));
  }

  svg.replaceChildren(...parts);
  svg.setAttribute('aria-label', `Dial of today, 7am to 11pm, ${timed.length} scheduled ${timed.length === 1 ? 'task' : 'tasks'}`);
}

// ---------- Centre: now / next ----------
function drawCentre(timed, anytime) {
  const now = nowHours();
  const open = timed.filter((t) => !t.done);
  const endOf = (t) => (t.end ? toHours(t.end) : toHours(t.start) + MIN_LEN);
  const current = open.find((t) => toHours(t.start) <= now && endOf(t) > now);
  const next = open.find((t) => toHours(t.start) > now);
  let kicker, title, sub;
  if (current) {
    kicker = 'Now'; title = current.title; sub = current.end ? `until ${prettyTime(current.end)}` : 'happening now';
  } else if (next) {
    kicker = 'Next up'; title = next.title;
    sub = `in ${duration(Math.max(1, Math.round((toHours(next.start) - now) * 60)))}`;
  } else if (timed.length || anytime.length) {
    const anyLeft = anytime.filter((t) => !t.done).length;
    kicker = 'All clear'; title = 'Nothing else scheduled';
    sub = anyLeft ? `${anyLeft} anytime ${anyLeft === 1 ? 'task' : 'tasks'} left` : 'Enjoy the rest of your day';
  } else {
    kicker = 'Free day'; title = 'Nothing planned'; sub = 'Tap + to add a task';
  }
  $('cKicker').textContent = kicker;
  $('cTitle').textContent = title;
  $('cSub').textContent = sub;
}

// ---------- Lists ----------
const ICON_TICK = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
const ICON_BIN = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>';
const ICON_X = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

function confirmDelete(t) {
  if (confirm(`Delete "${t.title}"?`)) removeTask(user.uid, t.id);
}

function taskRow(t, { showDate = false, pinned = null, past = false } = {}) {
  const li = document.createElement('li');
  li.className = 'task' + (t.done ? ' done' : '') + (past ? ' past' : '');

  const tick = document.createElement('button');
  tick.className = 'tick';
  tick.setAttribute('aria-label', (t.done ? 'Mark not done: ' : 'Mark done: ') + t.title);
  tick.innerHTML = '<span>' + (t.done ? ICON_TICK : '') + '</span>';
  tick.addEventListener('click', () => setDone(user.uid, t.id, !t.done));

  const info = document.createElement('div');
  info.className = 'info';
  const title = document.createElement('div');
  title.className = 'title';
  title.textContent = t.title; // textContent, never innerHTML, for anything you type
  const meta = document.createElement('div');
  meta.className = 'meta';
  const when = t.anytime ? 'Anytime' : [prettyTime(t.start), prettyTime(t.end)].filter(Boolean).join('–');
  meta.textContent = (showDate ? `${prettyDate(t.date)} · ` : '') + when + (t.notify ? ' · Reminder on' : '');
  if (pinned) {
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = pinned === 'early' ? 'before 7am' : 'after 11pm';
    meta.appendChild(tag);
  }
  info.append(title, meta);

  const dot = document.createElement('span');
  dot.className = 'dot';
  dot.style.background = CAT_COLOURS[t.category] || '#9FB3CF';

  const del = document.createElement('button');
  del.className = 'del';
  del.setAttribute('aria-label', 'Delete: ' + t.title);
  del.innerHTML = ICON_BIN;
  del.addEventListener('click', () => confirmDelete(t));

  li.append(tick, info, dot, del);
  return li;
}

function anytimeChip(t) {
  const chip = document.createElement('div');
  chip.className = 'chip' + (t.done ? ' done' : '');
  const main = document.createElement('button');
  main.className = 'chip-main';
  main.setAttribute('aria-label', (t.done ? 'Mark not done: ' : 'Mark done: ') + t.title);
  const ring = document.createElement('span');
  ring.className = 'ring';
  const text = document.createElement('span');
  text.className = 'chip-text';
  text.textContent = t.title;
  main.append(ring, text);
  main.addEventListener('click', () => setDone(user.uid, t.id, !t.done));
  const del = document.createElement('button');
  del.className = 'chip-del';
  del.setAttribute('aria-label', 'Delete: ' + t.title);
  del.innerHTML = ICON_X;
  del.addEventListener('click', () => confirmDelete(t));
  chip.append(main, del);
  return chip;
}

// ---------- Render everything ----------
const sortKey = (t) => t.date + (t.anytime ? '~' : t.start || '');
const byKey = (a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0);

function render() {
  const today = todayISO();
  const todays = allTasks.filter((t) => t.date === today);
  const timed = todays.filter((t) => !t.anytime && t.start).sort(byKey);
  const anytime = todays.filter((t) => t.anytime || !t.start);
  const upcoming = allTasks.filter((t) => t.date > today).sort(byKey).slice(0, 15);
  const now = nowHours();

  drawDial(timed);
  drawCentre(timed, anytime);

  $('schedList').replaceChildren(...timed.map((t) => {
    const endH = t.end ? toHours(t.end) : toHours(t.start) + MIN_LEN;
    return taskRow(t, { pinned: ringSpan(t).pinned, past: endH <= now });
  }));
  $('schedEmpty').hidden = timed.length > 0;

  $('anyList').replaceChildren(...anytime.map(anytimeChip));
  $('anyEmpty').hidden = anytime.length > 0;

  $('upList').replaceChildren(...upcoming.map((t) => taskRow(t, { showDate: true })));
  $('upcomingBlock').hidden = upcoming.length === 0;
}

// Keep the hand, countdown and "past" fading moving
let lastDay = todayISO();
setInterval(() => {
  if (todayISO() !== lastDay) { lastDay = todayISO(); updateDateLine(); }
  if (user) render(); else drawDial([]);
}, 30 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && user) { updateDateLine(); render(); } });

// ---------- Status line ----------
function updateStatus() {
  if (!user) { $('status').textContent = navigator.onLine ? 'Signed out' : 'Offline'; return; }
  $('status').textContent = !navigator.onLine ? 'Offline · saved on this device' : syncState.pending ? 'Syncing…' : 'Synced';
}
window.addEventListener('online', updateStatus);
window.addEventListener('offline', updateStatus);

// ---------- Views and sign-in ----------
function show(view) {
  $('loadingView').hidden = view !== 'loading';
  $('signedOutView').hidden = view !== 'out';
  $('signedInView').hidden = view !== 'in';
  $('signOutBtn').hidden = view !== 'in';
  $('addBtn').hidden = view !== 'in';
}

watchUser((u) => {
  user = u;
  if (stopTasks) { stopTasks(); stopTasks = null; }
  allTasks = [];
  if (!u) { show('out'); updateStatus(); return; }
  show('in');
  render();
  stopTasks = watchTasks(u.uid, (tasks, meta) => {
    if (tasks === null) {
      $('schedEmpty').hidden = false;
      $('schedEmpty').textContent = meta.error === 'permission-denied'
        ? 'Access denied. Check the Firestore security rules.'
        : `Couldn't load tasks (${meta.error}).`;
      return;
    }
    allTasks = tasks;
    syncState = meta;
    $('schedEmpty').textContent = 'Nothing scheduled today. Tap + to add a task.';
    updateStatus();
    render();
  });
});

$('signInBtn').addEventListener('click', async () => {
  $('signInError').hidden = true;
  try {
    await signIn();
  } catch (err) {
    $('signInError').textContent = `Sign-in failed (${err.code || err.message}). Check your internet, then try again.`;
    $('signInError').hidden = false;
  }
});
$('signOutBtn').addEventListener('click', () => signOutUser());

// ---------- Add task (temporary form; the real screen comes in step 6) ----------
const dialog = $('addDialog');

function syncFormState() {
  const anytime = $('fAnytime').checked;
  $('timeRow').hidden = anytime;
  $('notifyRow').hidden = anytime;
}
$('fAnytime').addEventListener('change', syncFormState);

$('addBtn').addEventListener('click', () => {
  $('addForm').reset();
  $('fDate').value = todayISO();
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
    title: $('fTitle').value,
    date: $('fDate').value,
    category: $('fCat').value,
    anytime: $('fAnytime').checked,
    start: $('fStart').value,
    end: $('fEnd').value,
    notify: $('fNotify').checked,
    notifyBefore: $('fBefore').value
  };
  let problem = '';
  if (!task.title.trim()) problem = 'Give the task a name.';
  else if (!task.date) problem = 'Pick a date.';
  else if (!task.anytime && !task.start) problem = 'Pick a start time, or tick "Anytime".';
  else if (!task.anytime && task.end && task.end <= task.start) problem = 'The end time must be after the start time.';
  if (problem) {
    $('formError').textContent = problem;
    $('formError').hidden = false;
    return;
  }
  addTask(user.uid, task).catch((err) => alert(`Couldn't save (${err.code || err.message}).`));
  dialog.close(); // the task is already saved on this device
});

// ---------- Service worker (install + offline) ----------
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch((err) => console.warn('Service worker failed to register:', err));
  });
}
