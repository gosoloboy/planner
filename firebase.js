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

export function addTask(uid, task) {
  const clean = {
    title: task.title.trim().slice(0, 200),
    date: task.date,                       // 'YYYY-MM-DD'
    start: task.anytime ? null : task.start || null, // 'HH:MM'
    end: task.anytime ? null : task.end || null,
    anytime: !!task.anytime,
    category: task.category,               // 'work' | 'personal' | 'health'
    done: false,
    notify: !!task.notify && !task.anytime,
    notifyBefore: Number(task.notifyBefore) || 0, // minutes
    notified: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };
  clean.notifyAt = reminderTime(clean);
  // Not awaited on purpose: the change is saved locally at once and syncs when it can
  return addDoc(tasksRef(uid), clean);
}

export function setDone(uid, id, done) {
  return updateDoc(doc(db, 'users', uid, 'tasks', id), { done, updatedAt: serverTimestamp() });
}

// Move a task to another day. Its time stays the same, and its reminder is re-armed for the new day.
export function moveTask(uid, task, newDate) {
  const moved = { ...task, date: newDate };
  return updateDoc(doc(db, 'users', uid, 'tasks', task.id), {
    date: newDate,
    notified: false,
    notifyAt: reminderTime(moved),
    updatedAt: serverTimestamp()
  });
}

export function removeTask(uid, id) {
  return deleteDoc(doc(db, 'users', uid, 'tasks', id));
}
