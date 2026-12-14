// Planner — step 3: sign-in, tasks and sync
import { watchUser, signIn, signOutUser, watchTasks, addTask, setDone, removeTask } from './firebase.js';

const APP_VERSION = 'v0.3.0'; // keep in step with CACHE_VERSION in sw.js
const $ = (id) => document.getElementById(id);

// ---------- Dates ----------
const pad = (n) => String(n).padStart(2, '0');
const toISODate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayISO = () => toISODate(new Date());

$('date').textContent = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' });
$('version').textContent = APP_VERSION;

function prettyDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const diff = Math.round((date - new Date(new Date().toDateString())) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  return date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}

function prettyTime(hhmm) {
  if (!hhmm) return '';
  let [h, m] = hhmm.split(':').map(Number);
  const ap = h >= 12 ? 'pm' : 'am';
  h = h % 12 || 12;
  return m ? `${h}:${pad(m)}${ap}` : `${h}${ap}`;
}

// ---------- Empty dial (7am to 11pm) — tasks get drawn on it in step 4 ----------
const CX = 175, CY = 150, R = 108, START = 7, END = 23;
const ns = 'http://www.w3.org/2000/svg';

function angleFor(hour) {
  const h = Math.min(Math.max(hour, START), END);
  return 10 + ((h - START) / (END - START)) * 340;
}
function pointAt(hour, radius) {
  const a = (angleFor(hour) - 90) * Math.PI / 180;
  return [CX + radius * Math.cos(a), CY + radius * Math.sin(a)];
}
function arcPath(from, to) {
  const [x1, y1] = pointAt(from, R), [x2, y2] = pointAt(to, R);
  const large = angleFor(to) - angleFor(from) > 180 ? 1 : 0;
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} A ${R} ${R} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}
function svgEl(tag, attrs) {
  const el = document.createElementNS(ns, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function drawDial() {
  const svg = $('dial');
  const now = new Date();
  const nowHour = now.getHours() + now.getMinutes() / 60;
  const parts = [svgEl('path', { d: arcPath(START, END), fill: 'none', stroke: '#D5E2F2', 'stroke-width': 20, 'stroke-linecap': 'round' })];
  if (nowHour >= START && nowHour <= END) {
    parts.push(svgEl('path', { d: arcPath(START, nowHour), fill: 'none', stroke: '#F3F7FC', 'stroke-width': 20, 'stroke-linecap': 'round' }));
  }
  for (const [h, text] of [[7, '7am'], [11, '11am'], [15, '3pm'], [19, '7pm']]) {
    const [x, y] = pointAt(h, R - 30);
    const t = svgEl('text', { x: x.toFixed(1), y: y.toFixed(1), 'font-size': 11, fill: '#4A5D7A', 'text-anchor': 'middle', 'dominant-baseline': 'middle' });
    t.textContent = text;
    parts.push(t);
  }
  if (nowHour >= START && nowHour <= END) {
    const [ix, iy] = pointAt(nowHour, R - 16), [ox, oy] = pointAt(nowHour, R + 16);
    parts.push(svgEl('line', { x1: ix.toFixed(1), y1: iy.toFixed(1), x2: ox.toFixed(1), y2: oy.toFixed(1), stroke: '#0B2545', 'stroke-width': 4, 'stroke-linecap': 'round' }));
  }
  svg.replaceChildren(...parts);
}
drawDial();
setInterval(drawDial, 60 * 1000);

// ---------- Status line ----------
let syncState = { pending: false, fromCache: false };
function updateStatus() {
  let text;
  if (!navigator.onLine) text = 'Offline · saved on this device';
  else if (syncState.pending) text = 'Syncing…';
  else text = 'Synced';
  $('status').textContent = text;
}
window.addEventListener('online', updateStatus);
window.addEventListener('offline', updateStatus);

// ---------- Views ----------
function show(view) {
  $('loadingView').hidden = view !== 'loading';
  $('signedOutView').hidden = view !== 'out';
  $('signedInView').hidden = view !== 'in';
  $('signOutBtn').hidden = view !== 'in';
}

let user = null;
let stopTasks = null;

watchUser((u) => {
  user = u;
  if (stopTasks) { stopTasks(); stopTasks = null; }
  if (!u) {
    show('out');
    $('status').textContent = navigator.onLine ? 'Signed out' : 'Offline';
    return;
  }
  show('in');
  stopTasks = watchTasks(u.uid, renderTasks);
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

// ---------- Task list ----------
const CAT_COLOURS = { work: '#2F6FEB', personal: '#E0483F', health: '#0E8F6A' };

function renderTasks(tasks, meta) {
  if (tasks === null) {
    $('taskList').replaceChildren();
    $('emptyList').hidden = false;
    $('emptyList').textContent = meta.error === 'permission-denied'
      ? 'Access denied. Check the Firestore security rules (see setup notes).'
      : `Couldn't load tasks (${meta.error}).`;
    return;
  }
  syncState = meta;
  updateStatus();

  // Sort by date, then timed tasks by start, then anytime tasks last
  const sortKey = (t) => t.date + (t.anytime ? '~' : t.start || '');
  tasks.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));

  const todays = tasks.filter((t) => t.date === todayISO());
  const left = todays.filter((t) => !t.done).length;
  $('countLine').textContent = todays.length ? `${left} of ${todays.length} left today` : 'Nothing today';

  $('emptyList').hidden = tasks.length > 0;
  $('emptyList').textContent = 'Nothing here yet. Add one above.';

  const items = tasks.map((t) => {
    const li = document.createElement('li');
    li.className = 'task' + (t.done ? ' done' : '');

    const tick = document.createElement('button');
    tick.className = 'tick';
    tick.setAttribute('aria-label', t.done ? 'Mark not done' : 'Mark done');
    tick.innerHTML = '<span>' + (t.done ? '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>' : '') + '</span>';
    tick.addEventListener('click', () => setDone(user.uid, t.id, !t.done));

    const info = document.createElement('div');
    info.className = 'info';
    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = t.title; // textContent, never innerHTML, for anything you type
    const metaLine = document.createElement('div');
    metaLine.className = 'meta';
    const when = t.anytime ? 'Anytime' : [prettyTime(t.start), prettyTime(t.end)].filter(Boolean).join('–');
    metaLine.textContent = `${prettyDate(t.date)} · ${when}${t.notify ? ' · Reminder on' : ''}`;
    info.append(title, metaLine);

    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.background = CAT_COLOURS[t.category] || '#9FB3CF';

    const del = document.createElement('button');
    del.className = 'del';
    del.setAttribute('aria-label', 'Delete task');
    del.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>';
    del.addEventListener('click', () => {
      if (confirm(`Delete "${t.title}"?`)) removeTask(user.uid, t.id);
    });

    li.append(tick, info, dot, del);
    return li;
  });
  $('taskList').replaceChildren(...items);
}

// ---------- Add form ----------
$('fDate').value = todayISO();

function syncFormState() {
  const anytime = $('fAnytime').checked;
  $('timeRow').hidden = anytime;
  $('notifyRow').hidden = anytime;
}
$('fAnytime').addEventListener('change', syncFormState);
syncFormState();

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
  else if (!task.anytime && !task.start) problem = 'Pick a start time, or tick "Anytime".';
  else if (!task.anytime && task.end && task.end <= task.start) problem = 'The end time must be after the start time.';
  if (problem) {
    $('formError').textContent = problem;
    $('formError').hidden = false;
    return;
  }
  addTask(user.uid, task).catch((err) => {
    $('formError').textContent = `Couldn't save (${err.code || err.message}).`;
    $('formError').hidden = false;
  });
  // Clear the form straight away: the task is already saved on this device
  $('fTitle').value = '';
  $('fStart').value = '';
  $('fEnd').value = '';
  $('fNotify').checked = false;
  $('fTitle').focus();
});

// ---------- Service worker (install + offline) ----------
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch((err) => console.warn('Service worker failed to register:', err));
  });
}
