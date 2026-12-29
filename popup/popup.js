"use strict";

/** Toolbar popup: one tab per Gmail account, each with its own full menu. */

const $ = (id) => document.getElementById(id);
const send = (message) => browser.runtime.sendMessage(message);

const DEFAULT_STATUS = { connected: false, authState: "idle", clipboardBlocked: false };
const DEFAULT_STATE = { status: DEFAULT_STATUS, lastCode: null, history: [], prefs: {} };
let view = { accounts: [], activeId: null, accountStates: {}, settings: null };
const errors = {}; // accountId -> last UI error
let renamingId = null;

function plural(value, unit) {
  const rounded = Math.round(value);
  return rounded === 1 ? `1 ${unit}` : `${rounded} ${unit}s`;
}

function timeAgo(timestamp) {
  if (!timestamp) return "";
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 45) return "just now";
  if (seconds < 3600) return plural(seconds / 60, "min") + " ago";
  if (seconds < 86400) return plural(seconds / 3600, "hour") + " ago";
  return plural(seconds / 86400, "day") + " ago";
}

/** Absolute clock time plus a relative hint, e.g. "14:32:07 · 3 mins ago". */
function timestamp(timestamp) {
  if (!timestamp) return "";
  const at = new Date(timestamp);
  const today = new Date();
  const sameDay = at.toDateString() === today.toDateString();
  const clock = at.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
  const label = sameDay
    ? clock
    : at.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " " + clock;
  return label + " · " + timeAgo(timestamp);
}

function fullTimestamp(timestamp) {
  return timestamp ? new Date(timestamp).toLocaleString() : "";
}

function formatRemaining(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes + ":" + String(seconds).padStart(2, "0");
}

function senderName(from) {
  return String(from || "").replace(/<[^>]*>/g, "").replace(/"/g, "").trim();
}

function activeState() {
  return view.accountStates[view.activeId] || DEFAULT_STATE;
}

function applyTheme(theme) {
  const dark = theme === "dark";
  document.documentElement.classList.toggle("dark", dark);
  $("themeToggle").textContent = dark ? "Light" : "Dark";
  $("themeToggle").title = dark ? "Switch to light theme" : "Switch to dark theme";
  try {
    localStorage.setItem("verisnag-theme", dark ? "dark" : "light");
  } catch (e) {
    /* localStorage is only a first-paint cache; storage.local is the source of truth */
  }
}

function setError(message) {
  if (view.activeId) errors[view.activeId] = message || "";
  const box = $("error");
  box.textContent = message || "";
  box.hidden = !message;
}

function setDot(status) {
  const state = status.polling ? "busy" : status.connected ? "on" : "off";
  $("dot").className = "dot " + state;
}

function renderTabs() {
  const bar = $("tabs");
  bar.textContent = "";

  view.accounts.forEach((account, index) => {
    const status = (view.accountStates[account.id] || DEFAULT_STATE).status;
    const dotState = status.polling || status.authState === "starting" || status.authState === "awaiting-code"
      ? "busy"
      : status.connected ? "on" : "off";

    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = "account-tab" + (account.id === view.activeId ? " active" : "");
    tab.title = [account.label, account.email].filter(Boolean).join(" · ") || "Account " + (index + 1);

    const dot = document.createElement("span");
    dot.className = "mini-dot " + dotState;

    const name = document.createElement("span");
    name.className = "tab-name";
    name.textContent = account.label || account.email ||
      (status.authState === "awaiting-code" ? "Signing in…" : "Account " + (index + 1));

    tab.append(dot, name);
    tab.addEventListener("click", () => selectAccount(account.id));
    bar.append(tab);
  });

  const add = document.createElement("button");
  add.type = "button";
  add.className = "account-tab add-tab";
  add.textContent = "+ Add account";
  add.title = "Connect another Gmail account";
  add.addEventListener("click", addAccount);
  bar.append(add);
}

function renderHistory(history) {
  const list = $("history");
  list.textContent = "";
  for (const entry of history) {
    const row = document.createElement("li");

    const code = document.createElement("span");
    code.className = "hc";
    code.textContent = entry.code;

    const meta = document.createElement("span");
    meta.className = "hm";
    const who = senderName(entry.from);
    meta.textContent = timestamp(entry.receivedAt || entry.at) + (who ? " · " + who : "");
    meta.title = [fullTimestamp(entry.receivedAt || entry.at), entry.subject || who].filter(Boolean).join("\n");

    const copy = document.createElement("button");
    copy.textContent = "Copy";
    copy.addEventListener("click", async () => {
      const result = await send({ type: "copyCode", code: entry.code });
      copy.textContent = result && result.ok ? "Copied" : "Failed";
      setTimeout(() => {
        copy.textContent = "Copy";
      }, 1200);
    });

    row.append(code, meta, copy);
    list.append(row);
  }
}

function renderPanel() {
  const state = activeState();
  const status = state.status || DEFAULT_STATUS;
  const authState = status.authState || "idle";
  const connected = Boolean(status.connected);
  const starting = authState === "starting";

  $("disconnected").hidden = connected || authState === "awaiting-code" || starting;
  $("awaiting").hidden = !(authState === "awaiting-code" || starting);
  $("connected").hidden = !connected;

  setDot(status);
  setError(
    errors[view.activeId] ||
    (status.authState === "error" && status.message) ||
    status.lastError ||
    ""
  );

  if (!$("awaiting").hidden) {
    $("awaitingText").textContent = status.message || "Approve access, then paste the code here.";
    $("manualCode").disabled = starting;
    $("submitCode").disabled = starting;
  }

  if (connected) {
    const account = view.accounts.find((a) => a.id === view.activeId) || {};
    const last = state.lastCode;
    $("account").textContent = account.label
      ? account.label + (status.email ? " · " + status.email : "")
      : status.email ? "Watching " + status.email : "Watching Gmail";
    $("account").title = status.email || "";
    $("renameField").hidden = !(renamingId && renamingId === view.activeId);
    $("code").textContent = last ? last.code : "—";
    $("code").classList.toggle("stale", !last);
    $("codeMeta").textContent = last
      ? [
          last.copied ? "Copied" : "Not copied",
          "Received " + timestamp(last.receivedAt || last.at),
          last.from ? senderName(last.from) : ""
        ]
          .filter(Boolean)
          .join(" · ")
      : "No code captured yet";
    $("codeMeta").title = last
      ? [fullTimestamp(last.receivedAt || last.at), last.subject || ""].filter(Boolean).join("\n")
      : "";
    $("copyLast").disabled = !last;
    $("clipboardWarn").hidden = !(status.clipboardBlocked && last);
    $("autoCopy").checked = Boolean(state.prefs && state.prefs.autoCopy);
    $("notify").checked = Boolean(state.prefs && state.prefs.notify);
    renderHistory(state.history || []);

    const standbyUntil = Number(status.standbyUntil) || 0;
    const standbyActive = standbyUntil > Date.now();
    $("standby").hidden = standbyActive;
    $("standby").title = "Poll this account every few seconds";
    $("stopStandby").hidden = !standbyActive;
    $("standbyStatus").hidden = !standbyActive;
    $("standbyStatus").textContent = standbyActive
      ? "Standby: every " + (view.settings ? view.settings.standbySeconds : "?") + "s · " +
        formatRemaining(standbyUntil - Date.now()) + " left"
      : "";
  }

  const parts = [status.lastPollAt ? "Checked " + timeAgo(status.lastPollAt) : "Waiting for the first check"];
  if (view.settings) parts.push("every " + view.settings.pollMinutes + " min", "last " + view.settings.lookbackHours + " h");
  $("statusLine").textContent = parts.join(" · ");
}

function render() {
  renderTabs();
  renderPanel();
}

async function refresh() {
  const state = await send({ type: "getState" });
  view = {
    accounts: state.accounts || [],
    activeId: state.activeAccount || null,
    accountStates: state.accountStates || {},
    settings: state.settings || null
  };
  applyTheme(view.settings && view.settings.theme);
  render();
}

async function selectAccount(id) {
  if (id !== view.activeId) {
    renamingId = null;
    $("renameField").hidden = true;
  }
  view.activeId = id;
  await browser.storage.local.set({ activeAccount: id });
  render();
}

function friendlyError(result) {
  if (!result || !result.error) return "";
  if (result.error === "missing-oauth-config") {
    return "This build has no bundled OAuth credentials. Install an official release or configure your own client in Options → Advanced.";
  }
  if (result.error === "missing-client-id") {
    return "Enter your Google OAuth Client ID and secret in Options → Advanced first.";
  }
  return result.error;
}

/** Runs a message that starts server-side work, with a busy label on the button. */
async function run(button, message, busyLabel) {
  const label = button.textContent;
  button.disabled = true;
  button.textContent = busyLabel;
  setError("");
  const result = await send(Object.assign({ accountId: view.activeId }, message));
  button.disabled = false;
  button.textContent = label;
  await refresh();
  if (result && result.error) {
    setError(friendlyError(result));
  } else if (message.type === "scanNow" && result && !result.delivered) {
    setError("No one-time code found in the last " + (view.settings ? view.settings.lookbackHours : 24) + " hours.");
  }
  return result;
}

function flashLabel(button, text, original) {
  button.textContent = text;
  setTimeout(() => {
    button.textContent = original;
  }, 1200);
}

// ---- wiring --------------------------------------------------------------

$("openOptions").addEventListener("click", () => browser.runtime.openOptionsPage());
$("openOptions2").addEventListener("click", () => browser.runtime.openOptionsPage());

$("themeToggle").addEventListener("click", async () => {
  const next = document.documentElement.classList.contains("dark") ? "light" : "dark";
  applyTheme(next);
  await send({ type: "saveSettings", patch: { theme: next } });
  refresh();
});

$("connect").addEventListener("click", async () => {
  setError("");
  $("connect").disabled = true;
  const result = view.activeId
    ? await send({ type: "connect", accountId: view.activeId })
    : await send({ type: "addAccount" });
  $("connect").disabled = false;
  if (result && result.accountId) {
    view.activeId = result.accountId;
    await browser.storage.local.set({ activeAccount: result.accountId });
  }
  await refresh();
  if (result && result.error) setError(friendlyError(result));
});

async function addAccount() {
  setError("");
  const result = await send({ type: "addAccount" });
  if (result && result.accountId) {
    view.activeId = result.accountId;
    await browser.storage.local.set({ activeAccount: result.accountId });
  }
  await refresh();
  if (result && result.error) setError(friendlyError(result));
}

$("submitCode").addEventListener("click", async () => {
  setError("");
  const result = await send({ type: "submitCode", accountId: view.activeId, value: $("manualCode").value });
  if (result && !result.ok) setError(result.error || "Could not finish the connection.");
  else $("manualCode").value = "";
  refresh();
});

$("manualCode").addEventListener("keydown", (event) => {
  if (event.key === "Enter") $("submitCode").click();
});

$("cancelConnect").addEventListener("click", async () => {
  await send({ type: "cancelConnect", accountId: view.activeId });
  refresh();
});

$("copyLast").addEventListener("click", async () => {
  const last = activeState().lastCode;
  if (!last) return;
  const result = await send({ type: "copyCode", code: last.code });
  flashLabel($("copyLast"), result && result.ok ? "Copied" : "Copy failed", "Copy to clipboard");
  refresh();
});

$("pollNow").addEventListener("click", (event) => run(event.target, { type: "pollNow" }, "Checking…"));
$("scanNow").addEventListener("click", (event) => run(event.target, { type: "scanNow" }, "Scanning…"));

$("standby").addEventListener("click", async () => {
  const result = await send({ type: "startStandby", accountId: view.activeId });
  errors[view.activeId] = result && result.error ? friendlyError(result) : "";
  await refresh();
});

$("stopStandby").addEventListener("click", async () => {
  await send({ type: "stopStandby", accountId: view.activeId });
  refresh();
});

$("autoCopy").addEventListener("change", (event) =>
  send({ type: "saveAccountPrefs", accountId: view.activeId, patch: { autoCopy: event.target.checked } })
);
$("notify").addEventListener("change", (event) =>
  send({ type: "saveAccountPrefs", accountId: view.activeId, patch: { notify: event.target.checked } })
);

$("clearHistory").addEventListener("click", async () => {
  await send({ type: "clearHistory", accountId: view.activeId });
  refresh();
});

$("disconnect").addEventListener("click", async () => {
  await send({ type: "disconnect", accountId: view.activeId });
  refresh();
});

function closeRename() {
  renamingId = null;
  $("renameField").hidden = true;
}

async function saveRename() {
  if (!renamingId) return;
  const label = $("renameInput").value;
  await send({ type: "setAccountLabel", accountId: renamingId, label });
  closeRename();
  refresh();
}

$("rename").addEventListener("click", () => {
  const account = view.accounts.find((a) => a.id === view.activeId) || {};
  renamingId = view.activeId;
  $("renameInput").value = account.label || "";
  $("renameField").hidden = false;
  $("renameInput").focus();
  $("renameInput").select();
});

$("renameSave").addEventListener("click", saveRename);
$("renameCancel").addEventListener("click", closeRename);
$("renameInput").addEventListener("keydown", (event) => {
  if (event.key === "Enter") saveRename();
  else if (event.key === "Escape") closeRename();
});

function relevantChange(change) {
  return (
    change === "accounts" ||
    change === "activeAccount" ||
    change === "settings" ||
    /^(status|lastCode|history|prefs|standby):/.test(change)
  );
}

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (Object.keys(changes).some(relevantChange)) refresh();
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refresh();
});
window.addEventListener("focus", refresh);

setInterval(() => {
  if (!$("connected").hidden) renderPanel();
}, 1000);

applyTheme(document.documentElement.classList.contains("dark") ? "dark" : "light");
refresh();
