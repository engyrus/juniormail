/**
 * Pure state-merging and 7-day retention logic for JuniorMail messages.
 */

import { matchesMessageRule } from './settings.js';

export const RETENTION_MS = 7 * 24 * 60 * 60 * 1000; // 7 days default

/**
 * Parse an ISO timestamp into ms epoch, returning 0 on invalid input.
 * @param {string | number | undefined} value
 * @returns {number}
 */
export function toTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * Return true when a message is in the "Hidden" section (soft-deleted by user or rule).
 * @param {object} msg
 * @returns {boolean}
 */
export function isMessageHidden(msg) {
  return Boolean(msg?.hidden);
}

/**
 * Return true when a message is pinned in the "Kept Messages" section.
 * @param {object} msg
 * @returns {boolean}
 */
export function isMessageKept(msg) {
  return !isMessageHidden(msg) && Boolean(msg?.kept);
}

/**
 * Return true when a message should be displayed in the "Seen" section:
 * not hidden, not kept, and either no longer in the Gmail Atom feed or manually dismissed.
 * @param {object} msg
 * @returns {boolean}
 */
export function isMessageSeen(msg) {
  return !isMessageHidden(msg) && !isMessageKept(msg) && (!msg?.inFeed || Boolean(msg?.dismissed));
}

/**
 * Return true when a message is in the active "Unread" section.
 * @param {object} msg
 * @returns {boolean}
 */
export function isMessageUnread(msg) {
  return !isMessageHidden(msg) && !isMessageKept(msg) && Boolean(msg?.inFeed) && !msg?.dismissed;
}

/**
 * Return the timestamp (ms epoch) when a seen/hidden message entered Seen or Hidden
 * (used for both 7-day retention countdown and recency ordering in Seen).
 * @param {object} msg
 * @returns {number | null}
 */
export function getSeenSinceMs(msg) {
  if (!msg) return null;
  if (msg.hidden && typeof msg.hiddenAt === 'number') return msg.hiddenAt;
  if (typeof msg.seenAt === 'number') return msg.seenAt;
  if (msg.dismissed && typeof msg.dismissedAt === 'number') return msg.dismissedAt;
  if (typeof msg.leftFeedAt === 'number') return msg.leftFeedAt;
  return null;
}

/**
 * Merge a freshly fetched Atom feed's entries with previously stored messages.
 *
 * - Kept messages (`kept: true`) are retained indefinitely until explicitly dismissed,
 *   whether or not they remain in the Gmail Atom feed.
 * - Hidden messages (`hidden: true`) stay hidden across polls and expire after `retentionMs`.
 * - Newly arriving entries (`!prev`) matching `rules.alwaysMarkKept` are automatically
 *   placed in Kept; those matching `rules.neverMarkSeen` whitelist or `rules.alwaysMarkSeen`
 *   are routed accordingly.
 * - Non-kept entries absent from `feedEntries` are retained for `retentionMs`, then pruned.
 *
 * @param {Record<string, object>} existingById
 * @param {Array<object>} feedEntries
 * @param {number} [now=Date.now()]
 * @param {number} [retentionMs=RETENTION_MS]
 * @param {{ alwaysMarkSeen?: string[], neverMarkSeen?: string[], alwaysMarkKept?: string[] }} [rules]
 * @returns {Record<string, object>}
 */
export function mergeMessages(
  existingById,
  feedEntries,
  now = Date.now(),
  retentionMs = RETENTION_MS,
  rules = {}
) {
  const nextById = {};
  const activeIds = new Set();
  const hideRules = Array.isArray(rules?.alwaysHide) ? rules.alwaysHide : [];
  const keptRules = Array.isArray(rules?.alwaysMarkKept) ? rules.alwaysMarkKept : [];
  const seenRules = Array.isArray(rules?.alwaysMarkSeen) ? rules.alwaysMarkSeen : [];
  const neverSeenRules = Array.isArray(rules?.neverMarkSeen) ? rules.neverMarkSeen : [];
  const whitelistMode = neverSeenRules.length > 0;

  // 1. Upsert all entries currently in the Atom feed
  for (const entry of feedEntries) {
    activeIds.add(entry.id);
    const prev = existingById?.[entry.id];

    let isHidden = false;
    let hiddenAt = null;
    let isKept = false;
    let keptAt = null;
    let wasDismissed = false;
    let dismissedAt = null;
    let seenAt = null;

    if (prev) {
      isHidden = Boolean(prev.hidden);
      hiddenAt = isHidden ? (prev.hiddenAt ?? now) : null;
      isKept = !isHidden && Boolean(prev.kept);
      keptAt = isKept ? (prev.keptAt ?? now) : null;
      wasDismissed = !isHidden && !isKept && Boolean(prev.dismissed);
      dismissedAt = wasDismissed ? (prev.dismissedAt ?? now) : null;
      seenAt = wasDismissed ? (prev.seenAt ?? dismissedAt) : null;
    } else if (matchesMessageRule(entry, hideRules)) {
      isHidden = true;
      hiddenAt = now;
      wasDismissed = true;
      dismissedAt = now;
    } else if (matchesMessageRule(entry, keptRules)) {
      isKept = true;
      keptAt = now;
    } else if (whitelistMode) {
      if (!matchesMessageRule(entry, neverSeenRules)) {
        wasDismissed = true;
        dismissedAt = now;
        seenAt = now;
      }
    } else if (matchesMessageRule(entry, seenRules)) {
      wasDismissed = true;
      dismissedAt = now;
      seenAt = now;
    }

    const inactiveSince = isHidden ? hiddenAt : wasDismissed ? (seenAt ?? dismissedAt) : null;
    const expired =
      (isHidden || wasDismissed) &&
      (Boolean(prev?.expired) || (inactiveSince !== null && now - inactiveSince > retentionMs));

    nextById[entry.id] = {
      id: entry.id,
      title: entry.title || '(no subject)',
      summary: entry.summary || '',
      link: entry.link || 'https://mail.google.com/mail/',
      modified: entry.modified || '',
      issued: entry.issued || entry.modified || '',
      authorName: entry.authorName || entry.authorEmail || 'Unknown sender',
      authorEmail: entry.authorEmail || '',
      inFeed: true,
      hidden: isHidden,
      hiddenAt,
      kept: isKept,
      keptAt,
      dismissed: wasDismissed,
      dismissedAt,
      seenAt,
      expired,
      firstSeenAt: prev?.firstSeenAt ?? now,
      lastSeenInFeedAt: now,
      leftFeedAt: null,
    };
  }

  // 2. Retain kept messages indefinitely, and non-kept seen/hidden entries for up to retentionMs
  if (existingById && typeof existingById === 'object') {
    for (const [id, msg] of Object.entries(existingById)) {
      if (activeIds.has(id)) continue;
      if (!msg || typeof msg !== 'object') continue;

      if (msg.kept && !msg.hidden) {
        nextById[id] = {
          ...msg,
          inFeed: false,
          hidden: false,
          hiddenAt: null,
          kept: true,
          keptAt: typeof msg.keptAt === 'number' ? msg.keptAt : now,
          dismissed: false,
          dismissedAt: null,
          seenAt: null,
          expired: false,
          leftFeedAt: typeof msg.leftFeedAt === 'number' ? msg.leftFeedAt : now,
        };
        continue;
      }

      if (msg.expired) continue;

      const isHidden = Boolean(msg.hidden);
      const hiddenAt = isHidden ? (typeof msg.hiddenAt === 'number' ? msg.hiddenAt : now) : null;
      const leftFeedAt =
        typeof msg.leftFeedAt === 'number'
          ? msg.leftFeedAt
          : typeof msg.seenAt === 'number'
            ? msg.seenAt
            : typeof msg.dismissedAt === 'number'
              ? msg.dismissedAt
              : now;
      const retentionAnchor = isHidden ? hiddenAt : leftFeedAt;
      const age = now - retentionAnchor;

      if (age <= retentionMs) {
        nextById[id] = {
          ...msg,
          inFeed: false,
          hidden: isHidden,
          hiddenAt,
          kept: false,
          keptAt: null,
          dismissed: false,
          dismissedAt: null,
          seenAt: isHidden ? null : (typeof msg.seenAt === 'number' ? msg.seenAt : leftFeedAt),
          expired: false,
          leftFeedAt,
        };
      }
    }
  }

  return nextById;
}

/**
 * Return visible (non-expired) messages ordered in four sections:
 * 1. Unread (newest message date first)
 * 2. Kept (newest message date first)
 * 3. Seen (most recently moved/restored to Seen first)
 * 4. Hidden (most recently hidden first)
 *
 * @param {Record<string, object>} messagesById
 * @returns {Array<object>}
 */
export function sortMessages(messagesById) {
  if (!messagesById || typeof messagesById !== 'object') return [];
  const sectionRank = (m) => {
    if (isMessageUnread(m)) return 0;
    if (isMessageKept(m)) return 1;
    if (isMessageSeen(m)) return 2;
    return 3;
  };
  return Object.values(messagesById)
    .filter((m) => m && !m.expired)
    .sort((a, b) => {
      const rankA = sectionRank(a);
      const rankB = sectionRank(b);
      if (rankA !== rankB) return rankA - rankB;

      if (rankA === 2) {
        const seenA = getSeenSinceMs(a) || toTimestampMs(a.issued || a.modified) || a.firstSeenAt || 0;
        const seenB = getSeenSinceMs(b) || toTimestampMs(b.issued || b.modified) || b.firstSeenAt || 0;
        if (seenB !== seenA) return seenB - seenA;
      }

      if (rankA === 3) {
        const hidA = (typeof a.hiddenAt === 'number' ? a.hiddenAt : 0) || toTimestampMs(a.issued || a.modified) || 0;
        const hidB = (typeof b.hiddenAt === 'number' ? b.hiddenAt : 0) || toTimestampMs(b.issued || b.modified) || 0;
        if (hidB !== hidA) return hidB - hidA;
      }

      const timeA = toTimestampMs(a.issued || a.modified) || a.firstSeenAt || 0;
      const timeB = toTimestampMs(b.issued || b.modified) || b.firstSeenAt || 0;
      return timeB - timeA;
    });
}
