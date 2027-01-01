"use strict";

/* ================================================================
   Track v3 — Today page
   ================================================================ */

(function () {
  const $ = (id) => document.getElementById(id);
  const { todayKey, dateFromKey, monthKeyFromDateKey, escapeHtml, catClass } = Track;
  const STREAK_FIRE = "\u{1F525}";

  let activeView = "todo";        // todo | done
  let activeCat = "All";
  let query = "";
  let editingId = null;
  let deletingId = null;

  /* ---------- Timer state ---------- */
  let timerInterval = null, timerSeconds = 25 * 60, isTimerRunning = false, presetMinutes = 25;

  /* ---------- Date ---------- */
  function selectedDate() { return $("dayInput").value || todayKey(); }

  function setDate(key) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return;
    $("dayInput").value = key;
    render();
  }

  /* ---------- Summary ---------- */
  function renderSummary(date) {
    const month = monthKeyFromDateKey(date);
    const tasks = Track.tasksForMonth(month);
    const done = tasks.filter((t) => Track.getTaskLogData(date, t.id).completed).length;
    const total = tasks.length;
    const pct = total ? Math.round((done / total) * 100) : 0;

    const ring = $("statRing");
    const C = 2 * Math.PI * 18;
    if (ring) {
      ring.style.strokeDasharray = String(C);
      ring.style.strokeDashoffset = String(C * (1 - pct / 100));
    }
    $("statRingText").textContent = total ? `${pct}%` : "—";
    $("statDone").textContent = `${done}/${total}`;

    const best = tasks.reduce((b, t) => Math.max(b, Track.getTaskStreak(t.id)), 0);
    $("statStreak").textContent = `${best} ${best === 1 ? "day" : "days"}`;
    $("statFocus").textContent = `${Math.round(Track.focusMinutesForDate(date))} min`;

    const checks = tasks.reduce((s, t) => s + Track.countTaskChecksInMonth(t.id, month), 0);
    const target = tasks.reduce((s, t) => s + Number(t.target || 0), 0);
    $("statMonth").textContent = target > 0 ? `${Math.min(100, Math.round((checks / target) * 100))}%` : "—";

    // greeting
    const hour = new Date().getHours();
    const greeting = hour < 5 ? "Good night" : hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
    const first = String(Track.auth?.currentUser?.displayName || "").trim().split(/\s+/)[0];
    $("greetTitle").textContent = first ? `${greeting}, ${first}` : greeting;
    $("greetDate").textContent = Track.dateLabel(date);
  }

  /* ---------- Week strip ---------- */
  function renderWeek(date) {
    const el = $("weekStrip");
    const sel = dateFromKey(date);
    const monday = new Date(sel);
    monday.setDate(sel.getDate() - ((sel.getDay() + 6) % 7));

    let html = "";
    for (let i = 0; i < 7; i += 1) {
      const day = new Date(monday);
      day.setDate(monday.getDate() + i);
      const key = todayKey(day);
      const tasks = Track.tasksForMonth(monthKeyFromDateKey(key));
      const done = tasks.filter((t) => Track.getTaskLogData(key, t.id).completed).length;
      const ratio = tasks.length ? Math.round((done / tasks.length) * 100) : 0;
      const cls = ["week-day"];
      if (key === date) cls.push("active");
      if (key === todayKey()) cls.push("today");
      const label = `${day.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" })}, ${done} of ${tasks.length} done`;
      html += `<button type="button" class="${cls.join(" ")}" data-date="${key}" aria-label="${label}"${key === date ? ' aria-current="date"' : ""}>
        <span class="wd-label">${day.toLocaleDateString("en-US", { weekday: "narrow" })}</span>
        <span class="wd-num">${day.getDate()}</span>
        <span class="wd-bar" aria-hidden="true"><i style="width:${ratio}%"></i></span>
      </button>`;
    }
    el.innerHTML = html;
  }

  /* ---------- List ---------- */
  function streakBadge(streak, doneToday) {
    if (!streak || streak < 1) return "";
    const label = (streak === 1 ? "1-day streak" : `${streak}-day streak`) + (doneToday ? "" : " — not done yet today");
    return `<span class="streak-badge${doneToday ? "" : " streak-badge-pending"}" title="${label}" aria-label="${label}"><b>${streak}</b>${STREAK_FIRE}</span>`;
  }

  function renderList(date) {
    const list = $("taskList");
    const month = monthKeyFromDateKey(date);
    const monthTasks = Track.tasksForMonth(month);

    // filter (category + search) before counting the two tabs
    const filtered = monthTasks.filter((t) => {
      if (activeCat !== "All" && (t.category || "General") !== activeCat) return false;
      if (query && !t.name.toLowerCase().includes(query)) return false;
      return true;
    });
    const todoCount = filtered.filter((t) => !Track.getTaskLogData(date, t.id).completed).length;
    const doneCount = filtered.length - todoCount;

    $("taskViewSwitch").innerHTML = `
      <div class="task-view-switch" role="tablist" aria-label="Activity status">
        <button type="button" role="tab" aria-selected="${activeView === "todo"}" class="${activeView === "todo" ? "active" : ""}" data-view="todo">To do <span class="task-count">${todoCount}</span></button>
        <button type="button" role="tab" aria-selected="${activeView === "done"}" class="${activeView === "done" ? "active" : ""}" data-view="done">Done <span class="task-count">${doneCount}</span></button>
      </div>`;

    let rows = filtered.filter((t) => {
      const done = !!Track.getTaskLogData(date, t.id).completed;
      return activeView === "done" ? done : !done;
    });
    rows.sort((a, b) => (Number(b.target) || 0) - (Number(a.target) || 0));

    if (monthTasks.length === 0) {
      list.innerHTML = `<div class="card empty"><div class="empty-icon" aria-hidden="true">🌱</div>
        <h3>No activities for this month yet</h3>
        <p>Add one above with a monthly target — for example “Read 20 pages” for 20 days.</p></div>`;
      return;
    }

    if (rows.length === 0) {
      const allDone = activeView === "todo" && !query && activeCat === "All"
        && monthTasks.every((t) => Track.getTaskLogData(date, t.id).completed);
      list.innerHTML = allDone
        ? `<div class="card empty"><div class="empty-icon" aria-hidden="true">🎉</div>
            <h3>You completed every activity for this day</h3>
            <p>Nothing left — they are all in the Done tab.</p></div>`
        : `<div class="card empty"><div class="empty-icon" aria-hidden="true">🔎</div>
            <h3>Nothing here</h3><p>No activities match this filter for the selected day.</p></div>`;
      return;
    }

    const [year, monthNumber] = date.split("-").map(Number);
    const daysInMonth = new Date(year, monthNumber, 0).getDate();

    list.innerHTML = rows.map((task) => {
      const id = Number(task.id);
      const log = Track.getTaskLogData(date, id);
      const isChecked = log.completed;
      const checks = Track.countTaskChecksInMonth(id, month);
      const progress = task.target > 0 ? Math.min(100, Math.round((checks / task.target) * 100)) : 0;
      const cat = task.category || "General";
      const reminder = (Number(task.target) >= daysInMonth && !isChecked)
        ? `<span class="activity-reminder">Due today</span>` : "";
      const pills = (log.durationMinutes ? `<span class="time-pill">${log.durationMinutes} min</span>` : "")
        + (log.notes ? `<span class="note-pill" title="${escapeHtml(log.notes)}">Note</span>` : "");

      return `<article class="item${isChecked ? " done" : ""}" role="listitem">
        <button type="button" class="check" data-act="toggle" data-id="${id}" aria-pressed="${isChecked}"
          aria-label="${isChecked ? "Mark as not done" : "Mark as done"}: ${escapeHtml(task.name)}">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>
        </button>
        <h3 class="item-name" title="${escapeHtml(task.name)}">${escapeHtml(task.name)}</h3>
        <span class="cat-badge cat-${catClass(cat)}">${escapeHtml(cat)}</span>
        ${streakBadge(Track.getTaskStreak(id), isChecked)}
        ${reminder}${pills}
        <span class="item-progress-wrap">
          <span class="item-progress-text">${checks}/${task.target} days</span>
          <span class="item-progress" role="progressbar" aria-label="Monthly progress" aria-valuenow="${progress}" aria-valuemin="0" aria-valuemax="100"><i style="width:${progress}%"></i></span>
        </span>
        <span class="item-actions">
          <button type="button" class="icon-btn" data-act="edit" data-id="${id}" title="Edit" aria-label="Edit ${escapeHtml(task.name)}">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>
          </button>
          <button type="button" class="icon-btn danger" data-act="delete" data-id="${id}" title="Delete" aria-label="Delete ${escapeHtml(task.name)}">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6"/></svg>
          </button>
        </span>
      </article>`;
    }).join("");
  }

  /* ---------- Render all ---------- */
  function render() {
    const date = selectedDate();
    renderSummary(date);
    renderWeek(date);
    renderList(date);
    populateTimerSelect();
  }

  /* ---------- Timer ---------- */
  function populateTimerSelect() {
    const select = $("timerTaskSelect");
    if (!select) return;
    const month = monthKeyFromDateKey(selectedDate());
    const current = select.value;
    select.innerHTML = `<option value="">Focus on which activity…</option>`;
    Track.tasksForMonth(month).forEach((t) => {
      const opt = document.createElement("option");
      opt.value = t.id;
      opt.textContent = `${t.name} · ${t.category || "General"}`;
      select.appendChild(opt);
    });
    if ([...select.options].some((o) => o.value === current)) select.value = current;
  }

  function updateTimerDisplay() {
    const m = Math.floor(timerSeconds / 60).toString().padStart(2, "0");
    const s = (timerSeconds % 60).toString().padStart(2, "0");
    $("timerDisplay").textContent = `${m}:${s}`;
  }

  function startTimer() {
    if (isTimerRunning) return;
    isTimerRunning = true;
    $("timerToggleBtn").textContent = "Pause";
    $("timerDisplay").classList.add("running");
    timerInterval = setInterval(() => {
      if (presetMinutes > 0) {
        timerSeconds -= 1;
        if (timerSeconds <= 0) {
          pauseTimer();
          timerSeconds = 0;
          updateTimerDisplay();
          Track.toast("Focus session complete — log it now");
          openSessionFromTimer();
          return;
        }
      } else {
        timerSeconds += 1;
      }
      updateTimerDisplay();
    }, 1000);
  }

  function pauseTimer() {
    isTimerRunning = false;
    clearInterval(timerInterval);
    $("timerToggleBtn").textContent = "Start focus";
    $("timerDisplay").classList.remove("running");
  }

  function openSessionFromTimer() {
    const taskId = $("timerTaskSelect").value;
    if (!taskId) { Track.toast("Pick an activity from the dropdown first", true); return; }
    const spent = Math.max(1, Math.round((presetMinutes > 0 ? presetMinutes * 60 - timerSeconds : timerSeconds) / 60));
    openSession(Number(taskId), spent);
  }

  /* ---------- Modals ---------- */
  function openModal(id) { $(id).classList.add("show"); }
  function closeModals() { document.querySelectorAll(".modal.show").forEach((m) => m.classList.remove("show")); editingId = null; deletingId = null; }

  function openEdit(id) {
    const task = Track.state.tasks.find((t) => t.id === id);
    if (!task) return;
    editingId = id;
    $("editName").value = task.name || "";
    $("editTarget").value = String(task.target || 30);
    $("editCategory").value = task.category || "General";
    openModal("editModal");
    $("editName").focus();
  }

  function openDelete(id) {
    const task = Track.state.tasks.find((t) => t.id === id);
    if (!task) return;
    deletingId = id;
    $("deleteSub").textContent = `"${task.name}" and all of its logged history will be removed. This cannot be undone.`;
    openModal("deleteModal");
  }

  function openSession(taskId, minutes) {
    const date = selectedDate();
    const log = Track.getTaskLogData(date, taskId);
    const task = Track.state.tasks.find((t) => t.id === taskId);
    $("sessionSub").textContent = task
      ? `Record time spent on "${task.name}" for ${date}.`
      : "Record the time spent and a short note on what you finished.";
    $("sessionModal").dataset.taskId = String(taskId);
    $("sessionDuration").value = minutes || log.durationMinutes || "";
    $("sessionNotes").value = log.notes || "";
    openModal("sessionModal");
  }

  /* ---------- Wiring ---------- */
  function bind() {
    $("dayInput").addEventListener("change", () => { render(); if (window.TrackAssistant) TrackAssistant.setViewingDate(selectedDate); });
    $("prevDay").addEventListener("click", () => shiftDate(-1));
    $("nextDay").addEventListener("click", () => shiftDate(1));

    $("weekStrip").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-date]");
      if (btn) setDate(btn.dataset.date);
    });

    $("taskList").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-act]");
      if (!btn) return;
      const id = Number(btn.dataset.id);
      const act = btn.dataset.act;
      if (act === "toggle") Track.toggleTask(id, selectedDate());
      else if (act === "edit") openEdit(id);
      else if (act === "delete") openDelete(id);
    });

    $("taskViewSwitch").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-view]");
      if (!btn) return;
      activeView = btn.dataset.view === "done" ? "done" : "todo";
      render();
    });

    $("catFilterBar").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-cat]");
      if (!btn) return;
      activeCat = btn.dataset.cat;
      document.querySelectorAll("#catFilterBar .cat-chip").forEach((c) => c.classList.toggle("active", c.dataset.cat === activeCat));
      render();
    });

    $("searchInput").addEventListener("input", (e) => { query = e.target.value.trim().toLowerCase(); render(); });

    // add form
    const addNow = () => {
      const name = $("tName").value.trim();
      if (!name) { Track.toast("Enter an activity name first", true); $("tName").focus(); return; }
      Track.addTask({ name, target: $("tTarget").value, category: $("tCategory").value, dateKey: selectedDate() });
      $("tName").value = "";
      $("tTarget").value = "";
      $("tName").focus();
    };
    $("addBtn").addEventListener("click", addNow);
    ["tName", "tTarget"].forEach((id) => $(id).addEventListener("keydown", (e) => { if (e.key === "Enter") addNow(); }));
    $("chips").addEventListener("click", (e) => {
      const chip = e.target.closest("[data-quick]");
      if (!chip) return;
      $("tName").value = chip.dataset.quick;
      $("tName").focus();
    });

    // modals
    document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", closeModals));
    document.querySelectorAll(".modal").forEach((m) => m.addEventListener("click", (e) => { if (e.target === m) closeModals(); }));
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeModals();
      const tag = (e.target.tagName || "").toLowerCase();
      const typing = tag === "input" || tag === "textarea" || tag === "select";
      if (!typing && e.key === "/") { e.preventDefault(); $("searchInput").focus(); }
      if (!typing && e.key === "n") { e.preventDefault(); $("tName").focus(); }
    });

    $("saveEditBtn").addEventListener("click", () => {
      if (editingId == null) return;
      const name = $("editName").value.trim();
      if (!name) { Track.toast("Activity name cannot be empty", true); return; }
      Track.updateTask(editingId, { name, target: $("editTarget").value, category: $("editCategory").value });
      closeModals();
    });
    $("editName").addEventListener("keydown", (e) => { if (e.key === "Enter") $("saveEditBtn").click(); });

    $("confirmDeleteBtn").addEventListener("click", () => {
      if (deletingId == null) return;
      Track.deleteTask(deletingId);
      closeModals();
    });

    $("saveSessionBtn").addEventListener("click", () => {
      const taskId = Number($("sessionModal").dataset.taskId);
      Track.logSession(taskId, selectedDate(), $("sessionDuration").value, $("sessionNotes").value);
      closeModals();
    });

    // timer
    document.querySelectorAll(".preset-btn").forEach((b) => b.addEventListener("click", () => {
      pauseTimer();
      presetMinutes = Number(b.dataset.preset) || 0;
      timerSeconds = presetMinutes * 60;
      updateTimerDisplay();
      document.querySelectorAll(".preset-btn").forEach((x) => x.classList.toggle("active", x === b));
    }));
    $("timerToggleBtn").addEventListener("click", () => { isTimerRunning ? pauseTimer() : startTimer(); });
    $("timerReset").addEventListener("click", () => { pauseTimer(); timerSeconds = presetMinutes * 60; updateTimerDisplay(); });
    $("timerLog").addEventListener("click", openSessionFromTimer);
  }

  function shiftDate(days) {
    const d = dateFromKey(selectedDate());
    d.setDate(d.getDate() + days);
    setDate(todayKey(d));
  }

  /* ---------- Init ---------- */
  document.addEventListener("DOMContentLoaded", () => {
    // ?date=YYYY-MM-DD lets other pages open a specific day here
    const fromUrl = new URLSearchParams(location.search).get("date");
    $("dayInput").value = /^\d{4}-\d{2}-\d{2}$/.test(fromUrl || "") ? fromUrl : todayKey();
    bind();
    Track.onReady(() => {
      if (window.TrackAssistant) TrackAssistant.setViewingDate(selectedDate);
      render();
    });
    Track.onChange(render);
  });
})();
