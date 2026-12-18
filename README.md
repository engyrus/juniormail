# JuniorMail

A lightweight Chrome side panel extension for previewing and triaging your Gmail inbox right beside your browser tabs.

Google doesn't let sidebars display the Gmail web app, so JuniorMail uses Gmail's read-only Atom feed (`https://mail.google.com/mail/u/<slot>/feed/atom`) to keep a clean, fast preview of your inbox in Chrome's native side panel—no OAuth setup or third-party servers required.

The Gmail Atom feed contains only previews of your 20 most recent new messages, so JuniorMail keeps track of messages locally even after they disappear from the Atom feed. (If you receive more than 20 messages a minute, or close Chrome, you'll miss some.) The feed does not contain any information about a message's labels.

Once JuniorMail has a message, it initially appears in the Unread state. You can triage messages into the following states:

- Seen: Messages that are no longer in the Atom feed (meaning you have read them in Gmail) or have moved to Seen yourself. By default, these disappear from JuniorMail after seven days.
- Kept: Messages you want to save. These are kept as long as you want.
- Trash: Messages you don't want to deal with in JuniorMail anymore. These also disappear after seven days by default.

You can create rules to automatically move messages through these states.

> **Companion, not a replacement:** JuniorMail's organizational features (Unread, Kept, Seen, Trash, and Rules) stay local to your browser to help you triage mail in the sidebar. They do not move messages in Gmail or change their read/unread status.

---

## Features

- **Four triage sections**
  - **Unread** *(red)* — New messages currently in your Gmail Atom feed.
  - **Kept** *(cobalt blue)* — Pinned messages that stay until you explicitly dismiss them, even after they leave the Atom feed.
  - **Seen** *(medium green)* — Messages you've opened, dismissed, or read in Gmail, kept for a configurable retention period (default 7 days) and sorted by most recently seen.
  - **Trash** *(gray)* — Soft-deleted messages tucked into a self-collapsing rescue bin that auto-expires on the same retention schedule.
- **Drag-and-drop & hover-intent cards**
  - Hover briefly over any card to expand the full preview, swap to a clickable compose link for the sender's email, and reveal quick actions (**Keep**, **Move to Seen**, **Restore to Unread**, **Reply**, **Open in Gmail**, **Move to Trash**).
  - Drag any card to collapse the list into four drop targets (**Unread**, **Kept**, **Seen**, **Trash**); your expanded sections and scroll position are restored automatically afterward.
  - Double-click any section header to collapse all sections at once.
- **Multi-account auto-discovery**
  - Automatically detects signed-in Gmail accounts across Chrome's `/u/0/`–`/u/9/` slots while skipping Workspace accounts without a Gmail mailbox.
  - Click the account name in the top-left header to switch accounts.
- **Local triage rules & CSV import (Settings)**
  - **Always mark Seen**, **Never mark Seen** (whitelist mode), **Always mark Kept**, and **Always move to Trash**.
  - Match against **Address**, **Name**, **Subject**, or **Body** with `*` and `?` wildcards (case-insensitive) or blank-field matching.
  - Drag and drop any CSV or text file (such as a Google Contacts CSV export) onto a rule card to bulk-import deduplicated email addresses, with **Undo Import** and **Apply Now**.
- **Customizable display & shortcuts**
  - Switchable **Auto / Light / Dark** theme, compact **Fit cards to messages** mode, single-section accordion mode, configurable retention (`1`–`30` days), and optional auto-move on **Open in Gmail** or **Reply**.
  - Configurable Chrome keyboard shortcuts (in `chrome://extensions/shortcuts`) for opening JuniorMail, switching accounts 1–9, and jumping to any section.

---

## Installation (Load Unpacked)

1. Clone or download this repository:
   ```sh
   git clone https://github.com/engyrus/juniormail.git
   ```
2. Open `chrome://extensions` in Chrome and enable **Developer mode** (top right).
3. Click **Load unpacked** and select the `juniormail` folder.
4. Click the red **Jr** JuniorMail icon in Chrome's toolbar to open the side panel.

Make sure you are signed in to Gmail in Chrome—JuniorMail reads the Atom feed using your existing Chrome session cookies.

---

## Permissions

JuniorMail requests minimal Manifest V3 permissions:

- `sidePanel` — Displays JuniorMail in Chrome's side panel and opens it on toolbar icon click.
- `alarms` — Polls the Gmail Atom feed once a minute in the background.
- `storage` — Stores cached messages, triage state, and settings locally in `chrome.storage.local`.
- `notifications` — Displays optional desktop notifications when new messages land in Unread or Kept.
- `https://mail.google.com/*` — Fetches the Gmail Atom feed using your active Gmail session.

All data stays local in your browser; JuniorMail sends no telemetry or data to any external server.

---

## Development

No build step or external dependencies are required—JuniorMail is plain Manifest V3 HTML, CSS, and ES modules.

### Project structure

```text
manifest.json             Extension manifest (MV3)
icons/                    Extension PNG icons (16, 32, 48, 128 px)
scripts/generate-icons.ps1  PowerShell script to regenerate the PNG icons
sidepanel/                Sidebar UI (HTML, CSS, JS, FOUC-free theme init)
options/                  Two-tab Settings page (Display & Behavior, Rules)
src/
  atom-parser.js          Service-worker-safe Gmail Atom XML parser
  mailto.js               Gmail compose & reply URL builders
  service-worker.js       Background polling, account discovery, commands & actions
  settings.js             Settings schema, wildcard rule matcher, CSV email extractor
  store.js                Message merging, retention pruning, and section sorting
tests/
  juniormail.test.mjs     Node.js unit test suite
```

### Running tests

Requires Node.js 18+:

```sh
node --test tests/juniormail.test.mjs
```
