"use strict";

/* ================================================================
   Track v3 — Settings page (theme, account, export/import, danger)
   ================================================================ */

(function () {
  const $ = (id) => document.getElementById(id);

  /* ---------- Download helper ---------- */
  function download(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
  }

  /* ---------- Exports ---------- */
  function exportJSON() {
    const payload = { exportedAt: new Date().toISOString(), version: 3, data: Track.state };
    download(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }), `track-backup-${Track.todayKey()}.json`);
    Track.toast("JSON exported ✓");
  }

  function exportTXT() {
    const lines = ["TRACK — EXPORT", `Exported on : ${new Date().toLocaleString("en-IN")}`, `Total tasks : ${Track.state.tasks.length}`, ""];
    const months = [...new Set(Track.state.tasks.map((t) => t.month))].sort().reverse();
    months.forEach((month) => {
      lines.push(`━━━━  ${month}  ━━━━`);
      Track.state.tasks.filter((t) => t.month === month).forEach((task) => {
        const done = Track.countTaskChecksInMonth(task.id, month);
        const pct = task.target > 0 ? Math.round((done / task.target) * 100) : 0;
        const filled = Math.round((pct / 100) * 20);
        const bar = "█".repeat(filled) + "░".repeat(20 - filled);
        lines.push(`  • ${task.name}\n    Progress : [${bar}] ${pct}%  (${done}/${task.target} days)`);
      });
      lines.push("");
    });
    download(new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" }), `track-export-${Track.todayKey()}.txt`);
    Track.toast("TXT exported ✓");
  }

  function exportCSV() {
    const rows = [["Month", "Category", "Task Name", "Target Days", "Days Completed", "Progress %", "Created At"]];
    Track.state.tasks.forEach((task) => {
      const done = Track.countTaskChecksInMonth(task.id, task.month);
      const pct = task.target > 0 ? Math.round((done / task.target) * 100) : 0;
      rows.push([task.month, task.category || "General", `"${task.name.replace(/"/g, '""')}"`, task.target, done, pct, new Date(task.createdAt).toLocaleDateString("en-IN")]);
    });
    download(new Blob([rows.map((r) => r.join(",")).join("\n")], { type: "text/csv;charset=utf-8" }), `track-tasks-${Track.todayKey()}.csv`);
    Track.toast("CSV exported ✓");
  }

  function exportPDF() {
    if (typeof window.jspdf === "undefined" || typeof window.jspdf.jsPDF === "undefined") {
      Track.toast("Loading PDF engine…");
      const s = document.createElement("script");
      s.src = "https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js";
      s.onload = buildPDF;
      s.onerror = () => Track.toast("PDF load failed — try again", true);
      document.head.appendChild(s);
      return;
    }
    buildPDF();
  }

  function buildPDF() {
    if (typeof window.jspdf === "undefined") return Track.toast("PDF engine not ready — try again", true);
    const doc = new window.jspdf.jsPDF();
    const W = doc.internal.pageSize.getWidth();
    const MARGIN = 18, COL = W - MARGIN * 2, accent = [37, 71, 208], success = [31, 138, 76], dimGrey = [120, 130, 150], dark = [20, 24, 32];
    let y = 20;

    doc.setFillColor(...accent); doc.rect(0, 0, W, 28, "F");
    doc.setFont("helvetica", "bold"); doc.setFontSize(16); doc.setTextColor(255, 255, 255); doc.text("Track", MARGIN, 13);
    doc.setFontSize(8); doc.setFont("helvetica", "normal"); doc.text("Exported: " + new Date().toLocaleString("en-IN"), W - MARGIN, 22, { align: "right" });

    y = 36;
    const months = [...new Set(Track.state.tasks.map((t) => t.month))].sort().reverse();
    months.forEach((month) => {
      if (y > 260) { doc.addPage(); y = 20; }
      doc.setFont("helvetica", "bold"); doc.setFontSize(10); doc.setTextColor(...accent); doc.text(month, MARGIN, y);
      doc.setDrawColor(...accent); doc.setLineWidth(0.4); doc.line(MARGIN + 22, y - 1, MARGIN + COL, y - 1); y += 6;

      Track.state.tasks.filter((t) => t.month === month).forEach((task) => {
        if (y > 270) { doc.addPage(); y = 20; }
        const done = Track.countTaskChecksInMonth(task.id, month);
        const pct = task.target > 0 ? Math.min(100, Math.round((done / task.target) * 100)) : 0;
        doc.setFont("helvetica", "bold"); doc.setFontSize(9); doc.setTextColor(...dark); doc.text(`[${task.category || "Gen"}] ${task.name}`, MARGIN, y);
        doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(...dimGrey); doc.text(`${done}/${task.target} days  •  ${pct}%`, W - MARGIN, y, { align: "right" });
        y += 4;
        doc.setFillColor(220, 226, 236); doc.roundedRect(MARGIN, y, COL, 3.5, 1.5, 1.5, "F");
        if (pct > 0) { doc.setFillColor(...success); doc.roundedRect(MARGIN, y, COL * (pct / 100), 3.5, 1.5, 1.5, "F"); }
        y += 8;
      });
      y += 4;
    });

    doc.save(`track-report-${Track.todayKey()}.pdf`);
    Track.toast("PDF exported ✓");
  }

  /* ---------- Import ---------- */
  function importJSON() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.style.display = "none";
    input.onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        const incoming = parsed.data || parsed;
        if (!incoming.tasks || !Array.isArray(incoming.tasks)) return Track.toast("Invalid file ✗", true);
        const normalized = Track.normalizeState(incoming);
        if (!window.confirm("Import tasks and logs? This will MERGE with current data.")) return;

        const existing = new Set(Track.state.tasks.map((t) => String(t.id)));
        const fresh = normalized.tasks.filter((t) => !existing.has(String(t.id)));
        Track.state.tasks = [...Track.state.tasks, ...fresh];
        Object.keys(normalized.logs || {}).forEach((date) => {
          if (!Track.state.logs[date]) Track.state.logs[date] = {};
          Object.assign(Track.state.logs[date], normalized.logs[date]);
        });
        Track.state.meta.updatedAt = Date.now();
        Track.save("import-json");
        Track.toast(`Imported ${fresh.length} new tasks ✓`);
      } catch (err) {
        console.error("Import error:", err);
        Track.toast("Parse error ✗", true);
      }
    };
    document.body.appendChild(input);
    input.click();
    setTimeout(() => input.remove(), 5000);
  }

  /* ---------- Delete all ---------- */
  async function confirmDeleteAll() {
    const typed = String($("deleteAllInput").value || "").trim();
    if (typed !== "DELETE") { Track.toast("Type DELETE in capital letters to confirm", true); return; }
    const user = Track.auth?.currentUser;
    if (user) {
      try {
        await Track.db.collection("users").doc(user.uid).delete();
      } catch (err) {
        console.error("Delete failed:", err);
        return Track.toast("Could not delete your cloud data. Check your connection.", true);
      }
    }
    try { localStorage.removeItem(Track.STORAGE_KEY); } catch { /* ignore */ }
    Track.state = Track.defaultState();
    Track.setThemeOnDocument();
    Track.refresh();
    closeModals();
    Track.toast("All data deleted");
  }

  /* ---------- Modals ---------- */
  function openModal(id) { $(id).classList.add("show"); }
  function closeModals() { document.querySelectorAll(".modal.show").forEach((m) => m.classList.remove("show")); }

  /* ---------- Theme + account rows ---------- */
  function updateThemeRow() {
    $("themeSub").textContent = Track.state.theme === "dark" ? "Dark" : "Light";
  }

  function updateAccountRow() {
    const user = Track.auth?.currentUser;
    const wrap = $("accountBtnWrap");
    if (user) {
      $("accountTitle").textContent = user.displayName || user.email || "Signed in";
      $("accountSub").textContent = user.email || "Cloud sync is on";
      wrap.innerHTML = `<button type="button" class="btn btn-ghost btn-small" id="signOutBtn">Sign out</button>`;
      $("signOutBtn").addEventListener("click", () => Track.signOut());
    } else {
      $("accountTitle").textContent = "Not signed in";
      $("accountSub").textContent = "Your data stays in this browser only.";
      wrap.innerHTML = `<button type="button" class="btn btn-soft btn-small" id="signInBtn">Sign in with Google</button>`;
      $("signInBtn").addEventListener("click", () => Track.signIn());
    }
  }

  /* ---------- Init ---------- */
  document.addEventListener("DOMContentLoaded", () => {
    $("themeBtn").addEventListener("click", () => { Track.toggleTheme(); updateThemeRow(); });
    $("expJson").addEventListener("click", exportJSON);
    $("expTxt").addEventListener("click", exportTXT);
    $("expCsv").addEventListener("click", exportCSV);
    $("expPdf").addEventListener("click", exportPDF);
    $("impJson").addEventListener("click", importJSON);
    $("deleteAllBtn").addEventListener("click", () => { $("deleteAllInput").value = ""; openModal("deleteAllModal"); });
    $("confirmDeleteAll").addEventListener("click", confirmDeleteAll);
    $("legalBtn").addEventListener("click", () => openModal("legalModal"));
    document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", closeModals));
    document.querySelectorAll(".modal").forEach((m) => m.addEventListener("click", (e) => { if (e.target === m) closeModals(); }));
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModals(); });

    Track.onReady(() => { updateThemeRow(); updateAccountRow(); });
    Track.onChange(() => { updateThemeRow(); updateAccountRow(); });
    Track.onTheme(updateThemeRow);
  });
})();
