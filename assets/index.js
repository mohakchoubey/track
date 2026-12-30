"use strict";

/* ===============================
   Track v2 â€” daily activity tracker
   =============================== */

if (window.__gatividhiTrackerLoaded) {
    console.warn("Track is already loaded");
} else {
    window.__gatividhiTrackerLoaded = true;
}

/* ---------- Firebase Config ---------- */
const firebaseConfig = {
    apiKey: "AIzaSyCfOzZdWyPJE4A_Vz_5h1ElS0_m_EXTenw",
    authDomain: "gatividhiya.firebaseapp.com",
    projectId: "gatividhiya",
    storageBucket: "gatividhiya.firebasestorage.app",
    messagingSenderId: "305825266364",
    appId: "1:305825266364:web:b4e7b0921644f88b632eb9"
};

if (typeof firebase === "undefined") throw new Error("Firebase SDK not loaded");
if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);

const auth = firebase.auth();
const db = firebase.firestore();

/* ---------- Local State & Migration ---------- */
// The saved data shape is unchanged from v1 â€” existing users keep everything.
const STORAGE_KEY = "gatividhi_v1";
const THEME_KEY = "track_theme";        // tiny cache so the theme paints before auth resolves
const LANDING_KEY = "track_landing_done"; // "1" once the visitor has entered the app

function getDefaultState() {
    return {
        theme: "dark",
        tasks: [],
        logs: {},
        graphOffset: 0,
        meta: { updatedAt: 0 }
    };
}

function normalizeState(input) {
    const base = getDefaultState();
    const source = input && typeof input === "object" ? input : {};

    base.theme = source.theme === "light" ? "light" : "dark";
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
        return raw ? normalizeState(JSON.parse(raw)) : getDefaultState();
    } catch {
        return getDefaultState();
    }
}

let state = getDefaultState();   // filled in once we know whether the user is signed in
let cloudReady = false;          // true only after a signed-in user's cloud data has loaded
const BOOT_MIN_MS = 700;         // the loader stays up at least this long (was 2.5 s)
const bootStartedAt = Date.now();
let bootFinished = false;

/* ---------- Global Helpers ---------- */
let activeCategoryFilter = "All";
function now() { return Date.now(); }

function todayKey(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

function monthKeyFromDateKey(dateKey) {
    if (!dateKey || typeof dateKey !== "string" || dateKey.length < 7) return todayKey().slice(0, 7);
    return dateKey.slice(0, 7);
}

function escapeHtml(str) {
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

// Turn a category name into a CSS-safe class suffix ("Self Care" -> "Self_Care").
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
    if (h.length !== 6) return `rgba(45,212,191,${alpha})`;
    const n = parseInt(h, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

function applyStoredTheme() {
    try {
        const t = localStorage.getItem(THEME_KEY);
        if (t === "light" || t === "dark") {
            document.documentElement.setAttribute("data-theme", t);
            document.body.setAttribute("data-theme", t);
        }
    } catch { /* storage blocked â€” the default dark theme stays */ }
}

function setThemeOnDocument() {
    const theme = state.theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", theme);
    document.body.setAttribute("data-theme", theme);
    try { localStorage.setItem(THEME_KEY, theme); } catch { /* ignore */ }
}

function ensureDateInputDefault() {
    const cal = document.getElementById("calInput");
    if (cal && !cal.value) cal.value = todayKey();
}

function selectedDate() {
    return document.getElementById("calInput")?.value || todayKey();
}

function isStatsVisible() {
    const stats = document.getElementById("statsView");
    return !!stats && !stats.hidden;
}

/* ---------- Task Log Data ---------- */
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

/* ---------- Firestore Sync (unchanged behaviour) ---------- */
let saveTimer = null;
let unsubscribeCloud = null;

async function syncToCloud(reason = "update") {
    const user = auth.currentUser;
    if (!user) return;
    try {
        await db.collection("users").doc(user.uid).set({
            data: state,
            updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
            reason
        }, { merge: true });
    } catch (e) {
        console.error("Firestore sync error:", e);
    }
}

function scheduleSync(reason = "update") {
    saveLocal();
    if (!auth.currentUser) return;   // signed-out: device only
    if (!cloudReady) return;         // never overwrite the cloud before its data has loaded
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => syncToCloud(reason), 250);
}

// Storage rule: signed-in users are saved ONLY to the cloud; signed-out users ONLY to this device.
function saveLocal() {
    if (auth.currentUser) return;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* storage full or blocked */ }
}

function hasLocalData() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return false;
        const s = normalizeState(JSON.parse(raw));
        return s.tasks.length > 0 || Object.keys(s.logs).length > 0;
    } catch {
        return false;
    }
}

// Adds device-only activities into the account copy. Cloud wins when both have the same day/task.
function mergeStates(cloudState, localState) {
    const out = normalizeState(cloudState);
    const known = new Set(out.tasks.map((t) => t.id));
    localState.tasks.forEach((t) => { if (!known.has(t.id)) out.tasks.push(t); });
    Object.entries(localState.logs).forEach(([dateKey, entries]) => {
        out.logs[dateKey] = { ...entries, ...(out.logs[dateKey] || {}) };
    });
    out.meta.updatedAt = now();
    return out;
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
        state = getDefaultState();
        await ref.set({ data: state, updatedAt: firebase.firestore.FieldValue.serverTimestamp(), reason: "first-save" }, { merge: true });
    }

    // Signed-in data lives only in the cloud, so the device copy is removed.
    localStorage.removeItem(STORAGE_KEY);
    cloudReady = true;
    setThemeOnDocument();
    renderTasks();
    if (isStatsVisible()) renderStats();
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
        renderTasks();
        if (isStatsVisible()) renderStats();
    });
}

/* ---------- Auth ---------- */

function ensureAuthLoadingUI() {
    if (document.getElementById("authLoadingScreen")) return;

    const style = document.createElement("style");
    style.id = "authLoadingStyles";
    style.textContent = `
        #authLoadingScreen {
            position: fixed;
            inset: 0;
            z-index: 99999;
            display: none;
            align-items: center;
            justify-content: center;
            flex-direction: column;
            gap: 14px;
            background: var(--bg, #0a0e0d);
            color: var(--text, #eef5f3);
            font-family: inherit;
            text-align: center;
            padding: 24px;
        }
        #authLoadingScreen.visible { display: flex; }
        #authLoadingScreen .auth-loading-spinner {
            width: 38px;
            height: 38px;
            border: 4px solid rgba(128, 128, 128, 0.25);
            border-top-color: var(--accent, #2dd4bf);
            border-radius: 50%;
            animation: authLoadingSpin 0.8s linear infinite;
        }
        #authLoadingScreen .auth-loading-message { font-size: 0.95rem; font-weight: 600; }
        @keyframes authLoadingSpin { to { transform: rotate(360deg); } }
    `;
    document.head.appendChild(style);

    const overlay = document.createElement("div");
    overlay.id = "authLoadingScreen";
    overlay.setAttribute("role", "status");
    overlay.setAttribute("aria-live", "polite");
    overlay.innerHTML = `
        <div class="auth-loading-spinner" aria-hidden="true"></div>
        <div class="auth-loading-message">Checking your Google account...</div>
    `;
    document.body.appendChild(overlay);
}

function showAuthLoading(message = "Loading your activities...") {
    ensureAuthLoadingUI();
    const overlay = document.getElementById("authLoadingScreen");
    const messageEl = overlay?.querySelector(".auth-loading-message");
    if (messageEl) messageEl.textContent = message;
    overlay?.classList.add("visible");
}

function hideAuthLoading() {
    document.getElementById("authLoadingScreen")?.classList.remove("visible");
}

function setAuthUI(user) {
    const loginBtn = document.getElementById("login-btn");
    const userInfo = document.getElementById("user-info");
    const userPic = document.getElementById("user-pic");
    const userName = document.getElementById("user-name");

    if (!loginBtn || !userInfo) return;
    if (user) {
        loginBtn.style.display = "none";
        userInfo.style.display = "flex";
        if (userName) userName.textContent = user.displayName || user.email || "Signed in";
        if (userPic) {
            if (user.photoURL) {
                userPic.src = user.photoURL;
                userPic.style.display = "block";
            } else {
                userPic.removeAttribute("src");
                userPic.style.display = "none";
            }
        }
    } else {
        loginBtn.style.display = "inline-flex";
        userInfo.style.display = "none";
    }
}

/* ---------- Landing (first visit, signed out, no data) ---------- */
function landingDismissed() {
    try { return localStorage.getItem(LANDING_KEY) === "1"; } catch { return false; }
}

function updateLanding() {
    const landing = document.getElementById("landingView");
    const app = document.getElementById("appView");
    if (!landing || !app) return;
    const showLanding = !auth.currentUser && !hasLocalData() && !landingDismissed();
    landing.hidden = !showLanding;
    app.hidden = showLanding;
    document.body.classList.toggle("landing-mode", showLanding);
}

window.startTracking = function () {
    try { localStorage.setItem(LANDING_KEY, "1"); } catch { /* ignore */ }
    updateLanding();
};

auth.onAuthStateChanged(async (user) => {
    setAuthUI(user);

    if (user) {
        showAuthLoading("Checking your Google account...");
        try {
            try { await user.reload(); } catch (error) { console.warn("Could not refresh user profile:", error); }
            setAuthUI(auth.currentUser || user);
            showAuthLoading("Loading your activities...");
            await withTimeout(loadFromCloud(auth.currentUser || user), 15000);
            listenToCloud(auth.currentUser || user);
            updateLanding();
            finishBoot();
        } catch (error) {
            console.error("Cloud load failed:", error);
            showBootError("Could not load your activities. Check your internet connection.");
        }
    } else {
        if (unsubscribeCloud) { unsubscribeCloud(); unsubscribeCloud = null; }
        cloudReady = false;
        state = loadLocal();
        setThemeOnDocument();
        renderTasks();
        if (isStatsVisible()) renderStats();
        updateLanding();
        finishBoot();
    }
});

window.handleLogin = async function () {
    showAuthLoading("Connecting to Google...");
    try {
        const provider = new firebase.auth.GoogleAuthProvider();
        provider.addScope("email");
        provider.addScope("profile");
        provider.setCustomParameters({ prompt: "select_account" });
        await auth.signInWithPopup(provider);
        // The auth-state listener loads cloud data and hides the screen.
    } catch (error) {
        console.error("Login error:", error);
        hideAuthLoading();
        if (error.code !== "auth/popup-closed-by-user") {
            showExportToast("Google sign-in failed. Please try again.", true);
        }
    }
};

window.handleLogout = async function () {
    try { localStorage.setItem(LANDING_KEY, "1"); } catch { /* ignore */ }
    await auth.signOut();
};

/* ---------- Views, Theme & Clock ---------- */
window.quickAdd = function (name) {
    const input = document.getElementById("tName");
    if (!input) return;
    input.value = name;
    input.focus();
    input.scrollIntoView({ block: "center", behavior: "smooth" });
};

window.switchView = function (view) {
    const isStats = view === "stats";

    ["tab-track", "tab-stats"].forEach((id) => {
        const btn = document.getElementById(id);
        if (!btn) return;
        const active = (id === "tab-stats") === isStats;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-selected", String(active));
    });
    ["btab-track", "btab-stats"].forEach((id) => {
        const btn = document.getElementById(id);
        if (!btn) return;
        btn.classList.toggle("active", (id === "btab-stats") === isStats);
    });

    const trackView = document.getElementById("trackView");
    const statsView = document.getElementById("statsView");
    if (trackView) trackView.hidden = isStats;
    if (statsView) statsView.hidden = !isStats;

    if (isStats) renderStats();
    window.scrollTo({ top: 0, behavior: "smooth" });
};

window.toggleTheme = function () {
    state.theme = state.theme === "dark" ? "light" : "dark";
    state.meta.updatedAt = now();
    setThemeOnDocument();
    saveLocal();
    scheduleSync("theme-toggle");
    if (isStatsVisible()) renderStats();   // repaint charts in the new palette
};

function startClock() {
    const tick = () => {
        const current = new Date();
        const timeEl = document.getElementById("liveTime");
        const dateEl = document.getElementById("liveDate");
        if (timeEl) timeEl.textContent = current.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true });
        if (dateEl) dateEl.textContent = current.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" }).toUpperCase();
    };
    tick();
    setInterval(tick, 1000);
}

/* ---------- Tasks & Category Filter ---------- */
window.setCategoryFilter = function (cat) {
    activeCategoryFilter = cat;
    document.querySelectorAll(".cat-chip[data-cat]").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.cat === cat);
    });
    renderTasks();
};

window.addTask = function () {
    const nameEl = document.getElementById("tName");
    const targetEl = document.getElementById("tTarget");
    const catEl = document.getElementById("tCategory");
    const dateKey = selectedDate();

    if (!nameEl || !targetEl) return;
    const name = String(nameEl.value || "").trim();
    const targetRaw = Number(targetEl.value);
    const target = Number.isFinite(targetRaw) && targetRaw > 0 ? Math.min(31, Math.floor(targetRaw)) : 30;
    const category = catEl ? catEl.value : "General";
    const month = monthKeyFromDateKey(dateKey);

    if (!name) { showExportToast("Enter an activity name first", true); nameEl.focus(); return; }

    state.tasks.push({ id: now(), name, target, category, month, createdAt: now(), updatedAt: now() });
    state.meta.updatedAt = now();

    nameEl.value = "";
    targetEl.value = "";

    renderTasks();
    if (isStatsVisible()) renderStats();
    scheduleSync("add-task");
};

window.toggleTask = function (id) {
    const date = selectedDate();
    const log = getTaskLogData(date, id);
    setTaskLogData(date, id, { completed: !log.completed });
    renderTasks();
    if (isStatsVisible()) renderStats();
    scheduleSync("toggle-task");
};

/* ---------- Edit / Delete Modals ---------- */
let editingTaskId = null;
let deletingTaskId = null;

window.openEditModal = function (id) {
    const task = state.tasks.find(t => t.id === id);
    if (!task) return;
    editingTaskId = id;

    const editName = document.getElementById("editName");
    const editTarget = document.getElementById("editTarget");
    const editCat = document.getElementById("editCategory");

    if (editName) editName.value = task.name || "";
    if (editTarget) editTarget.value = String(task.target || 30);
    if (editCat) editCat.value = task.category || "General";

    document.getElementById("editModal")?.classList.add("show");
    editName?.focus();
};

window.openDeleteModal = function (id) {
    const task = state.tasks.find(t => t.id === id);
    if (!task) return;
    deletingTaskId = id;
    document.getElementById("deleteModal")?.classList.add("show");
};

window.closeModals = function () {
    document.querySelectorAll(".modal-overlay").forEach((m) => m.classList.remove("show"));
    editingTaskId = null;
    deletingTaskId = null;
};

function handleSaveEdit() {
    if (editingTaskId == null) return;
    const task = state.tasks.find(t => t.id === editingTaskId);
    if (!task) return window.closeModals();

    const name = String(document.getElementById("editName")?.value || "").trim();
    const targetRaw = Number(document.getElementById("editTarget")?.value);
    const target = Number.isFinite(targetRaw) && targetRaw > 0 ? Math.min(31, Math.floor(targetRaw)) : task.target;
    const category = document.getElementById("editCategory")?.value || "General";

    if (!name) { showExportToast("Activity name cannot be empty", true); return; }

    task.name = name;
    task.target = target;
    task.category = category;
    task.updatedAt = now();
    state.meta.updatedAt = now();

    window.closeModals();
    renderTasks();
    if (isStatsVisible()) renderStats();
    scheduleSync("edit-task");
}

function purgeTaskFromLogs(taskId) {
    Object.keys(state.logs || {}).forEach((dateKey) => {
        if (taskId in state.logs[dateKey]) delete state.logs[dateKey][taskId];
        if (Object.keys(state.logs[dateKey]).length === 0) delete state.logs[dateKey];
    });
}

function handleConfirmDelete() {
    if (deletingTaskId == null) return;
    state.tasks = state.tasks.filter(t => t.id !== deletingTaskId);
    purgeTaskFromLogs(deletingTaskId);
    state.meta.updatedAt = now();
    window.closeModals();
    renderTasks();
    if (isStatsVisible()) renderStats();
    scheduleSync("delete-task");
}

/* ---------- Counts & Streaks ---------- */
function countTaskChecksInMonth(taskId, month) {
    let total = 0;
    Object.keys(state.logs || {}).forEach((dateKey) => {
        if (!dateKey.startsWith(month)) return;
        if (isEntryCompleted(state.logs[dateKey]?.[taskId])) total += 1;
    });
    return total;
}

const STREAK_FIRE = "\u{1F525}";   // ðŸ”¥

// Consecutive days this activity was ticked, counting back from today.
// If today is not ticked yet the run is counted up to yesterday, so a
// streak does not look broken early in the day.
function getTaskStreak(taskId) {
    let streak = 0;
    const cursor = new Date();
    cursor.setHours(0, 0, 0, 0);

    if (!getTaskLogData(todayKey(cursor), taskId).completed) {
        cursor.setDate(cursor.getDate() - 1);
    }
    while (getTaskLogData(todayKey(cursor), taskId).completed) {
        streak += 1;
        cursor.setDate(cursor.getDate() - 1);
    }
    return streak;
}

function streakBadgeHTML(streak, todayDone) {
    if (!streak || streak < 1) return "";
    const label = (streak === 1 ? "1-day streak" : `${streak}-day streak`)
        + (todayDone ? "" : " \u2014 not done yet today");
    const pending = todayDone ? "" : " streak-badge-pending";
    return `<span class="streak-badge${pending}" title="${label}" aria-label="${label}"><b>${streak}</b>${STREAK_FIRE}</span>`;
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

function tasksForMonthOf(dateKey) {
    const month = monthKeyFromDateKey(dateKey);
    return state.tasks.filter(t => t.month === month);
}

/* ---------- Rendering: dashboard, week strip, list ---------- */
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function dateFromKey(key) {
    const [y, m, d] = String(key).split("-").map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
}

function dateLabel(dateKey) {
    const d = dateFromKey(dateKey);
    const pretty = d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
    const t = todayKey();
    if (dateKey === t) return `Today Â· ${pretty}`;
    const y = new Date(); y.setHours(0, 0, 0, 0); y.setDate(y.getDate() - 1);
    if (dateKey === todayKey(y)) return `Yesterday Â· ${pretty}`;
    return pretty;
}

function renderDashboard(dateKey) {
    const tasks = tasksForMonthOf(dateKey);
    const month = monthKeyFromDateKey(dateKey);

    const done = tasks.filter(t => getTaskLogData(dateKey, t.id).completed).length;
    const total = tasks.length;
    const pct = total ? Math.round((done / total) * 100) : 0;

    const ring = document.getElementById("statRing");
    if (ring) {
        const C = 2 * Math.PI * 18;
        ring.style.strokeDasharray = String(C);
        ring.style.strokeDashoffset = String(C * (1 - pct / 100));
    }
    const ringText = document.getElementById("statRingText");
    if (ringText) ringText.textContent = `${done}/${total}`;

    const bestStreak = tasks.reduce((best, t) => Math.max(best, getTaskStreak(t.id)), 0);
    const streakEl = document.getElementById("statStreak");
    if (streakEl) streakEl.textContent = `${bestStreak} ${bestStreak === 1 ? "day" : "days"}`;

    const focusEl = document.getElementById("statFocus");
    if (focusEl) focusEl.textContent = `${Math.round(focusMinutesForDate(dateKey))} min`;

    const checks = tasks.reduce((s, t) => s + countTaskChecksInMonth(t.id, month), 0);
    const target = tasks.reduce((s, t) => s + Number(t.target || 0), 0);
    const monthEl = document.getElementById("statMonth");
    if (monthEl) monthEl.textContent = target > 0 ? `${Math.min(100, Math.round((checks / target) * 100))}%` : "â€”";

    // Greeting
    const hour = new Date().getHours();
    const greeting = hour < 5 ? "Good night" : hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
    const first = String(auth.currentUser?.displayName || "").trim().split(/\s+/)[0];
    const title = document.getElementById("greetTitle");
    if (title) title.textContent = first ? `${greeting}, ${first}` : greeting;
    const gDate = document.getElementById("greetDate");
    if (gDate) gDate.textContent = dateLabel(dateKey);
}

function renderWeekStrip(dateKey) {
    const el = document.getElementById("weekStrip");
    if (!el) return;

    const sel = dateFromKey(dateKey);
    const monday = new Date(sel);
    monday.setDate(sel.getDate() - ((sel.getDay() + 6) % 7)); // Monday first

    let html = "";
    for (let i = 0; i < 7; i += 1) {
        const day = new Date(monday);
        day.setDate(monday.getDate() + i);
        const key = todayKey(day);
        const tasks = tasksForMonthOf(key);
        const done = tasks.filter(t => getTaskLogData(key, t.id).completed).length;
        const ratio = tasks.length ? Math.round((done / tasks.length) * 100) : 0;
        const cls = ["week-day"];
        if (key === dateKey) cls.push("active");
        if (key === todayKey()) cls.push("today");
        const label = `${day.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" })}, ${done} of ${tasks.length} done`;
        html += `<button type="button" class="${cls.join(" ")}" onclick="setDate('${key}')" aria-label="${label}"${key === dateKey ? ' aria-current="date"' : ""}>
            <span class="wd-label">${day.toLocaleDateString("en-US", { weekday: "narrow" })}</span>
            <span class="wd-num">${day.getDate()}</span>
            <span class="wd-bar" aria-hidden="true"><i style="width:${ratio}%"></i></span>
        </button>`;
    }
    el.innerHTML = html;
}

window.setDate = function (key) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return;
    const cal = document.getElementById("calInput");
    if (cal) cal.value = key;
    window.refreshUI();
};

let activeTaskView = "incomplete";

function renderTasks() {
    const list = document.getElementById("taskList");
    if (!list) return;

    const date = selectedDate();
    const month = monthKeyFromDateKey(date);

    // Keep the dashboard and week strip in step with the selected day.
    renderDashboard(date);
    renderWeekStrip(date);

    // Incomplete / Done switch with live counts.
    let viewSwitch = document.getElementById("taskViewSwitch");
    if (!viewSwitch) {
        viewSwitch = document.createElement("div");
        viewSwitch.id = "taskViewSwitch";
        list.parentNode.insertBefore(viewSwitch, list);
    }

    let countableTasks = state.tasks.filter(task => task.month === month);
    if (activeCategoryFilter !== "All") {
        countableTasks = countableTasks.filter(task => (task.category || "General") === activeCategoryFilter);
    }

    const incompleteCount = countableTasks.filter(task => !getTaskLogData(date, task.id).completed).length;
    const doneCount = countableTasks.filter(task => getTaskLogData(date, task.id).completed).length;

    viewSwitch.innerHTML = `
        <div class="task-view-switch" role="tablist" aria-label="Activity status">
            <button type="button" role="tab" aria-selected="${activeTaskView === "incomplete"}"
                class="${activeTaskView === "incomplete" ? "active" : ""}"
                onclick="window.setTaskView('incomplete')">To do <span class="task-count">${incompleteCount}</span></button>
            <button type="button" role="tab" aria-selected="${activeTaskView === "done"}"
                class="${activeTaskView === "done" ? "active" : ""}"
                onclick="window.setTaskView('done')">Done <span class="task-count">${doneCount}</span></button>
        </div>
    `;

    // Keep the focus timer's activity dropdown updated.
    populateTimerSelect();

    // Activities for the selected month, category and view.
    let tasksForMonth = state.tasks.filter(task => task.month === month);
    if (activeCategoryFilter !== "All") {
        tasksForMonth = tasksForMonth.filter(task => (task.category || "General") === activeCategoryFilter);
    }
    tasksForMonth = tasksForMonth.filter(task => {
        const completed = !!getTaskLogData(date, task.id).completed;
        return activeTaskView === "done" ? completed : !completed;
    });
    // Longer monthly targets first; stable sort keeps the original order for ties.
    tasksForMonth.sort((a, b) => (Number(b.target) || 0) - (Number(a.target) || 0));

    list.innerHTML = "";

    // Nothing at all in this month yet: onboarding message.
    const monthTasks = state.tasks.filter(task => task.month === month);
    if (monthTasks.length === 0) {
        list.innerHTML = `
            <div class="card empty-state" style="grid-column: 1 / -1;">
                <div class="empty-icon" aria-hidden="true">ðŸŒ±</div>
                <h3>No activities for this month yet</h3>
                <p>Add one above with a monthly target â€” for example â€œRead 20 pagesâ€ for 20 days.</p>
            </div>`;
        return;
    }

    if (tasksForMonth.length === 0) {
        const allDone = activeTaskView === "incomplete"
            && monthTasks.every(task => getTaskLogData(date, task.id).completed);

        list.innerHTML = allDone
            ? `<div class="card empty-all-done" style="grid-column: 1 / -1;">
                <div class="empty-all-done-icon" aria-hidden="true">ðŸŽ‰</div>
                <div class="empty-all-done-title">You completed every activity for this day</div>
                <div class="empty-all-done-sub">Nothing left â€” they are all in the Done tab.</div>
            </div>`
            : `<div class="card empty-state" style="grid-column: 1 / -1;">
                <div class="empty-icon" aria-hidden="true">ðŸ”Ž</div>
                <h3>Nothing here</h3>
                <p>No activities match this filter for the selected day.</p>
            </div>`;
        return;
    }

    const [year, monthNumber] = date.split("-").map(Number);
    const daysInMonth = new Date(year, monthNumber, 0).getDate();

    tasksForMonth.forEach(task => {
        const log = getTaskLogData(date, task.id);
        const isChecked = log.completed;
        const monthChecks = countTaskChecksInMonth(task.id, month);
        const progress = task.target > 0 ? Math.min(100, Math.round((monthChecks / task.target) * 100)) : 0;
        const cat = task.category || "General";
        const streakHTML = streakBadgeHTML(getTaskStreak(task.id), isChecked);

        // Target covers the whole month and today is still unticked: nudge.
        const reminderHTML = (Number(task.target) >= daysInMonth && !isChecked)
            ? `<span class="activity-reminder">Due today</span>`
            : "";

        let logPills = "";
        if (log.durationMinutes) logPills += `<span class="time-pill">${log.durationMinutes} min</span>`;
        if (log.notes) logPills += `<span class="note-pill" title="${escapeHtml(log.notes)}">Note</span>`;

        const item = document.createElement("article");
        item.className = isChecked ? "item done" : "item";
        item.setAttribute("role", "listitem");
        item.innerHTML = `
            <button type="button" class="check" onclick="toggleTask(${Number(task.id)})"
                aria-pressed="${isChecked}" aria-label="${isChecked ? "Mark as not done" : "Mark as done"}: ${escapeHtml(task.name)}">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3.4"
                    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>
            </button>

            <h3 class="item-name" title="${escapeHtml(task.name)}">${escapeHtml(task.name)}</h3>
            <span class="cat-badge cat-${catClass(cat)}">${escapeHtml(cat)}</span>
            ${streakHTML}
            ${reminderHTML}
            ${logPills}

            <span class="item-progress-wrap">
                <span class="item-progress-text">${monthChecks}/${task.target} days</span>
                <span class="item-progress" role="progressbar" aria-label="Monthly progress"
                    aria-valuenow="${progress}" aria-valuemin="0" aria-valuemax="100">
                    <i style="width:${progress}%"></i>
                </span>
            </span>

            <span class="item-actions">
                <button type="button" class="icon-btn" onclick="openEditModal(${Number(task.id)})" title="Edit" aria-label="Edit ${escapeHtml(task.name)}">
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>
                </button>
                <button type="button" class="icon-btn danger" onclick="openDeleteModal(${Number(task.id)})" title="Delete" aria-label="Delete ${escapeHtml(task.name)}">
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6"/></svg>
                </button>
            </span>
        `;

        list.appendChild(item);
    });
}

window.setTaskView = function (view) {
    activeTaskView = view === "done" ? "done" : "incomplete";
    renderTasks();
};

window.refreshUI = function () {
    renderTasks();
    if (isStatsVisible()) renderStats();
};

/* ---------- Charts, Heatmap & Insights ---------- */
let lineChart = null, pieChart = null, categoryChart = null;

function destroyCharts() {
    if (lineChart) lineChart.destroy();
    if (pieChart) pieChart.destroy();
    if (categoryChart) categoryChart.destroy();
    lineChart = null; pieChart = null; categoryChart = null;
}

function applyChartTheme() {
    if (typeof Chart === "undefined") return;
    Chart.defaults.color = cssVar("--text-2", "#9db0ac");
    Chart.defaults.borderColor = cssVar("--border", "#22302d");
    Chart.defaults.font.family = cssVar("--font", "sans-serif");
    Chart.defaults.font.size = 11;
}

window.changeGraphRange = function (delta) {
    state.graphOffset = Number(state.graphOffset || 0) + (delta * 7);
    state.meta.updatedAt = now();
    saveLocal();
    renderStats();
    scheduleSync("graph-range");
};

function renderHeatmap() {
    const container = document.getElementById("heatmapContainer");
    if (!container) return;
    container.innerHTML = "";

    const end = new Date();
    end.setHours(0, 0, 0, 0);
    const start = new Date(end);
    start.setDate(start.getDate() - 364);
    start.setDate(start.getDate() - start.getDay()); // Align to the previous Sunday

    const grid = document.createElement("div");
    grid.className = "heatmap-grid";

    let current = new Date(start);
    while (current <= end) {
        const key = todayKey(current);
        const count = countCompletedTasksForDate(key);
        let lvl = 0;
        if (count >= 1 && count <= 2) lvl = 1;
        else if (count >= 3 && count <= 4) lvl = 2;
        else if (count >= 5 && count <= 6) lvl = 3;
        else if (count >= 7) lvl = 4;

        const tile = document.createElement("div");
        tile.className = `heatmap-tile lvl-${lvl}`;
        tile.title = `${key}: ${count} ${count === 1 ? "check" : "checks"}`;
        grid.appendChild(tile);
        current.setDate(current.getDate() + 1);
    }
    container.appendChild(grid);
}

function computeInsights() {
    const month = todayKey().slice(0, 7);
    const monthTasks = state.tasks.filter(t => t.month === month);

    const checks = monthTasks.reduce((s, t) => s + countTaskChecksInMonth(t.id, month), 0);
    const target = monthTasks.reduce((s, t) => s + Number(t.target || 0), 0);
    const rate = target > 0 ? Math.min(100, Math.round((checks / target) * 100)) : null;

    // Best weekday: average ticks on days that have a log entry.
    const wdTotal = [0, 0, 0, 0, 0, 0, 0];
    const wdDays = [0, 0, 0, 0, 0, 0, 0];
    Object.keys(state.logs || {}).forEach((key) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return;
        const wd = dateFromKey(key).getDay();
        wdTotal[wd] += countCompletedTasksForDate(key);
        wdDays[wd] += 1;
    });
    let bestWd = -1, bestWdAvg = 0;
    for (let i = 0; i < 7; i += 1) {
        const avg = wdDays[i] ? wdTotal[i] / wdDays[i] : 0;
        if (avg > bestWdAvg) { bestWdAvg = avg; bestWd = i; }
    }

    let topTask = null, topStreak = 0;
    state.tasks.forEach((t) => {
        const s = getTaskStreak(t.id);
        if (s > topStreak) { topStreak = s; topTask = t; }
    });

    let last30 = 0;
    const cursor = new Date();
    cursor.setHours(0, 0, 0, 0);
    for (let i = 0; i < 30; i += 1) {
        last30 += countCompletedTasksForDate(todayKey(cursor));
        cursor.setDate(cursor.getDate() - 1);
    }

    return {
        rate, checks, target,
        bestWd, bestWdAvg,
        topTask, topStreak,
        avg30: Math.round((last30 / 30) * 10) / 10
    };
}

function renderInsights() {
    const el = document.getElementById("insightsGrid");
    if (!el) return;
    const ins = computeInsights();

    const bestDayName = ins.bestWd >= 0 ? DAY_NAMES[ins.bestWd] : "â€”";
    const bestDaySub = ins.bestWdAvg > 0
        ? `${ins.bestWdAvg.toFixed(1)} ticks a day on average`
        : "no history yet";

    el.innerHTML = `
        <div class="insight-card">
            <div class="insight-label">Month completion</div>
            <div class="insight-value">${ins.rate === null ? "â€”" : ins.rate + "%"}</div>
            <div class="insight-sub">${ins.checks} of ${ins.target} check-ins</div>
        </div>
        <div class="insight-card">
            <div class="insight-label">Best weekday</div>
            <div class="insight-value">${bestDayName}</div>
            <div class="insight-sub">${bestDaySub}</div>
        </div>
        <div class="insight-card">
            <div class="insight-label">Top streak</div>
            <div class="insight-value">${ins.topStreak} ${ins.topStreak === 1 ? "day" : "days"}</div>
            <div class="insight-sub">${ins.topTask ? escapeHtml(ins.topTask.name) : "no streak yet"}</div>
        </div>
        <div class="insight-card">
            <div class="insight-label">30-day average</div>
            <div class="insight-value">${ins.avg30}</div>
            <div class="insight-sub">ticks per day</div>
        </div>
    `;
}

function renderStats() {
    const canvasLine = document.getElementById("lineChart");
    const canvasPie = document.getElementById("pieChart");
    if (!canvasLine || !canvasPie || typeof Chart === "undefined") return;

    destroyCharts();
    applyChartTheme();
    renderHeatmap();
    renderInsights();

    const accent = cssVar("--accent", "#2dd4bf");
    const success = cssVar("--success", "#34d399");
    const danger = cssVar("--danger", "#fb7185");
    const gridColor = cssVar("--border", "#22302d");
    const text2 = cssVar("--text-2", "#9db0ac");

    /* 7-day trend */
    const offset = Number(state.graphOffset || 0);
    const labels = [], values = [];
    const base = new Date();
    base.setHours(0, 0, 0, 0);
    base.setDate(base.getDate() + offset);

    for (let i = 6; i >= 0; i--) {
        const d = new Date(base);
        d.setDate(base.getDate() - i);
        const key = todayKey(d);
        labels.push(d.toLocaleDateString("en-US", { weekday: "short" }));
        values.push(countCompletedTasksForDate(key));
    }

    const rangeLabel = document.getElementById("rangeLabel");
    if (rangeLabel) {
        const startDate = new Date(base);
        startDate.setDate(base.getDate() - 6);
        rangeLabel.textContent = `${startDate.toLocaleDateString("en-IN", { day: "numeric", month: "short" })} â€” ${base.toLocaleDateString("en-IN", { day: "numeric", month: "short" })}`;
    }

    lineChart = new Chart(canvasLine.getContext("2d"), {
        type: "line",
        data: {
            labels,
            datasets: [{
                label: "Completed",
                data: values,
                borderColor: accent,
                backgroundColor: hexToRgba(accent, 0.16),
                borderWidth: 2.5,
                tension: 0.35,
                fill: true,
                pointRadius: 3,
                pointBackgroundColor: accent,
                pointBorderColor: accent
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
                y: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: gridColor } },
                x: { grid: { display: false } }
            }
        }
    });

    /* Completion on the selected day */
    const dateKey = selectedDate();
    const month = monthKeyFromDateKey(dateKey);
    const monthTasks = state.tasks.filter(task => task.month === month);
    const doneCount = monthTasks.filter(task => isEntryCompleted(state.logs?.[dateKey]?.[task.id])).length;
    const pendingCount = Math.max(0, monthTasks.length - doneCount);

    pieChart = new Chart(canvasPie.getContext("2d"), {
        type: "doughnut",
        data: {
            labels: ["Done", "Pending"],
            datasets: [{
                data: [doneCount, pendingCount],
                backgroundColor: [success, hexToRgba(text2, 0.22)],
                borderWidth: 0
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: "68%",
            plugins: { legend: { position: "bottom", labels: { boxWidth: 10, boxHeight: 10, usePointStyle: true } } }
        }
    });

    /* Deep work totals */
    let totalFocusMins = 0, sessions = 0;
    Object.keys(state.logs || {}).forEach(k => {
        if (!k.startsWith(month)) return;
        Object.values(state.logs[k]).forEach(log => {
            if (typeof log === "object" && log.durationMinutes) {
                totalFocusMins += Number(log.durationMinutes);
                sessions += 1;
            }
        });
    });
    const hrs = document.getElementById("totalFocusHours");
    if (hrs) hrs.textContent = `${(totalFocusMins / 60).toFixed(1)} hrs`;
    const sessionsEl = document.getElementById("totalFocusSessions");
    if (sessionsEl) sessionsEl.textContent = `${sessions} ${sessions === 1 ? "session" : "sessions"} logged`;

    /* Category split this month */
    const catCanvas = document.getElementById("categoryChart");
    if (catCanvas) {
        const cats = ["General", "Work", "Learning", "Health", "Personal"];
        const counts = cats.map(c => monthTasks
            .filter(t => (t.category || "General") === c)
            .reduce((s, t) => s + countTaskChecksInMonth(t.id, month), 0));
        const catColors = ["#9a958c", "#6d9ee8", "#b08be0", "#6cc070", "#e8b45a"];

        categoryChart = new Chart(catCanvas.getContext("2d"), {
            type: "bar",
            data: {
                labels: cats,
                datasets: [{ label: "Checks", data: counts, backgroundColor: catColors, borderRadius: 6, maxBarThickness: 26 }]
            },
            options: {
                indexAxis: "y",
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: {
                    x: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: gridColor } },
                    y: { grid: { display: false } }
                }
            }
        });
    }

    /* Monthly summary */
    const monthList = document.getElementById("monthList");
    if (monthList) {
        const months = [...new Set(state.tasks.map(t => t.month))].sort().reverse();
        monthList.innerHTML = "";
        if (months.length === 0) {
            monthList.innerHTML = `<div class="card empty-state"><div class="empty-icon" aria-hidden="true">ðŸ“…</div><h3>No months yet</h3><p>Add an activity and its month will appear here.</p></div>`;
        }
        months.forEach((m) => {
            const tasks = state.tasks.filter(t => t.month === m);
            const completed = tasks.reduce((sum, task) => sum + countTaskChecksInMonth(task.id, m), 0);
            const target = tasks.reduce((sum, task) => sum + Number(task.target || 0), 0);
            const button = document.createElement("button");
            button.type = "button";
            button.className = "month-summary-card";
            button.innerHTML = `<div class="month-summary-top"><div><div class="month-summary-name">${escapeHtml(m)}</div><div class="month-summary-sub">${tasks.length} ${tasks.length === 1 ? "activity" : "activities"}</div></div><div class="month-summary-score">${completed}/${target}</div></div>`;
            button.addEventListener("click", () => showMonthDetails(m));
            monthList.appendChild(button);
        });
    }
}

/* ---------- Month Summary Modal ---------- */
window.showMonthDetails = function (monthKey) {
    const modal = document.getElementById("monthDetailModal");
    const content = document.getElementById("monthModalContent");
    const tasks = state.tasks.filter(task => task.month === monthKey);
    document.getElementById("monthModalTitle").textContent = monthKey;
    content.innerHTML = tasks.length === 0
        ? `<div class="month-activity-card" style="text-align:center;">No activities.</div>`
        : "";

    tasks.forEach((task) => {
        const completed = countTaskChecksInMonth(task.id, monthKey);
        const target = task.target > 0 ? Math.floor(task.target) : 0;
        const progress = target > 0 ? Math.min(100, Math.round((completed / target) * 100)) : 0;
        const card = document.createElement("div");
        card.className = "month-activity-card";
        card.innerHTML = `
            <div class="month-activity-name">${escapeHtml(task.name)}</div>
            <div class="month-activity-meta">${completed}/${target} days this month</div>
            <div class="month-activity-bar"><i style="width:${progress}%"></i></div>`;
        content.appendChild(card);
    });
    modal.classList.add("show");
};

window.hideMonthModal = function () { document.getElementById("monthDetailModal")?.classList.remove("show"); };
window.closeMonthModal = function (event) { if (event.target.id === "monthDetailModal") hideMonthModal(); };

/* ---------- Focus Timer ---------- */
let timerInterval = null, timerSeconds = 25 * 60, isTimerRunning = false, currentPresetMinutes = 25;

window.setTimerPreset = function (mins, btn) {
    if (isTimerRunning) pauseTimer();
    currentPresetMinutes = Number(mins) || 0;
    timerSeconds = currentPresetMinutes * 60;
    updateTimerDisplay();
    document.querySelectorAll(".preset-btn").forEach((b) => b.classList.toggle("active", b === btn));
};

function updateTimerDisplay() {
    const display = document.getElementById("timerDisplay");
    if (!display) return;
    const m = Math.floor(timerSeconds / 60).toString().padStart(2, "0");
    const s = (timerSeconds % 60).toString().padStart(2, "0");
    display.textContent = `${m}:${s}`;
}

window.toggleTimer = function () { isTimerRunning ? pauseTimer() : startTimer(); };

function startTimer() {
    if (isTimerRunning) return;
    isTimerRunning = true;
    document.getElementById("timerToggleBtn").textContent = "Pause";
    document.getElementById("timerDisplay").classList.add("running");

    timerInterval = setInterval(() => {
        if (currentPresetMinutes > 0) {
            timerSeconds--;
            if (timerSeconds <= 0) {
                pauseTimer();
                timerSeconds = 0;
                updateTimerDisplay();
                showExportToast("Focus session complete â€” log it below");
                window.openSessionModalFromTimer();
                return;
            }
        } else {
            timerSeconds++; // Stopwatch
        }
        updateTimerDisplay();
    }, 1000);
}

function pauseTimer() {
    isTimerRunning = false;
    clearInterval(timerInterval);
    const btn = document.getElementById("timerToggleBtn");
    if (btn) btn.textContent = "Start focus";
    document.getElementById("timerDisplay")?.classList.remove("running");
}

window.resetTimer = function () {
    pauseTimer();
    timerSeconds = currentPresetMinutes * 60;
    updateTimerDisplay();
};

function populateTimerSelect() {
    const select = document.getElementById("timerTaskSelect");
    if (!select) return;
    const month = monthKeyFromDateKey(selectedDate());
    const currentVal = select.value;
    select.innerHTML = `<option value="">Select an activityâ€¦</option>`;
    state.tasks.filter(t => t.month === month).forEach(task => {
        const opt = document.createElement("option");
        opt.value = task.id;
        opt.textContent = `${task.name} Â· ${task.category || "General"}`;
        select.appendChild(opt);
    });
    select.value = currentVal;
}

window.openSessionModalFromTimer = function () {
    const taskId = document.getElementById("timerTaskSelect")?.value;
    if (!taskId) {
        showExportToast("Pick an activity from the dropdown first", true);
        return;
    }
    const minutesSpent = Math.max(1, Math.round((currentPresetMinutes > 0 ? (currentPresetMinutes * 60 - timerSeconds) : timerSeconds) / 60));
    window.openSessionModal(Number(taskId), minutesSpent);
};

window.openSessionModal = function (taskId, defaultMins = 0) {
    const date = selectedDate();
    const log = getTaskLogData(date, taskId);
    document.getElementById("sessionTaskId").value = taskId;
    document.getElementById("sessionDuration").value = defaultMins || log.durationMinutes || "";
    document.getElementById("sessionNotes").value = log.notes || "";
    document.getElementById("sessionModal").classList.add("show");
};

window.saveSessionModal = function () {
    const taskId = Number(document.getElementById("sessionTaskId").value);
    const mins = Number(document.getElementById("sessionDuration").value || 0);
    const notes = String(document.getElementById("sessionNotes").value || "").trim();
    const date = selectedDate();

    setTaskLogData(date, taskId, { completed: true, durationMinutes: mins, notes: notes });
    window.closeModals();
    renderTasks();
    if (isStatsVisible()) renderStats();
    scheduleSync("log-session");
};

/* ---------- Exports / Imports ---------- */
function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
}

let toastTimer = null;
function showExportToast(msg, isError = false) {
    let toast = document.getElementById("exportToast");
    if (!toast) {
        toast = document.createElement("div");
        toast.id = "exportToast";
        document.body.appendChild(toast);
    }
    toast.textContent = msg;
    toast.className = "export-toast" + (isError ? " export-toast-err" : "");
    toast.classList.add("show");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("show"), 3000);
}

window.openExportModal = () => document.getElementById("exportImportModal")?.classList.add("show");
window.closeExportModal = () => document.getElementById("exportImportModal")?.classList.remove("show");

window.exportJSON = function () {
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), version: 2, data: state }, null, 2)], { type: "application/json" });
    triggerDownload(blob, `track-backup-${todayKey()}.json`);
    showExportToast("JSON exported âœ“");
};

window.exportTXT = function () {
    const lines = ["TRACK â€” EXPORT", `Exported on : ${new Date().toLocaleString("en-IN")}`, `Total tasks : ${state.tasks.length}`, ""];
    const months = [...new Set(state.tasks.map(t => t.month))].sort().reverse();
    months.forEach(month => {
        lines.push(`â”â”â”â”  ${month}  â”â”â”â”`);
        state.tasks.filter(t => t.month === month).forEach(task => {
            const done = countTaskChecksInMonth(task.id, month);
            const pct = task.target > 0 ? Math.round((done / task.target) * 100) : 0;
            const filled = Math.round((pct / 100) * 20);
            const bar = "â–ˆ".repeat(filled) + "â–‘".repeat(20 - filled);
            lines.push(`  â€¢ ${task.name}\n    Progress : [${bar}] ${pct}%  (${done}/${task.target} days)`);
        });
        lines.push("");
    });
    const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
    triggerDownload(blob, `track-export-${todayKey()}.txt`);
    showExportToast("TXT exported âœ“");
};

window.exportCSV = function () {
    const rows = [["Month", "Category", "Task Name", "Target Days", "Days Completed", "Progress %", "Created At"]];
    state.tasks.forEach(task => {
        const done = countTaskChecksInMonth(task.id, task.month);
        const pct = task.target > 0 ? Math.round((done / task.target) * 100) : 0;
        rows.push([task.month, task.category || "General", `"${task.name.replace(/"/g, '""')}"`, task.target, done, pct, new Date(task.createdAt).toLocaleDateString("en-IN")]);
    });
    const blob = new Blob([rows.map(r => r.join(",")).join("\n")], { type: "text/csv;charset=utf-8" });
    triggerDownload(blob, `track-tasks-${todayKey()}.csv`);
    showExportToast("CSV exported âœ“");
};

window.exportPDF = function () {
    if (typeof window.jspdf === "undefined" || typeof window.jspdf.jsPDF === "undefined") {
        showExportToast("Loading PDF engineâ€¦");
        const s = document.createElement("script");
        s.src = "https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js";
        s.onload = () => buildAndDownloadPDF();
        s.onerror = () => showExportToast("PDF load failed â€” try again", true);
        document.head.appendChild(s);
        return;
    }
    buildAndDownloadPDF();
};

function buildAndDownloadPDF() {
    if (typeof window.jspdf === "undefined") return showExportToast("PDF engine not ready â€” try again", true);

    const doc = new window.jspdf.jsPDF();
    const W = doc.internal.pageSize.getWidth();
    const MARGIN = 18, COL = W - MARGIN * 2, accent = [13, 148, 136], success = [5, 150, 105], dimGrey = [120, 130, 150], dark = [20, 24, 32];
    let y = 20;

    doc.setFillColor(...accent); doc.rect(0, 0, W, 28, "F");
    doc.setFont("helvetica", "bold"); doc.setFontSize(16); doc.setTextColor(255, 255, 255); doc.text("Track", MARGIN, 13);
    doc.setFontSize(8); doc.setFont("helvetica", "normal"); doc.text("Exported: " + new Date().toLocaleString("en-IN"), W - MARGIN, 22, { align: "right" });

    y = 36;
    const months = [...new Set(state.tasks.map(t => t.month))].sort().reverse();
    months.forEach(month => {
        if (y > 260) { doc.addPage(); y = 20; }
        doc.setFont("helvetica", "bold"); doc.setFontSize(10); doc.setTextColor(...accent); doc.text(month, MARGIN, y);
        doc.setDrawColor(...accent); doc.setLineWidth(0.4); doc.line(MARGIN + 22, y - 1, MARGIN + COL, y - 1); y += 6;

        state.tasks.filter(t => t.month === month).forEach(task => {
            if (y > 270) { doc.addPage(); y = 20; }
            const done = countTaskChecksInMonth(task.id, month);
            const pct = task.target > 0 ? Math.min(100, Math.round((done / task.target) * 100)) : 0;
            doc.setFont("helvetica", "bold"); doc.setFontSize(9); doc.setTextColor(...dark); doc.text(`[${task.category || "Gen"}] ${task.name}`, MARGIN, y);
            doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(...dimGrey); doc.text(`${done}/${task.target} days  â€¢  ${pct}%`, W - MARGIN, y, { align: "right" });
            y += 4;
            doc.setFillColor(220, 226, 236); doc.roundedRect(MARGIN, y, COL, 3.5, 1.5, 1.5, "F");
            if (pct > 0) { doc.setFillColor(...success); doc.roundedRect(MARGIN, y, COL * (pct / 100), 3.5, 1.5, 1.5, "F"); }
            y += 8;
        });
        y += 4;
    });

    doc.save(`track-report-${todayKey()}.pdf`);
    showExportToast("PDF exported âœ“");
}

window.importJSON = function () {
    const fileInput = document.createElement("input");
    fileInput.type = "file"; fileInput.accept = ".json,application/json"; fileInput.style.display = "none";
    fileInput.onchange = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
            const parsed = JSON.parse(await file.text());
            const incoming = parsed.data || parsed;
            if (!incoming.tasks || !Array.isArray(incoming.tasks)) return showExportToast("Invalid file âœ—", true);
            const normalized = normalizeState(incoming);
            if (!window.confirm("Import tasks and logs? This will MERGE with current data.")) return;

            const existingIds = new Set(state.tasks.map(t => String(t.id)));
            const newTasks = normalized.tasks.filter(t => !existingIds.has(String(t.id)));
            state.tasks = [...state.tasks, ...newTasks];

            Object.keys(normalized.logs || {}).forEach(date => {
                if (!state.logs[date]) state.logs[date] = {};
                Object.assign(state.logs[date], normalized.logs[date]);
            });
            state.meta.updatedAt = Date.now();
            saveLocal(); scheduleSync("import-json"); renderTasks(); if (isStatsVisible()) renderStats();
            showExportToast(`Imported ${newTasks.length} new tasks âœ“`);
        } catch (err) {
            console.error("Import error:", err);
            showExportToast("Parse error âœ—", true);
        }
    };
    document.body.appendChild(fileInput); fileInput.click();
    setTimeout(() => fileInput.remove(), 5000);
};

/* ---------- Boot loader ---------- */
function withTimeout(promise, ms) {
    return Promise.race([
        promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error("Timed out")), ms))
    ]);
}

function finishBoot() {
    // First load waits for the minimum time; later sign-ins hide the loader straight away.
    const wait = bootFinished ? 0 : Math.max(0, BOOT_MIN_MS - (Date.now() - bootStartedAt));
    bootFinished = true;
    setTimeout(() => {
        hideAuthLoading();
        document.documentElement.classList.remove("booting");
    }, wait);
}

function showBootError(message) {
    showAuthLoading(message);
    const overlay = document.getElementById("authLoadingScreen");
    if (!overlay) return;
    overlay.querySelector(".auth-loading-spinner")?.remove();
    if (!overlay.querySelector(".boot-retry")) {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "boot-retry";
        retry.textContent = "Retry";
        retry.onclick = () => location.reload();
        overlay.appendChild(retry);
    }
}

/* ---------- Date navigation ---------- */
window.syncDateInputs = function (source) {
    const main = document.getElementById("calInput");
    if (main && source && source !== main) main.value = source.value;
    window.refreshUI();
};

window.shiftDate = function (days) {
    const calEl = document.getElementById("calInput");
    if (!calEl) return;
    const date = dateFromKey(calEl.value || todayKey());
    date.setDate(date.getDate() + days);
    calEl.value = todayKey(date);
    window.refreshUI();
};

/* ---------- Track assistant (Groq, through the Cloudflare Worker) ---------- */
const CHAT_ENDPOINT = "https://track.mohakchoubey.workers.dev/";
const CHAT_CATEGORIES = ["General", "Work", "Learning", "Health", "Personal"];
let chatHistory = [];         // in memory only: cleared on reload, never saved
let chatBusy = false;
const chatToolResults = {};   // tool_call_id -> what happened (set after confirm / cancel)
let chatRefMap = {};          // task_ref number shown to the assistant -> activity id
let pendingConfirms = [];     // confirmation cards waiting for the user

window.toggleChat = function () {
    const panel = document.getElementById("chatPanel");
    if (!panel) return;
    panel.hidden = !panel.hidden;
    document.getElementById("chatFab")?.setAttribute("aria-expanded", String(!panel.hidden));
    if (!panel.hidden) {
        if (!document.getElementById("chatLog").children.length) {
            addChatBubble("bot", "Hi! I can add activities, mark them done or not done, and delete them. I always ask before changing anything.");
        }
        document.getElementById("chatInput").focus();
    }
};

function addChatBubble(role, text) {
    const log = document.getElementById("chatLog");
    const el = document.createElement("div");
    el.className = "chat-msg chat-" + role;
    el.textContent = text;
    log.appendChild(el);
    log.scrollTop = log.scrollHeight;
    return el;
}

function validDateOr(value, fallback) {
    return /^\d{4}-\d{2}-\d{2}$/.test(value || "") ? value : fallback;
}

function viewingDate() {
    return validDateOr(document.getElementById("calInput")?.value, todayKey());
}

// The same activities the Tracking screen shows for the viewed month.
function chatVisibleTasks(date) {
    const month = monthKeyFromDateKey(date);
    return state.tasks.filter((t) => t.month === month);
}

// How many of the last `days` days (ending at endDateKey) were ticked for this activity.
function countTaskChecksInRange(taskId, endDateKey, days) {
    let total = 0;
    const cursor = dateFromKey(endDateKey);
    for (let i = 0; i < days; i += 1) {
        if (getTaskLogData(todayKey(cursor), taskId).completed) total += 1;
        cursor.setDate(cursor.getDate() - 1);
    }
    return total;
}

function buildChatContext() {
    const date = viewingDate();
    const month = monthKeyFromDateKey(date);
    const tasks = chatVisibleTasks(date);

    // Remember which number points to which activity, so a confirmed action hits the right one.
    chatRefMap = {};
    const lines = tasks.map((t, i) => {
        chatRefMap[i + 1] = t.id;
        const log = getTaskLogData(date, t.id);
        const streak = getTaskStreak(t.id);
        const monthChecks = countTaskChecksInMonth(t.id, month);
        const last7 = countTaskChecksInRange(t.id, date, 7);
        return `${i + 1}. ${t.name} (category: ${t.category}, target: ${t.target} days, ` +
            `${log.completed ? "done" : "NOT DONE"} on ${date}, ` +
            `streak ${streak} day${streak === 1 ? "" : "s"} ðŸ”¥, ` +
            `${monthChecks}/${t.target} days this month, ${last7}/7 in the last 7 days` +
            (log.durationMinutes ? `, ${log.durationMinutes} min logged on ${date}` : "") + ")";
    });

    const remaining = tasks.filter((t) => !getTaskLogData(date, t.id).completed).length;
    const doneCount = tasks.length - remaining;
    const donePercent = tasks.length ? Math.round((doneCount / tasks.length) * 100) : 0;
    const totalTarget = tasks.reduce((sum, t) => sum + (Number(t.target) || 0), 0);
    const monthChecksAll = tasks.reduce((sum, t) => sum + countTaskChecksInMonth(t.id, month), 0);
    const last7All = tasks.reduce((sum, t) => sum + countTaskChecksInRange(t.id, date, 7), 0);
    const bestStreak = tasks.reduce((best, t) => Math.max(best, getTaskStreak(t.id)), 0);

    return [
        `Today is ${todayKey()}. The user is viewing ${date}.`,
        `Only the activities for the month being viewed (${month}) are listed. ${tasks.length} in total, ${remaining} not done on ${date}.`,
        (lines.length ? "Activities (use the number as task_ref):\n" + lines.join("\n") : "There are no activities for this month."),
        `Day summary for ${date}: ${doneCount}/${tasks.length} done (${donePercent}%). Longest current streak: ${bestStreak} days.`,
        `Last 7 days: ${last7All} checks out of ${tasks.length * 7} possible. This month: ${monthChecksAll} checks against a combined target of ${totalTarget} days.`,
        `Deep work logged: ${focusMinutesForDate(date)} minutes on ${date}, ${focusMinutesForMonth(month)} minutes this month.`,
        "Streaks are shown on each activity card as a number with one flame, e.g. 6 ðŸ”¥, meaning 6 days in a row. A streak counts back from today; if today is not ticked yet it counts up to yesterday.",
        "If the user asks to mark, change or delete several or all activities, make one tool call for each matching activity. The app shows them as one confirmation."
    ].join("\n");
}

function buildRequestMessages() {
    const out = [];
    chatHistory.slice(-12).forEach((m) => {
        if (m.role === "assistant" && m.tool_calls) {
            out.push({ role: "assistant", content: m.content || null, tool_calls: m.tool_calls });
            m.tool_calls.forEach((call) => {
                out.push({
                    role: "tool",
                    tool_call_id: call.id,
                    content: chatToolResults[call.id] || "Not confirmed yet. Do not assume it happened."
                });
            });
        } else {
            out.push({ role: m.role, content: m.content });
        }
    });
    return out;
}

const CONFIRM_WORDS = /^\s*(i\s+)?(confirm|confirmed|yes|yep|yeah|ok|okay|do it|go ahead|haan|kar do)\s*[.!]?\s*$/i;

window.sendChat = async function (event) {
    event.preventDefault();
    if (chatBusy) return;
    const input = document.getElementById("chatInput");
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    addChatBubble("user", text);

    if (pendingConfirms.length && CONFIRM_WORDS.test(text)) {
        pendingConfirms[pendingConfirms.length - 1].finish(true);
        return;
    }
    chatHistory.push({ role: "user", content: text });

    chatBusy = true;
    try { await askAssistant(); } finally { chatBusy = false; }
};

async function askAssistant() {
    const thinking = addChatBubble("bot", "Thinkingâ€¦");
    try {
        const res = await fetch(CHAT_ENDPOINT, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ context: buildChatContext(), messages: buildRequestMessages() })
        });
        if (!res.ok) throw new Error("HTTP " + res.status);
        const { message } = await res.json();
        thinking.remove();

        const entry = { role: "assistant", content: message.content || "" };
        if (message.tool_calls?.length) entry.tool_calls = message.tool_calls;
        chatHistory.push(entry);

        if (message.content) addChatBubble("bot", message.content);
        renderProposals(message.tool_calls || []);
    } catch (err) {
        console.error("Assistant error:", err);
        thinking.textContent = "The assistant is unavailable right now. Your data is safe. Try again later.";
    }
}

// Turns a tool request into a question plus an action. Nothing runs until the user confirms.
function describeProposal(name, args) {
    if (name === "add_task") {
        const taskName = String(args.name || "").trim().slice(0, 60);
        if (!taskName) return null;
        const targetNum = Math.floor(Number(args.target));
        const target = Number.isFinite(targetNum) && targetNum >= 1 ? Math.min(targetNum, 31) : 30;
        const category = CHAT_CATEGORIES.includes(args.category) ? args.category : "General";
        const date = validDateOr(args.date, viewingDate());
        return {
            kind: "add", label: `${taskName} (${category}, target ${target} days)`, date,
            question: `Add "${taskName}" (${category}, target ${target} days) for ${date}?`,
            apply: () => { createTask(taskName, target, category, date); return `Added "${taskName}".`; }
        };
    }

    const taskId = chatRefMap[Number(args.task_ref)];
    const task = state.tasks.find((t) => t.id === taskId);
    if (!task) return null;
    const id = task.id;
    const date = validDateOr(args.date, viewingDate());

    if (name === "mark_done") {
        const completed = Boolean(args.completed);
        return {
            kind: completed ? "done" : "undone", label: task.name, date,
            question: `Mark "${task.name}" as ${completed ? "done" : "not done"} for ${date}?`,
            apply: () => {
                const t = state.tasks.find((x) => x.id === id);
                if (!t) return "That activity no longer exists.";
                setTaskLogData(date, id, { completed });
                finishChange("assistant-mark");
                return `Marked "${t.name}" ${completed ? "done" : "not done"} for ${date}.`;
            }
        };
    }

    if (name === "delete_task") {
        return {
            kind: "delete", label: task.name, date,
            question: `Delete "${task.name}" and all its history? This cannot be undone.`,
            apply: () => {
                const t = state.tasks.find((x) => x.id === id);
                if (!t) return "That activity no longer exists.";
                state.tasks = state.tasks.filter((x) => x.id !== id);
                purgeTaskFromLogs(id);
                finishChange("assistant-delete");
                return `Deleted "${t.name}".`;
            }
        };
    }
    return null;
}

function createTask(name, target, category, dateKey) {
    state.tasks.push({ id: now(), name, target, category, month: monthKeyFromDateKey(dateKey), createdAt: now(), updatedAt: now() });
    finishChange("assistant-add");
}

function finishChange(reason) {
    state.meta.updatedAt = now();
    renderTasks();
    if (isStatsVisible()) renderStats();
    scheduleSync(reason);
}

// Groups similar actions (e.g. "mark 13 activities done") into one card with one Confirm button.
function renderProposals(calls) {
    const groups = {};
    const order = [];
    calls.forEach((call) => {
        let args = {};
        try { args = JSON.parse(call.function?.arguments || "{}"); } catch { args = {}; }
        const proposal = describeProposal(call.function?.name, args);
        if (!proposal) {
            chatToolResults[call.id] = "Invalid or unknown request. Nothing was changed.";
            return;
        }
        const key = proposal.kind + "|" + proposal.date;
        if (!groups[key]) {
            groups[key] = { kind: proposal.kind, date: proposal.date, items: [], callIds: [] };
            order.push(key);
        }
        groups[key].items.push(proposal);
        groups[key].callIds.push(call.id);
    });
    order.forEach((key) => renderGroup(groups[key]));
}

function groupQuestion(g) {
    const n = g.items.length;
    if (n === 1) return g.items[0].question;
    const heads = {
        add: `Add ${n} activities for ${g.date}?`,
        done: `Mark ${n} activities as done for ${g.date}?`,
        undone: `Mark ${n} activities as not done for ${g.date}?`,
        delete: `Delete ${n} activities and all their history? This cannot be undone.`
    };
    return heads[g.kind] + "\n" + g.items.map((p) => "â€¢ " + p.label).join("\n");
}

function renderGroup(g) {
    const log = document.getElementById("chatLog");
    const card = document.createElement("div");
    card.className = "chat-msg chat-proposal";
    card.textContent = groupQuestion(g);

    const row = document.createElement("div");
    row.className = "chat-actions";
    const yes = document.createElement("button");
    yes.type = "button";
    yes.className = "m-btn m-btn-save";
    yes.textContent = "Confirm";
    const no = document.createElement("button");
    no.type = "button";
    no.className = "m-btn m-btn-cancel";
    no.textContent = "Cancel";
    row.append(yes, no);
    card.appendChild(row);
    log.appendChild(card);
    log.scrollTop = log.scrollHeight;

    let answered = false;
    const finish = (approved) => {
        if (answered) return;
        answered = true;
        pendingConfirms = pendingConfirms.filter((p) => p.finish !== finish);
        row.remove();

        const status = document.createElement("div");
        status.className = "chat-status";
        if (approved) {
            const results = g.items.map((p) => {
                try { return p.apply(); }
                catch (err) { console.error(err); return "Something went wrong."; }
            });
            const summary = g.items.length === 1 ? results[0] : `Updated ${g.items.length} activities.`;
            g.callIds.forEach((id) => { chatToolResults[id] = "User confirmed. Result: " + summary; });
            status.textContent = "âœ“ " + summary;
        } else {
            g.callIds.forEach((id) => { chatToolResults[id] = "User cancelled. Do not make this change."; });
            status.textContent = "Cancelled";
        }
        card.appendChild(status);
    };
    yes.onclick = () => finish(true);
    no.onclick = () => finish(false);
    pendingConfirms.push({ finish });
}

/* ---------- Delete all data & legal ---------- */
window.openDeleteAllModal = function () {
    const input = document.getElementById("deleteAllInput");
    if (input) input.value = "";
    document.getElementById("deleteAllModal")?.classList.add("show");
};

window.confirmDeleteAll = async function () {
    const typed = String(document.getElementById("deleteAllInput")?.value || "").trim();
    if (typed !== "DELETE") { showExportToast("Type DELETE in capital letters to confirm", true); return; }

    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    const user = auth.currentUser;
    if (user) {
        try {
            await db.collection("users").doc(user.uid).delete();
        } catch (err) {
            console.error("Delete failed:", err);
            return showExportToast("Could not delete your cloud data. Check your connection.", true);
        }
    }

    localStorage.removeItem(STORAGE_KEY);
    try { localStorage.setItem(LANDING_KEY, "1"); } catch { /* ignore */ }
    state = getDefaultState();
    window.closeModals();
    setThemeOnDocument();
    renderTasks();
    if (isStatsVisible()) renderStats();
    updateLanding();
    showExportToast("All data deleted");
};

window.openLegal = function () {
    document.getElementById("legalModal")?.classList.add("show");
};

/* ---------- Init & Bindings ---------- */
function bindModalButtons() {
    document.getElementById("saveEditBtn")?.addEventListener("click", handleSaveEdit);
    document.getElementById("confirmDelBtn")?.addEventListener("click", handleConfirmDelete);
    document.querySelectorAll(".modal-overlay").forEach(m => m.addEventListener("click", (e) => {
        if (e.target === m) window.closeModals();
    }));
    // Escape closes any open modal (month detail and export have their own close helpers).
    document.addEventListener("keydown", (e) => {
        if (e.key !== "Escape") return;
        const open = document.querySelector(".modal-overlay.show");
        if (!open) return;
        if (open.id === "monthDetailModal") hideMonthModal();
        else if (open.id === "exportImportModal") closeExportModal();
        else window.closeModals();
    });
    // Enter in the edit dialog saves.
    ["editName", "editTarget"].forEach((id) => {
        document.getElementById(id)?.addEventListener("keydown", (e) => {
            if (e.key === "Enter") handleSaveEdit();
        });
    });
}

document.addEventListener("DOMContentLoaded", () => {
    applyStoredTheme();
    ensureDateInputDefault();
    startClock();
    bindModalButtons();
    renderTasks();
});
