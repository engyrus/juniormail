/**
 * Shared settings schema and normalization helpers for JuniorMail.
 */

import { cleanEmailText } from './atom-parser.js';

export const SETTINGS_STORAGE_KEY = 'userSettings';

export const ALLOWED_RETENTION_DAYS = [1, 3, 7, 14, 30];
export const ALLOWED_MOVE_REPLIED_TO = ['none', 'kept', 'seen', 'trash'];

export const DEFAULT_SETTINGS = {
  fitCardsToMessages: false,
  accordionSections: false,
  singleInstance: false,
  showUnreadOnNew: true,
  notifyUnread: false,
  notifyKept: false,
  markSeenOnOpen: true,
  moveRepliedTo: 'none',
  seenRetentionDays: 7,
  enableAlwaysMarkSeen: true,
  enableNeverMarkSeen: false,
  enableAlwaysMarkKept: true,
  enableAlwaysHide: false,
  alwaysMarkSeen: [],
  neverMarkSeen: [],
  alwaysMarkKept: [],
  alwaysHide: [],
};

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DOMAIN_RULE_RE = /^@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
const FIELD_RULE_RE = /^(address|name|subject|body):(.*)$/i;
const EXTRACT_EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+/g;

/**
 * Extract all unique, normalized email addresses from arbitrary text or CSV content
 * (e.g., a Google Contacts CSV export, vCard, or plain-text list).
 * @param {string} text
 * @returns {string[]}
 */
export function extractEmailsFromText(text) {
  if (typeof text !== 'string' || !text) return [];
  const matches = text.match(EXTRACT_EMAIL_RE);
  if (!matches) return [];

  const seen = new Set();
  const out = [];
  for (const raw of matches) {
    const email = raw.replace(/^\.+|\.+$/g, '').toLowerCase();
    if (!email || !SIMPLE_EMAIL_RE.test(email) || seen.has(email)) continue;
    seen.add(email);
    out.push(email);
  }
  return out;
}

/**
 * Validate and normalize a single message rule:
 * - Bare email (`user@example.com`) -> `address:user@example.com`
 * - Bare domain (`@example.com`) -> `address:*@example.com`
 * - Field wildcard rule (`address:<pattern>`, `name:<pattern>`, `subject:<pattern>`,
 *   `body:<pattern>`, where an empty pattern like `name:` matches a blank field).
 * @param {string} value
 * @returns {string | null} Normalized rule, or null if invalid.
 */
export function parseSenderRuleInput(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const fieldMatch = trimmed.match(FIELD_RULE_RE);
  if (fieldMatch) {
    const field = fieldMatch[1].toLowerCase();
    const pattern = fieldMatch[2].trim();
    return field === 'address' ? `address:${pattern.toLowerCase()}` : `${field}:${pattern}`;
  }

  const normalized = trimmed.toLowerCase();
  if (SIMPLE_EMAIL_RE.test(normalized)) {
    return `address:${normalized}`;
  }
  if (DOMAIN_RULE_RE.test(normalized)) {
    return `address:*${normalized}`;
  }
  return null;
}

/**
 * Normalize and deduplicate a list of rules (case-insensitive deduplication).
 * @param {unknown} list
 * @returns {string[]}
 */
export function normalizeSenderRuleList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const rule = parseSenderRuleInput(item);
    if (!rule) continue;
    const dedupeKey = rule.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push(rule);
  }
  return out;
}

/**
 * Match a value against a wildcard pattern (`*` = any chars, `?` = single char).
 * Matches the entire string case-insensitively; an empty pattern matches only an empty value.
 * @param {string} value
 * @param {string} pattern
 * @returns {boolean}
 */
export function matchesWildcard(value, pattern) {
  const val = typeof value === 'string' ? value : '';
  const pat = typeof pattern === 'string' ? pattern : '';
  if (pat === '') {
    return val === '';
  }
  const escaped = pat
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'is').test(val);
}

/**
 * Check whether a sender email matches any address/email/domain rule in `rules`.
 * @param {string} senderEmail
 * @param {string[]} rules
 * @returns {boolean}
 */
export function matchesSenderRule(senderEmail, rules) {
  if (!Array.isArray(rules) || rules.length === 0) return false;
  const email = (senderEmail || '').trim().toLowerCase();
  for (const rawRule of rules) {
    const normalized = parseSenderRuleInput(rawRule);
    if (!normalized || !normalized.startsWith('address:')) continue;
    const pattern = normalized.slice('address:'.length);
    if (matchesWildcard(email, pattern)) return true;
  }
  return false;
}

/**
 * Check whether a message matches any rule in `rules` (`address:<wildcard>`,
 * `name:<wildcard>`, `subject:<wildcard>`, `body:<wildcard>`, or bare email/@domain).
 * @param {{ authorEmail?: string, authorName?: string, title?: string, summary?: string }} msg
 * @param {string[]} rules
 * @returns {boolean}
 */
export function matchesMessageRule(msg, rules) {
  if (!msg || !Array.isArray(rules) || rules.length === 0) return false;

  const email = (msg.authorEmail || '').trim().toLowerCase();
  const rawName = (msg.authorName || '').trim();
  const effectiveName =
    !rawName ||
    rawName === 'Unknown sender' ||
    (email && rawName.toLowerCase() === email)
      ? ''
      : rawName;

  const rawTitle = (msg.title || '').trim();
  const effectiveSubject = !rawTitle || rawTitle === '(no subject)' ? '' : rawTitle;
  const effectiveBody = cleanEmailText(msg.summary || '');

  for (const rawRule of rules) {
    const normalized = parseSenderRuleInput(rawRule);
    if (!normalized) continue;
    const fieldMatch = normalized.match(FIELD_RULE_RE);
    if (!fieldMatch) continue;

    const field = fieldMatch[1].toLowerCase();
    const pattern = fieldMatch[2];
    if (field === 'address' && matchesWildcard(email, pattern)) return true;
    if (field === 'name' && matchesWildcard(effectiveName, pattern)) return true;
    if (field === 'subject' && matchesWildcard(effectiveSubject, pattern)) return true;
    if (field === 'body' && matchesWildcard(effectiveBody, pattern)) return true;
  }
  return false;
}

/**
 * Convert retention days to milliseconds.
 * @param {number} days
 * @returns {number}
 */
export function retentionDaysToMs(days) {
  const safeDays = ALLOWED_RETENTION_DAYS.includes(days)
    ? days
    : DEFAULT_SETTINGS.seenRetentionDays;
  return safeDays * 24 * 60 * 60 * 1000;
}

/**
 * Merge raw stored settings with defaults and sanitize all fields.
 * @param {unknown} raw
 * @returns {{
 *   fitCardsToMessages: boolean,
 *   showUnreadOnNew: boolean,
 *   markSeenOnOpen: boolean,
 *   seenRetentionDays: number,
 *   pollIntervalMinutes: number,
 *   alwaysMarkSeen: string[],
 *   alwaysMarkKept: string[],
 * }}
 */
export function normalizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const retentionDays = Number(src.seenRetentionDays);

  const alwaysMarkSeen = normalizeSenderRuleList(src.alwaysMarkSeen);
  const neverMarkSeen = normalizeSenderRuleList(src.neverMarkSeen);
  const rawEnableNever =
    typeof src.enableNeverMarkSeen === 'boolean'
      ? src.enableNeverMarkSeen
      : DEFAULT_SETTINGS.enableNeverMarkSeen;
  const rawEnableAlways =
    typeof src.enableAlwaysMarkSeen === 'boolean'
      ? src.enableAlwaysMarkSeen
      : DEFAULT_SETTINGS.enableAlwaysMarkSeen;

  const neverWhitelistActive = rawEnableNever && neverMarkSeen.length > 0;
  const enableAlwaysMarkSeen = neverWhitelistActive ? false : rawEnableAlways;
  const alwaysSeenActive = enableAlwaysMarkSeen && alwaysMarkSeen.length > 0;
  const enableNeverMarkSeen = alwaysSeenActive ? false : rawEnableNever;

  return {
    fitCardsToMessages:
      typeof src.fitCardsToMessages === 'boolean'
        ? src.fitCardsToMessages
        : DEFAULT_SETTINGS.fitCardsToMessages,
    accordionSections:
      typeof src.accordionSections === 'boolean'
        ? src.accordionSections
        : DEFAULT_SETTINGS.accordionSections,
    singleInstance:
      typeof src.singleInstance === 'boolean'
        ? src.singleInstance
        : DEFAULT_SETTINGS.singleInstance,
    showUnreadOnNew:
      typeof src.showUnreadOnNew === 'boolean'
        ? src.showUnreadOnNew
        : DEFAULT_SETTINGS.showUnreadOnNew,
    notifyUnread:
      typeof src.notifyUnread === 'boolean'
        ? src.notifyUnread
        : DEFAULT_SETTINGS.notifyUnread,
    notifyKept:
      typeof src.notifyKept === 'boolean'
        ? src.notifyKept
        : DEFAULT_SETTINGS.notifyKept,
    markSeenOnOpen:
      typeof src.markSeenOnOpen === 'boolean'
        ? src.markSeenOnOpen
        : DEFAULT_SETTINGS.markSeenOnOpen,
    moveRepliedTo: ALLOWED_MOVE_REPLIED_TO.includes(src.moveRepliedTo)
      ? src.moveRepliedTo
      : DEFAULT_SETTINGS.moveRepliedTo,
    seenRetentionDays: ALLOWED_RETENTION_DAYS.includes(retentionDays)
      ? retentionDays
      : DEFAULT_SETTINGS.seenRetentionDays,
    enableAlwaysMarkSeen,
    enableNeverMarkSeen,
    enableAlwaysMarkKept:
      typeof src.enableAlwaysMarkKept === 'boolean'
        ? src.enableAlwaysMarkKept
        : DEFAULT_SETTINGS.enableAlwaysMarkKept,
    enableAlwaysHide:
      typeof src.enableAlwaysHide === 'boolean'
        ? src.enableAlwaysHide
        : DEFAULT_SETTINGS.enableAlwaysHide,
    alwaysMarkSeen,
    neverMarkSeen,
    alwaysMarkKept: normalizeSenderRuleList(src.alwaysMarkKept),
    alwaysHide: normalizeSenderRuleList(src.alwaysHide),
  };
}
