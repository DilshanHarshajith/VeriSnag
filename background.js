"use strict";

/**
 * Background page.
 *
 * Owns the OAuth handshake (so the popup can be closed mid-flow), polls every
 * linked Gmail account on an alarm, and copies fresh one-time codes. Each
 * account keeps its own tokens, status, last code, history, examined log,
 * standby timer and popup preferences, so accounts never mix.
 */
const POLL_ALARM = "verisnag-poll";
const MANUAL_REDIRECT = "http://localhost:8765/";
const HISTORY_LIMIT = 10;
const EXAMINED_LIMIT = 200;
const EXAMINED_TTL_MS = 48 * 3600_000;
const MAX_MESSAGES_PER_POLL = 25;

const STATUS_DEFAULTS = {
  connected: false,
  email: null,
  authState: "idle", // idle | starting | awaiting-code | connected | error
  message: "",
  lastError: "",
  lastPollAt: 0,
  lastCodeAt: 0,
  polling: false,
  clipboardBlocked: false,
  standbyUntil: 0
};

const key = (prefix, id) => prefix + ":" + id;

let settings = null;
const pollingIds = new Set();
const pendingAuths = new Map(); // accountId -> { pkce, redirectUri, state }
const standbyTimers = new Map(); // accountId -> timeout id
let clipboardBlocked = false;

// --------------------------------------------------------------- accounts

function newAccountId() {
  return "acc_" + Gmail.randomString(6);
}

async function getAccounts() {
  const stored = await browser.storage.local.get("accounts");
  return Array.isArray(stored.accounts) ? stored.accounts : [];
}

async function saveAccounts(accounts) {
  await browser.storage.local.set({ accounts });
}

async function addAccountRecord(email) {
  const accounts = await getAccounts();
  const account = { id: newAccountId(), email: email || null, label: "" };
  accounts.push(account);
  await saveAccounts(accounts);
  return account;
}

async function setAccountEmail(id, email) {
  const accounts = await getAccounts();
  let changed = false;
  for (const account of accounts) {
    if (account.id === id && account.email !== email) {
      account.email = email || null;
      changed = true;
    }
  }
  if (changed) await saveAccounts(accounts);
}

async function setAccountLabel(id, label) {
  const accounts = await getAccounts();
  const next = typeof label === "string" ? label.trim().slice(0, 60) : "";
  let changed = false;
  for (const account of accounts) {
    if (account.id === id && (account.label || "") !== next) {
      account.label = next;
      changed = true;
    }
  }
  if (changed) await saveAccounts(accounts);
  return { ok: true, label: next };
}

async function accountExists(id) {
  return (await getAccounts()).some((account) => account.id === id);
}

async function removeAccount(id) {
  const accounts = (await getAccounts()).filter((account) => account.id !== id);
  await saveAccounts(accounts);
  const stored = await browser.storage.local.get("activeAccount");
  if (!stored.activeAccount || stored.activeAccount === id || !accounts.some((a) => a.id === stored.activeAccount)) {
    await browser.storage.local.set({ activeAccount: accounts.length ? accounts[0].id : null });
  }
}

/** Migrates a pre-multi-account installation into a single account record. */
async function migrateLegacy() {
  const legacyKeys = ["tokens", "status", "lastCode", "history", "examined", "standby"];
  const stored = await browser.storage.local.get(["accounts"].concat(legacyKeys));
  if (Array.isArray(stored.accounts)) return;

  const present = legacyKeys.filter((name) => stored[name] !== undefined);
  if (!present.length) {
    await browser.storage.local.set({ accounts: [] });
    return;
  }

  const id = newAccountId();
  const status = Object.assign({}, STATUS_DEFAULTS, stored.status || {});
  const patch = {
    accounts: [{ id, email: status.email || null, label: "" }],
    activeAccount: id
  };
  for (const name of present) patch[key(name, id)] = stored[name];
  await browser.storage.local.set(patch);
  await browser.storage.local.remove(legacyKeys);

  // Keep the single global lastCode as the auto-fill feed for the migrated account.
  if (stored.lastCode) {
    await browser.storage.local.set({ lastCode: Object.assign({ accountId: id }, stored.lastCode) });
  }
  // A pasted refresh token was only used to bootstrap that first connection.
  if (stored.tokens) {
    const current = await Settings.get();
    if (current.pastedRefreshToken) await Settings.set({ pastedRefreshToken: "" });
  }
}

// ------------------------------------------------------------------ status

async function getStatus(id) {
  const stored = await browser.storage.local.get(key("status", id));
  return Object.assign({}, STATUS_DEFAULTS, stored[key("status", id)] || {});
}

async function setStatus(id, patch) {
  const status = Object.assign({}, STATUS_DEFAULTS, await getStatus(id), patch || {});
  status.clipboardBlocked = clipboardBlocked;
  await browser.storage.local.set({ [key("status", id)]: status });
  return status;
}

async function getPrefs(id) {
  const [stored, config] = await Promise.all([
    browser.storage.local.get(key("prefs", id)),
    Settings.get()
  ]);
  const prefs = stored[key("prefs", id)] || {};
  return {
    autoCopy: typeof prefs.autoCopy === "boolean" ? prefs.autoCopy : config.autoCopy,
    notify: typeof prefs.notify === "boolean" ? prefs.notify : config.notify
  };
}

async function savePrefs(id, patch) {
  const stored = await browser.storage.local.get(key("prefs", id));
  const prefs = Object.assign({}, stored[key("prefs", id)] || {});
  if (typeof patch.autoCopy === "boolean") prefs.autoCopy = patch.autoCopy;
  if (typeof patch.notify === "boolean") prefs.notify = patch.notify;
  await browser.storage.local.set({ [key("prefs", id)]: prefs });
  return getPrefs(id);
}

// --------------------------------------------------------------- clipboard

/**
 * Writes to the clipboard from the background page. `clipboardWrite` normally
 * lets this through without a user gesture; the execCommand path is a fallback
 * for the cases where navigator.clipboard is unavailable.
 */
async function copyToClipboard(text) {
  if (text === undefined || text === null) return false;
  const value = String(text);

  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch (e) {
    /* fall through */
  }

  try {
    const area = document.createElement("textarea");
    area.value = value;
    area.setAttribute("readonly", "");
    area.style.cssText = "position:fixed;top:0;left:0;width:2px;height:2px;padding:0;border:0;opacity:0;";
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, value.length);
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch (e) {
    return false;
  }
}

async function copyCode(code) {
  if (code === undefined || code === null) return { ok: false };
  // An empty string is the "clear the clipboard" action, so it must go through.
  clipboardBlocked = !(await copyToClipboard(String(code)));
  for (const account of await getAccounts()) await setStatus(account.id, {});
  return { ok: !clipboardBlocked };
}

// ----------------------------------------------------------------- history

async function getLastCode(id) {
  const stored = await browser.storage.local.get(key("lastCode", id));
  return stored[key("lastCode", id)] || null;
}

async function pushHistory(entry, id) {
  const stored = await browser.storage.local.get(key("history", id));
  const history = Array.isArray(stored[key("history", id)]) ? stored[key("history", id)] : [];
  const withoutDuplicate = history.filter((h) => !(h.code === entry.code && Math.abs(h.at - entry.at) < 60_000));
  withoutDuplicate.unshift(entry);
  await browser.storage.local.set({ [key("history", id)]: withoutDuplicate.slice(0, HISTORY_LIMIT) });
}

async function clearHistory(id) {
  await browser.storage.local.set({ [key("history", id)]: [] });
}

/** One global lastCode mirror feeds auto-fill with the newest code from any account. */
async function mirrorLastCode(entry, id) {
  const stored = await browser.storage.local.get("lastCode");
  const previous = stored.lastCode;
  if (!previous || (entry.at || 0) >= (previous.at || 0)) {
    await browser.storage.local.set({ lastCode: Object.assign({ accountId: id }, entry) });
  }
}

async function clearLastCodeMirror(id) {
  const stored = await browser.storage.local.get("lastCode");
  if (stored.lastCode && stored.lastCode.accountId === id) {
    await browser.storage.local.remove("lastCode");
  }
}

// ---------------------------------------------------------------- examined

async function examinedIds(id) {
  const stored = await browser.storage.local.get(key("examined", id));
  const cutoff = Date.now() - EXAMINED_TTL_MS;
  return (Array.isArray(stored[key("examined", id)]) ? stored[key("examined", id)] : [])
    .filter((entry) => entry.t > cutoff);
}

async function markExamined(ids, id) {
  if (!ids.length) return;
  const previous = await examinedIds(id);
  const known = new Set(previous.map((entry) => entry.id));
  const now = Date.now();
  const added = ids.filter((id) => !known.has(id)).map((id) => ({ id, t: now }));
  await browser.storage.local.set({ [key("examined", id)]: added.concat(previous).slice(0, EXAMINED_LIMIT) });
}

// ------------------------------------------------------------------- query

function buildQuery(lookbackHours) {
  const since = Math.floor((Date.now() - lookbackHours * 3600_000) / 1000);
  const terms = ["in:anywhere", `after:${since}`, "-in:spam", "-in:trash"];
  if (!settings.includeAllCategories) terms.push("-category:promotions", "-category:social");
  if (settings.senderFilter) terms.push(settings.senderFilter);
  return terms.join(" ");
}

function detectionOptions() {
  return {
    allowedLengths: settings.allowedLengths,
    allowAlphanumeric: settings.allowAlphanumeric,
    minScore: settings.minScore
  };
}

// ---------------------------------------------------------------- delivery

function notificationClock(timestamp) {
  try {
    return new Date(timestamp).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch (e) {
    return "";
  }
}

async function notify(entry, id) {
  const account = (await getAccounts()).find((a) => a.id === id);
  const prefs = await getPrefs(id);
  if (!prefs.notify) return;
  const sender = String(entry.from || "Gmail").replace(/<[^>]*>/g, "").replace(/"/g, "").trim();
  const at = notificationClock(entry.receivedAt || entry.at);
  const who = account && account.email ? account.email : "Gmail";
  try {
    await browser.notifications.create("otp-" + id + "-" + entry.at, {
      type: "basic",
      iconUrl: browser.runtime.getURL("icons/icon-96.png"),
      title: `Code: ${entry.code}`,
      message: `${who} · ${sender}${at ? " · received " + at : ""} — copied to your clipboard`,
      priority: 2
    });
  } catch (e) {
    /* notifications are a convenience, never a requirement */
  }
}

async function deliver(candidate, meta, force, id) {
  const previous = await getLastCode(id);
  const isNew = !previous || previous.code !== candidate.code || previous.messageId !== meta.messageId;
  const prefs = await getPrefs(id);

  const entry = {
    code: candidate.code,
    at: Date.now(), // when the extension captured it (used for freshness/autofill)
    receivedAt: meta.receivedAt || Date.now(), // when the message reached Gmail
    from: meta.from,
    subject: meta.subject,
    messageId: meta.messageId,
    score: candidate.score,
    copied: false
  };

  if (prefs.autoCopy && (isNew || force)) {
    entry.copied = await copyToClipboard(entry.code);
    clipboardBlocked = !entry.copied;
  }

  await browser.storage.local.set({ [key("lastCode", id)]: entry });
  await pushHistory(entry, id);
  await mirrorLastCode(entry, id);
  await setStatus(id, { lastCodeAt: entry.at });
  if (entry.copied) await notify(entry, id);

  return entry;
}

// -------------------------------------------------------------------- poll

async function poll(id, options) {
  const opts = options || {};
  if (pollingIds.has(id)) return { skipped: "already-running" };

  settings = settings || (await Settings.get());
  const client = Gmail.forAccount(id);

  if (!(await client.connected())) {
    await setStatus(id, { connected: false });
    return { skipped: "not-connected" };
  }

  pollingIds.add(id);
  await setStatus(id, { polling: true, connected: true });

  try {
    const ids = await client.search({
      query: buildQuery(settings.lookbackHours),
      maxResults: MAX_MESSAGES_PER_POLL
    });

    let known = null;
    if (!opts.ignoreExamined) {
      known = new Set((await examinedIds(id)).map((entry) => entry.id));
    }
    const targets = known ? ids.filter((messageId) => !known.has(messageId)) : ids.slice();

    const findings = [];
    for (const messageId of targets) {
      let message;
      try {
        message = await client.getMessage(messageId);
      } catch (e) {
        continue; // one unreadable message must not abort the poll
      }
      const parsed = Gmail.messageText(message);
      const candidate = OTP.best(parsed.text, detectionOptions());
      if (candidate) {
        findings.push({
          candidate,
          meta: {
            messageId: message.id,
            from: parsed.from,
            subject: parsed.subject,
            receivedAt: parsed.receivedAt
          }
        });
      }
    }

    // Gmail lists the newest message first, so the first hit is the freshest code.
    const winner = findings.length ? findings[0] : null;

    await markExamined(ids, id);

    const entry = winner ? await deliver(winner.candidate, winner.meta, Boolean(opts.force), id) : null;

    await setStatus(id, { lastPollAt: Date.now(), lastError: "" });
    return { delivered: entry ? entry.code : null, examined: targets.length, found: findings.length };
  } catch (err) {
    const message = String((err && err.message) || err);
    // A single rejected request must not flip the whole account to
    // "disconnected" — the refresh token may still be perfectly valid. Trust
    // the token store, not the error text.
    const stillConnected = await client.connected();
    await setStatus(id, { lastError: message, connected: stillConnected });
    return { error: message };
  } finally {
    pollingIds.delete(id);
    await setStatus(id, { polling: false });
  }
}

// ------------------------------------------------------------------ alarms

async function ensureAlarm() {
  const period = settings.pollMinutes;
  const existing = await browser.alarms.get(POLL_ALARM);
  if (!existing || Math.abs(existing.periodInMinutes - period) >= 0.01) {
    await browser.alarms.clear(POLL_ALARM);
    await browser.alarms.create(POLL_ALARM, { periodInMinutes: period, delayInMinutes: 0.2 });
  }
}

browser.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== POLL_ALARM) return;
  (async () => {
    for (const account of await getAccounts()) poll(account.id, {}).catch(() => {});
    // The event page may have been unloaded while standby was running; restart
    // its fast timer if it is still meant to be active.
    await resumeStandbyIfActive();
  })().catch(() => {});
});

// ----------------------------------------------------------------- standby
//
// "Standby" is a temporary boost the user switches on while waiting for a code:
// the extension polls every few seconds instead of once a minute, then turns
// itself off after the configured duration. It is per account.

async function standbyState(id) {
  const stored = await browser.storage.local.get(key("standby", id));
  const value = stored[key("standby", id)];
  const until = value && Number(value.until);
  if (!Number.isFinite(until) || until <= Date.now()) return null;
  return { until };
}

function clearStandbyTimer(id) {
  if (standbyTimers.has(id)) {
    clearTimeout(standbyTimers.get(id));
    standbyTimers.delete(id);
  }
}

async function startStandby(id, minutes) {
  settings = settings || (await Settings.get());
  const mins = Number.isFinite(minutes) && minutes > 0 ? minutes : settings.standbyMinutes;
  const until = Date.now() + Math.round(mins * 60_000);
  await browser.storage.local.set({ [key("standby", id)]: { until } });
  await setStatus(id, { standbyUntil: until });
  await scheduleStandby(id);
  poll(id, {}).catch(() => {});
  return { ok: true, until };
}

async function stopStandby(id) {
  clearStandbyTimer(id);
  await browser.storage.local.remove(key("standby", id));
  await setStatus(id, { standbyUntil: 0 });
  return { ok: true };
}

async function scheduleStandby(id) {
  clearStandbyTimer(id);
  const state = await standbyState(id);
  if (!state) {
    await stopStandby(id);
    return;
  }
  const interval = Math.max(5, settings.standbySeconds) * 1000;
  const delay = Math.min(interval, Math.max(250, state.until - Date.now()));
  standbyTimers.set(
    id,
    setTimeout(async () => {
      standbyTimers.delete(id);
      if (!(await standbyState(id))) {
        await stopStandby(id);
        return;
      }
      await poll(id, {}).catch(() => {});
      await scheduleStandby(id);
    }, delay)
  );
}

async function resumeStandbyIfActive() {
  settings = settings || (await Settings.get());
  for (const account of await getAccounts()) {
    const state = await standbyState(account.id);
    if (state) {
      await setStatus(account.id, { standbyUntil: state.until });
      await scheduleStandby(account.id);
    } else if (standbyTimers.has(account.id)) {
      await stopStandby(account.id);
    }
  }
}

// ----------------------------------------------------------------- connect

/** The redirect URI to use for a given mode. */
function redirectUriFor(mode) {
  if (mode === "extension") return Gmail.extensionRedirectUri();
  if (mode === "manual") return MANUAL_REDIRECT;
  return Gmail.loopbackRedirectUri(); // "auto"
}

/** State carries the account id so a manual paste lands on the right account. */
function authStateFor(id) {
  return id + "." + Gmail.randomString(24);
}

/** Builds an auth URL for the given redirect, opening Google in a new tab. */
async function startManualFlow(id) {
  const credentials = await Gmail.clientCredentials();
  const pkce = await Gmail.createPkce();
  const state = authStateFor(id);
  const redirectUri = MANUAL_REDIRECT;
  const authUrl = Gmail.buildAuthUrl({
    clientId: credentials.clientId,
    redirectUri,
    codeChallenge: pkce.challenge,
    state
  });

  pendingAuths.set(id, { pkce, redirectUri, state });
  await browser.tabs.create({ url: authUrl });
  await setStatus(id, {
    authState: "awaiting-code",
    message: "Approve access, then paste the code (or the whole redirect URL) below."
  });
  return { ok: true, pending: true, accountId: id };
}

/** Creates a new account and starts its OAuth flow. */
async function addAccount() {
  const account = await addAccountRecord(null);
  await browser.storage.local.set({ activeAccount: account.id });
  return connect(account.id);
}

async function connect(id) {
  settings = settings || (await Settings.get());

  const credentials = await Gmail.clientCredentials();
  if (!credentials.clientId || !credentials.clientSecret) {
    const message = credentials.bundled
      ? "This build has no bundled OAuth credentials. Install an official release or set up your own client under Options → Advanced."
      : "Enter your Google OAuth Client ID and Client secret under Options → Advanced first.";
    if (id) await setStatus(id, { authState: "error", message });
    return { ok: false, error: credentials.bundled ? "missing-oauth-config" : "missing-client-id", accountId: id };
  }
  if (settings.pastedRefreshToken) {
    return connectWithRefreshToken(id, settings.pastedRefreshToken);
  }
  if (settings.redirectMode === "manual") {
    return startManualFlow(id);
  }

  // Automatic flow: launchWebAuthFlow captures the redirect for us, so there is
  // nothing to copy. "auto" uses the loopback redirect (works with a Desktop
  // app client and no domain verification); "extension" uses the published
  // *.extensions.allizom.org redirect.
  const pkce = await Gmail.createPkce();
  const state = authStateFor(id);
  const redirectUri = redirectUriFor(settings.redirectMode);
  const authUrl = Gmail.buildAuthUrl({
    clientId: credentials.clientId,
    redirectUri,
    codeChallenge: pkce.challenge,
    state
  });

  pendingAuths.set(id, { pkce, redirectUri, state });
  await setStatus(id, { authState: "starting", message: "Opening Google's sign-in page…" });

  try {
    const result = await withTimeout(browser.identity.launchWebAuthFlow({ url: authUrl, interactive: true }), 300_000);
    if (!(await accountExists(id))) return { ok: false, error: "cancelled", accountId: id }; // cancelled while signing in
    const code = Gmail.codeFromRedirect(result, state);
    await Gmail.forAccount(id).exchangeCode({ code, codeVerifier: pkce.verifier, redirectUri });
    pendingAuths.delete(id);
    return await finishConnect(id);
  } catch (err) {
    if (settings.redirectMode === "extension") {
      pendingAuths.delete(id);
      await setStatus(id, {
        authState: "error",
        message:
          "The browser redirect did not come back. Unless this build is published on addons.mozilla.org, switch the redirect mode to “Automatic (loopback)” or “Manual paste” in Options."
      });
      return { ok: false, error: String((err && err.message) || err), accountId: id };
    }
    // "auto": the loopback flow failed, so fall back to pasting the code back.
    return startManualFlow(id);
  }
}

async function submitAuthorizationCode(id, value) {
  if (!pendingAuths.has(id)) {
    await setStatus(id, { authState: "error", message: "Start the connection again." });
    return { ok: false, error: "no-pending-auth", accountId: id };
  }
  const pending = pendingAuths.get(id);
  const input = String(value || "").trim();
  if (!input) return { ok: false, error: "empty" };

  try {
    const looksLikeUrl = /^[^\s?#]+(\?|#)/.test(input) || input.includes("=");
    const code = looksLikeUrl ? Gmail.codeFromRedirect(input, pending.state) : input;
    await Gmail.forAccount(id).exchangeCode({
      code,
      codeVerifier: pending.pkce.verifier,
      redirectUri: pending.redirectUri
    });
    pendingAuths.delete(id);
    return await finishConnect(id);
  } catch (err) {
    const message = String((err && err.message) || err);
    await setStatus(id, { authState: "awaiting-code", message });
    return { ok: false, error: message, accountId: id };
  }
}

async function connectWithRefreshToken(id, token) {
  try {
    await setStatus(id, { authState: "starting", message: "Exchanging your refresh token…" });
    await Gmail.forAccount(id).useRefreshToken(token.trim());
    // Consume the pasted token so future accounts use the OAuth flow.
    settings = await Settings.set({ pastedRefreshToken: "" });
    return await finishConnect(id);
  } catch (err) {
    const message = String((err && err.message) || err);
    await setStatus(id, { authState: "error", message: "That refresh token was rejected: " + message });
    return { ok: false, error: message, accountId: id };
  }
}

async function finishConnect(id) {
  if (!(await accountExists(id))) {
    await Gmail.forAccount(id).clearTokens();
    return { ok: false, error: "cancelled", accountId: id };
  }
  const client = Gmail.forAccount(id);
  try {
    const profile = await client.getProfile();
    const email = profile.emailAddress || null;
    await setAccountEmail(id, email);
    await setStatus(id, { connected: true, email, authState: "connected", message: "", lastError: "" });
    poll(id, {}).catch(() => {}); // prove it works straight away
    return { ok: true, email, accountId: id };
  } catch (err) {
    const message = String((err && err.message) || err);
    // The tokens are already in hand, so a failed profile lookup means
    // "connected but the API hiccuped", not "disconnected".
    if (await client.connected()) {
      await setStatus(id, { connected: true, authState: "connected", message: "", lastError: message });
      poll(id, {}).catch(() => {});
      return { ok: true, accountId: id };
    }
    await setStatus(id, {
      connected: false,
      authState: "error",
      message: "Connected, but Gmail rejected the API call: " + message
    });
    return { ok: false, error: message, accountId: id };
  }
}

async function cancelConnect(id) {
  pendingAuths.delete(id);
  clearStandbyTimer(id);
  const client = Gmail.forAccount(id);
  if (!(await client.connected())) {
    // A cancelled, never-connected account should not leave an empty tab behind.
    await browser.storage.local.remove([
      key("status", id), key("prefs", id), key("standby", id), key("tokens", id),
      key("lastCode", id), key("history", id), key("examined", id)
    ]);
    await removeAccount(id);
  } else {
    await setStatus(id, { authState: "idle", message: "" });
  }
  return { ok: true };
}

async function disconnect(id) {
  await Gmail.forAccount(id).revoke();
  pendingAuths.delete(id);
  clearStandbyTimer(id);
  await browser.storage.local.remove([
    key("tokens", id), key("status", id), key("prefs", id), key("standby", id),
    key("lastCode", id), key("history", id), key("examined", id)
  ]);
  await clearLastCodeMirror(id);
  await removeAccount(id);
  return { ok: true };
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for the sign-in redirect.")), ms);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

// ---------------------------------------------------------------- messages

async function getState() {
  const stored = await browser.storage.local.get(["accounts", "activeAccount", "settings"]);
  const accounts = Array.isArray(stored.accounts) ? stored.accounts : [];
  const effectiveSettings = stored.settings || settings || (await Settings.get());

  const keys = [];
  for (const account of accounts) {
    keys.push(
      key("status", account.id), key("lastCode", account.id), key("history", account.id),
      key("prefs", account.id), key("standby", account.id)
    );
  }
  const data = await browser.storage.local.get(keys);
  const accountStates = {};

  for (const account of accounts) {
    const id = account.id;
    const status = Object.assign({}, STATUS_DEFAULTS, data[key("status", id)] || {});
    const standby = data[key("standby", id)];
    status.standbyUntil = standby && Number(standby.until) > Date.now() ? Number(standby.until) : 0;
    const prefs = data[key("prefs", id)] || {};
    accountStates[id] = {
      status,
      lastCode: data[key("lastCode", id)] || null,
      history: Array.isArray(data[key("history", id)]) ? data[key("history", id)] : [],
      prefs: {
        autoCopy: typeof prefs.autoCopy === "boolean" ? prefs.autoCopy : effectiveSettings.autoCopy,
        notify: typeof prefs.notify === "boolean" ? prefs.notify : effectiveSettings.notify
      }
    };
  }

  const active = accounts.some((a) => a.id === stored.activeAccount)
    ? stored.activeAccount
    : accounts.length
      ? accounts[0].id
      : null;

  // Aggregate status for the options page.
  const list = accounts.map((a) => accountStates[a.id].status);
  const connected = accounts.filter((a, i) => list[i].connected);
  const status = {
    connected: connected.length > 0,
    email: connected.length === 1 ? connected[0].email : null,
    accountCount: accounts.length,
    connectedCount: connected.length,
    authState: list.some((s) => s.authState === "awaiting-code" || s.authState === "starting")
      ? "awaiting-code"
      : "idle",
    standbyUntil: list.reduce((max, s) => Math.max(max, s.standbyUntil || 0), 0),
    lastPollAt: list.reduce((max, s) => Math.max(max, s.lastPollAt || 0), 0),
    lastError: list.map((s) => s.lastError).filter(Boolean).join(" · ") || ""
  };

  const credentials = await Gmail.clientCredentials();

  return {
    accounts,
    activeAccount: active,
    accountStates,
    status,
    settings: effectiveSettings,
    config: {
      bundledOAuth: Gmail.bundledOAuthConfigured(),
      useCustomOAuth: Boolean(effectiveSettings.useCustomOAuth),
      credentialsConfigured: Boolean(credentials.clientId && credentials.clientSecret)
    }
  };
}

async function saveSettings(patch) {
  settings = await Settings.set(patch);
  await ensureAlarm();
  await resumeStandbyIfActive();
  return { ok: true, settings };
}

const ACCOUNT_MESSAGES = [
  "setAccountLabel", "submitCode", "cancelConnect", "disconnect", "pollNow", "scanNow",
  "startStandby", "stopStandby", "clearHistory", "saveAccountPrefs"
];

async function handleMessage(message) {
  const id = message && message.accountId;
  const type = message && message.type;
  if (ACCOUNT_MESSAGES.includes(type) && !id) return { ok: false, error: "no-account" };
  switch (type) {
    case "getState":
      return getState();
    case "selectAccount":
      await browser.storage.local.set({ activeAccount: id || null });
      return { ok: true };
    case "setAccountLabel":
      return setAccountLabel(id, message.label);
    case "addAccount":
      return addAccount();
    case "connect":
      return id ? connect(id) : addAccount();
    case "submitCode":
      return submitAuthorizationCode(id, message.value);
    case "cancelConnect":
      return cancelConnect(id);
    case "disconnect":
      return disconnect(id);
    case "pollNow":
      return poll(id, {});
    case "scanNow":
      return poll(id, { ignoreExamined: true, force: true });
    case "startStandby":
      return startStandby(id, message.minutes);
    case "stopStandby":
      return stopStandby(id);
    case "copyCode":
      return copyCode(message.code);
    case "clearClipboard":
      return copyCode("");
    case "clearHistory":
      await clearHistory(id);
      return { ok: true };
    case "saveAccountPrefs":
      return { ok: true, prefs: await savePrefs(id, message.patch || {}) };
    case "saveSettings":
      return saveSettings(message.patch);
    default:
      return { ok: false, error: "unknown message" };
  }
}

browser.runtime.onMessage.addListener((message) =>
  handleMessage(message).catch((err) => {
    const error = String((err && err.message) || err);
    if (message && message.accountId) setStatus(message.accountId, { lastError: error }).catch(() => {});
    return { ok: false, error };
  })
);

// --------------------------------------------------------------- lifecycle

async function init() {
  await migrateLegacy();
  settings = await Settings.get();
  await ensureAlarm();

  for (const account of await getAccounts()) {
    const client = Gmail.forAccount(account.id);
    const connected = await client.connected();
    await setStatus(account.id, { connected });

    if (connected) {
      client
        .getProfile()
        .then((profile) => {
          const email = profile.emailAddress || null;
          setAccountEmail(account.id, email);
          return setStatus(account.id, { email, authState: "connected" });
        })
        .catch((err) => setStatus(account.id, { lastError: String((err && err.message) || err) }));
      poll(account.id, {}).catch(() => {});
    }
  }

  await resumeStandbyIfActive();

  // A pasted refresh token with no accounts yet bootstraps the first one.
  if (settings.pastedRefreshToken && !(await getAccounts()).length) {
    const account = await addAccountRecord(null);
    await browser.storage.local.set({ activeAccount: account.id });
    await connectWithRefreshToken(account.id, settings.pastedRefreshToken);
  }
}

let initPromise = null;
function runInit() {
  if (!initPromise) {
    initPromise = init().finally(() => {
      initPromise = null;
    });
  }
  return initPromise;
}

browser.runtime.onInstalled.addListener(runInit);
browser.runtime.onStartup.addListener(runInit);

runInit();
