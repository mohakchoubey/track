"use strict";

/* ================================================================
   Track v3 — Insights page
   ================================================================ */

(function () {
  const $ = (id) => document.getElementById(id);
  const { todayKey, dateFromKey, escapeHtml } = Track;
  const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const CAT_COLORS = ["#8a8f86", "#b06a34", "#a34d6a", "#2f8f5f", "#b08a1e"];

  let lineChart = null, pieChart = null, categoryChart = null;

  /* ---------- Helpers ---------- */
  function destroyCharts() {
    [lineChart, pieChart, categoryChart].forEach((c) => c && c.destroy());
    lineChart = pieChart = categoryChart = null;
  }

  function applyChartTheme() {
    if (typeof Chart === "undefined") return;
    Chart.defaults.color = Track.cssVar("--text-2", "#575b58");
    Chart.defaults.borderColor = Track.cssVar("--border", "#ded9c9");
    Chart.defaults.font.family = Track.cssVar("--font", "sans-serif");
    Chart.defaults.font.size = 11;
  }

  function countChecksInRange(taskId, endDateKey, days) {
    let total = 0;
    const cursor = dateFromKey(endDateKey);
    for (let i = 0; i < days; i += 1) {
      if (Track.getTaskLogData(todayKey(cursor), taskId).completed) total += 1;
      cursor.setDate(cursor.getDate() - 1);
    }
    return total;
  }

  /* ---------- Tiles ---------- */
  function computeTiles() {
    const month = todayKey().slice(0, 7);
    const monthTasks = Track.tasksForMonth(month);
    const checks = monthTasks.reduce((s, t) => s + Track.countTaskChecksInMonth(t.id, month), 0);
    const target = monthTasks.reduce((s, t) => s + Number(t.target || 0), 0);
    const rate = target > 0 ? Math.min(100, Math.round((checks / target) * 100)) : null;

    const wdTotal = [0, 0, 0, 0, 0, 0, 0];
    const wdDays = [0, 0, 0, 0, 0, 0, 0];
    Object.keys(Track.state.logs || {}).forEach((key) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return;
      const wd = dateFromKey(key).getDay();
      wdTotal[wd] += Track.countCompletedTasksForDate(key);
      wdDays[wd] += 1;
    });
    let bestWd = -1, bestAvg = 0;
    for (let i = 0; i < 7; i += 1) {
      const avg = wdDays[i] ? wdTotal[i] / wdDays[i] : 0;
      if (avg > bestAvg) { bestAvg = avg; bestWd = i; }
    }

    let topTask = null, topStreak = 0;
    Track.state.tasks.forEach((t) => {
      const s = Track.getTaskStreak(t.id);
      if (s > topStreak) { topStreak = s; topTask = t; }
    });

    let last30 = 0;
    const cursor = new Date();
    cursor.setHours(0, 0, 0, 0);
    for (let i = 0; i < 30; i += 1) {
      last30 += Track.countCompletedTasksForDate(todayKey(cursor));
      cursor.setDate(cursor.getDate() - 1);
    }

    return { rate, checks, target, bestWd, bestAvg, topTask, topStreak, avg30: Math.round((last30 / 30) * 10) / 10 };
  }

  function renderTiles() {
    const t = computeTiles();
    $("tiles").innerHTML = `
      <div class="tile">
        <div class="tile-label">Month completion</div>
        <div class="tile-value">${t.rate === null ? "—" : t.rate + "%"}</div>
        <div class="tile-sub">${t.checks} of ${t.target} check-ins</div>
      </div>
      <div class="tile">
        <div class="tile-label">Best weekday</div>
        <div class="tile-value">${t.bestWd >= 0 ? DAY_NAMES[t.bestWd] : "—"}</div>
        <div class="tile-sub">${t.bestAvg > 0 ? `${t.bestAvg.toFixed(1)} ticks a day on average` : "no history yet"}</div>
      </div>
      <div class="tile">
        <div class="tile-label">Top streak</div>
        <div class="tile-value">${t.topStreak} ${t.topStreak === 1 ? "day" : "days"}</div>
        <div class="tile-sub">${t.topTask ? escapeHtml(t.topTask.name) : "no streak yet"}</div>
      </div>
      <div class="tile">
        <div class="tile-label">30-day average</div>
        <div class="tile-value">${t.avg30}</div>
        <div class="tile-sub">ticks per day</div>
      </div>`;
  }

  /* ---------- Heatmap ---------- */
  function renderHeatmap() {
    const container = $("heatmapContainer");
    const end = new Date();
    end.setHours(0, 0, 0, 0);
    const start = new Date(end);
    start.setDate(start.getDate() - 364);
    start.setDate(start.getDate() - start.getDay());

    const grid = document.createElement("div");
    grid.className = "heatmap-grid";
    const cur = new Date(start);
    while (cur <= end) {
      const key = todayKey(cur);
      const count = Track.countCompletedTasksForDate(key);
      let lvl = 0;
      if (count >= 1 && count <= 2) lvl = 1;
      else if (count >= 3 && count <= 4) lvl = 2;
      else if (count >= 5 && count <= 6) lvl = 3;
      else if (count >= 7) lvl = 4;
      const tile = document.createElement("div");
      tile.className = `heatmap-tile lvl-${lvl}`;
      tile.title = `${key}: ${count} ${count === 1 ? "check" : "checks"}`;
      grid.appendChild(tile);
      cur.setDate(cur.getDate() + 1);
    }
    container.innerHTML = "";
    container.appendChild(grid);
  }

  /* ---------- Streaks ---------- */
  function renderStreaks() {
    const rows = Track.state.tasks
      .map((t) => ({ name: t.name, category: t.category || "General", streak: Track.getTaskStreak(t.id) }))
      .filter((r) => r.streak > 0)
      .sort((a, b) => b.streak - a.streak)
      .slice(0, 5);

    if (!rows.length) {
      $("streakList").innerHTML = `<div class="empty"><h3>No active streaks</h3><p>Tick an activity today to start one.</p></div>`;
      return;
    }
    $("streakList").innerHTML = rows.map((r, i) => `
      <div class="streak-row">
        <span class="rank">${i + 1}</span>
        <span>${escapeHtml(r.name)}</span>
        <span class="cat-badge cat-${Track.catClass(r.category)}">${escapeHtml(r.category)}</span>
        <span class="streak-val">${r.streak} \u{1F525}</span>
      </div>`).join("");
  }

  /* ---------- Monthly summary ---------- */
  function renderMonths() {
    const months = [...new Set(Track.state.tasks.map((t) => t.month))].sort().reverse();
    if (!months.length) {
      $("monthList").innerHTML = `<div class="empty"><h3>No months yet</h3><p>Add an activity and its month will appear here.</p></div>`;
      return;
    }
    $("monthList").innerHTML = months.map((m) => {
      const tasks = Track.state.tasks.filter((t) => t.month === m);
      const done = tasks.reduce((s, t) => s + Track.countTaskChecksInMonth(t.id, m), 0);
      const target = tasks.reduce((s, t) => s + Number(t.target || 0), 0);
      return `<button type="button" class="month-row" data-month="${m}">
        <span><span class="m-name">${escapeHtml(m)}</span><br><span class="m-sub">${tasks.length} ${tasks.length === 1 ? "activity" : "activities"}</span></span>
        <span class="m-score">${done}/${target}</span>
      </button>`;
    }).join("");
  }

  function showMonth(monthKey) {
    const tasks = Track.state.tasks.filter((t) => t.month === monthKey);
    $("monthModalTitle").textContent = monthKey;
    $("monthModalContent").innerHTML = tasks.map((t) => {
      const done = Track.countTaskChecksInMonth(t.id, monthKey);
      const target = Number(t.target) || 0;
      const pct = target > 0 ? Math.min(100, Math.round((done / target) * 100)) : 0;
      return `<div class="month-activity">
        <div class="day-row done" style="background:transparent;padding:0;">
          <span class="dot" aria-hidden="true"></span>${escapeHtml(t.name)}
          <span class="day-min">${done}/${target} days · ${pct}%</span>
        </div>
        <div class="item-progress" style="width:100%;margin-top:6px;"><i style="width:${pct}%"></i></div>
      </div>`;
    }).join("") || `<div class="empty"><p>No activities.</p></div>`;
    $("monthModal").classList.add("show");
  }

  /* ---------- Charts ---------- */
  // Chart.js is fetched on demand so the page paints before the CDN answers.
  let chartLoading = false;
  const chartQueue = [];
  function ensureChart() {
    if (typeof Chart !== "undefined") { renderCharts(); return; }
    chartQueue.push(renderCharts);
    if (chartLoading) return;
    chartLoading = true;
    const s = document.createElement("script");
    s.src = "https://cdn.jsdelivr.net/npm/chart.js";
    s.async = true;
    s.onload = () => { chartLoading = false; chartQueue.splice(0).forEach((fn) => fn()); };
    s.onerror = () => { chartLoading = false; chartQueue.length = 0; };
    document.head.appendChild(s);
  }

  function renderCharts() {
    const canvasLine = $("lineChart");
    const canvasPie = $("pieChart");
    if (!canvasLine || !canvasPie || typeof Chart === "undefined") return;

    destroyCharts();
    applyChartTheme();

    const accent = Track.cssVar("--accent", "#1f6b4f");
    const success = Track.cssVar("--success", "#2e8b57");
    const grid = Track.cssVar("--border", "#ded9c9");
    const text2 = Track.cssVar("--text-2", "#575b58");

    /* 7-day trend */
    const offset = Number(Track.state.graphOffset || 0);
    const labels = [], values = [];
    const base = new Date();
    base.setHours(0, 0, 0, 0);
    base.setDate(base.getDate() + offset);
    for (let i = 6; i >= 0; i -= 1) {
      const d = new Date(base);
      d.setDate(base.getDate() - i);
      labels.push(d.toLocaleDateString("en-US", { weekday: "short" }));
      values.push(Track.countCompletedTasksForDate(todayKey(d)));
    }
    const startDate = new Date(base);
    startDate.setDate(base.getDate() - 6);
    $("rangeLabel").textContent = `${startDate.toLocaleDateString("en-IN", { day: "numeric", month: "short" })} — ${base.toLocaleDateString("en-IN", { day: "numeric", month: "short" })}`;

    lineChart = new Chart(canvasLine.getContext("2d"), {
      type: "line",
      data: {
        labels,
        datasets: [{
          label: "Completed", data: values,
          borderColor: accent, backgroundColor: Track.hexToRgba(accent, 0.14),
          borderWidth: 2.5, tension: 0.35, fill: true,
          pointRadius: 3, pointBackgroundColor: accent, pointBorderColor: accent
        }]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: { y: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: grid } }, x: { grid: { display: false } } }
      }
    });

    /* Today's completion */
    const today = todayKey();
    const monthTasks = Track.tasksForMonth(today.slice(0, 7));
    const done = monthTasks.filter((t) => Track.getTaskLogData(today, t.id).completed).length;
    pieChart = new Chart(canvasPie.getContext("2d"), {
      type: "doughnut",
      data: {
        labels: ["Done", "Pending"],
        datasets: [{ data: [done, Math.max(0, monthTasks.length - done)], backgroundColor: [success, Track.hexToRgba(text2, 0.22)], borderWidth: 0 }]
      },
      options: {
        responsive: true, maintainAspectRatio: false, cutout: "68%",
        plugins: { legend: { position: "bottom", labels: { boxWidth: 10, boxHeight: 10, usePointStyle: true } } }
      }
    });

    /* Category split */
    const cats = Track.CATEGORIES;
    const counts = cats.map((c) => monthTasks
      .filter((t) => (t.category || "General") === c)
      .reduce((s, t) => s + Track.countTaskChecksInMonth(t.id, today.slice(0, 7)), 0));
    categoryChart = new Chart($("categoryChart").getContext("2d"), {
      type: "bar",
      data: { labels: cats, datasets: [{ label: "Checks", data: counts, backgroundColor: CAT_COLORS, borderRadius: 6, maxBarThickness: 26 }] },
      options: {
        indexAxis: "y", responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: { x: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: grid } }, y: { grid: { display: false } } }
      }
    });

    /* Deep work totals */
    let mins = 0, sessions = 0;
    Object.keys(Track.state.logs || {}).forEach((k) => {
      if (!k.startsWith(today.slice(0, 7))) return;
      Object.values(Track.state.logs[k]).forEach((log) => {
        if (log && typeof log === "object" && log.durationMinutes) {
          mins += Number(log.durationMinutes);
          sessions += 1;
        }
      });
    });
    $("totalFocusHours").textContent = `${(mins / 60).toFixed(1)} hrs`;
    $("totalFocusSessions").textContent = `${sessions} ${sessions === 1 ? "session" : "sessions"} logged`;
  }

  /* ---------- Render ---------- */
  function render() {
    renderTiles();
    renderHeatmap();
    renderStreaks();
    renderMonths();
    ensureChart();
  }

  document.addEventListener("DOMContentLoaded", () => {
    $("rangePrev").addEventListener("click", () => {
      Track.state.graphOffset = Number(Track.state.graphOffset || 0) - 7;
      Track.save("graph-range");
    });
    $("rangeNext").addEventListener("click", () => {
      Track.state.graphOffset = Number(Track.state.graphOffset || 0) + 7;
      Track.save("graph-range");
    });
    $("monthList").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-month]");
      if (btn) showMonth(btn.dataset.month);
    });
    $("monthModal").addEventListener("click", (e) => { if (e.target.id === "monthModal") $("monthModal").classList.remove("show"); });
    document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => $("monthModal").classList.remove("show")));
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("monthModal").classList.remove("show"); });

    Track.onReady(render);
    Track.onChange(render);
    Track.onTheme(ensureChart);
  });
})();
