# VeriSnag

A Firefox extension that watches your linked Gmail accounts for one-time
passcodes (OTPs), finds the newest code, and copies it to your clipboard
automatically — without opening Gmail.

VeriSnag is completely free and open source: no plans, subscriptions, trials,
or license keys, and no limit on the number of Gmail accounts.

No Google Cloud project or OAuth setup is needed: just install VeriSnag and sign
in with Google.

## Features

- **Multiple Gmail accounts, isolated per tab** — the popup shows one tab per
  account, each with its own current OTP, code history, copy button, auto-copy
  and notification toggles, standby timer, and manual scan actions. Codes and
  history never cross between accounts.
- **Automatic clipboard copy** — detected codes are copied straight to the
  clipboard; notifications tell you which account received the code.
- **Standby mode** — temporarily polls one account every few seconds while you
  wait for a code, then switches back to the normal schedule.
- **Optional auto-fill** — fills on-page `one-time-code` fields with the newest
  code captured from any account (requires site access permission).
- **Custom account labels** — rename accounts in the popup or Options page.
- **Light and pitch-black dark themes** — toggle from the popup or Options header.
- **Private by design** — all scanning and detection runs in your browser; no
  emails or codes are sent to any server.

## Requirements

- Firefox 140 or newer.
- A Google account with Gmail access.

## Getting started

### Install and connect

1. Install VeriSnag from [Mozilla Add-ons](https://addons.mozilla.org/).
2. Click **Connect another Gmail account** in Options (or **Connect Gmail** in the
   popup) and approve read-only access to Gmail.
3. Codes are detected and copied automatically. Open the popup at any time to see
   the latest code, history, and per-account controls.

Sign-in is handled automatically by Firefox, so there is nothing to copy or
paste. If automatic sign-in does not work in your setup, Options → Advanced
offers a manual paste fallback.

> **Google's "unverified app" warning:** Gmail's read-only scope is classified as
> restricted by Google. Until the app passes Google's verification you may see an
> "unverified app" warning, and Google caps unverified apps at 100 accounts.
> Choose **Advanced → Continue to VeriSnag** to grant read-only access.

## Using VeriSnag

### Accounts and the popup

- Click **+ Add account** in the popup (or **Connect another Gmail account** in
  Options) to link another Google account. There is no account limit.
- Click **Rename** in an account's popup panel or in the Options account list to
  give it a custom label (up to 60 characters). Clearing the label restores the
  email address as the display name.
- Notifications name the account that received the code; optional auto-fill uses
  the newest code from any linked account.
- Polling, detection, and appearance settings are shared across accounts, while
  tokens, status, last code, history, standby, and popup toggles are kept
  separate per account.

### Standby mode

Normal polling is intentionally slow to stay within the Gmail API quota. Enable
**Standby** in an account's popup tab when you are waiting for a code to poll it
every few seconds instead. Standby turns itself off after the configured
duration, or immediately with **Stop standby**. Each account has its own standby
timer.

| Setting | Default | Meaning |
| --- | --- | --- |
| Normal check frequency | 1 min | Cadence when standby is off. |
| Standby check frequency | 20 s | Cadence while standby is on. |
| Standby duration | 10 min | How long standby runs before stopping. |

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| Lookback | 24 h | Only scan messages newer than this. |
| Sender filter | — | Extra Gmail search term, e.g. `from:bank.com`. |
| Include Promotions/Social | off | Scan categories that are ignored by default. |
| Code lengths | 4, 5, 6, 7, 8 | Digit counts to accept. |
| Allow alphanumeric | off | Also accept codes like `7F3K-9QX2`. |
| Min score | 30 | Candidates below this confidence are ignored. |
| Auto-copy | on | Default for new accounts; each tab can override it. |
| Notify | on | Default for new accounts; each tab can override it. |
| Auto-fill | off | Fill on-page `one-time-code` fields with the newest code from any account (asks for site access). |
| Theme | light | Switch to the pitch-black dark theme from the popup or Options header. |

Options → Advanced also lets you change the sign-in redirect mode (automatic or
manual paste) if automatic sign-in fails on your setup.

## Detection

The scanner scores every candidate against nearby keywords ("verification
code", "OTP", "2FA", …), line position, character grouping, and noise
down-weights (dates, order numbers, phone-like runs, repeated digits). Adjust
**Min score** to trade off false positives against missed codes.

## Privacy and permissions

All scanning and code detection happens locally in Firefox. OAuth tokens,
settings, and a short history of detected codes are stored on your device. The
only external services contacted are Google's OAuth and Gmail APIs for sign-in
and reading the messages needed to find codes. No emails or codes are ever sent
to them, and the extension does not contact any payment, analytics, or licensing
service.

VeriSnag's use and transfer to any other app of information received from Google
APIs adheres to the
[Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy),
including the Limited Use requirements.

Requested permissions: `identity`, `storage`, `alarms`, `clipboardWrite`, and
`notifications`. Optional site access (`<all_urls>`) is only requested when you
enable auto-fill, and is used only to fill focused one-time-code fields.

Read the full [Privacy Policy](https://dilshanharshajith.github.io/VeriSnag/privacy.html)
and [Terms of Service](https://dilshanharshajith.github.io/VeriSnag/terms.html).

## Support

See [SUPPORT.md](SUPPORT.md) for ways to get help and contribute.

## License

GPL-3.0 — see [LICENSE](LICENSE).
