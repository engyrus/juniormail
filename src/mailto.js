/**
 * Helpers for building reply links (Gmail Compose URL and mailto:) from a JuniorMail message.
 */

function getReplyParts(msg) {
  const email = (msg?.authorEmail || '').trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return null;
  }

  const rawTitle = (msg?.title || '').trim();
  const subject =
    rawTitle && rawTitle !== '(no subject)'
      ? (/^re:\s*/i.test(rawTitle) ? rawTitle : `Re: ${rawTitle}`)
      : '';

  const rawSummary = (msg?.summary || '').trim();
  const body = rawSummary
    ? `\n\n${rawSummary
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n')}`
    : '';

  return { email, subject, body };
}

/**
 * Build a Gmail web compose URL to start a fresh email to a sender (no subject or body).
 *
 * @param {string} rawEmail
 * @param {number} [accountIndex=0]
 * @returns {string}
 */
export function buildGmailNewMessageUrl(rawEmail, accountIndex = 0) {
  const email = (rawEmail || '').trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return '';
  }
  const idx = Number.isInteger(accountIndex) && accountIndex >= 0 ? accountIndex : 0;
  return `https://mail.google.com/mail/u/${idx}/?view=cm&fs=1&to=${encodeURIComponent(email)}`;
}

/**
 * Build a Gmail web compose URL for replying to a message (with Re: subject and
 * quoted preview body) in the active account slot.
 *
 * @param {{ authorEmail?: string, title?: string, summary?: string }} msg
 * @param {number} [accountIndex=0]
 * @returns {string}
 */
export function buildGmailComposeUrl(msg, accountIndex = 0) {
  const parts = getReplyParts(msg);
  if (!parts) return '';

  const idx = Number.isInteger(accountIndex) && accountIndex >= 0 ? accountIndex : 0;
  const params = [`view=cm`, `fs=1`, `to=${encodeURIComponent(parts.email)}`];
  if (parts.subject) params.push(`su=${encodeURIComponent(parts.subject)}`);
  if (parts.body) params.push(`body=${encodeURIComponent(parts.body)}`);

  return `https://mail.google.com/mail/u/${idx}/?${params.join('&')}`;
}

/**
 * Build a standards-compliant mailto: reply link.
 *
 * @param {{ authorEmail?: string, title?: string, summary?: string }} msg
 * @returns {string}
 */
export function buildReplyMailto(msg) {
  const parts = getReplyParts(msg);
  if (!parts) return '';

  const params = [];
  if (parts.subject) params.push(`subject=${encodeURIComponent(parts.subject)}`);
  if (parts.body) params.push(`body=${encodeURIComponent(parts.body)}`);

  return params.length > 0 ? `mailto:${parts.email}?${params.join('&')}` : `mailto:${parts.email}`;
}
