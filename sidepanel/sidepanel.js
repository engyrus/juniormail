import {
  getSeenSinceMs,
  isMessageHidden,
  isMessageKept,
  isMessageSeen,
  isMessageUnread,
  sortMessages,
  toTimestampMs,
} from '../src/store.js';
import { buildGmailComposeUrl, buildGmailNewMessageUrl } from '../src/mailto.js';
import { cleanEmailText } from '../src/atom-parser.js';
import { SETTINGS_STORAGE_KEY, normalizeSettings, retentionDaysToMs } from '../src/settings.js';

const THEME_STORAGE_KEY = 'juniormail-color-scheme';
const COLLAPSED_STORAGE_KEY = 'juniormail-collapsed-sections';
const HOVER_EXPAND_DELAY_MS = 150;
const STORAGE_KEYS = {
  MESSAGES: 'messagesById',
  META: 'feedMeta',
  ACCOUNT_INDEX: 'accountIndex',
  ACCOUNTS: 'discoveredAccounts',
  SECTION_COMMAND: 'sectionCommand',
  HAS_SEEN_WELCOME: 'hasSeenWelcome',
};

function loadCollapsedSections() {
  try {
    const raw = localStorage.getItem(COLLAPSED_STORAGE_KEY);
    if (!raw) return { hidden: true };
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return { hidden: true, ...parsed };
    }
    return { hidden: true };
  } catch {
    return { hidden: true };
  }
}

function saveCollapsedSections(state) {
  try {
    localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage errors
  }
}

// Local UI state (ephemeral to the open side panel view)
let currentMessagesById = {};
let currentMeta = {};
let currentAccountIndex = 0;
let discoveredAccounts = [];
let userSettings = normalizeSettings(null);
let knownMessageIds = new Set();
let hasLoadedInitialMessages = false;
let isPointerInSidebar = false;
let searchQuery = '';
let collapsedSections = loadCollapsedSections();
let preHiddenCollapsedState = null;
let lastSectionClick = { key: null, time: 0 };
const DOUBLE_CLICK_MS = 350;

// DOM references
const accountHeadingEl = document.getElementById('account-heading');
const accountsBtnEl = document.getElementById('accounts-btn');
const unreadBadgeEl = document.getElementById('unread-badge');
const composeBtn = document.getElementById('compose-btn');
const openGmailBtn = document.getElementById('open-gmail-btn');
const refreshBtn = document.getElementById('refresh-btn');
const settingsBtn = document.getElementById('settings-btn');
const accountsPopoverEl = document.getElementById('accounts-popover');
const accountsMenuListEl = document.getElementById('accounts-menu-list');
const detectAccountsBtn = document.getElementById('detect-accounts-btn');
const detectAccountsLabelEl = document.getElementById('detect-accounts-label');

const searchInputEl = document.getElementById('search-input');

const messageScrollerEl = document.getElementById('message-scroller');
const dropTargetsEl = document.getElementById('drop-targets');
const messageListEl = document.getElementById('message-list');
const signedOutStateEl = document.getElementById('signed-out-state');
const signinGmailBtn = document.getElementById('signin-gmail-btn');
const signinRetryBtn = document.getElementById('signin-retry-btn');

const emptyStateEl = document.getElementById('empty-state');
const emptyTitleEl = document.getElementById('empty-title');
const emptyBodyEl = document.getElementById('empty-body');
const welcomeOverlayEl = document.getElementById('welcome-overlay');
const welcomeOkBtn = document.getElementById('welcome-ok-btn');

// --- Theme Sync (controlled from Settings page via localStorage) ---

function getStoredTheme() {
  try {
    const val = localStorage.getItem(THEME_STORAGE_KEY);
    return val === 'light' || val === 'dark' ? val : null;
  } catch {
    return null;
  }
}

function applyThemeToDocument(override) {
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) {
    meta.content = override === 'light' || override === 'dark' ? override : 'light dark';
  }
}

window.addEventListener('storage', (event) => {
  if (event.key === THEME_STORAGE_KEY) {
    applyThemeToDocument(getStoredTheme());
  }
});

// --- Formatting Helpers ---

function formatRelativeTime(timestampMs) {
  if (!timestampMs) return '';
  const now = Date.now();
  const diffSec = Math.max(0, Math.floor((now - timestampMs) / 1000));

  if (diffSec < 60) return 'Now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;

  const date = new Date(timestampMs);
  const today = new Date(now);
  const yesterday = new Date(now - 86400000);

  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return 'Yesterday';
  }

  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() !== today.getFullYear() ? 'numeric' : undefined,
  }).format(date);
}

function formatExactTime(timestampMs) {
  if (!timestampMs) return '';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(timestampMs));
}

function formatRemainingRetention(seenSinceMs) {
  const retentionDays = userSettings.seenRetentionDays;
  const retentionMs = retentionDaysToMs(retentionDays);
  if (typeof seenSinceMs !== 'number') {
    return retentionDays === 1 ? 'Kept 1 day more' : `Kept ${retentionDays} days more`;
  }
  const remainingMs = Math.max(0, retentionMs - (Date.now() - seenSinceMs));
  const days = Math.max(1, Math.ceil(remainingMs / (24 * 60 * 60 * 1000)));
  return days === 1 ? 'Kept 1 day more' : `Kept ${days} days more`;
}

function formatLastUpdated(timestampMs) {
  if (!timestampMs) return 'Waiting for first sync…';
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 15) return 'Updated just now';
  if (diffSec < 60) return `Updated ${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `Updated ${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  return `Updated ${diffHr}h ago`;
}

function getSafeGmailUrl(url) {
  const fallback = `https://mail.google.com/mail/u/${currentAccountIndex}/`;
  if (!url || typeof url !== 'string') return fallback;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' && parsed.hostname.endsWith('google.com')) {
      return parsed.href;
    }
  } catch {
    // Fall through to default
  }
  return fallback;
}

async function openUrlInTab(url) {
  try {
    await chrome.tabs.create({ url: getSafeGmailUrl(url) });
  } catch (err) {
    console.error('Failed to open tab:', err);
  }
}

// --- Rendering ---

function createExternalIconSvg() {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '13');
  svg.setAttribute('height', '13');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const path = document.createElementNS(svgNS, 'path');
  path.setAttribute('d', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6');
  const poly = document.createElementNS(svgNS, 'polyline');
  poly.setAttribute('points', '15 3 21 3 21 9');
  const line = document.createElementNS(svgNS, 'line');
  line.setAttribute('x1', '10');
  line.setAttribute('y1', '14');
  line.setAttribute('x2', '21');
  line.setAttribute('y2', '3');

  svg.append(path, poly, line);
  return svg;
}

function createKeepActionIconSvg() {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '13');
  svg.setAttribute('height', '13');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.1');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const path = document.createElementNS(svgNS, 'path');
  path.setAttribute('d', 'M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z');
  svg.appendChild(path);
  return svg;
}

function createCheckActionIconSvg() {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.3');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const poly = document.createElementNS(svgNS, 'polyline');
  poly.setAttribute('points', '20 6 9 17 4 12');
  svg.appendChild(poly);
  return svg;
}

function createReplyActionIconSvg() {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '13');
  svg.setAttribute('height', '13');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.1');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const poly = document.createElementNS(svgNS, 'polyline');
  poly.setAttribute('points', '9 17 4 12 9 7');
  const path = document.createElementNS(svgNS, 'path');
  path.setAttribute('d', 'M20 18v-2a4 4 0 0 0-4-4H4');
  svg.append(poly, path);
  return svg;
}

function createTrashActionIconSvg() {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '13');
  svg.setAttribute('height', '13');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.1');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const poly = document.createElementNS(svgNS, 'polyline');
  poly.setAttribute('points', '3 6 5 6 21 6');
  const path = document.createElementNS(svgNS, 'path');
  path.setAttribute('d', 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6');
  const top = document.createElementNS(svgNS, 'path');
  top.setAttribute('d', 'M10 11v6');
  const top2 = document.createElementNS(svgNS, 'path');
  top2.setAttribute('d', 'M14 11v6');
  const lid = document.createElementNS(svgNS, 'path');
  lid.setAttribute('d', 'M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2');

  svg.append(poly, path, top, top2, lid);
  return svg;
}

function createRestoreActionIconSvg() {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '13');
  svg.setAttribute('height', '13');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.1');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const rect = document.createElementNS(svgNS, 'rect');
  rect.setAttribute('x', '2');
  rect.setAttribute('y', '4');
  rect.setAttribute('width', '20');
  rect.setAttribute('height', '16');
  rect.setAttribute('rx', '2');
  const flap = document.createElementNS(svgNS, 'polyline');
  flap.setAttribute('points', '22,6 12,13 2,6');
  svg.append(rect, flap);
  return svg;
}

function buildMessageCard(msg) {
  const isHidden = isMessageHidden(msg);
  const isKept = isMessageKept(msg);
  const isSeen = isMessageSeen(msg);
  const isUnread = isMessageUnread(msg);
  const canRestoreToUnread = isSeen && Boolean(msg.inFeed);
  const msgTimeMs = toTimestampMs(msg.issued || msg.modified) || msg.firstSeenAt || 0;

  const card = document.createElement('article');
  card.className = 'message-card';
  if (isKept) card.classList.add('message-card--kept');
  if (isSeen) card.classList.add('message-card--seen');
  if (isHidden) card.classList.add('message-card--hidden');
  card.tabIndex = 0;
  card.draggable = true;

  const sourceSection = isUnread ? 'unread' : isKept ? 'kept' : isSeen ? 'seen' : 'hidden';
  card.addEventListener('dragstart', (e) => {
    startMessageDrag(e, msg, sourceSection);
  });
  card.addEventListener('dragend', () => {
    endMessageDrag();
  });

  // Header row: subject (always single-line, tooltip for full text) + meta (seen tag, time)
  const header = document.createElement('div');
  header.className = 'card-header';

  const subjectText = msg.title || '(no subject)';
  const subject = document.createElement('h3');
  subject.className = 'card-subject';
  subject.textContent = subjectText;
  subject.title = subjectText;

  const meta = document.createElement('div');
  meta.className = 'card-meta';

  const timeEl = document.createElement('time');
  timeEl.className = 'card-time';
  timeEl.textContent = formatRelativeTime(msgTimeMs);
  if (msgTimeMs) {
    timeEl.dateTime = new Date(msgTimeMs).toISOString();
    timeEl.title = formatExactTime(msgTimeMs);
  }
  meta.appendChild(timeEl);

  header.append(subject, meta);

  // Mini-header grouping subject + sender tightly together
  const headingGroup = document.createElement('div');
  headingGroup.className = 'card-heading-group';

  // Sender row: "from" + sender name + hover-revealed email reply link on the same line
  const senderRow = document.createElement('div');
  senderRow.className = 'card-sender-row';

  const fromPrefix = document.createElement('span');
  fromPrefix.className = 'sender-prefix';
  fromPrefix.textContent = 'from';
  senderRow.appendChild(fromPrefix);

  const displayName = msg.authorName || msg.authorEmail || 'Unknown sender';
  const sender = document.createElement('span');
  sender.className = 'sender-name';
  sender.textContent = displayName;
  senderRow.appendChild(sender);

  const newEmailHref = buildGmailNewMessageUrl(msg.authorEmail, currentAccountIndex);
  if (msg.authorEmail && newEmailHref) {
    sender.classList.add('sender-name--swap-on-hover');
    const emailEl = document.createElement('a');
    emailEl.className = 'card-sender-email';
    emailEl.href = newEmailHref;
    emailEl.textContent = msg.authorEmail;
    emailEl.title = `Email ${msg.authorEmail} in Gmail`;
    emailEl.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openUrlInTab(newEmailHref);
    });
    senderRow.appendChild(emailEl);
  }

  headingGroup.append(header, senderRow);

  // Snippet (cleaned to strip preheader spacer chars & excess whitespace)
  const cleanedSummary = cleanEmailText(msg.summary || '');
  const snippet = document.createElement('p');
  snippet.className = 'card-snippet';
  if (cleanedSummary) {
    snippet.textContent = cleanedSummary;
  } else {
    snippet.classList.add('card-snippet--empty');
    snippet.textContent = "I ain't got no body";
  }

  // Expanded detail section (revealed on hover / keyboard focus)
  const details = document.createElement('div');
  details.className = 'card-details';

  const detailRow = document.createElement('div');
  detailRow.className = 'card-detail-row';

  const actionsGroup = document.createElement('div');
  actionsGroup.className = 'card-detail-actions';

  if (isHidden) {
    const restoreSeenBtn = document.createElement('button');
    restoreSeenBtn.className = 'card-action-btn card-action-btn--dismiss';
    restoreSeenBtn.type = 'button';
    restoreSeenBtn.title = 'Move to Seen';
    restoreSeenBtn.setAttribute('aria-label', `Move "${subjectText}" to Seen`);
    restoreSeenBtn.appendChild(createCheckActionIconSvg());
    restoreSeenBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        await chrome.runtime.sendMessage({ type: 'RESTORE_FROM_HIDDEN', id: msg.id });
      } catch (err) {
        console.error('Failed to restore trashed message:', err);
      }
    });
    actionsGroup.appendChild(restoreSeenBtn);
  } else {
    if (!isKept) {
      const keepBtn = document.createElement('button');
      keepBtn.className = 'card-action-btn card-action-btn--keep';
      keepBtn.type = 'button';
      keepBtn.title = 'Keep message';
      keepBtn.setAttribute('aria-label', `Keep "${subjectText}"`);
      keepBtn.appendChild(createKeepActionIconSvg());
      keepBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          await chrome.runtime.sendMessage({ type: 'KEEP_MESSAGE', id: msg.id });
        } catch (err) {
          console.error('Failed to keep message:', err);
        }
      });
      actionsGroup.appendChild(keepBtn);
    }

    if (isUnread || isKept) {
      const dismissBtn = document.createElement('button');
      dismissBtn.className = 'card-action-btn card-action-btn--dismiss';
      dismissBtn.type = 'button';
      dismissBtn.title = 'Move to Seen';
      dismissBtn.setAttribute('aria-label', `Move "${subjectText}" to Seen`);
      dismissBtn.appendChild(createCheckActionIconSvg());
      dismissBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          await chrome.runtime.sendMessage({ type: 'DISMISS_MESSAGE', id: msg.id });
        } catch (err) {
          console.error('Failed to dismiss message:', err);
        }
      });
      actionsGroup.appendChild(dismissBtn);
    } else if (canRestoreToUnread) {
      const restoreBtn = document.createElement('button');
      restoreBtn.className = 'card-action-btn';
      restoreBtn.type = 'button';
      restoreBtn.title = 'Restore to Unread';
      restoreBtn.setAttribute('aria-label', `Restore "${subjectText}" to Unread`);
      restoreBtn.appendChild(createRestoreActionIconSvg());
      restoreBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          await chrome.runtime.sendMessage({ type: 'RESTORE_MESSAGE', id: msg.id });
        } catch (err) {
          console.error('Failed to restore message:', err);
        }
      });
      actionsGroup.appendChild(restoreBtn);
    }
  }

  const replyHref = !isHidden ? buildGmailComposeUrl(msg, currentAccountIndex) : '';
  if (replyHref) {
    const replyBtn = document.createElement('button');
    replyBtn.className = 'card-action-btn';
    replyBtn.type = 'button';
    replyBtn.title = `Reply to ${msg.authorEmail}`;
    replyBtn.setAttribute('aria-label', `Reply to "${subjectText}"`);
    replyBtn.appendChild(createReplyActionIconSvg());
    replyBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      openUrlInTab(replyHref);
      const dest = userSettings.moveRepliedTo;
      try {
        if (dest === 'kept' && !isKept) {
          await chrome.runtime.sendMessage({ type: 'KEEP_MESSAGE', id: msg.id });
        } else if (dest === 'seen' && !isSeen) {
          await chrome.runtime.sendMessage({ type: 'DISMISS_MESSAGE', id: msg.id });
        } else if (dest === 'trash' && !isHidden) {
          await chrome.runtime.sendMessage({ type: 'DELETE_MESSAGE', id: msg.id });
        }
      } catch (err) {
        console.error('Failed to move replied message:', err);
      }
    });
    actionsGroup.appendChild(replyBtn);
  }

  const openMessageInGmail = async () => {
    openUrlInTab(msg.link);
    if (isUnread && userSettings.markSeenOnOpen) {
      try {
        await chrome.runtime.sendMessage({ type: 'MARK_MESSAGE_SEEN', id: msg.id });
      } catch (err) {
        console.error('Failed to mark message seen:', err);
      }
    }
  };

  card.addEventListener('dblclick', (e) => {
    if (e.target instanceof Element && e.target.closest('button, a')) return;
    window.getSelection()?.removeAllRanges();
    openMessageInGmail();
  });

  const quickOpen = document.createElement('button');
  quickOpen.className = 'card-action-btn';
  quickOpen.type = 'button';
  quickOpen.title = 'Open in Gmail';
  quickOpen.setAttribute('aria-label', `Open "${subjectText}" in Gmail`);
  quickOpen.appendChild(createExternalIconSvg());
  quickOpen.addEventListener('click', (e) => {
    e.stopPropagation();
    openMessageInGmail();
  });
  actionsGroup.appendChild(quickOpen);

  if (isSeen) {
    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'card-action-btn';
    deleteBtn.type = 'button';
    deleteBtn.title = 'Move to Trash';
    deleteBtn.setAttribute('aria-label', `Move "${subjectText}" to Trash`);
    deleteBtn.appendChild(createTrashActionIconSvg());
    deleteBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        await chrome.runtime.sendMessage({ type: 'DELETE_MESSAGE', id: msg.id });
      } catch (err) {
        console.error('Failed to move message to Trash:', err);
      }
    });
    actionsGroup.appendChild(deleteBtn);
  }

  const exactTimeText = formatExactTime(msgTimeMs);
  const exactTimeEl = document.createElement('span');
  exactTimeEl.className = 'card-detail-time';
  if (isSeen || isHidden) {
    const retentionText = formatRemainingRetention(getSeenSinceMs(msg));
    exactTimeEl.textContent = exactTimeText ? `${retentionText} · ${exactTimeText}` : retentionText;
  } else {
    exactTimeEl.textContent = exactTimeText;
  }

  detailRow.append(actionsGroup, exactTimeEl);
  details.appendChild(detailRow);

  card.append(headingGroup, snippet, details);

  return card;
}

function matchesSearch(msg, query) {
  if (!query) return true;
  const q = query.toLowerCase();
  return (
    (msg.title && msg.title.toLowerCase().includes(q)) ||
    (msg.summary && msg.summary.toLowerCase().includes(q)) ||
    (msg.authorName && msg.authorName.toLowerCase().includes(q)) ||
    (msg.authorEmail && msg.authorEmail.toLowerCase().includes(q))
  );
}

function createCheckIconSvg() {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('class', 'menu-check');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const poly = document.createElementNS(svgNS, 'polyline');
  poly.setAttribute('points', '20 6 9 17 4 12');
  svg.appendChild(poly);
  return svg;
}

async function selectAccountIndex(accountIndex) {
  if (accountsPopoverEl.matches(':popover-open')) {
    accountsPopoverEl.hidePopover();
  }
  if (accountIndex === currentAccountIndex) return;

  refreshBtn.classList.add('is-spinning');
  try {
    await chrome.runtime.sendMessage({ type: 'SET_ACCOUNT_INDEX', accountIndex });
    await loadStateFromStorage();
  } catch (err) {
    console.error('Failed to switch account:', err);
  } finally {
    refreshBtn.classList.remove('is-spinning');
  }
}

function renderAccountsMenu() {
  accountsMenuListEl.replaceChildren();

  const hasDiscovered = Array.isArray(discoveredAccounts) && discoveredAccounts.length > 0;
  if (!hasDiscovered) {
    const empty = document.createElement('div');
    empty.className = 'menu-empty';
    empty.textContent = 'No signed-in Gmail accounts found.';
    accountsMenuListEl.appendChild(empty);
    return;
  }

  for (const acc of discoveredAccounts) {
    const isSelected = acc.index === currentAccountIndex;
    const item = document.createElement('button');
    item.className = 'menu-item';
    if (isSelected) item.classList.add('is-selected');
    item.type = 'button';
    item.setAttribute('role', 'menuitemradio');
    item.setAttribute('aria-checked', String(isSelected));

    const label = document.createElement('span');
    label.className = 'menu-account-email';
    label.textContent = acc.email || `Account ${acc.index}`;
    label.title = acc.email || `Account ${acc.index}`;

    const slot = document.createElement('span');
    slot.className = 'menu-account-slot';
    slot.textContent = `/u/${acc.index}/`;

    item.append(createCheckIconSvg(), label, slot);
    item.addEventListener('click', () => {
      selectAccountIndex(acc.index);
    });
    accountsMenuListEl.appendChild(item);
  }
}

function formatAccountHeading(email) {
  if (!email) return 'JuniorMail';
  return email.replace(/@gmail\.com$/i, '');
}

function renderAccountHeading() {
  const email =
    currentMeta.accountEmail ||
    discoveredAccounts.find((a) => a.index === currentAccountIndex)?.email ||
    '';
  accountHeadingEl.textContent = formatAccountHeading(email);
  accountsBtnEl.title = email ? `${email} — Switch Gmail account` : 'Switch Gmail account';
}

function getActiveAccountLabel() {
  if (currentMeta.accountEmail) return currentMeta.accountEmail;
  const match = discoveredAccounts.find((a) => a.index === currentAccountIndex);
  if (match?.email) return match.email;
  return `account /u/${currentAccountIndex}/`;
}

function updateRefreshErrorState(hasError) {
  if (hasError) {
    const tooltip = `Unable to read Atom feed for ${getActiveAccountLabel()}`;
    refreshBtn.classList.add('is-error');
    refreshBtn.title = tooltip;
    refreshBtn.setAttribute('aria-label', tooltip);
  } else {
    const updated = formatLastUpdated(currentMeta.lastUpdatedAt);
    const tooltip = `Refresh inbox · ${updated}`;
    refreshBtn.classList.remove('is-error');
    refreshBtn.title = tooltip;
    refreshBtn.setAttribute('aria-label', tooltip);
  }
}

function createDisclosureTriangleSvg() {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('class', 'section-disclosure');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('width', '10');
  svg.setAttribute('height', '10');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');

  const poly = document.createElementNS(svgNS, 'polygon');
  poly.setAttribute('points', '2,3.5 10,3.5 6,9');
  svg.appendChild(poly);
  return svg;
}

function buildSectionHeader(key, label, count) {
  const isCollapsed = Boolean(collapsedSections[key]);
  const header = document.createElement('div');
  header.className = `section-divider section-divider--${key}`;
  header.dataset.sectionKey = key;
  header.tabIndex = 0;
  header.setAttribute('role', 'button');
  header.setAttribute('aria-expanded', String(!isCollapsed));
  header.title = isCollapsed
    ? `Show ${label} messages (double-click to collapse all)`
    : `Hide ${label} messages (double-click to collapse all)`;

  const titleEl = document.createElement('span');
  titleEl.className = 'section-divider-title';
  titleEl.textContent = label;

  let centerEl;
  if (key === 'hidden') {
    centerEl = document.createElement('span');
  } else {
    const bulkBtn = document.createElement('button');
    bulkBtn.className = 'section-bulk-btn';
    bulkBtn.type = 'button';
    if (key === 'seen') {
      bulkBtn.title = 'Move all Seen messages to Trash';
      bulkBtn.append(createTrashActionIconSvg(), document.createTextNode('Trash All'));
      bulkBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          await chrome.runtime.sendMessage({ type: 'DELETE_ALL_SEEN' });
        } catch (err) {
          console.error('Failed to move all seen messages to Trash:', err);
        }
      });
    } else {
      bulkBtn.title = `Move all ${label} messages to Seen`;
      bulkBtn.append(createCheckActionIconSvg(), document.createTextNode('Move All to Seen'));
      bulkBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          await chrome.runtime.sendMessage({ type: 'MOVE_SECTION_TO_SEEN', section: key });
        } catch (err) {
          console.error(`Failed to move ${key} messages to seen:`, err);
        }
      });
    }
    centerEl = bulkBtn;
  }

  const right = document.createElement('span');
  right.className = 'section-divider-right';

  const countEl = document.createElement('span');
  countEl.className = 'section-divider-count';
  countEl.textContent = String(count);

  right.append(countEl, createDisclosureTriangleSvg());
  header.append(titleEl, centerEl, right);

  const handleToggle = () => {
    const now = performance.now();
    if (lastSectionClick.key === key && now - lastSectionClick.time <= DOUBLE_CLICK_MS) {
      lastSectionClick = { key: null, time: 0 };
      preHiddenCollapsedState = null;
      collapsedSections = { unread: true, kept: true, seen: true, hidden: true };
    } else {
      lastSectionClick = { key, time: now };
      const willExpand = isCollapsed;
      if (key === 'hidden') {
        if (willExpand) {
          preHiddenCollapsedState = {
            unread: Boolean(collapsedSections.unread),
            kept: Boolean(collapsedSections.kept),
            seen: Boolean(collapsedSections.seen),
          };
          collapsedSections = { unread: true, kept: true, seen: true, hidden: false };
        } else if (preHiddenCollapsedState) {
          collapsedSections = { ...preHiddenCollapsedState, hidden: true };
          preHiddenCollapsedState = null;
        } else {
          collapsedSections = { ...collapsedSections, hidden: true };
        }
      } else {
        preHiddenCollapsedState = null;
        if (willExpand) {
          collapsedSections = userSettings.accordionSections
            ? { unread: true, kept: true, seen: true, hidden: true, [key]: false }
            : { ...collapsedSections, [key]: false, hidden: true };
        } else {
          collapsedSections = { ...collapsedSections, [key]: true };
        }
      }
    }
    saveCollapsedSections(collapsedSections);
    render();
  };

  header.addEventListener('click', handleToggle);
  header.addEventListener('keydown', (e) => {
    if (e.target !== header) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleToggle();
    }
  });

  return header;
}

function render() {
  renderAccountHeading();
  const allMessages = sortMessages(currentMessagesById);
  const unreadMessages = allMessages.filter((m) => isMessageUnread(m));
  const triagedInFeedCount = Object.values(currentMessagesById).filter(
    (m) => m && m.inFeed && (m.dismissed || m.kept || m.hidden)
  ).length;

  // Header unread badge
  const rawCount =
    currentMeta.status === 'ok' && Number.isFinite(currentMeta.fullcount)
      ? currentMeta.fullcount
      : unreadMessages.length;
  const badgeCount = Math.max(0, rawCount - triagedInFeedCount);

  if (badgeCount > 0 && currentMeta.status !== 'signed_out') {
    unreadBadgeEl.textContent = badgeCount > 99 ? '99+' : String(badgeCount);
    unreadBadgeEl.hidden = false;
  } else {
    unreadBadgeEl.hidden = true;
  }

  // Header refresh button error indicator
  const isSignedOut = currentMeta.status === 'signed_out';
  const hasFeedError = currentMeta.status === 'error' || isSignedOut;
  updateRefreshErrorState(hasFeedError && !refreshBtn.classList.contains('is-spinning'));

  // Signed-out state (takes over main area when signed out and no cached messages)
  if (isSignedOut && allMessages.length === 0) {
    resetHoverIntent();
    messageListEl.replaceChildren();
    emptyStateEl.hidden = true;
    signedOutStateEl.hidden = false;
    return;
  }

  signedOutStateEl.hidden = true;

  // Apply search across all sections
  const filtered = allMessages.filter((msg) => matchesSearch(msg, searchQuery));

  resetHoverIntent();
  messageListEl.replaceChildren();

  if (filtered.length === 0) {
    emptyStateEl.hidden = false;
    if (searchQuery) {
      emptyTitleEl.textContent = 'No matching messages';
      emptyBodyEl.textContent = `Nothing matched "${searchQuery}".`;
    } else {
      emptyTitleEl.textContent = 'All caught up';
      emptyBodyEl.textContent = 'No unread messages in your Gmail inbox right now.';
    }
    return;
  }

  emptyStateEl.hidden = true;

  const sections = [
    { key: 'unread', label: 'Unread', items: filtered.filter((m) => isMessageUnread(m)) },
    { key: 'kept', label: 'Kept', items: filtered.filter((m) => isMessageKept(m)) },
    { key: 'seen', label: 'Seen', items: filtered.filter((m) => isMessageSeen(m)) },
    { key: 'hidden', label: 'Trash', items: filtered.filter((m) => isMessageHidden(m)) },
  ];

  // In single-section mode, keep at most one populated section expanded
  if (userSettings.accordionSections) {
    let foundExpanded = false;
    let changedCollapsed = false;
    const nextCollapsed = { ...collapsedSections };
    for (const s of sections) {
      if (s.items.length === 0) continue;
      if (!nextCollapsed[s.key]) {
        if (foundExpanded) {
          nextCollapsed[s.key] = true;
          changedCollapsed = true;
        } else {
          foundExpanded = true;
        }
      }
    }
    if (changedCollapsed) {
      collapsedSections = nextCollapsed;
      saveCollapsedSections(collapsedSections);
    }
  } else {
    // Hidden is always collapsed whenever any other populated section is expanded
    const anyPrimaryExpanded = sections
      .slice(0, 3)
      .some((s) => s.items.length > 0 && !collapsedSections[s.key]);
    if (anyPrimaryExpanded && !collapsedSections.hidden) {
      collapsedSections = { ...collapsedSections, hidden: true };
      saveCollapsedSections(collapsedSections);
    }
  }

  const fragment = document.createDocumentFragment();
  for (const section of sections) {
    if (section.items.length === 0) continue;
    fragment.appendChild(buildSectionHeader(section.key, section.label, section.items.length));
    if (!collapsedSections[section.key]) {
      for (const msg of section.items) {
        fragment.appendChild(buildMessageCard(msg));
      }
    }
  }

  messageListEl.appendChild(fragment);

  if (pendingRestoreScrollTop !== null && !activeDrag) {
    const targetScroll = pendingRestoreScrollTop;
    pendingRestoreScrollTop = null;
    requestAnimationFrame(() => {
      messageScrollerEl.scrollTop = targetScroll;
    });
  }
}

// --- Data Loading & Service Worker Messaging ---

function applyDisplaySettings() {
  document.body.classList.toggle('fit-cards', Boolean(userSettings.fitCardsToMessages));
}

async function loadStateFromStorage() {
  try {
    const data = await chrome.storage.local.get({
      [STORAGE_KEYS.MESSAGES]: {},
      [STORAGE_KEYS.META]: {},
      [STORAGE_KEYS.ACCOUNT_INDEX]: 0,
      [STORAGE_KEYS.ACCOUNTS]: [],
      [SETTINGS_STORAGE_KEY]: null,
      [STORAGE_KEYS.HAS_SEEN_WELCOME]: false,
    });
    currentMessagesById = data[STORAGE_KEYS.MESSAGES] || {};
    currentMeta = data[STORAGE_KEYS.META] || {};
    currentAccountIndex = data[STORAGE_KEYS.ACCOUNT_INDEX] ?? 0;
    discoveredAccounts = Array.isArray(data[STORAGE_KEYS.ACCOUNTS]) ? data[STORAGE_KEYS.ACCOUNTS] : [];
    userSettings = normalizeSettings(data[SETTINGS_STORAGE_KEY]);
    welcomeOverlayEl.hidden = Boolean(data[STORAGE_KEYS.HAS_SEEN_WELCOME]);
    applyDisplaySettings();

    if (!hasLoadedInitialMessages) {
      knownMessageIds = new Set(Object.keys(currentMessagesById));
      hasLoadedInitialMessages = true;
    }

    renderAccountsMenu();
    render();
  } catch (err) {
    console.error('Failed to read storage:', err);
  }
}

async function requestDiscoverAccounts() {
  detectAccountsBtn.classList.add('is-spinning');
  detectAccountsBtn.disabled = true;
  detectAccountsLabelEl.textContent = 'Refreshing accounts…';
  try {
    const result = await chrome.runtime.sendMessage({ type: 'DISCOVER_ACCOUNTS' });
    if (result?.accounts) {
      discoveredAccounts = result.accounts;
    }
    renderAccountsMenu();
  } catch (err) {
    console.error('Failed to discover accounts:', err);
  } finally {
    detectAccountsBtn.classList.remove('is-spinning');
    detectAccountsBtn.disabled = false;
    detectAccountsLabelEl.textContent = 'Refresh accounts';
  }
}

async function requestRefresh() {
  updateRefreshErrorState(false);
  refreshBtn.classList.add('is-spinning');
  refreshBtn.disabled = true;
  try {
    await chrome.runtime.sendMessage({ type: 'REFRESH_NOW' });
    await loadStateFromStorage();
  } catch (err) {
    console.error('Failed to refresh:', err);
  } finally {
    refreshBtn.classList.remove('is-spinning');
    refreshBtn.disabled = false;
    const hasFeedError = currentMeta.status === 'error' || currentMeta.status === 'signed_out';
    updateRefreshErrorState(hasFeedError);
  }
}

// --- Drag-and-Drop Section Triage ---

let activeDrag = null;
let dragEnterFrame = null;
let pendingRestoreScrollTop = null;

function buildDropTargets(msg, sourceSection) {
  dropTargetsEl.replaceChildren();

  const allMessages = sortMessages(currentMessagesById);
  const counts = {
    unread: allMessages.filter((m) => isMessageUnread(m)).length,
    kept: allMessages.filter((m) => isMessageKept(m)).length,
    seen: allMessages.filter((m) => isMessageSeen(m)).length,
    hidden: allMessages.filter((m) => isMessageHidden(m)).length,
  };

  const defs = [
    { key: 'unread', label: 'Unread' },
    { key: 'kept', label: 'Kept' },
    { key: 'seen', label: 'Seen' },
    { key: 'hidden', label: 'Trash' },
  ];

  for (const def of defs) {
    const isSameSection = def.key === sourceSection;
    const cannotRestoreUnread = def.key === 'unread' && !msg.inFeed;
    const disabled = isSameSection || cannotRestoreUnread;

    const zone = document.createElement('div');
    zone.className = `drop-target drop-target--${def.key}`;
    if (disabled) zone.classList.add('is-drop-disabled');
    zone.dataset.targetSection = def.key;

    const titleEl = document.createElement('span');
    titleEl.textContent = `${def.label} (${counts[def.key]})`;

    const hintEl = document.createElement('span');
    hintEl.className = 'drop-target-hint';
    if (isSameSection) {
      hintEl.textContent = 'Current section';
    } else if (cannotRestoreUnread) {
      hintEl.textContent = 'Already read in Gmail';
    } else {
      hintEl.textContent = `Move to ${def.label}`;
    }

    zone.append(titleEl, hintEl);

    if (!disabled) {
      zone.addEventListener('dragenter', (e) => {
        e.preventDefault();
        zone.classList.add('is-drop-over');
      });
      zone.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        zone.classList.add('is-drop-over');
      });
      zone.addEventListener('dragleave', (e) => {
        if (!zone.contains(e.relatedTarget)) {
          zone.classList.remove('is-drop-over');
        }
      });
      zone.addEventListener('drop', async (e) => {
        e.preventDefault();
        zone.classList.remove('is-drop-over');
        const dragged = activeDrag;
        if (!dragged) return;
        endMessageDrag();
        await moveDraggedMessage(dragged.msgId, dragged.sourceSection, def.key);
      });
    }

    dropTargetsEl.appendChild(zone);
  }
}

async function moveDraggedMessage(msgId, sourceSection, targetSection) {
  if (sourceSection === targetSection) return;
  try {
    if (targetSection === 'unread') {
      await chrome.runtime.sendMessage({ type: 'RESTORE_MESSAGE', id: msgId });
    } else if (targetSection === 'kept') {
      await chrome.runtime.sendMessage({ type: 'KEEP_MESSAGE', id: msgId });
    } else if (targetSection === 'seen') {
      if (sourceSection === 'hidden') {
        await chrome.runtime.sendMessage({ type: 'RESTORE_FROM_HIDDEN', id: msgId });
      } else {
        await chrome.runtime.sendMessage({ type: 'DISMISS_MESSAGE', id: msgId });
      }
    } else if (targetSection === 'hidden') {
      await chrome.runtime.sendMessage({ type: 'DELETE_MESSAGE', id: msgId });
    }
  } catch (err) {
    console.error(`Failed to move message to ${targetSection}:`, err);
  }
}

function startMessageDrag(e, msg, sourceSection) {
  resetHoverIntent();
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', msg.id);

  activeDrag = {
    msgId: msg.id,
    sourceSection,
    savedScrollTop: messageScrollerEl.scrollTop,
    savedCollapsed: { ...collapsedSections },
  };

  buildDropTargets(msg, sourceSection);

  // Wait one animation frame so Chrome captures the card's drag ghost before collapsing the list
  if (dragEnterFrame !== null) cancelAnimationFrame(dragEnterFrame);
  dragEnterFrame = requestAnimationFrame(() => {
    dragEnterFrame = null;
    if (!activeDrag) return;
    messageScrollerEl.classList.add('is-dragging');
    dropTargetsEl.hidden = false;
    messageScrollerEl.scrollTop = 0;
  });
}

function endMessageDrag() {
  if (dragEnterFrame !== null) {
    cancelAnimationFrame(dragEnterFrame);
    dragEnterFrame = null;
  }
  if (!activeDrag) return;

  const { savedScrollTop, savedCollapsed } = activeDrag;
  activeDrag = null;

  messageScrollerEl.classList.remove('is-dragging');
  dropTargetsEl.hidden = true;
  dropTargetsEl.replaceChildren();

  collapsedSections = savedCollapsed;
  pendingRestoreScrollTop = savedScrollTop;

  // Restore scroll immediately (and again if a drop triggers a storage re-render)
  requestAnimationFrame(() => {
    messageScrollerEl.scrollTop = savedScrollTop;
  });
}

// --- Coordinate-based Hover Stillness & Scroll Suppression ---

let lastPointerX = null;
let lastPointerY = null;
let hoverStillTimer = null;
let expandedCardEl = null;
let isAutoScrolling = false;
let autoScrollTimer = null;

function ensureCardFullyVisible(card) {
  const scrollerRect = messageScrollerEl.getBoundingClientRect();
  const cardRect = card.getBoundingClientRect();
  const bottomMargin = 10;
  const topMargin = 8;

  const overflowBottom = cardRect.bottom - (scrollerRect.bottom - bottomMargin);
  if (overflowBottom <= 0) return;

  // Never push the top of the card above the visible top edge of the scroller
  const availableTopSpace = Math.max(0, cardRect.top - (scrollerRect.top + topMargin));
  const delta = Math.min(overflowBottom, availableTopSpace);
  if (delta <= 0) return;

  isAutoScrolling = true;
  if (autoScrollTimer !== null) clearTimeout(autoScrollTimer);
  messageScrollerEl.scrollBy({ top: delta, behavior: 'smooth' });
  autoScrollTimer = setTimeout(() => {
    isAutoScrolling = false;
    autoScrollTimer = null;
  }, 350);
}

function collapseExpandedCard() {
  if (expandedCardEl) {
    expandedCardEl.classList.remove('is-expanded');
    expandedCardEl = null;
  }
}

function resetHoverIntent() {
  if (hoverStillTimer !== null) {
    clearTimeout(hoverStillTimer);
    hoverStillTimer = null;
  }
  collapseExpandedCard();
}

function getCardAtPoint(x, y) {
  if (x === null || y === null) return null;
  const el = document.elementFromPoint(x, y);
  return el ? el.closest('.message-card') : null;
}

messageScrollerEl.addEventListener('pointermove', (e) => {
  if (e.pointerType && e.pointerType !== 'mouse') return;

  const moved = e.clientX !== lastPointerX || e.clientY !== lastPointerY;
  if (!moved) return;

  lastPointerX = e.clientX;
  lastPointerY = e.clientY;

  const targetCard = e.target instanceof Element ? e.target.closest('.message-card') : null;

  if (expandedCardEl && expandedCardEl !== targetCard) {
    collapseExpandedCard();
  }

  // Keep an already-expanded card open while moving inside it to click actions
  if (targetCard && targetCard === expandedCardEl) {
    return;
  }

  if (hoverStillTimer !== null) {
    clearTimeout(hoverStillTimer);
    hoverStillTimer = null;
  }

  if (!targetCard) return;

  const scheduledX = lastPointerX;
  const scheduledY = lastPointerY;
  hoverStillTimer = setTimeout(() => {
    hoverStillTimer = null;
    if (lastPointerX !== scheduledX || lastPointerY !== scheduledY) return;
    const cardNow = getCardAtPoint(scheduledX, scheduledY);
    if (cardNow && cardNow === targetCard) {
      collapseExpandedCard();
      cardNow.classList.add('is-expanded');
      expandedCardEl = cardNow;
      ensureCardFullyVisible(cardNow);
    }
  }, HOVER_EXPAND_DELAY_MS);
});

messageScrollerEl.addEventListener('scroll', () => {
  if (isAutoScrolling) return;
  if (hoverStillTimer !== null) {
    clearTimeout(hoverStillTimer);
    hoverStillTimer = null;
  }
  if (expandedCardEl && getCardAtPoint(lastPointerX, lastPointerY) !== expandedCardEl) {
    collapseExpandedCard();
  }
}, { passive: true });

messageScrollerEl.addEventListener('pointerleave', () => {
  resetHoverIntent();
  lastPointerX = null;
  lastPointerY = null;
});

// Track whether the cursor is currently inside the sidebar for auto-reveal setting
document.documentElement.addEventListener('pointerenter', (e) => {
  if (!e.pointerType || e.pointerType === 'mouse') {
    isPointerInSidebar = true;
  }
});
document.documentElement.addEventListener('pointermove', (e) => {
  if (!e.pointerType || e.pointerType === 'mouse') {
    isPointerInSidebar = true;
  }
}, { passive: true });
document.documentElement.addEventListener('pointerleave', () => {
  isPointerInSidebar = false;
});
window.addEventListener('blur', () => {
  isPointerInSidebar = false;
});

// --- Event Wiring ---

composeBtn.addEventListener('click', () => {
  openUrlInTab(`https://mail.google.com/mail/u/${currentAccountIndex}/?view=cm&fs=1`);
});

openGmailBtn.addEventListener('click', () => {
  openUrlInTab(currentMeta.feedLink);
});

signinGmailBtn.addEventListener('click', () => {
  openUrlInTab(`https://mail.google.com/mail/u/${currentAccountIndex}/`);
});

refreshBtn.addEventListener('click', requestRefresh);
signinRetryBtn.addEventListener('click', requestRefresh);
settingsBtn.addEventListener('click', async () => {
  try {
    await chrome.runtime.openOptionsPage();
  } catch (err) {
    console.error('Failed to open settings page:', err);
  }
});

welcomeOkBtn.addEventListener('click', async () => {
  welcomeOverlayEl.hidden = true;
  try {
    await chrome.storage.local.set({ [STORAGE_KEYS.HAS_SEEN_WELCOME]: true });
  } catch (err) {
    console.error('Failed to persist welcome dismissal:', err);
  }
});

searchInputEl.addEventListener('input', (e) => {
  searchQuery = e.target.value.trim();
  render();
});

detectAccountsBtn.addEventListener('click', requestDiscoverAccounts);

accountsPopoverEl.addEventListener('toggle', (e) => {
  if (e.newState === 'open' && discoveredAccounts.length === 0) {
    requestDiscoverAccounts();
  }
});

function focusSectionFromShortcut(sectionKey) {
  if (sectionKey === 'hidden') {
    if (collapsedSections.hidden) {
      preHiddenCollapsedState = {
        unread: Boolean(collapsedSections.unread),
        kept: Boolean(collapsedSections.kept),
        seen: Boolean(collapsedSections.seen),
      };
    }
    collapsedSections = { unread: true, kept: true, seen: true, hidden: false };
  } else {
    preHiddenCollapsedState = null;
    collapsedSections = userSettings.accordionSections
      ? { unread: true, kept: true, seen: true, hidden: true, [sectionKey]: false }
      : { ...collapsedSections, [sectionKey]: false, hidden: true };
  }

  saveCollapsedSections(collapsedSections);
  render();

  const headerEl = messageListEl.querySelector(`.section-divider[data-section-key="${sectionKey}"]`);
  if (headerEl) {
    headerEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

// React to live background updates from the 1-minute alarm, settings & shortcuts
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  let shouldRender = false;
  let shouldRevealUnread = false;

  if (changes[STORAGE_KEYS.SECTION_COMMAND]?.newValue?.section) {
    focusSectionFromShortcut(changes[STORAGE_KEYS.SECTION_COMMAND].newValue.section);
    return;
  }

  if (changes[SETTINGS_STORAGE_KEY]) {
    userSettings = normalizeSettings(changes[SETTINGS_STORAGE_KEY].newValue);
    applyDisplaySettings();
    shouldRender = true;
  }

  if (changes[STORAGE_KEYS.ACCOUNT_INDEX]) {
    currentAccountIndex = changes[STORAGE_KEYS.ACCOUNT_INDEX].newValue ?? 0;
    knownMessageIds = new Set();
    hasLoadedInitialMessages = false;
    renderAccountsMenu();
    shouldRender = true;
  }

  if (changes[STORAGE_KEYS.MESSAGES]) {
    const nextMessages = changes[STORAGE_KEYS.MESSAGES].newValue || {};
    if (hasLoadedInitialMessages) {
      const hasNewUnread = Object.entries(nextMessages).some(
        ([id, msg]) => !knownMessageIds.has(id) && msg && !msg.expired && isMessageUnread(msg)
      );
      if (hasNewUnread && userSettings.showUnreadOnNew && !isPointerInSidebar) {
        shouldRevealUnread = true;
      }
    }
    knownMessageIds = new Set(Object.keys(nextMessages));
    hasLoadedInitialMessages = true;
    currentMessagesById = nextMessages;
    shouldRender = true;
  }

  if (changes[STORAGE_KEYS.META]) {
    currentMeta = changes[STORAGE_KEYS.META].newValue || {};
    shouldRender = true;
  }

  if (changes[STORAGE_KEYS.ACCOUNTS]) {
    discoveredAccounts = Array.isArray(changes[STORAGE_KEYS.ACCOUNTS].newValue)
      ? changes[STORAGE_KEYS.ACCOUNTS].newValue
      : [];
    renderAccountsMenu();
  }

  if (shouldRevealUnread) {
    preHiddenCollapsedState = null;
    if (userSettings.accordionSections) {
      collapsedSections = { unread: false, kept: true, seen: true, hidden: true };
      saveCollapsedSections(collapsedSections);
    } else if (collapsedSections.unread || !collapsedSections.hidden) {
      collapsedSections = { ...collapsedSections, unread: false, hidden: true };
      saveCollapsedSections(collapsedSections);
    }
  }

  if (shouldRender && !activeDrag) {
    render();
  }

  if (shouldRevealUnread) {
    messageScrollerEl.scrollTo({ top: 0, behavior: 'smooth' });
  }
});

// Keep the refresh button's relative "Updated Xm ago" tooltip fresh while open
setInterval(() => {
  const hasFeedError = currentMeta.status === 'error' || currentMeta.status === 'signed_out';
  if (!refreshBtn.classList.contains('is-spinning')) {
    updateRefreshErrorState(hasFeedError);
  }
}, 30000);

// Initial boot: register this panel's window with the service worker, render cached state, then refresh if stale (> 45s)
(async () => {
  try {
    const win = await chrome.windows.getCurrent();
    if (typeof win?.id === 'number') {
      chrome.runtime.connect({ name: `panel-window:${win.id}` });
    }
  } catch (err) {
    console.error('Failed to register side panel window:', err);
  }

  await loadStateFromStorage();
  const lastChecked = currentMeta.lastCheckedAt || 0;
  if (Date.now() - lastChecked > 45000) {
    await requestRefresh();
  }
})();
