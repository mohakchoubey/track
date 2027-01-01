"use strict";

/* ================================================================
   Track v3 — assistant widget (shared by every app page)
   Talks to the Cloudflare Worker relay, which holds the Groq key.
   The model can only PROPOSE changes; the user confirms each one.
   ================================================================ */

const TrackAssistant = (function () {
  const CHAT_ENDPOINT = "https://track.mohakchoubey.workers.dev/";
  const CATEGORIES = ["General", "Work", "Learning", "Health", "Personal"];
  const SUGGESTIONS = [
    "How am I doing today?",
    "What should I focus on?",
    "Mark all done for today",
    "Add a new activity"
  ];

  let chatHistory = [];        // in memory only: cleared on reload, never saved
  let chatBusy = false;
  const toolResults = {};      // tool_call_id -> outcome after confirm / cancel
  let refMap = {};             // task_ref number shown to the model -> activity id
  let pendingConfirms = [];
  let getViewingDate = () => Track.todayKey();

  function viewingDate() {
    return Track.validDateOr(getViewingDate(), Track.todayKey());
  }

  /* ---------- UI ---------- */
  function buildUI() {
    const fab = document.createElement("button");
    fab.type = "button";
    fab.id = "chatFab";
    fab.className = "chat-fab";
    fab.setAttribute("aria-controls", "chatPanel");
    fab.setAttribute("aria-expanded", "false");
    fab.innerHTML = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-8 8H5l-2 2V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8z"/></svg> Ask Track`;
    fab.addEventListener("click", toggleChat);
    document.body.appendChild(fab);

    const panel = document.createElement("section");
    panel.id = "chatPanel";
    panel.className = "chat-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Track assistant");
    panel.hidden = true;
    panel.innerHTML = `
      <div class="chat-head">
        <span>Track assistant</span>
        <button type="button" class="modal-close" id="chatClose" aria-label="Close assistant">×</button>
      </div>
      <div id="chatLog" class="chat-log" aria-live="polite"></div>
      <div class="chat-suggestions" id="chatSuggestions"></div>
      <p class="chat-note">Activity names and today's status are sent to the AI to answer you. Nothing changes until you confirm.</p>
      <form id="chatForm" class="chat-form">
        <input id="chatInput" type="text" placeholder="e.g. Add gym for today under Health" autocomplete="off" maxlength="500" aria-label="Message">
        <button type="submit" class="btn btn-primary btn-small">Send</button>
      </form>`;
    document.body.appendChild(panel);

    panel.querySelector("#chatClose").addEventListener("click", toggleChat);
    panel.querySelector("#chatForm").addEventListener("submit", sendChat);

    const sug = panel.querySelector("#chatSuggestions");
    SUGGESTIONS.forEach((text) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = text;
      b.addEventListener("click", () => {
        const input = document.getElementById("chatInput");
        input.value = text;
        input.focus();
      });
      sug.appendChild(b);
    });
  }

  function toggleChat() {
    const panel = document.getElementById("chatPanel");
    if (!panel) return;
    panel.hidden = !panel.hidden;
    document.getElementById("chatFab")?.setAttribute("aria-expanded", String(!panel.hidden));
    if (!panel.hidden) {
      if (!document.getElementById("chatLog").children.length) {
        addBubble("bot", "Hi! I can add activities, mark them done or not done, edit or delete them, log deep-work time, and explain your stats. I always ask before changing anything.");
      }
      document.getElementById("chatInput").focus();
    }
  }

  function addBubble(role, text) {
    const log = document.getElementById("chatLog");
    const el = document.createElement("div");
    el.className = "chat-msg chat-" + role;
    el.textContent = text;
    log.appendChild(el);
    log.scrollTop = log.scrollHeight;
    return el;
  }

  /* ---------- Context ---------- */
  function countChecksInRange(taskId, endDateKey, days) {
    let total = 0;
    const cursor = Track.dateFromKey(endDateKey);
    for (let i = 0; i < days; i += 1) {
      if (Track.getTaskLogData(Track.todayKey(cursor), taskId).completed) total += 1;
      cursor.setDate(cursor.getDate() - 1);
    }
    return total;
  }

  function buildContext() {
    const date = viewingDate();
    const month = Track.monthKeyFromDateKey(date);
    const tasks = Track.tasksForMonth(month);
    const state = Track.state;

    refMap = {};
    const lines = tasks.map((t, i) => {
      refMap[i + 1] = t.id;
      const log = Track.getTaskLogData(date, t.id);
      const streak = Track.getTaskStreak(t.id);
      const monthChecks = Track.countTaskChecksInMonth(t.id, month);
      const last7 = countChecksInRange(t.id, date, 7);
      return `${i + 1}. ${t.name} (category: ${t.category}, target: ${t.target} days, ` +
        `${log.completed ? "done" : "NOT DONE"} on ${date}, ` +
        `streak ${streak} day${streak === 1 ? "" : "s"} 🔥, ` +
        `${monthChecks}/${t.target} days this month, ${last7}/7 in the last 7 days` +
        (log.durationMinutes ? `, ${log.durationMinutes} min logged on ${date}` : "") + ")";
    });

    const remaining = tasks.filter((t) => !Track.getTaskLogData(date, t.id).completed).length;
    const doneCount = tasks.length - remaining;
    const donePercent = tasks.length ? Math.round((doneCount / tasks.length) * 100) : 0;
    const totalTarget = tasks.reduce((sum, t) => sum + (Number(t.target) || 0), 0);
    const monthChecksAll = tasks.reduce((sum, t) => sum + Track.countTaskChecksInMonth(t.id, month), 0);
    const last7All = tasks.reduce((sum, t) => sum + countChecksInRange(t.id, date, 7), 0);
    const bestStreak = tasks.reduce((best, t) => Math.max(best, Track.getTaskStreak(t.id)), 0);
    const page = document.body.dataset.page || "today";

    return [
      `Today is ${Track.todayKey()}. The user is viewing ${date} (month ${month}). They are on the "${page}" page.`,
      `Only the activities for the month being viewed (${month}) are listed. ${tasks.length} in total, ${remaining} not done on ${date}.`,
      (lines.length ? "Activities (use the number as task_ref):\n" + lines.join("\n") : "There are no activities for this month."),
      `Day summary for ${date}: ${doneCount}/${tasks.length} done (${donePercent}%). Longest current streak: ${bestStreak} days.`,
      `Last 7 days: ${last7All} checks out of ${tasks.length * 7} possible. This month: ${monthChecksAll} checks against a combined target of ${totalTarget} days.`,
      `Deep work logged: ${Track.focusMinutesForDate(date)} minutes on ${date}, ${Track.focusMinutesForMonth(month)} minutes this month.`,
      "Streaks are shown on each activity card as a number with one flame, e.g. 6 🔥, meaning 6 days in a row. A streak counts back from today; if today is not ticked yet it counts up to yesterday.",
      "If the user asks to mark, change or delete several or all activities, make one tool call for each matching activity. The app shows them as one confirmation."
    ].join("\n");
  }

  function buildMessages() {
    const out = [];
    chatHistory.slice(-12).forEach((m) => {
      if (m.role === "assistant" && m.tool_calls) {
        out.push({ role: "assistant", content: m.content || null, tool_calls: m.tool_calls });
        m.tool_calls.forEach((call) => {
          out.push({
            role: "tool",
            tool_call_id: call.id,
            content: toolResults[call.id] || "Not confirmed yet. Do not assume it happened."
          });
        });
      } else {
        out.push({ role: m.role, content: m.content });
      }
    });
    return out;
  }

  /* ---------- Send ---------- */
  const CONFIRM_WORDS = /^\s*(i\s+)?(confirm|confirmed|yes|yep|yeah|ok|okay|do it|go ahead|haan|kar do)\s*[.!]?\s*$/i;

  async function sendChat(event) {
    event.preventDefault();
    if (chatBusy) return;
    const input = document.getElementById("chatInput");
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    addBubble("user", text);

    if (pendingConfirms.length && CONFIRM_WORDS.test(text)) {
      pendingConfirms[pendingConfirms.length - 1].finish(true);
      return;
    }
    chatHistory.push({ role: "user", content: text });

    chatBusy = true;
    try { await ask(); } finally { chatBusy = false; }
  }

  async function ask() {
    const thinking = addBubble("bot", "Thinking…");
    try {
      const res = await fetch(CHAT_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ context: buildContext(), messages: buildMessages() })
      });
      if (!res.ok) {
        const detail = await res.json().catch(() => null);
        throw new Error(detail?.error || ("HTTP " + res.status));
      }
      const data = await res.json();
      const message = data?.message;
      if (!message) throw new Error("Empty reply");
      thinking.remove();

      const entry = { role: "assistant", content: message.content || "" };
      if (message.tool_calls?.length) entry.tool_calls = message.tool_calls;
      chatHistory.push(entry);

      if (message.content) addBubble("bot", message.content);
      renderProposals(message.tool_calls || []);
    } catch (err) {
      console.error("Assistant error:", err);
      thinking.textContent = "The assistant is unavailable right now. Your data is safe. Try again in a moment.";
    }
  }

  /* ---------- Tool proposals ---------- */
  function describeProposal(name, args) {
    const date = Track.validDateOr(args.date, viewingDate());

    if (name === "add_task") {
      const taskName = String(args.name || "").trim().slice(0, 60);
      if (!taskName) return null;
      const targetNum = Math.floor(Number(args.target));
      const target = Number.isFinite(targetNum) && targetNum >= 1 ? Math.min(targetNum, 31) : 30;
      const category = CATEGORIES.includes(args.category) ? args.category : "General";
      return {
        kind: "add", label: `${taskName} (${category}, target ${target} days)`, date,
        question: `Add "${taskName}" (${category}, target ${target} days) for ${date}?`,
        apply: () => {
          const t = Track.addTask({ name: taskName, target, category, dateKey: date });
          return t ? `Added "${t.name}".` : "Could not add that activity.";
        }
      };
    }

    const taskId = refMap[Number(args.task_ref)];
    const task = Track.state.tasks.find((t) => t.id === taskId);
    if (!task) return null;
    const id = task.id;

    if (name === "mark_done") {
      const completed = Boolean(args.completed);
      return {
        kind: completed ? "done" : "undone", label: task.name, date,
        question: `Mark "${task.name}" as ${completed ? "done" : "not done"} for ${date}?`,
        apply: () => {
          const t = Track.state.tasks.find((x) => x.id === id);
          if (!t) return "That activity no longer exists.";
          Track.setTaskLogData(date, id, { completed });
          Track.save("assistant-mark");
          return `Marked "${t.name}" ${completed ? "done" : "not done"} for ${date}.`;
        }
      };
    }

    if (name === "update_task") {
      const patch = {};
      const bits = [];
      if (args.name && String(args.name).trim()) { patch.name = String(args.name).trim(); bits.push(`name → "${patch.name}"`); }
      if (args.target !== undefined && Number(args.target) > 0) { patch.target = Number(args.target); bits.push(`target → ${Math.min(31, Math.floor(patch.target))} days`); }
      if (args.category && CATEGORIES.includes(args.category)) { patch.category = args.category; bits.push(`category → ${args.category}`); }
      if (!bits.length) return null;
      return {
        kind: "update", label: `${task.name}: ${bits.join(", ")}`, date,
        question: `Update "${task.name}": ${bits.join(", ")}?`,
        apply: () => {
          Track.updateTask(id, patch);
          return `Updated "${patch.name || task.name}".`;
        }
      };
    }

    if (name === "log_session") {
      const minutes = Math.max(1, Math.round(Number(args.minutes) || 0));
      if (!minutes) return null;
      const notes = String(args.notes || "").trim().slice(0, 300);
      return {
        kind: "session", label: `${task.name}: ${minutes} min${notes ? " — " + notes : ""}`, date,
        question: `Log ${minutes} min of deep work on "${task.name}" for ${date}${notes ? ` with note: "${notes}"` : ""}?`,
        apply: () => {
          Track.logSession(id, date, minutes, notes);
          return `Logged ${minutes} min on "${task.name}" for ${date}.`;
        }
      };
    }

    if (name === "delete_task") {
      return {
        kind: "delete", label: task.name, date,
        question: `Delete "${task.name}" and all its history? This cannot be undone.`,
        apply: () => {
          const t = Track.state.tasks.find((x) => x.id === id);
          if (!t) return "That activity no longer exists.";
          Track.deleteTask(id);
          return `Deleted "${t.name}".`;
        }
      };
    }

    return null;
  }

  function renderProposals(calls) {
    const groups = {};
    const order = [];
    calls.forEach((call) => {
      let args = {};
      try { args = JSON.parse(call.function?.arguments || "{}"); } catch { args = {}; }
      const proposal = describeProposal(call.function?.name, args);
      if (!proposal) {
        toolResults[call.id] = "Invalid or unknown request. Nothing was changed.";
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
      update: `Update ${n} activities?`,
      session: `Log ${n} deep-work sessions for ${g.date}?`,
      delete: `Delete ${n} activities and all their history? This cannot be undone.`
    };
    return (heads[g.kind] || `Apply ${n} changes?`) + "\n" + g.items.map((p) => "• " + p.label).join("\n");
  }

  function renderGroup(g) {
    const log = document.getElementById("chatLog");
    const card = document.createElement("div");
    card.className = "chat-msg chat-proposal";
    card.textContent = groupQuestion(g);

    const row = document.createElement("div");
    row.className = "chat-actions";
    const yes = document.createElement("button");
    yes.type = "button"; yes.className = "btn btn-primary"; yes.textContent = "Confirm";
    const no = document.createElement("button");
    no.type = "button"; no.className = "btn btn-ghost"; no.textContent = "Cancel";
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
        g.callIds.forEach((id) => { toolResults[id] = "User confirmed. Result: " + summary; });
        status.textContent = "✓ " + summary;
      } else {
        g.callIds.forEach((id) => { toolResults[id] = "User cancelled. Do not make this change."; });
        status.textContent = "Cancelled";
      }
      card.appendChild(status);
    };
    yes.onclick = () => finish(true);
    no.onclick = () => finish(false);
    pendingConfirms.push({ finish });
  }

  /* ---------- Public ---------- */
  document.addEventListener("DOMContentLoaded", buildUI);

  return {
    setViewingDate(fn) { getViewingDate = fn; },
    toggle: toggleChat
  };
})();
