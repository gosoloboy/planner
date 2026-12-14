// Planner — step 2: app skeleton
// Shows today's date and an empty dial, and registers the service worker
// so the app can be installed and opened offline.

const APP_VERSION = 'v0.2.0'; // keep in step with CACHE_VERSION in sw.js

// ----- Date header -----
const today = new Date();
document.getElementById('date').textContent = today.toLocaleDateString('en-GB', {
  weekday: 'long', day: 'numeric', month: 'short'
});
document.getElementById('version').textContent = APP_VERSION;

// ----- Empty dial (7am to 11pm) -----
const CX = 175, CY = 150, R = 108;
const START = 7, END = 23;

// Hour -> angle in degrees, clockwise from the top, with a small gap at the top
function angleFor(hour) {
  const h = Math.min(Math.max(hour, START), END);
  return 10 + ((h - START) / (END - START)) * 340;
}

function pointAt(hour, radius) {
  const a = (angleFor(hour) - 90) * Math.PI / 180;
  return [CX + radius * Math.cos(a), CY + radius * Math.sin(a)];
}

function arcPath(fromHour, toHour) {
  const [x1, y1] = pointAt(fromHour, R);
  const [x2, y2] = pointAt(toHour, R);
  const large = angleFor(toHour) - angleFor(fromHour) > 180 ? 1 : 0;
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} A ${R} ${R} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

function drawDial() {
  const svg = document.getElementById('dial');
  const ns = 'http://www.w3.org/2000/svg';
  const now = new Date();
  const nowHour = now.getHours() + now.getMinutes() / 60;

  const track = document.createElementNS(ns, 'path');
  track.setAttribute('d', arcPath(START, END));
  track.setAttribute('fill', 'none');
  track.setAttribute('stroke', '#D5E2F2');
  track.setAttribute('stroke-width', '20');
  track.setAttribute('stroke-linecap', 'round');

  const labels = [[7, '7am'], [11, '11am'], [15, '3pm'], [19, '7pm']].map(([h, text]) => {
    const [x, y] = pointAt(h, R - 30);
    const t = document.createElementNS(ns, 'text');
    t.setAttribute('x', x.toFixed(1));
    t.setAttribute('y', y.toFixed(1));
    t.setAttribute('font-size', '11');
    t.setAttribute('fill', '#4A5D7A');
    t.setAttribute('text-anchor', 'middle');
    t.setAttribute('dominant-baseline', 'middle');
    t.textContent = text;
    return t;
  });

  svg.replaceChildren(track, ...labels);

  // "You are here" hand, only during waking hours
  if (nowHour >= START && nowHour <= END) {
    const past = document.createElementNS(ns, 'path');
    past.setAttribute('d', arcPath(START, nowHour));
    past.setAttribute('fill', 'none');
    past.setAttribute('stroke', '#F3F7FC');
    past.setAttribute('stroke-width', '20');
    past.setAttribute('stroke-linecap', 'round');
    svg.insertBefore(past, labels[0]);

    // A short marker across the ring, so it never covers the text in the centre
    const [ix, iy] = pointAt(nowHour, R - 16);
    const [ox, oy] = pointAt(nowHour, R + 16);
    const hand = document.createElementNS(ns, 'line');
    hand.setAttribute('x1', ix.toFixed(1)); hand.setAttribute('y1', iy.toFixed(1));
    hand.setAttribute('x2', ox.toFixed(1)); hand.setAttribute('y2', oy.toFixed(1));
    hand.setAttribute('stroke', '#0B2545');
    hand.setAttribute('stroke-width', '4');
    hand.setAttribute('stroke-linecap', 'round');
    svg.appendChild(hand);
  }
}

drawDial();
setInterval(drawDial, 60 * 1000); // move the hand every minute

// ----- Online / offline indicator -----
function updateStatus() {
  document.getElementById('status').textContent = navigator.onLine ? 'Online' : 'Offline (works anyway)';
}
window.addEventListener('online', updateStatus);
window.addEventListener('offline', updateStatus);
updateStatus();

// ----- Service worker (install + offline) -----
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch((err) => {
      console.warn('Service worker failed to register:', err);
    });
  });
}
