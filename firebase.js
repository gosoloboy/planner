// Planner — Firebase connection (step 3)
// Loads Firebase straight from Google's CDN, so there are no build tools.
// The config below is meant to be public; your data is protected by the Firestore security rules.

import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import {
  getAuth, GoogleAuthProvider, onAuthStateChanged,
  signInWithPopup, signInWithRedirect, getRedirectResult, signOut
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, addDoc, updateDoc, deleteDoc, onSnapshot, query, orderBy,
  serverTimestamp, Timestamp
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';

const firebaseConfig = {
  apiKey: 'AIzaSyANLeIiHVacxRDwfBa9bOF1APMYSCJAS_4',
  authDomain: 'daily-planner-6b344.firebaseapp.com',
  projectId: 'daily-planner-6b344',
  storageBucket: 'daily-planner-6b344.firebasestorage.app',
  messagingSenderId: '36067025880',
  appId: '1:36067025880:web:cc71aad03fd8ddd5ba08ad'
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);

// Offline-first: every change is saved on this device straight away,
// then synced to the cloud in the background.
const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
});

// ---------- Sign-in ----------

export function watchUser(callback) {
  // Finish a redirect sign-in if one was started
  getRedirectResult(auth).catch((err) => console.warn('Redirect sign-in:', err.code));
  return onAuthStateChanged(auth, callback);
}

export async function signIn() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    await signInWithPopup(auth, provider);
  } catch (err) {
    // Some phones block pop-ups; fall back to a full-page redirect
    if (err.code === 'auth/popup-blocked' || err.code === 'auth/operation-not-supported-in-this-environment') {
      await signInWithRedirect(auth, provider);
    } else if (err.code !== 'auth/popup-closed-by-user' && err.code !== 'auth/cancelled-popup-request') {
      throw err;
    }
  }
}

export function signOutUser() {
  return signOut(auth);
}

// ---------- Tasks ----------
// Stored at users/<your user ID>/tasks/<task ID>

function tasksRef(uid) {
  return collection(db, 'users', uid, 'tasks');
}

// Works out the exact moment a reminder is due, so the Telegram script (step 7)
// only has to ask "which reminders are due now?"
function reminderTime(task) {
  if (!task.notify || task.anytime || !task.start) return null;
  const [y, m, d] = task.date.split('-').map(Number);
  const [hh, mm] = task.start.split(':').map(Number);
  const when = new Date(y, m - 1, d, hh, mm); // in this device's time zone
  when.setMinutes(when.getMinutes() - (task.notifyBefore || 0));
  return Timestamp.fromDate(when);
}

export function watchTasks(uid, callback) {
  const q = query(tasksRef(uid), orderBy('date'));
  // includeMetadataChanges lets us show "saved on device" vs "synced"
  return onSnapshot(q, { includeMetadataChanges: true }, (snap) => {
    const tasks = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    callback(tasks, {
      pending: snap.metadata.hasPendingWrites,
      fromCache: snap.metadata.fromCache
    });
  }, (err) => {
    console.error('Could not load tasks:', err);
    callback(null, { error: err.code || String(err) });
  });
}

// Turn form values into the fields we store
function cleanTask(task) {
  const anytime = !!task.anytime;
  const clean = {
    title: task.title.trim().slice(0, 200),
    date: task.date,                                   // 'YYYY-MM-DD'
    start: anytime ? null : task.start || null,        // 'HH:MM'
    end: anytime ? null : task.end || null,
    anytime,
    category: task.category,                           // 'work' | 'personal' | 'health'
    notify: !!task.notify && !anytime,
    notifyBefore: Number(task.notifyBefore) || 0       // minutes
  };
  clean.notifyAt = reminderTime(clean);
  return clean;
}

// A reminder whose time has already passed is marked as sent, so Telegram never fires late ones
function alreadyPassed(notifyAt) {
  return !!notifyAt && notifyAt.toMillis() <= Date.now();
}

export function addTask(uid, task) {
  const clean = cleanTask(task);
  // Not awaited on purpose: the change is saved locally at once and syncs when it can
  return addDoc(tasksRef(uid), {
    ...clean,
    done: false,
    notified: alreadyPassed(clean.notifyAt),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
}

// Save edits. The reminder is re-armed only if its timing changed,
// so fixing a typo never re-sends a reminder you already got.
export function updateTask(uid, old, task) {
  const clean = cleanTask(task);
  const timingChanged = ['date', 'start', 'anytime', 'notify', 'notifyBefore'].some((k) => (old[k] ?? null) !== (clean[k] ?? null));
  const changes = { ...clean, updatedAt: serverTimestamp() };
  if (timingChanged) changes.notified = alreadyPassed(clean.notifyAt);
  return updateDoc(doc(db, 'users', uid, 'tasks', old.id), changes);
}

export function setDone(uid, id, done) {
  return updateDoc(doc(db, 'users', uid, 'tasks', id), { done, updatedAt: serverTimestamp() });
}

// Move a task to another day. Its time stays the same, and its reminder is re-armed for the new day.
export function moveTask(uid, task, newDate) {
  const moved = { ...task, date: newDate };
  const notifyAt = reminderTime(moved);
  return updateDoc(doc(db, 'users', uid, 'tasks', task.id), {
    date: newDate,
    notified: alreadyPassed(notifyAt),
    notifyAt,
    updatedAt: serverTimestamp()
  });
}

export function removeTask(uid, id) {
  return deleteDoc(doc(db, 'users', uid, 'tasks', id));
}
