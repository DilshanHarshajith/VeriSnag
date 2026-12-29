"use strict";

/** Options page: Gmail connection, polling, detection and behaviour. */

const $ = (id) => document.getElementById(id);
const send = (message) => browser.runtime.sendMessage(message);

const LENGTH_CHOICES = [4, 5, 6, 7, 8, 9, 10];
const REDIRECT_NOTES = {
  auto: "Fully automatic: Firefox captures the loopback redirect and hands the code straight back to the extension. Google accepts it on a Desktop app client with no domain verification. Falls back to manual paste only if the loopback cannot be captured.",
  extension: "Uses the *.extensions.allizom.org redirect. Google does not allow verifying Mozilla's domain, so this only works with special builds.",
  manual: "Sign-in opens in a normal tab; after approving access you paste the code (or the redirect URL) back into the popup. Last-resort fallback."
};

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function buildLengthChoices() {
  const box = $("lengths");
  box.textContent = "";
  for (const length of LENGTH_CHOICES) {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = String(length);
    input.addEventListener("change", scheduleSave);

    const text = document.createElement("span");
    text.textContent = length + " digits";

    label.append(input, text);
    box.append(label);
  }
}

function chosenLengths() {
  const picked = Array.from($("lengths").querySelectorAll("input:checked")).map((input) => Number(input.value));
  return picked.length ? picked : [4, 5, 6, 7, 8];
}

function applyTheme(theme) {
  const dark = theme === "dark";
  document.documentElement.classList.toggle("dark", dark);
  $("themeToggle").textContent = dark ? "Light theme" : "Dark theme";
  $("themeToggle").title = dark ? "Switch to light theme" : "Switch to dark theme";
  try {
    localStorage.setItem("verisnag-theme", dark ? "dark" : "light");
  } catch (e) {
    /* localStorage is only a first-paint cache; storage.local is the source of truth */
  }
}

function render(settings) {
  applyTheme(settings.theme);
  $("useCustomOAuth").checked = settings.useCustomOAuth;
  $("clientId").value = settings.clientId;
  $("clientSecret").value = settings.clientSecret;
  $("redirectMode").value = settings.redirectMode;
  $("pastedRefreshToken").value = settings.pastedRefreshToken;
  $("pollMinutes").value = settings.pollMinutes;
  $("standbySeconds").value = settings.standbySeconds;
  $("standbyMinutes").value = settings.standbyMinutes;
  $("lookbackHours").value = settings.lookbackHours;
  $("senderFilter").value = settings.senderFilter;
  $("includeAllCategories").checked = settings.includeAllCategories;
  $("allowAlphanumeric").checked = settings.allowAlphanumeric;
  $("minScore").value = settings.minScore;
  $("minScoreOut").textContent = String(settings.minScore);
  $("autoCopy").checked = settings.autoCopy;
  $("notify").checked = settings.notify;
  $("autoFill").checked = settings.autoFill;
  for (const input of $("lengths").querySelectorAll("input")) {
    input.checked = settings.allowedLengths.includes(Number(input.value));
  }
  $("redirectNote").textContent = REDIRECT_NOTES[$("redirectMode").value] || "";
}

function collect() {
  return {
    useCustomOAuth: $("useCustomOAuth").checked,
    clientId: $("clientId").value,
    clientSecret: $("clientSecret").value,
    redirectMode: $("redirectMode").value,
    pastedRefreshToken: $("pastedRefreshToken").value,
    pollMinutes: Number($("pollMinutes").value),
    standbySeconds: Number($("standbySeconds").value),
    standbyMinutes: Number($("standbyMinutes").value),
    lookbackHours: Number($("lookbackHours").value),
    senderFilter: $("senderFilter").value,
    includeAllCategories: $("includeAllCategories").checked,
    allowAlphanumeric: $("allowAlphanumeric").checked,
    minScore: Number($("minScore").value),
    allowedLengths: chosenLengths(),
    autoCopy: $("autoCopy").checked,
    notify: $("notify").checked,
    autoFill: $("autoFill").checked
  };
}

let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    await send({ type: "saveSettings", patch: collect() });
  }, 250);
}

let renamingAccountId = null;
let renamingValue = "";
let focusRenameInput = false;
let forceAccountListRender = false;

function renderAccountRename(row, account) {
  const input = document.createElement("input");
  input.type = "text";
  input.maxLength = 60;
  input.value = renamingValue;
  input.placeholder = "Label (blank to use the email address)";
  input.title = account.email || "Account";
  input.style.flex = "1";
  input.style.minWidth = "0";
  input.addEventListener("input", () => {
    renamingValue = input.value;
  });

  const save = document.createElement("button");
  save.type = "button";
  save.className = "primary";
  save.textContent = "Save";

  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "Cancel";

  const finish = async (commit) => {
    const label = renamingValue;
    renamingAccountId = null;
    renamingValue = "";
    forceAccountListRender = true;
    if (commit) await send({ type: "setAccountLabel", accountId: account.id, label });
    renderStatus();
  };
  save.addEventListener("click", () => finish(true));
  cancel.addEventListener("click", () => finish(false));
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") finish(true);
    else if (event.key === "Escape") finish(false);
  });

  row.append(input, save, cancel);
  if (focusRenameInput) {
    focusRenameInput = false;
    input.focus();
    input.select();
  }
}

function renderAccountList(accounts, accountStates) {
  const list = $("accountList");
  list.textContent = "";
  for (const [index, account] of accounts.entries()) {
    const row = document.createElement("li");
    if (renamingAccountId === account.id) {
      renderAccountRename(row, account);
      list.append(row);
      continue;
    }

    const state = accountStates[account.id] || {};
    const status = state.status || {};

    const name = document.createElement("span");
    name.className = "account-name";
    name.textContent = account.label || account.email || "Account " + (index + 1);
    name.title = [account.label, account.email].filter(Boolean).join(" · ") || "Not yet connected";

    const info = document.createElement("span");
    info.className = "account-state";
    const bits = [];
    if (status.connected) bits.push("connected");
    else if (status.authState === "awaiting-code" || status.authState === "starting") bits.push("waiting for sign-in");
    else bits.push("not connected");
    if (status.standbyUntil && status.standbyUntil > Date.now()) bits.push("standby");
    if (status.lastError) bits.push(status.lastError);
    info.textContent = bits.join(" · ");

    const rename = document.createElement("button");
    rename.type = "button";
    rename.textContent = "Rename";
    rename.addEventListener("click", () => {
      renamingAccountId = account.id;
      renamingValue = account.label || "";
      focusRenameInput = true;
      forceAccountListRender = true;
      renderStatus();
    });

    const disconnect = document.createElement("button");
    disconnect.type = "button";
    disconnect.textContent = "Disconnect";
    disconnect.addEventListener("click", async () => {
      disconnect.disabled = true;
      await send({ type: "disconnect", accountId: account.id });
      renderStatus();
    });

    row.append(name, info, rename, disconnect);
    list.append(row);
  }
  if (!accounts.length) {
    const empty = document.createElement("li");
    empty.className = "account-state";
    empty.textContent = "No accounts connected.";
    list.append(empty);
  }
}

async function renderStatus() {
  const state = await send({ type: "getState" });
  const status = state.status || {};
  const accounts = state.accounts || [];
  const accountStates = state.accountStates || {};
  const statusEl = $("status");
  statusEl.textContent = "";

  const addText = (value) => statusEl.append(document.createTextNode(value));
  const addSpan = (className, value) => {
    const span = document.createElement("span");
    span.className = className;
    span.textContent = value;
    statusEl.append(span);
  };

  if (status.connectedCount > 1) {
    addSpan("ok", `Connected to ${status.connectedCount} Gmail accounts`);
  } else if (status.connectedCount === 1) {
    const connected = accounts.find((a) => (accountStates[a.id] || {}).status && accountStates[a.id].status.connected);
    addSpan("ok", "Connected");
    if (connected && connected.email) addText(" as " + connected.email);
  } else if (status.authState === "awaiting-code") {
    addSpan("bad", "Waiting for an authorization code");
  } else {
    addSpan("bad", "Not connected");
  }
  if (status.standbyUntil && status.standbyUntil > Date.now()) {
    addText(" · ");
    const strong = document.createElement("strong");
    strong.textContent = "standby";
    statusEl.append(strong);
    addText(" (" + formatRemaining(status.standbyUntil - Date.now()) + " left)");
  }
  if (status.lastPollAt) addText(" · last checked " + new Date(status.lastPollAt).toLocaleTimeString());
  if (status.lastError) addText(" · " + status.lastError);

  applyTheme(state.settings && state.settings.theme);

  // Don't replace the inline rename input on the periodic refresh.
  if (!renamingAccountId || forceAccountListRender) {
    renderAccountList(accounts, accountStates);
    forceAccountListRender = false;
  }

  const standbyActive = Boolean(status.standbyUntil && status.standbyUntil > Date.now());
  $("stopStandbyOptions").disabled = !standbyActive;
  $("standbyNote").textContent = standbyActive
    ? "Standby is active for at least one account — checking every " + (state.settings ? state.settings.standbySeconds : "?") + "s, " +
      formatRemaining(status.standbyUntil - Date.now()) + " left."
    : "Standby is off. Turn it on per account from the popup when you are expecting a code.";

  // Only repaint the form when the user is not interacting with it.
  if (state.settings && document.activeElement === document.body) render(state.settings);
  await renderSiteAccess(state.settings);
}

async function siteAccessGranted() {
  return browser.permissions.contains({ origins: ["<all_urls>"] });
}

async function renderSiteAccess(settings) {
  const granted = await siteAccessGranted();
  $("grantSites").disabled = granted;
  $("revokeSites").disabled = !granted;

  const wants = settings ? settings.autoFill : $("autoFill").checked;
  if (!granted) {
    $("autoFillNote").textContent =
      'Off by default. Turning it on asks for site access, then the newest code is dropped into any autocomplete="one-time-code" field you focus.';
  } else if (wants) {
    $("autoFillNote").textContent = "Site access granted — one-time-code fields you focus will be filled with the newest code.";
  } else {
    $("autoFillNote").textContent = "Site access is granted but auto-fill is switched off, so the content script does nothing.";
  }
}

// ---- wiring --------------------------------------------------------------

buildLengthChoices();

for (const id of [
  "useCustomOAuth", "clientId", "clientSecret", "redirectMode", "pastedRefreshToken", "pollMinutes", "standbySeconds",
  "standbyMinutes", "lookbackHours", "senderFilter", "includeAllCategories", "allowAlphanumeric",
  "autoCopy", "notify"
]) {
  $(id).addEventListener("change", scheduleSave);
  $(id).addEventListener("input", scheduleSave);
}

$("redirectMode").addEventListener("change", () => {
  $("redirectNote").textContent = REDIRECT_NOTES[$("redirectMode").value] || "";
});

$("minScore").addEventListener("input", () => {
  $("minScoreOut").textContent = $("minScore").value;
  scheduleSave();
});

$("themeToggle").addEventListener("click", async () => {
  const next = document.documentElement.classList.contains("dark") ? "light" : "dark";
  applyTheme(next);
  await send({ type: "saveSettings", patch: { theme: next } });
  renderStatus();
});

$("connect").addEventListener("click", async () => {
  const box = $("connectStatus");
  box.textContent = "Opening Google sign-in…";
  $("connect").disabled = true;

  await send({ type: "saveSettings", patch: collect() });
  const result = await send({ type: "addAccount" });
  $("connect").disabled = false;

  if (result && result.ok && !result.pending) {
    box.textContent = "Connected as " + (result.email || "your account") + ".";
  } else if (result && result.pending) {
    box.textContent = "A sign-in tab is open. Approve access, then paste the code into the new account's tab in the popup.";
  } else if (result && result.error === "missing-oauth-config") {
    box.textContent = "This build has no bundled OAuth credentials. Install an official release or enable a custom client under Advanced.";
  } else if (result && result.error === "missing-client-id") {
    box.textContent = "Enter your Google OAuth Client ID and secret under Advanced first.";
  } else {
    box.textContent = (result && result.error) || "Could not start the connection.";
  }
  renderStatus();
});

$("grantSites").addEventListener("click", async () => {
  const granted = await browser.permissions.request({ origins: ["<all_urls>"] });
  if (granted) {
    await send({ type: "saveSettings", patch: { autoFill: true } });
    $("autoFill").checked = true;
  }
  renderSiteAccess({ autoFill: $("autoFill").checked });
});

$("revokeSites").addEventListener("click", async () => {
  await browser.permissions.remove({ origins: ["<all_urls>"] });
  await send({ type: "saveSettings", patch: { autoFill: false } });
  $("autoFill").checked = false;
  renderSiteAccess({ autoFill: false });
});

$("autoFill").addEventListener("change", async () => {
  if ($("autoFill").checked && !(await siteAccessGranted())) {
    const granted = await browser.permissions.request({ origins: ["<all_urls>"] });
    if (!granted) $("autoFill").checked = false;
  }
  scheduleSave();
  renderSiteAccess({ autoFill: $("autoFill").checked });
});

$("clearHistory").addEventListener("click", () => send({ type: "clearHistory" }));
$("clearClipboard").addEventListener("click", () => send({ type: "clearClipboard" }));

$("stopStandbyOptions").addEventListener("click", async () => {
  await send({ type: "stopStandby" });
  renderStatus();
});

function formatRemaining(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes + ":" + String(seconds).padStart(2, "0");
}

// ---- redirect URIs -------------------------------------------------------

function extensionRedirectUri() {
  try {
    return browser.identity.getRedirectURL();
  } catch (e) {
    return "";
  }
}

function loopbackRedirectUri() {
  try {
    const host = new URL(extensionRedirectUri()).hostname;
    return "http://127.0.0.1/mozoauth2/" + host.split(".")[0];
  } catch (e) {
    return "";
  }
}

async function copyField(input, button) {
  const original = button.textContent;
  try {
    await navigator.clipboard.writeText(input.value);
    button.textContent = "Copied";
  } catch (e) {
    input.select();
    document.execCommand("copy");
    button.textContent = "Copied";
  }
  setTimeout(() => {
    button.textContent = original;
  }, 1200);
}

function renderRedirectUris() {
  $("loopbackRedirect").value = loopbackRedirectUri();
  $("extensionRedirect").value = extensionRedirectUri();
  $("copyLoopback").addEventListener("click", () => copyField($("loopbackRedirect"), $("copyLoopback")));
  $("copyExtension").addEventListener("click", () => copyField($("extensionRedirect"), $("copyExtension")));
}

// ---- tabs & help ---------------------------------------------------------

const TABS = ["settings", "help", "readme"];

function showTab(which) {
  for (const name of TABS) {
    const active = name === which;
    const suffix = name.charAt(0).toUpperCase() + name.slice(1);
    $("tab" + suffix).hidden = !active;
    $("tabBtn" + suffix).classList.toggle("active", active);
  }
}

/** Minimal Markdown for the bundled README (headings, lists, tables, code…). */
function inlineMarkdown(text) {
  let out = escapeHtml(text);
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
  out = out.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>");
  return out;
}

function renderMarkdown(markdown) {
  const lines = String(markdown).replace(/\r\n/g, "\n").split("\n");
  const html = [];
  const isSeparator = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
  const splitRow = (line) =>
    line.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|").map((cell) => cell.trim());

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (/^```/.test(line)) {
      const buf = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) buf.push(lines[i]);
      i++;
      html.push("<pre><code>" + escapeHtml(buf.join("\n")) + "</code></pre>");
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      html.push("<h" + level + ">" + inlineMarkdown(heading[2]) + "</h" + level + ">");
      i++;
      continue;
    }

    if (/^\s*---+\s*$/.test(line)) {
      html.push("<hr>");
      i++;
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && isSeparator(lines[i + 1])) {
      const header = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|")) rows.push(splitRow(lines[i++]));
      html.push(
        "<table><thead><tr>" +
          header.map((cell) => "<th>" + inlineMarkdown(cell) + "</th>").join("") +
          "</tr></thead><tbody>" +
          rows.map((row) => "<tr>" + row.map((cell) => "<td>" + inlineMarkdown(cell) + "</td>").join("") + "</tr>").join("") +
          "</tbody></table>"
      );
      continue;
    }

    if (/^>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ""));
      html.push("<blockquote>" + inlineMarkdown(buf.join(" ")) + "</blockquote>");
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) items.push(inlineMarkdown(lines[i++].replace(/^\s*[-*]\s+/, "")));
      html.push("<ul>" + items.map((item) => "<li>" + item + "</li>").join("") + "</ul>");
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) items.push(inlineMarkdown(lines[i++].replace(/^\s*\d+\.\s+/, "")));
      html.push("<ol>" + items.map((item) => "<li>" + item + "</li>").join("") + "</ol>");
      continue;
    }

    if (/^\s*$/.test(line)) {
      i++;
      continue;
    }

    const paragraph = [];
    while (
      i < lines.length &&
      !/^\s*$/.test(lines[i]) &&
      !/^#{1,6}\s/.test(lines[i]) &&
      !/^```/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !(lines[i].includes("|") && i + 1 < lines.length && isSeparator(lines[i + 1]))
    ) {
      paragraph.push(lines[i++]);
    }
    html.push("<p>" + inlineMarkdown(paragraph.join(" ")) + "</p>");
  }

  return html.join("\n");
}

async function loadReadme() {
  const box = $("readme");
  try {
    const response = await fetch(browser.runtime.getURL("README.md"));
    if (!response.ok) throw new Error("HTTP " + response.status);
    // Parse the generated markup instead of assigning innerHTML, which the
    // add-on linter flags. The source is our own bundled, escaped README.
    const parsed = new DOMParser().parseFromString(renderMarkdown(await response.text()), "text/html");
    box.replaceChildren(...parsed.body.childNodes);
  } catch (err) {
    box.textContent = "Could not load README.md (" + String((err && err.message) || err) + ").";
  }
}

$("tabBtnSettings").addEventListener("click", () => showTab("settings"));
$("tabBtnHelp").addEventListener("click", () => showTab("help"));
$("tabBtnReadme").addEventListener("click", () => showTab("readme"));
$("helpToSettings").addEventListener("click", (event) => {
  event.preventDefault();
  showTab("settings");
  $("connect").focus();
});

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (Object.keys(changes).some((name) =>
    name === "accounts" || name === "activeAccount" || name === "settings" || name === "status" ||
    /^(status|prefs|standby):/.test(name)
  )) renderStatus();
});

(async function init() {
  applyTheme(document.documentElement.classList.contains("dark") ? "dark" : "light");
  renderRedirectUris();
  loadReadme();
  const state = await send({ type: "getState" });
  if (state.settings) render(state.settings);
  await renderStatus();
  setInterval(renderStatus, 5000);
})();
