/**
 * Lightweight, service-worker-safe parser for the Gmail Atom 0.3 feed.
 * Does not depend on DOMParser (which is unavailable in MV3 service workers).
 */

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/**
 * Decode XML character references and named entities.
 * @param {string} str
 * @returns {string}
 */
export function decodeXmlEntities(str) {
  if (!str) return '';
  return str.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, code) => {
    if (code.startsWith('#x') || code.startsWith('#X')) {
      const cp = parseInt(code.slice(2), 16);
      return Number.isNaN(cp) ? match : String.fromCodePoint(cp);
    }
    if (code.startsWith('#')) {
      const cp = parseInt(code.slice(1), 10);
      return Number.isNaN(cp) ? match : String.fromCodePoint(cp);
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, code)
      ? NAMED_ENTITIES[code]
      : match;
  });
}

/**
 * Strip invisible email preheader spacers and collapse leading/trailing/excess whitespace.
 * @param {string} str
 * @returns {string}
 */
export function cleanEmailText(str) {
  if (!str) return '';
  return str
    .replace(/[\u00A0\u034F\u115F\u1160\u17B4\u17B5\u180E\u2000-\u200F\u2028-\u202F\u205F\u2060-\u206F\u3000\uFEFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Strip CDATA wrapper if present, decode XML entities, and normalize whitespace.
 * @param {string} raw
 * @returns {string}
 */
function extractText(raw) {
  if (!raw) return '';
  const trimmed = raw.trim();
  const cdata = trimmed.match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
  const decoded = cdata ? cdata[1] : decodeXmlEntities(trimmed);
  return cleanEmailText(decoded);
}

/**
 * Extract the inner text of the first matching XML tag within a block.
 * @param {string} xml
 * @param {string} tagName
 * @returns {string}
 */
function getTagText(xml, tagName) {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const match = xml.match(re);
  return match ? extractText(match[1]) : '';
}

/**
 * Extract the href attribute from a <link ... /> element in a block.
 * @param {string} xml
 * @returns {string}
 */
function getLinkHref(xml) {
  const linkMatch = xml.match(/<link\b([^>]*?)\/?>/i);
  if (!linkMatch) return '';
  const attrs = linkMatch[1];
  const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  const rawHref = hrefMatch ? (hrefMatch[1] ?? hrefMatch[2] ?? '') : '';
  return decodeXmlEntities(rawHref);
}

/**
 * Extract account email address from Gmail's feed title or link query params.
 * Works across localized Gmail titles (e.g. "Gmail - Inbox for alice@gmail.com").
 * @param {string} title
 * @param {string} feedLink
 * @param {Array<{ link?: string }>} entries
 * @returns {string}
 */
function extractAccountEmail(title, feedLink, entries) {
  const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
  const fromTitle = title.match(emailRegex);
  if (fromTitle) return fromTitle[0];

  const candidateLinks = [feedLink, ...(entries || []).slice(0, 3).map((e) => e.link)];
  for (const href of candidateLinks) {
    if (!href) continue;
    try {
      const url = new URL(href);
      const accountId = url.searchParams.get('account_id');
      if (accountId && emailRegex.test(accountId)) {
        return accountId;
      }
    } catch {
      // Ignore malformed URLs
    }
  }
  return '';
}

/**
 * Parse a Gmail Atom XML string into a structured feed object.
 * @param {string} xml
 * @returns {{
 *   title: string,
 *   accountEmail: string,
 *   fullcount: number,
 *   modified: string,
 *   link: string,
 *   entries: Array<{
 *     id: string,
 *     title: string,
 *     summary: string,
 *     link: string,
 *     modified: string,
 *     issued: string,
 *     authorName: string,
 *     authorEmail: string
 *   }>
 * }}
 */
export function parseGmailAtom(xml) {
  if (typeof xml !== 'string' || !/<feed\b/i.test(xml)) {
    const err = new Error('Response is not a valid Gmail Atom feed.');
    err.code = 'INVALID_FEED';
    throw err;
  }

  // Isolate header portion before the first <entry>
  const firstEntryIdx = xml.search(/<entry\b/i);
  const headerXml = firstEntryIdx === -1 ? xml : xml.slice(0, firstEntryIdx);

  const feedTitle = getTagText(headerXml, 'title');
  const fullcountRaw = getTagText(headerXml, 'fullcount');
  const fullcount = Number.parseInt(fullcountRaw, 10);
  const modified = getTagText(headerXml, 'modified');
  const feedLink = getLinkHref(headerXml) || 'https://mail.google.com/mail/';

  const entries = [];
  const entryRegex = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  let match;

  while ((match = entryRegex.exec(xml)) !== null) {
    const entryXml = match[1];
    const authorBlockMatch = entryXml.match(/<author\b[^>]*>([\s\S]*?)<\/author>/i);
    const authorXml = authorBlockMatch ? authorBlockMatch[1] : '';

    const id = getTagText(entryXml, 'id');
    const title = getTagText(entryXml, 'title');
    const summary = getTagText(entryXml, 'summary');
    const link = getLinkHref(entryXml) || feedLink;
    const entryModified = getTagText(entryXml, 'modified');
    const issued = getTagText(entryXml, 'issued') || entryModified;
    const authorName = getTagText(authorXml, 'name');
    const authorEmail = getTagText(authorXml, 'email');

    // Use <id> as primary key, falling back to a composite key if missing
    const stableId = id || `${authorEmail}|${issued}|${title}`;

    entries.push({
      id: stableId,
      title: title || '(no subject)',
      summary,
      link,
      modified: entryModified,
      issued,
      authorName: authorName || authorEmail || 'Unknown sender',
      authorEmail,
    });
  }

  return {
    title: feedTitle,
    accountEmail: extractAccountEmail(feedTitle, feedLink, entries),
    fullcount: Number.isNaN(fullcount) ? entries.length : fullcount,
    modified,
    link: feedLink,
    entries,
  };
}
