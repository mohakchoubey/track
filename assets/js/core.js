"use strict";

/* ================================================================
   Track v3 — shared core
   State shape, storage, Firebase sync, auth, helpers, events.
   Every page loads this first.
   ================================================================ */

const Track = (function () {
  /* ---------- Config ---------- */
  const FIREBASE_CONFIG = {
    apiKey: "AIzaSyCfOzZdWyPJE4A_Vz_5h1ElS0_m_EXTenw",
    authDomain: "gatividhiya.firebaseapp.com",
    projectId: "gatividhiya",
    storageBucket: "gatividhiya.firebasestorage.app",
    messagingSenderId: "305825266364",
    appId: "1:305825266364:web:b4e7b0921644f88b632eb9"
  };

  // Same keys and same data shape as v1/v2 — existing users keep everything.
  const STORAGE_KEY = "gatividhi_v1";
  const THEME_KEY = "track_theme";
  const CATEGORIES = ["General", "Work", "Learning", "Health", "Personal"];

  /* ---------- State ---------- */
  let state = defaultState();
  let cloudReady = false;
  let saveTimer = null;
  let unsubscribeCloud = null;
  let isReady = false;
  const readyCbs = [];
  const changeCbs = [];
  const themeCbs = [];

  let auth = null;
  let db = null;
  let firebaseReady = null;   // promise: resolves true once the SDK is usable

  function loadScript(src) {
    return new Promise((resolve) => {
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.onload = resolve;
      s.onerror = resolve;    // a blocked CDN must never freeze the page
      document.head.appendChild(s);
    });
  }

  // Loads the Firebase compat SDK on demand, in order, without blocking paint.
  function ensureFirebase() {
    if (firebaseReady) return firebaseReady;
    firebaseReady = (async () => {
      if (typeof firebase === "undefined") {
        const base = "https://www.gstatic.com/firebasejs/10.0.0/";
        await loadScript(base + "firebase-app-compat.js");
        if (typeof firebase === "undefined") return false;
        await loadScript(base + "firebase-auth-compat.js");
        await loadScript(base + "firebase-firestore-compat.js");
      }
      try {
        if (!firebase.apps.length) firebase.initializeApp(FIREBASE_CONFIG);
        auth = firebase.auth();
        db = firebase.firestore();
        return true;
      } catch (e) {
        console.error("Firebase init failed:", e);
        return false;
      }
    })();
    return firebaseReady;
  }

  function defaultState() {
    return { theme: "light", tasks: [], logs: {}, graphOffset: 0, meta: { updatedAt: 0 } };
  }

  function normalizeState(input) {
    const base = defaultState();
    const source = input && typeof input === "object" ? input : {};
    base.theme = source.theme === "dark" ? "dark" : "light";
    base.tasks = (Array.isArray(source.tasks) ? source.tasks : []).map(t => ({
      ...t,
      category: t.category || "General"
    }));
    base.logs = source.logs && typeof source.logs === "object" ? source.logs : {};
    base.graphOffset = Number.isFinite(Number(source.graphOffset)) ? Number(source.graphOffset) : 0;
    base.meta = source.meta && typeof source.meta === "object"
      ? { updatedAt: Number(source.meta.updatedAt || 0) }
      : { updatedAt: 0 };
    return base;
  }

  function loadLocal() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? normalizeState(JSON.parse(raw)) : defaultState();
    } catch {
      return defaultState();
    }
  }

  function saveLocal() {
    if (auth && auth.currentUser) return;   // signed-in data lives in the cloud only
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* storage blocked */ }
  }

  function hasLocalData() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return false;
      const s = normalizeState(JSON.parse(raw));
      return s.tasks.length > 0 || Object.keys(s.logs).length > 0;
    } catch { return false; }
  }

  function mergeStates(cloudState, localState) {
    const out = normalizeState(cloudState);
    const known = new Set(out.tasks.map(t => t.id));
    localState.tasks.forEach(t => { if (!known.has(t.id)) out.tasks.push(t); });
    Object.entries(localState.logs).forEach(([dateKey, entries]) => {
      out.logs[dateKey] = { ...entries, ...(out.logs[dateKey] || {}) };
    });
    out.meta.updatedAt = now();
    return out;
  }

  /* ---------- Cloud sync ---------- */
  async function syncToCloud(reason) {
    const user = auth?.currentUser;
    if (!user) return;
    try {
      await db.collection("users").doc(user.uid).set({
        data: state,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        reason: reason || "update"
      }, { merge: true });
    } catch (e) {
      console.error("Firestore sync error:", e);
    }
  }

  function save(reason = "update") {
    saveLocal();
    emitChange();
    if (!auth || !auth.currentUser) return;
    if (!cloudReady) return;                 // never overwrite the cloud before it has loaded
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => syncToCloud(reason), 250);
  }

  async function loadFromCloud(user) {
    const ref = db.collection("users").doc(user.uid);
    const snap = await ref.get();
    const cloud = snap.exists ? snap.data()?.data : null;

    if (cloud) {
      state = normalizeState(cloud);
      if (hasLocalData()) {
        const local = normalizeState(JSON.parse(localStorage.getItem(STORAGE_KEY)));
        const merge = confirm(
          "This device has activities that are not in your account yet.\n\n" +
          "OK = add them to your account.\n" +
          "Cancel = discard them and keep only your account data."
        );
        if (merge) state = mergeStates(state, local);
        await ref.set({ data: state, updatedAt: firebase.firestore.FieldValue.serverTimestamp(), reason: "merge-local" }, { merge: true });
      }
    } else if (hasLocalData()) {
      state = normalizeState(JSON.parse(localStorage.getItem(STORAGE_KEY)));
      await ref.set({ data: state, updatedAt: firebase.firestore.FieldValue.serverTimestamp(), reason: "migrate-local" }, { merge: true });
    } else {
      state = defaultState();
      await ref.set({ data: state, updatedAt: firebase.firestore.FieldValue.serverTimestamp(), reason: "first-save" }, { merge: true });
    }

    localStorage.removeItem(STORAGE_KEY);   // signed-in data lives in the cloud only
    cloudReady = true;
  }

  function listenToCloud(user) {
    if (unsubscribeCloud) unsubscribeCloud();
    unsubscribeCloud = db.collection("users").doc(user.uid).onSnapshot((doc) => {
      if (!doc.exists) return;
      const cloud = doc.data()?.data;
      if (!cloud) return;
      const normalized = normalizeState(cloud);
      if (JSON.stringify(normalized) === JSON.stringify(state)) return;
      state = normalized;
      setThemeOnDocument();
      emitChange();
    });
  }

  /* ---------- Auth UI ---------- */
  function renderAuthSlots() {
    const user = auth?.currentUser || null;
    document.querySelectorAll("[data-auth-slot]").forEach((slot) => {
      if (user) {
        slot.innerHTML = `<div class="user-chip">
            ${user.photoURL ? `<img src="${escapeHtml(user.photoURL)}" alt="">` : ""}
            <span title="${escapeHtml(user.email || "")}">${escapeHtml((user.displayName || user.email || "Signed in").split(" ")[0])}</span>
            <button type="button" class="link-btn" data-signout>Sign out</button>
          </div>`;
        slot.querySelector("[data-signout]")?.addEventListener("click", () => signOut());
      } else {
        slot.innerHTML = `<button type="button" class="btn btn-soft" data-signin>Sign in</button>`;
        slot.querySelector("[data-signin]")?.addEventListener("click", () => signIn());
      }
    });
  }

  async function signIn() {
    const ok = await ensureFirebase();
    if (!ok || !auth) { toast("Sign-in needs an internet connection.", true); return; }
    showLoader("Connecting to Google…");
    try {
      const provider = new firebase.auth.GoogleAuthProvider();
      provider.addScope("email");
      provider.addScope("profile");
      provider.setCustomParameters({ prompt: "select_account" });
      await auth.signInWithPopup(provider);
      hideLoader();
    } catch (error) {
      console.error("Login error:", error);
      hideLoader();
      if (error.code !== "auth/popup-closed-by-user") toast("Google sign-in failed. Please try again.", true);
    }
  }

  async function signOut() {
    if (auth) await auth.signOut();
  }

  /* ---------- Boot loader ---------- */
  function loaderEl() {
    let el = document.getElementById("bootScreen");
    if (!el) {
      el = document.createElement("div");
      el.id = "bootScreen";
      el.setAttribute("role", "status");
      el.setAttribute("aria-live", "polite");
      el.innerHTML = `<div class="boot-spinner" aria-hidden="true"></div><div class="boot-msg">Loading Track…</div>`;
      document.body.appendChild(el);
    }
    return el;
  }

  function showLoader(message) {
    const el = loaderEl();
    const msg = el.querySelector(".boot-msg");
    if (msg && message) msg.textContent = message;
    el.classList.add("visible");
  }

  function hideLoader() {
    document.getElementById("bootScreen")?.classList.remove("visible");
  }

  function withTimeout(promise, ms) {
    return Promise.race([
      promise,
      new Promise((_, reject) => setTimeout(() => reject(new Error("Timed out")), ms))
    ]);
  }

  /* ---------- Events ---------- */
  function onReady(cb) {
    if (isReady) cb();
    else readyCbs.push(cb);
  }
  function onChange(cb) { changeCbs.push(cb); }
  function onTheme(cb) { themeCbs.push(cb); }
  function emitChange() { changeCbs.forEach((cb) => { try { cb(); } catch (e) { console.error(e); } }); }
  function fireReady() {
    isReady = true;
    readyCbs.splice(0).forEach((cb) => { try { cb(); } catch (e) { console.error(e); } });
  }

  /* ---------- Theme ---------- */
  function applyStoredTheme() {
    try {
      const t = localStorage.getItem(THEME_KEY);
      if (t === "light" || t === "dark") {
        document.documentElement.setAttribute("data-theme", t);
        document.body.setAttribute("data-theme", t);
      }
    } catch { /* ignore */ }
  }

  function setThemeOnDocument() {
    const theme = state.theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", theme);
    document.body.setAttribute("data-theme", theme);
    try { localStorage.setItem(THEME_KEY, theme); } catch { /* ignore */ }
  }

  function toggleTheme() {
    state.theme = state.theme === "dark" ? "light" : "dark";
    state.meta.updatedAt = now();
    setThemeOnDocument();
    saveLocal();
    if (auth?.currentUser && cloudReady) {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => syncToCloud("theme-toggle"), 250);
    }
    themeCbs.forEach((cb) => { try { cb(); } catch (e) { console.error(e); } });
  }

  /* ---------- Time helpers ---------- */
  function now() { return Date.now(); }

  function todayKey(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function dateFromKey(key) {
    const [y, m, d] = String(key).split("-").map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
  }

  function monthKeyFromDateKey(dateKey) {
    if (!dateKey || typeof dateKey !== "string" || dateKey.length < 7) return todayKey().slice(0, 7);
    return dateKey.slice(0, 7);
  }

  function validDateOr(value, fallback) {
    return /^\d{4}-\d{2}-\d{2}$/.test(value || "") ? value : fallback;
  }

  function dateLabel(dateKey) {
    const d = dateFromKey(dateKey);
    const pretty = d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
    if (dateKey === todayKey()) return `Today · ${pretty}`;
    const y = new Date(); y.setHours(0, 0, 0, 0); y.setDate(y.getDate() - 1);
    if (dateKey === todayKey(y)) return `Yesterday · ${pretty}`;
    return pretty;
  }

  /* ---------- Misc helpers ---------- */
  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#039;");
  }

  function catClass(cat) {
    const slug = String(cat || "General").trim().replace(/[^a-zA-Z0-9_-]+/g, "_");
    return slug || "General";
  }

  function cssVar(name, fallback = "") {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  }

  function hexToRgba(hex, alpha) {
    const h = String(hex || "").replace("#", "");
    if (h.length !== 6) return `rgba(31,107,79,${alpha})`;
    const n = parseInt(h, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  }

  /* ---------- Logs ---------- */
  function getTaskLogData(dateKey, taskId) {
    const entry = state.logs?.[dateKey]?.[taskId];
    if (!entry) return { completed: false, durationMinutes: 0, notes: "" };
    if (typeof entry === "boolean") return { completed: entry, durationMinutes: 0, notes: "" };
    return {
      completed: Boolean(entry.completed),
      durationMinutes: Number(entry.durationMinutes || 0),
      notes: String(entry.notes || "")
    };
  }

  function setTaskLogData(dateKey, taskId, data) {
    if (!state.logs[dateKey]) state.logs[dateKey] = {};
    const existing = getTaskLogData(dateKey, taskId);
    state.logs[dateKey][taskId] = {
      completed: data.completed !== undefined ? data.completed : existing.completed,
      durationMinutes: data.durationMinutes !== undefined ? data.durationMinutes : existing.durationMinutes,
      notes: data.notes !== undefined ? data.notes : existing.notes
    };
    state.meta.updatedAt = now();
  }

  function isEntryCompleted(entry) {
    if (!entry) return false;
    return typeof entry === "object" ? Boolean(entry.completed) : Boolean(entry);
  }

  /* ---------- Counting ---------- */
  function countTaskChecksInMonth(taskId, month) {
    let total = 0;
    Object.keys(state.logs || {}).forEach((dateKey) => {
      if (!dateKey.startsWith(month)) return;
      if (isEntryCompleted(state.logs[dateKey]?.[taskId])) total += 1;
    });
    return total;
  }

  // Consecutive days ticked, counting back from today. If today is still open,
  // the run counts up to yesterday so it does not look broken early in the day.
  function getTaskStreak(taskId) {
    let streak = 0;
    const cursor = new Date();
    cursor.setHours(0, 0, 0, 0);
    if (!getTaskLogData(todayKey(cursor), taskId).completed) cursor.setDate(cursor.getDate() - 1);
    while (getTaskLogData(todayKey(cursor), taskId).completed) {
      streak += 1;
      cursor.setDate(cursor.getDate() - 1);
    }
    return streak;
  }

  function countCompletedTasksForDate(dateKey) {
    const dateLogs = state.logs?.[dateKey] || {};
    return Object.values(dateLogs).filter(isEntryCompleted).length;
  }

  function focusMinutesForDate(dateKey) {
    return Object.values(state.logs?.[dateKey] || {}).reduce((sum, entry) => {
      const mins = entry && typeof entry === "object" ? Number(entry.durationMinutes || 0) : 0;
      return sum + (Number.isFinite(mins) ? mins : 0);
    }, 0);
  }

  function focusMinutesForMonth(month) {
    return Object.keys(state.logs || {})
      .filter((dateKey) => dateKey.startsWith(month))
      .reduce((sum, dateKey) => sum + focusMinutesForDate(dateKey), 0);
  }

  function tasksForMonth(month) {
    return state.tasks.filter((t) => t.month === month);
  }

  /* ---------- Mutations ---------- */
  function addTask({ name, target, category, dateKey }) {
    const clean = String(name || "").trim().slice(0, 60);
    if (!clean) return null;
    const tRaw = Number(target);
    const t = Number.isFinite(tRaw) && tRaw > 0 ? Math.min(31, Math.floor(tRaw)) : 30;
    const cat = CATEGORIES.includes(category) ? category : "General";
    const task = {
      id: now(), name: clean, target: t, category: cat,
      month: monthKeyFromDateKey(dateKey || todayKey()),
      createdAt: now(), updatedAt: now()
    };
    state.tasks.push(task);
    state.meta.updatedAt = now();
    save("add-task");
    return task;
  }

  function updateTask(id, patch) {
    const task = state.tasks.find((t) => t.id === id);
    if (!task) return false;
    if (patch.name !== undefined) {
      const clean = String(patch.name).trim().slice(0, 60);
      if (clean) task.name = clean;
    }
    if (patch.target !== undefined) {
      const tRaw = Number(patch.target);
      if (Number.isFinite(tRaw) && tRaw > 0) task.target = Math.min(31, Math.floor(tRaw));
    }
    if (patch.category !== undefined && CATEGORIES.includes(patch.category)) task.category = patch.category;
    task.updatedAt = now();
    state.meta.updatedAt = now();
    save("edit-task");
    return true;
  }

  function purgeTaskFromLogs(taskId) {
    Object.keys(state.logs || {}).forEach((dateKey) => {
      if (taskId in state.logs[dateKey]) delete state.logs[dateKey][taskId];
      if (Object.keys(state.logs[dateKey]).length === 0) delete state.logs[dateKey];
    });
  }

  function deleteTask(id) {
    const before = state.tasks.length;
    state.tasks = state.tasks.filter((t) => t.id !== id);
    if (state.tasks.length === before) return false;
    purgeTaskFromLogs(id);
    state.meta.updatedAt = now();
    save("delete-task");
    return true;
  }

  function toggleTask(id, dateKey) {
    const date = dateKey || todayKey();
    const log = getTaskLogData(date, id);
    setTaskLogData(date, id, { completed: !log.completed });
    save("toggle-task");
    return !log.completed;
  }

  function logSession(id, dateKey, minutes, notes) {
    setTaskLogData(dateKey, id, {
      completed: true,
      durationMinutes: Number(minutes) || 0,
      notes: String(notes || "").trim()
    });
    save("log-session");
  }

  /* ---------- Toast ---------- */
  let toastTimer = null;
  function toast(msg, isError = false) {
    let el = document.getElementById("trackToast");
    if (!el) {
      el = document.createElement("div");
      el.id = "trackToast";
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.className = "toast" + (isError ? " error" : "");
    el.classList.add("show");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 3000);
  }

  /* ---------- Boot ---------- */
  function boot() {
    applyStoredTheme();

    document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
      btn.addEventListener("click", toggleTheme);
    });

    // 1) Paint straight away from this device. Nothing waits for the network.
    state = loadLocal();
    setThemeOnDocument();
    renderAuthSlots();
    fireReady();

    // 2) Load Firebase in the background, then sync.
    ensureFirebase().then((ok) => {
      if (!ok || !auth) return;               // offline or blocked: stay local
      auth.onAuthStateChanged(async (user) => {
        renderAuthSlots();
        if (user) {
          try {
            await withTimeout(loadFromCloud(auth.currentUser || user), 12000);
            listenToCloud(auth.currentUser || user);
            setThemeOnDocument();
            emitChange();
          } catch (error) {
            console.error("Cloud load failed:", error);
            toast("Couldn't reach your cloud data — showing this device's copy.", true);
          }
        } else {
          if (unsubscribeCloud) { unsubscribeCloud(); unsubscribeCloud = null; }
          cloudReady = false;
          state = loadLocal();
          setThemeOnDocument();
          emitChange();
        }
      });
    });
  }

  document.addEventListener("DOMContentLoaded", boot);

  return {
    /* state */
    get state() { return state; },
    set state(v) { state = normalizeState(v); },
    get isReady() { return isReady; },
    CATEGORIES, STORAGE_KEY,
    /* events */
    onReady, onChange, onTheme,
    /* io */
    save, saveLocal, loadLocal, hasLocalData, normalizeState, defaultState,
    refresh: emitChange,
    /* auth */
    get auth() { return auth; },
    get db() { return db; },
    signIn, signOut, renderAuthSlots,
    /* theme */
    toggleTheme, setThemeOnDocument, applyStoredTheme,
    /* helpers */
    now, todayKey, dateFromKey, monthKeyFromDateKey, validDateOr, dateLabel,
    escapeHtml, catClass, cssVar, hexToRgba,
    getTaskLogData, setTaskLogData, isEntryCompleted,
    countTaskChecksInMonth, getTaskStreak, countCompletedTasksForDate,
    focusMinutesForDate, focusMinutesForMonth, tasksForMonth,
    /* mutations */
    addTask, updateTask, deleteTask, toggleTask, logSession,
    /* ui */
    toast
  };
})();
