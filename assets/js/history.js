"use strict";

/* ================================================================
   Track v3 — History page (month calendar + day detail)
   ================================================================ */

(function () {
  const $ = (id) => document.getElementById(id);
  const { todayKey, dateFromKey, monthKeyFromDateKey, escapeHtml } = Track;
  const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

  let viewMonth = todayKey().slice(0, 7);   // YYYY-MM
  let selectedDay = todayKey();

  function monthLabel(month) {
    const [y, m] = month.split("-").map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
  }

  function shiftMonth(delta) {
    const [y, m] = viewMonth.split("-").map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    viewMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    // keep the selected day inside the month being viewed
    if (selectedDay.slice(0, 7) !== viewMonth) {
      const today = todayKey();
      selectedDay = today.slice(0, 7) === viewMonth
        ? today
        : `${viewMonth}-01`;
    }
    render();
  }

  function dayStats(key) {
    const tasks = Track.tasksForMonth(monthKeyFromDateKey(key));
    const done = tasks.filter((t) => Track.getTaskLogData(key, t.id).completed).length;
    return { total: tasks.length, done };
  }

  function renderCalendar() {
    const [y, m] = viewMonth.split("-").map(Number);
    const first = new Date(y, m - 1, 1);
    const daysInMonth = new Date(y, m, 0).getDate();
    const lead = (first.getDay() + 6) % 7;   // Monday-first offset

    $("calTitle").textContent = monthLabel(viewMonth);

    let html = DOW.map((d) => `<div class="cal-dow" aria-hidden="true">${d}</div>`).join("");
    for (let i = 0; i < lead; i += 1) html += `<div class="cal-day empty-day" aria-hidden="true"></div>`;

    for (let d = 1; d <= daysInMonth; d += 1) {
      const key = `${viewMonth}-${String(d).padStart(2, "0")}`;
      const { total, done } = dayStats(key);
      const ratio = total ? done / total : 0;
      const filled = Math.round(ratio * 3);
      const dots = [0, 1, 2].map((i) => `<i class="${i < filled ? "on" : ""}"></i>`).join("");
      const cls = ["cal-day"];
      if (key === todayKey()) cls.push("today");
      if (key === selectedDay) cls.push("selected");
      const label = `${new Date(y, m - 1, d).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" })}, ${done} of ${total} done`;
      html += `<button type="button" class="${cls.join(" ")}" data-day="${key}" aria-label="${label}"${key === selectedDay ? ' aria-current="date"' : ""}>
        ${done ? `<span class="cal-count">${done}</span>` : ""}
        <span class="cal-num">${d}</span>
        <span class="cal-dots" aria-hidden="true">${dots}</span>
      </button>`;
    }

    $("calGrid").innerHTML = html;

    // month totals
    let activeDays = 0, totalChecks = 0, bestDay = null, bestCount = 0;
    for (let d = 1; d <= daysInMonth; d += 1) {
      const key = `${viewMonth}-${String(d).padStart(2, "0")}`;
      const c = Track.countCompletedTasksForDate(key);
      if (c > 0) activeDays += 1;
      totalChecks += c;
      if (c > bestCount) { bestCount = c; bestDay = d; }
    }
    const focus = Track.focusMinutesForMonth(viewMonth);
    $("monthStats").innerHTML = `
      <span>Active days <b>${activeDays}</b></span>
      <span>Checks <b>${totalChecks}</b></span>
      <span>Best day <b>${bestDay ? bestDay + " " + new Date(y, m - 1, 1).toLocaleDateString("en-IN", { month: "short" }) : "—"}</b></span>
      <span>Deep work <b>${(focus / 60).toFixed(1)} hrs</b></span>`;
  }

  function renderDay() {
    const key = selectedDay;
    const d = dateFromKey(key);
    const month = monthKeyFromDateKey(key);
    const tasks = Track.tasksForMonth(month);
    const done = tasks.filter((t) => Track.getTaskLogData(key, t.id).completed).length;
    const mins = Track.focusMinutesForDate(key);

    $("dayTitle").textContent = d.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" });
    $("daySub").innerHTML = tasks.length
      ? `${done} of ${tasks.length} done${mins ? ` · ${mins} min focus` : ""} · <a class="f-link" href="../today/?date=${key}">Open in Today</a>`
      : `<a class="f-link" href="../today/?date=${key}">Open in Today</a>`;

    if (!tasks.length) {
      $("dayList").innerHTML = `<div class="empty"><h3>No activities for this month</h3><p>Activities belong to the month they were created in.</p></div>`;
      return;
    }

    $("dayList").innerHTML = tasks.map((t) => {
      const log = Track.getTaskLogData(key, t.id);
      const cls = log.completed ? "day-row done" : "day-row missed";
      const minutes = log.durationMinutes ? `<span class="day-min">${log.durationMinutes} min</span>` : "";
      const notes = log.notes ? `<span class="day-min" title="${escapeHtml(log.notes)}">note</span>` : "";
      return `<div class="${cls}"><span class="dot" aria-hidden="true"></span>${escapeHtml(t.name)}${minutes}${notes}</div>`;
    }).join("");
  }

  function render() {
    renderCalendar();
    renderDay();
  }

  document.addEventListener("DOMContentLoaded", () => {
    $("calPrev").addEventListener("click", () => shiftMonth(-1));
    $("calNext").addEventListener("click", () => shiftMonth(1));
    $("calGrid").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-day]");
      if (!btn) return;
      selectedDay = btn.dataset.day;
      render();
    });
    Track.onReady(render);
    Track.onChange(render);
  });
})();
