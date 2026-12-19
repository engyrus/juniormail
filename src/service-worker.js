import { cleanEmailText, parseGmailAtom } from './atom-parser.js';
import {
  isMessageHidden,
  isMessageKept,
  isMessageSeen,
  isMessageUnread,
  mergeMessages,
} from './store.js';
import {
  SETTINGS_STORAGE_KEY,
  matchesMessageRule,
  normalizeSettings,
  retentionDaysToMs,
} from './settings.js';

const POLL_ALARM_NAME = 'juniormail-poll-gmail';
const POLL_PERIOD_MINUTES = 1;

const MAX_ACCOUNT_SLOTS = 10;

const STORAGE_KEYS = {
  MESSAGES: 'messagesById',
  META: 'feedMeta',
  ACCOUNT_INDEX: 'accountIndex',
  ACCOUNTS: 'discoveredAccounts',
  SECTION_COMMAND: 'sectionCommand',
};

/**
 * Build the Gmail Atom feed URL for the selected Google account index.
 * @param {number} accountIndex
 * @returns {string}
 */
function getFeedUrl(accountIndex) {
  const idx = Number.isInteger(accountIndex) && accountIndex >= 0 ? accountIndex : 0;
  return `https://mail.google.com/mail/u/${idx}/feed/atom`;
}

/**
 * Ensure the 1-minute polling alarm is registered.
 */
async function ensurePollAlarm() {
  try {
    const existing = await chrome.alarms.get(POLL_ALARM_NAME);
    if (!existing || existing.periodInMinutes !== POLL_PERIOD_MINUTES) {
      await chrome.alarms.clear(POLL_ALARM_NAME);
      await chrome.alarms.create(POLL_ALARM_NAME, {
        delayInMinutes: POLL_PERIOD_MINUTES,
        periodInMinutes: POLL_PERIOD_MINUTES,
      });
    }
  } catch (err) {
    console.error('Failed to ensure poll alarm:', err);
  }
}

// Live side panel ports keyed by windowId (only populated while a panel is open,
// which keeps the service worker alive for the duration of the port).
const openPanelPorts = new Map();
// Cached mirror of settings.singleInstance kept in sync while any panel port is open
// so command/action handlers can decide synchronously without losing the user gesture.
let cachedSingleInstance = false;

/**
 * Configure whether clicking the toolbar icon opens the side panel directly
 * (multi-window) or routes through chrome.action.onClicked (single-instance).
 * @param {boolean} [singleInstanceOverride]
 */
async function configureSidePanelBehavior(singleInstanceOverride) {
  try {
    let singleInstance = singleInstanceOverride;
    if (typeof singleInstance !== 'boolean') {
      const stored = await chrome.storage.local.get({ [SETTINGS_STORAGE_KEY]: null });
      singleInstance = normalizeSettings(stored[SETTINGS_STORAGE_KEY]).singleInstance;
    }
    cachedSingleInstance = Boolean(singleInstance);
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: !singleInstance });
  } catch (err) {
    console.error('Failed to configure sidePanel behavior:', err);
  }
}

/**
 * Synchronously handle opening, toggling, or focusing the JuniorMail side panel
 * from either a toolbar click or the `open-juniormail` keyboard shortcut.
 * Must invoke chrome.sidePanel.open() synchronously (no prior await) to preserve user gesture.
 * @param {chrome.tabs.Tab | undefined} tab
 * @param {boolean} enforceSingleInstance
 */
function handleOpenOrFocusPanel(tab, enforceSingleInstance) {
  const currentWindowId = tab?.windowId;
  let existingOtherWindowId = null;
  let openInCurrentWindow = false;

  for (const winId of openPanelPorts.keys()) {
    if (winId === currentWindowId) {
      openInCurrentWindow = true;
    } else if (existingOtherWindowId === null) {
      existingOtherWindowId = winId;
    }
  }

  if (enforceSingleInstance && existingOtherWindowId !== null) {
    (async () => {
      try {
        await chrome.windows.update(existingOtherWindowId, { focused: true });
      } catch {
        openPanelPorts.delete(existingOtherWindowId);
      }
    })();
    return;
  }

  if (openInCurrentWindow) {
    if (typeof chrome.sidePanel.close === 'function' && typeof currentWindowId === 'number') {
      chrome.sidePanel.close({ windowId: currentWindowId }).catch(() => {});
    }
    return;
  }

  if (typeof currentWindowId === 'number') {
    chrome.sidePanel.open({ windowId: currentWindowId }).catch((err) => {
      console.error('Failed to open side panel:', err);
    });
  }
}

/**
 * Send a desktop notification for newly arrived Unread and/or Kept messages.
 * Skips silently on first poll / account switch so the user is never spammed.
 * @param {Array<object>} newMsgs
 * @param {string} feedLink
 */
async function notifyNewMessages(newMsgs, feedLink) {
  if (!Array.isArray(newMsgs) || newMsgs.length === 0) return;

  try {
    const iconUrl = chrome.runtime.getURL('icons/icon-128.png');
    const notifId = `juniormail-new-${Date.now()}`;

    let targetUrl = feedLink || 'https://mail.google.com/mail/';

    if (newMsgs.length === 1) {
      const msg = newMsgs[0];
      targetUrl = msg.link || targetUrl;
      const prefix = isMessageKept(msg) ? '[Kept] ' : '';
      const snippet = cleanEmailText(msg.summary || '').slice(0, 140);
      await chrome.notifications.create(notifId, {
        type: 'basic',
        iconUrl,
        title: `${prefix}${msg.authorName || msg.authorEmail || 'New message'}`,
        message: msg.title || '(no subject)',
        contextMessage: snippet || undefined,
      });
    } else {
      const items = newMsgs.slice(0, 5).map((m) => ({
        title: m.authorName || m.authorEmail || 'Sender',
        message: m.title || '(no subject)',
      }));
      await chrome.notifications.create(notifId, {
        type: 'list',
        iconUrl,
        title: `${newMsgs.length} new messages in JuniorMail`,
        message: items.map((i) => `${i.title}: ${i.message}`).join('\n'),
        items,
      });
    }

    // Store click target in session storage (survives SW restarts, no globals)
    const { notificationLinks = {} } = await chrome.storage.session.get({ notificationLinks: {} });
    notificationLinks[notifId] = targetUrl;
    // Keep session map bounded
    const keys = Object.keys(notificationLinks);
    if (keys.length > 20) {
      for (const oldKey of keys.slice(0, keys.length - 20)) {
        delete notificationLinks[oldKey];
      }
    }
    await chrome.storage.session.set({ notificationLinks });
  } catch (err) {
    console.error('Failed to show notification:', err);
  }
}

/**
 * Ensure no badge text covers the toolbar icon.
 */
async function clearActionBadge() {
  try {
    await chrome.action.setBadgeText({ text: '' });
  } catch (err) {
    console.error('Failed to clear action badge:', err);
  }
}

/**
 * Probe Gmail account slots /u/0/ through /u/<maxSlots-1>/ sequentially to
 * discover all currently signed-in accounts that have an accessible Gmail mailbox.
 *
 * Uses `redirect: 'manual'` so Workspace accounts without Gmail (which redirect to
 * accounts.google.com/info/servicerestricted) or signed-out slots resolve cleanly
 * as `opaqueredirect` without triggering cross-origin CORS errors, and are skipped
 * rather than aborting discovery of higher-indexed accounts.
 *
 * @param {number} [maxSlots=MAX_ACCOUNT_SLOTS]
 * @returns {Promise<{ ok: boolean, accounts: Array<{ index: number, email: string }> }>}
 */
async function discoverAccounts(maxSlots = MAX_ACCOUNT_SLOTS) {
  const accounts = [];
  const seenEmails = new Set();

  for (let idx = 0; idx < maxSlots; idx++) {
    try {
      const response = await fetch(getFeedUrl(idx), {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        redirect: 'manual',
      });

      // Redirects (e.g. servicerestricted for Workspace without Gmail, or login redirect)
      // and HTTP errors mean this slot has no accessible Gmail mailbox — skip it.
      if (response.type === 'opaqueredirect' || !response.ok) {
        continue;
      }

      const xml = await response.text();
      let parsed;
      try {
        parsed = parseGmailAtom(xml);
      } catch {
        continue;
      }

      const email = (parsed.accountEmail || '').trim();
      const normalized = email.toLowerCase();

      // Gmail falls back to an existing account (usually /u/0/) once past the last signed-in slot
      if (normalized && seenEmails.has(normalized)) {
        break;
      }
      if (!normalized && idx > 0) {
        continue;
      }

      if (normalized) {
        seenEmails.add(normalized);
      }
      accounts.push({ index: idx, email });
    } catch {
      // Network error: skip this slot and continue
      continue;
    }
  }

  const updates = { [STORAGE_KEYS.ACCOUNTS]: accounts };

  // If the currently selected slot has no Gmail mailbox, switch to the first valid one
  if (accounts.length > 0) {
    const { [STORAGE_KEYS.ACCOUNT_INDEX]: currentIdx = 0 } = await chrome.storage.local.get(
      STORAGE_KEYS.ACCOUNT_INDEX
    );
    if (!accounts.some((a) => a.index === currentIdx)) {
      updates[STORAGE_KEYS.ACCOUNT_INDEX] = accounts[0].index;
    }
  }

  await chrome.storage.local.set(updates);
  return { ok: true, accounts };
}

/**
 * Fetch the Gmail Atom feed, merge with persisted messages (retaining seen
 * messages for 7 days), and update storage + toolbar badge.
 * @param {{ resetMessages?: boolean }} [options]
 */
async function pollGmailFeed(options = {}) {
  const now = Date.now();
  const stored = await chrome.storage.local.get({
    [STORAGE_KEYS.MESSAGES]: {},
    [STORAGE_KEYS.META]: {},
    [STORAGE_KEYS.ACCOUNT_INDEX]: 0,
    [STORAGE_KEYS.ACCOUNTS]: [],
    [SETTINGS_STORAGE_KEY]: null,
  });

  const accountIndex = stored[STORAGE_KEYS.ACCOUNT_INDEX] ?? 0;
  const existingById = options.resetMessages ? {} : (stored[STORAGE_KEYS.MESSAGES] || {});
  const prevMeta = stored[STORAGE_KEYS.META] || {};
  const existingAccounts = Array.isArray(stored[STORAGE_KEYS.ACCOUNTS]) ? stored[STORAGE_KEYS.ACCOUNTS] : [];
  const settings = normalizeSettings(stored[SETTINGS_STORAGE_KEY]);
  const feedUrl = getFeedUrl(accountIndex);

  try {
    const response = await fetch(feedUrl, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      redirect: 'manual',
    });

    if (response.type === 'opaqueredirect' || response.status === 401 || response.status === 403) {
      const signedOutMeta = {
        ...prevMeta,
        status: 'signed_out',
        errorMessage: 'Sign in to Gmail or choose an account with a Gmail mailbox.',
        lastCheckedAt: now,
        accountIndex,
      };
      await chrome.storage.local.set({ [STORAGE_KEYS.META]: signedOutMeta });
      return { ok: false, meta: signedOutMeta };
    }

    if (!response.ok) {
      throw new Error(`Gmail responded with HTTP ${response.status}`);
    }

    const xml = await response.text();
    let parsed;
    try {
      parsed = parseGmailAtom(xml);
    } catch (parseErr) {
      if (parseErr.code === 'INVALID_FEED') {
        const signedOutMeta = {
          ...prevMeta,
          status: 'signed_out',
          errorMessage: 'Sign in to Gmail in Chrome to preview your inbox.',
          lastCheckedAt: now,
          accountIndex,
        };
        await chrome.storage.local.set({ [STORAGE_KEYS.META]: signedOutMeta });
        return { ok: false, meta: signedOutMeta };
      }
      throw parseErr;
    }

    const retentionMs = retentionDaysToMs(settings.seenRetentionDays);
    const activeNeverSeen =
      settings.enableNeverMarkSeen && settings.neverMarkSeen.length > 0
        ? settings.neverMarkSeen
        : [];
    const mergedById = mergeMessages(existingById, parsed.entries, now, retentionMs, {
      alwaysHide: settings.enableAlwaysHide ? settings.alwaysHide : [],
      alwaysMarkSeen:
        activeNeverSeen.length === 0 && settings.enableAlwaysMarkSeen
          ? settings.alwaysMarkSeen
          : [],
      neverMarkSeen: activeNeverSeen,
      alwaysMarkKept: settings.enableAlwaysMarkKept ? settings.alwaysMarkKept : [],
    });
    const nextMeta = {
      status: 'ok',
      errorMessage: '',
      title: parsed.title,
      accountEmail: parsed.accountEmail,
      fullcount: parsed.fullcount,
      feedLink: parsed.link,
      lastUpdatedAt: now,
      lastCheckedAt: now,
      accountIndex,
    };

    const nextAccounts = [...existingAccounts];
    if (parsed.accountEmail) {
      const existingSlot = nextAccounts.find((a) => a.index === accountIndex);
      if (existingSlot) {
        existingSlot.email = parsed.accountEmail;
      } else {
        nextAccounts.push({ index: accountIndex, email: parsed.accountEmail });
        nextAccounts.sort((a, b) => a.index - b.index);
      }
    }

    await chrome.storage.local.set({
      [STORAGE_KEYS.MESSAGES]: mergedById,
      [STORAGE_KEYS.META]: nextMeta,
      [STORAGE_KEYS.ACCOUNTS]: nextAccounts,
    });

    // Notify only on subsequent polls (never on initial install or account switch)
    const isSubsequentPoll = !options.resetMessages && Boolean(prevMeta.lastUpdatedAt);
    if (isSubsequentPoll && (settings.notifyUnread || settings.notifyKept)) {
      const newlyArrived = [];
      for (const entry of parsed.entries) {
        if (existingById[entry.id]) continue;
        const merged = mergedById[entry.id];
        if (!merged || merged.expired) continue;
        if (
          (settings.notifyUnread && isMessageUnread(merged)) ||
          (settings.notifyKept && isMessageKept(merged))
        ) {
          newlyArrived.push(merged);
        }
      }
      if (newlyArrived.length > 0) {
        await notifyNewMessages(newlyArrived, parsed.link);
      }
    }

    return { ok: true, meta: nextMeta };
  } catch (err) {
    const errorMessage =
      err instanceof TypeError
        ? 'Offline or unable to reach Gmail.'
        : err?.message || 'Unable to refresh Gmail feed.';

    const errorMeta = {
      ...prevMeta,
      status: 'error',
      errorMessage,
      lastCheckedAt: now,
      accountIndex,
    };

    await chrome.storage.local.set({ [STORAGE_KEYS.META]: errorMeta });
    return { ok: false, meta: errorMeta };
  }
}

/**
 * Pin a message into the "Kept Messages" section so it stays indefinitely until
 * explicitly dismissed by the user.
 * @param {string} id
 */
async function keepMessage(id) {
  if (!id || typeof id !== 'string') return;
  const { [STORAGE_KEYS.MESSAGES]: messagesById = {} } = await chrome.storage.local.get(
    STORAGE_KEYS.MESSAGES
  );
  const msg = messagesById[id];
  if (!msg) return;

  const updatedMessages = {
    ...messagesById,
    [id]: {
      ...msg,
      kept: true,
      keptAt: Date.now(),
      dismissed: false,
      dismissedAt: null,
      expired: false,
    },
  };

  await chrome.storage.local.set({ [STORAGE_KEYS.MESSAGES]: updatedMessages });
}

/**
 * Manually dismiss an active or kept message to the Seen section (expires after
 * 7 days), or restore a dismissed message back to Unread if still in the Atom feed.
 * @param {string} id
 * @param {boolean} dismissed
 */
async function setMessageDismissed(id, dismissed) {
  if (!id || typeof id !== 'string') return;
  const { [STORAGE_KEYS.MESSAGES]: messagesById = {} } = await chrome.storage.local.get(
    STORAGE_KEYS.MESSAGES
  );
  const msg = messagesById[id];
  if (!msg) return;

  // Can only restore to Unread if the message is still present in the Atom feed
  if (!dismissed && !msg.inFeed) return;

  const now = Date.now();
  const updatedMessages = {
    ...messagesById,
    [id]: dismissed
      ? {
          ...msg,
          hidden: false,
          hiddenAt: null,
          kept: false,
          keptAt: null,
          dismissed: Boolean(msg.inFeed),
          dismissedAt: msg.inFeed ? now : null,
          seenAt: now,
          leftFeedAt: msg.inFeed ? null : now,
          expired: false,
        }
      : {
          ...msg,
          hidden: false,
          hiddenAt: null,
          kept: false,
          keptAt: null,
          dismissed: false,
          dismissedAt: null,
          seenAt: null,
          expired: false,
        },
  };

  await chrome.storage.local.set({ [STORAGE_KEYS.MESSAGES]: updatedMessages });
}

/**
 * Move a message to the Hidden section (soft delete).
 * @param {string} id
 */
async function hideMessage(id) {
  if (!id || typeof id !== 'string') return;
  const { [STORAGE_KEYS.MESSAGES]: messagesById = {} } = await chrome.storage.local.get(
    STORAGE_KEYS.MESSAGES
  );
  const msg = messagesById[id];
  if (!msg) return;

  const now = Date.now();
  const updatedMessages = {
    ...messagesById,
    [id]: {
      ...msg,
      hidden: true,
      hiddenAt: now,
      kept: false,
      keptAt: null,
      dismissed: Boolean(msg.inFeed),
      dismissedAt: msg.inFeed ? (typeof msg.dismissedAt === 'number' ? msg.dismissedAt : now) : null,
      expired: false,
    },
  };

  await chrome.storage.local.set({ [STORAGE_KEYS.MESSAGES]: updatedMessages });
}

/**
 * Restore a Hidden message back to the top of the Seen section.
 * @param {string} id
 */
async function restoreFromHidden(id) {
  if (!id || typeof id !== 'string') return;
  const { [STORAGE_KEYS.MESSAGES]: messagesById = {} } = await chrome.storage.local.get(
    STORAGE_KEYS.MESSAGES
  );
  const msg = messagesById[id];
  if (!msg || !isMessageHidden(msg)) return;

  const now = Date.now();
  const updatedMessages = {
    ...messagesById,
    [id]: {
      ...msg,
      hidden: false,
      hiddenAt: null,
      kept: false,
      keptAt: null,
      dismissed: Boolean(msg.inFeed),
      dismissedAt: msg.inFeed ? now : null,
      seenAt: now,
      leftFeedAt: msg.inFeed ? null : (typeof msg.leftFeedAt === 'number' ? msg.leftFeedAt : now),
      expired: false,
    },
  };

  await chrome.storage.local.set({ [STORAGE_KEYS.MESSAGES]: updatedMessages });
}

/**
 * Move all visible messages in either the 'unread' or 'kept' section to Seen.
 * @param {'unread' | 'kept'} section
 */
async function moveSectionToSeen(section) {
  if (section !== 'unread' && section !== 'kept') return;
  const { [STORAGE_KEYS.MESSAGES]: messagesById = {} } = await chrome.storage.local.get(
    STORAGE_KEYS.MESSAGES
  );

  const now = Date.now();
  const updatedMessages = { ...messagesById };
  let changed = false;

  for (const [id, msg] of Object.entries(messagesById)) {
    if (!msg || msg.expired) continue;
    const matches = section === 'unread' ? isMessageUnread(msg) : isMessageKept(msg);
    if (!matches) continue;

    changed = true;
    updatedMessages[id] = {
      ...msg,
      hidden: false,
      hiddenAt: null,
      kept: false,
      keptAt: null,
      dismissed: Boolean(msg.inFeed),
      dismissedAt: msg.inFeed ? now : null,
      seenAt: now,
      leftFeedAt: msg.inFeed ? null : now,
      expired: false,
    };
  }

  if (changed) {
    await chrome.storage.local.set({ [STORAGE_KEYS.MESSAGES]: updatedMessages });
  }
}

/**
 * Move all visible Seen messages into the Hidden section.
 */
async function hideAllSeen() {
  const { [STORAGE_KEYS.MESSAGES]: messagesById = {} } = await chrome.storage.local.get(
    STORAGE_KEYS.MESSAGES
  );

  const now = Date.now();
  const updatedMessages = { ...messagesById };
  let changed = false;

  for (const [id, msg] of Object.entries(messagesById)) {
    if (!msg || msg.expired || !isMessageSeen(msg)) continue;
    changed = true;
    updatedMessages[id] = {
      ...msg,
      hidden: true,
      hiddenAt: now,
      kept: false,
      keptAt: null,
      dismissed: Boolean(msg.inFeed),
      dismissedAt: msg.inFeed ? (typeof msg.dismissedAt === 'number' ? msg.dismissedAt : now) : null,
      expired: false,
    };
  }

  if (changed) {
    await chrome.storage.local.set({ [STORAGE_KEYS.MESSAGES]: updatedMessages });
  }
}

/**
 * Preemptively mark an active message as seen when the user opens it in Gmail.
 * If it remains unread in Gmail, the next Atom poll will restore it automatically.
 * @param {string} id
 */
async function markMessageSeen(id) {
  if (!id || typeof id !== 'string') return;
  const stored = await chrome.storage.local.get({
    [STORAGE_KEYS.MESSAGES]: {},
    [STORAGE_KEYS.META]: {},
  });
  const messagesById = stored[STORAGE_KEYS.MESSAGES] || {};
  const meta = stored[STORAGE_KEYS.META] || {};
  const msg = messagesById[id];

  if (!msg || !msg.inFeed) return;

  const now = Date.now();
  const updatedMessages = {
    ...messagesById,
    [id]: {
      ...msg,
      inFeed: false,
      hidden: false,
      hiddenAt: null,
      seenAt: now,
      leftFeedAt: now,
    },
  };

  const nextMeta = {
    ...meta,
    fullcount: Math.max(0, (Number.isFinite(meta.fullcount) ? meta.fullcount : 1) - 1),
  };

  await chrome.storage.local.set({
    [STORAGE_KEYS.MESSAGES]: updatedMessages,
    [STORAGE_KEYS.META]: nextMeta,
  });
}

/**
 * Apply Always-Hide, Always-Kept, Never-Seen (whitelist), and/or Always-Seen rules.
 * @param {'seen' | 'never' | 'kept' | 'hide' | undefined} ruleType
 * @returns {Promise<number>} Number of messages updated.
 */
async function applySenderRulesToCurrentUnread(ruleType) {
  const stored = await chrome.storage.local.get({
    [STORAGE_KEYS.MESSAGES]: {},
    [SETTINGS_STORAGE_KEY]: null,
  });
  const messagesById = stored[STORAGE_KEYS.MESSAGES] || {};
  const settings = normalizeSettings(stored[SETTINGS_STORAGE_KEY]);

  const applyHide = (!ruleType || ruleType === 'hide') && settings.enableAlwaysHide;
  const applyKept = (!ruleType || ruleType === 'kept') && settings.enableAlwaysMarkKept;
  const applyNever =
    (!ruleType || ruleType === 'never') &&
    settings.enableNeverMarkSeen &&
    settings.neverMarkSeen.length > 0;
  const applySeen =
    (!ruleType || ruleType === 'seen') &&
    !applyNever &&
    settings.enableAlwaysMarkSeen;

  const activeHideRules = applyHide ? settings.alwaysHide : [];
  const activeKeptRules = applyKept ? settings.alwaysMarkKept : [];
  const activeNeverRules = applyNever ? settings.neverMarkSeen : [];
  const activeSeenRules = applySeen ? settings.alwaysMarkSeen : [];

  if (
    activeHideRules.length === 0 &&
    activeKeptRules.length === 0 &&
    activeNeverRules.length === 0 &&
    activeSeenRules.length === 0
  ) {
    return 0;
  }

  const now = Date.now();
  const updated = { ...messagesById };
  let movedCount = 0;

  for (const [id, msg] of Object.entries(messagesById)) {
    if (!msg || msg.expired) continue;

    if (applyHide && (isMessageUnread(msg) || isMessageSeen(msg))) {
      if (matchesMessageRule(msg, activeHideRules)) {
        movedCount++;
        updated[id] = {
          ...msg,
          hidden: true,
          hiddenAt: now,
          kept: false,
          keptAt: null,
          dismissed: Boolean(msg.inFeed),
          dismissedAt: msg.inFeed ? (typeof msg.dismissedAt === 'number' ? msg.dismissedAt : now) : null,
          expired: false,
        };
        continue;
      }
    }

    if (isMessageUnread(msg)) {
      if (matchesMessageRule(msg, activeKeptRules)) {
        movedCount++;
        updated[id] = {
          ...msg,
          kept: true,
          keptAt: now,
          dismissed: false,
          dismissedAt: null,
          expired: false,
        };
      } else if (applyNever) {
        if (!matchesMessageRule(msg, activeNeverRules)) {
          movedCount++;
          updated[id] = {
            ...msg,
            kept: false,
            keptAt: null,
            dismissed: true,
            dismissedAt: now,
            seenAt: now,
            expired: false,
          };
        }
      } else if (matchesMessageRule(msg, activeSeenRules)) {
        movedCount++;
        updated[id] = {
          ...msg,
          kept: false,
          keptAt: null,
          dismissed: true,
          dismissedAt: now,
          seenAt: now,
          expired: false,
        };
      }
    } else if (applyNever && msg.inFeed && isMessageSeen(msg)) {
      // Restore whitelisted Seen messages back to Unread if they are still in the Atom feed
      if (matchesMessageRule(msg, activeNeverRules)) {
        movedCount++;
        updated[id] = {
          ...msg,
          kept: false,
          keptAt: null,
          dismissed: false,
          dismissedAt: null,
          seenAt: null,
          expired: false,
        };
      }
    }
  }

  if (movedCount > 0) {
    await chrome.storage.local.set({ [STORAGE_KEYS.MESSAGES]: updated });
  }
  return movedCount;
}

/**
 * Remove all previously seen (grayed-out) messages while keeping active feed items.
 */
async function clearSeenHistory() {
  const { [STORAGE_KEYS.MESSAGES]: existingById = {} } = await chrome.storage.local.get(
    STORAGE_KEYS.MESSAGES
  );
  const activeOnly = {};
  for (const [id, msg] of Object.entries(existingById)) {
    if (msg?.inFeed) {
      activeOnly[id] = msg;
    }
  }
  await chrome.storage.local.set({ [STORAGE_KEYS.MESSAGES]: activeOnly });
}

// --- Top-level synchronous event listeners (MV3 requirement) ---

chrome.runtime.onInstalled.addListener(async () => {
  await configureSidePanelBehavior();
  await clearActionBadge();
  await ensurePollAlarm();
  await discoverAccounts();
  await pollGmailFeed();
});

chrome.runtime.onStartup.addListener(async () => {
  await configureSidePanelBehavior();
  await clearActionBadge();
  await ensurePollAlarm();
  await discoverAccounts();
  await pollGmailFeed();
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === POLL_ALARM_NAME) {
    await pollGmailFeed();
  }
});

chrome.storage.onChanged.addListener(async (changes, areaName) => {
  if (areaName !== 'local' || !changes[SETTINGS_STORAGE_KEY]) return;
  const nextSettings = normalizeSettings(changes[SETTINGS_STORAGE_KEY].newValue);
  await configureSidePanelBehavior(nextSettings.singleInstance);
});

chrome.runtime.onConnect.addListener((port) => {
  const match = port.name.match(/^panel-window:(\d+)$/);
  if (!match) return;
  const windowId = Number.parseInt(match[1], 10);
  openPanelPorts.set(windowId, port);
  configureSidePanelBehavior();
  port.onDisconnect.addListener(() => {
    if (openPanelPorts.get(windowId) === port) {
      openPanelPorts.delete(windowId);
    }
  });
});

// Fires when singleInstance is enabled (openPanelOnActionClick: false).
chrome.action.onClicked.addListener((tab) => {
  handleOpenOrFocusPanel(tab, true);
});

chrome.notifications.onClicked.addListener(async (notificationId) => {
  try {
    const { notificationLinks = {} } = await chrome.storage.session.get({ notificationLinks: {} });
    const targetUrl = notificationLinks[notificationId];
    if (targetUrl) {
      delete notificationLinks[notificationId];
      await chrome.storage.session.set({ notificationLinks });
      await chrome.tabs.create({ url: targetUrl });
    }
    await chrome.notifications.clear(notificationId);
  } catch (err) {
    console.error('Failed to handle notification click:', err);
  }
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'open-juniormail') {
    handleOpenOrFocusPanel(tab, cachedSingleInstance);
    return;
  }

  (async () => {
    try {
      const accountMatch = command.match(/^select-account-([1-9])$/);
      if (accountMatch) {
        const slotPos = Number.parseInt(accountMatch[1], 10) - 1;
        const stored = await chrome.storage.local.get({
          [STORAGE_KEYS.ACCOUNTS]: [],
          [STORAGE_KEYS.ACCOUNT_INDEX]: 0,
        });
        const accounts = Array.isArray(stored[STORAGE_KEYS.ACCOUNTS]) ? stored[STORAGE_KEYS.ACCOUNTS] : [];
        const targetIndex =
          accounts.length > 0
            ? accounts[slotPos]?.index
            : slotPos;

        if (typeof targetIndex !== 'number') return;
        if (targetIndex === stored[STORAGE_KEYS.ACCOUNT_INDEX]) return;

        await chrome.storage.local.set({ [STORAGE_KEYS.ACCOUNT_INDEX]: targetIndex });
        await ensurePollAlarm();
        await pollGmailFeed({ resetMessages: true });
        return;
      }

      const sectionMap = {
        'focus-section-unread': 'unread',
        'focus-section-kept': 'kept',
        'focus-section-seen': 'seen',
        'focus-section-trash': 'hidden',
      };
      const sectionKey = sectionMap[command];
      if (sectionKey) {
        await chrome.storage.local.set({
          [STORAGE_KEYS.SECTION_COMMAND]: { section: sectionKey, ts: Date.now() },
        });
      }
    } catch (err) {
      console.error(`Failed to handle command "${command}":`, err);
    }
  })();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return;

  if (message.type === 'REFRESH_NOW') {
    (async () => {
      await ensurePollAlarm();
      const result = await pollGmailFeed();
      sendResponse(result);
    })();
    return true;
  }

  if (message.type === 'KEEP_MESSAGE') {
    (async () => {
      await keepMessage(message.id);
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'DISMISS_MESSAGE') {
    (async () => {
      await setMessageDismissed(message.id, true);
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'RESTORE_MESSAGE') {
    (async () => {
      await setMessageDismissed(message.id, false);
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'DELETE_MESSAGE') {
    (async () => {
      await hideMessage(message.id);
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'RESTORE_FROM_HIDDEN') {
    (async () => {
      await restoreFromHidden(message.id);
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'MOVE_SECTION_TO_SEEN') {
    (async () => {
      await moveSectionToSeen(message.section);
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'DELETE_ALL_SEEN') {
    (async () => {
      await hideAllSeen();
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'MARK_MESSAGE_SEEN') {
    (async () => {
      await markMessageSeen(message.id);
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'APPLY_SENDER_RULES') {
    (async () => {
      const count = await applySenderRulesToCurrentUnread(message.ruleType);
      sendResponse({ ok: true, count });
    })();
    return true;
  }

  if (message.type === 'CLEAR_SEEN_HISTORY') {
    (async () => {
      await clearSeenHistory();
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'DISCOVER_ACCOUNTS') {
    (async () => {
      const result = await discoverAccounts();
      sendResponse(result);
    })();
    return true;
  }

  if (message.type === 'SET_ACCOUNT_INDEX') {
    (async () => {
      const idx = Number.parseInt(message.accountIndex, 10);
      const safeIdx = Number.isInteger(idx) && idx >= 0 && idx <= 9 ? idx : 0;
      await chrome.storage.local.set({ [STORAGE_KEYS.ACCOUNT_INDEX]: safeIdx });
      await ensurePollAlarm();
      const result = await pollGmailFeed({ resetMessages: true });
      sendResponse(result);
    })();
    return true;
  }
});
