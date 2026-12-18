import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGmailAtom, decodeXmlEntities, cleanEmailText } from '../src/atom-parser.js';
import {
  mergeMessages,
  sortMessages,
  isMessageHidden,
  isMessageKept,
  isMessageSeen,
  isMessageUnread,
  RETENTION_MS,
} from '../src/store.js';
import { buildReplyMailto, buildGmailComposeUrl, buildGmailNewMessageUrl } from '../src/mailto.js';
import {
  extractEmailsFromText,
  matchesMessageRule,
  matchesSenderRule,
  normalizeSettings,
} from '../src/settings.js';

const SAMPLE_FEED = `<?xml version="1.0" encoding="UTF-8"?>
<feed version="0.3" xmlns="http://purl.org/atom/ns#">
  <title>Gmail - Inbox for alex@gmail.com</title>
  <tagline>New messages in your Gmail Inbox</tagline>
  <fullcount>2</fullcount>
  <link rel="alternate" href="https://mail.google.com/mail" type="text/html"/>
  <modified>2026-12-18T14:40:00Z</modified>
  <entry>
    <title>Q4 Budget &amp; Roadmap &#8212; Review</title>
    <summary>Hi Alex, please check &lt;draft&gt; before 5pm &apos;today&apos;.</summary>
    <link rel="alternate" href="https://mail.google.com/mail?account_id=alex@gmail.com&amp;message_id=18abc1&amp;view=conv&amp;extsrc=atom" type="text/html"/>
    <modified>2026-12-18T14:35:00Z</modified>
    <issued>2026-12-18T14:35:00Z</issued>
    <id>tag:gmail.google.com,2004:1001</id>
    <author>
      <name>Maya Lin</name>
      <email>maya@company.com</email>
    </author>
  </entry>
  <entry>
    <title></title>
    <summary>Quick note without a subject.</summary>
    <link rel="alternate" href="https://mail.google.com/mail?account_id=alex@gmail.com&amp;message_id=18abc2&amp;view=conv&amp;extsrc=atom" type="text/html"/>
    <modified>2026-12-18T14:10:00Z</modified>
    <issued>2026-12-18T14:10:00Z</issued>
    <id>tag:gmail.google.com,2004:1002</id>
    <author>
      <name>Sam Patel</name>
      <email>sam@example.org</email>
    </author>
  </entry>
</feed>`;

test('decodeXmlEntities handles named, decimal, and hex entities', () => {
  assert.equal(decodeXmlEntities('A &amp; B &lt;C&gt; &quot;D&quot; &apos;E&apos; &#39; &#x2014;'), 'A & B <C> "D" \'E\' \' —');
});

test('cleanEmailText strips email preheader spacers and excess whitespace', () => {
  assert.equal(
    cleanEmailText(' \u00A0\u200B\u034F Hello   world \n\t \uFEFF\u00A0 '),
    'Hello world'
  );
});

test('parseGmailAtom extracts metadata and entries with decoded entities', () => {
  const feed = parseGmailAtom(SAMPLE_FEED);
  assert.equal(feed.accountEmail, 'alex@gmail.com');
  assert.equal(feed.fullcount, 2);
  assert.equal(feed.entries.length, 2);

  assert.equal(feed.entries[0].id, 'tag:gmail.google.com,2004:1001');
  assert.equal(feed.entries[0].title, 'Q4 Budget & Roadmap — Review');
  assert.equal(feed.entries[0].summary, "Hi Alex, please check <draft> before 5pm 'today'.");
  assert.equal(
    feed.entries[0].link,
    'https://mail.google.com/mail?account_id=alex@gmail.com&message_id=18abc1&view=conv&extsrc=atom'
  );
  assert.equal(feed.entries[0].authorName, 'Maya Lin');
  assert.equal(feed.entries[0].authorEmail, 'maya@company.com');

  assert.equal(feed.entries[1].title, '(no subject)');
});

test('parseGmailAtom extracts email from localized titles and account_id link fallback', () => {
  const localizedFeed = `<?xml version="1.0" encoding="UTF-8"?>
<feed version="0.3" xmlns="http://purl.org/atom/ns#">
  <title>Gmail - Boîte de réception de claire@entreprise.fr</title>
  <fullcount>0</fullcount>
</feed>`;
  assert.equal(parseGmailAtom(localizedFeed).accountEmail, 'claire@entreprise.fr');

  const fallbackFeed = `<?xml version="1.0" encoding="UTF-8"?>
<feed version="0.3" xmlns="http://purl.org/atom/ns#">
  <title>Gmail</title>
  <fullcount>1</fullcount>
  <entry>
    <title>Hello</title>
    <link rel="alternate" href="https://mail.google.com/mail?account_id=dev@example.com&amp;message_id=1&amp;view=conv" type="text/html"/>
    <id>tag:gmail.google.com,2004:999</id>
  </entry>
</feed>`;
  assert.equal(parseGmailAtom(fallbackFeed).accountEmail, 'dev@example.com');
});

test('parseGmailAtom throws INVALID_FEED for HTML login pages', () => {
  assert.throws(
    () => parseGmailAtom('<!doctype html><html><body>Sign in</body></html>'),
    (err) => err.code === 'INVALID_FEED'
  );
});

test('mergeMessages keeps disappeared messages for 7 days and prunes after 7 days', () => {
  const t0 = Date.parse('2026-12-10T12:00:00Z');
  const feed1 = parseGmailAtom(SAMPLE_FEED);

  // Initial sync: both messages in feed
  const state1 = mergeMessages({}, feed1.entries, t0);
  assert.equal(state1['tag:gmail.google.com,2004:1001'].inFeed, true);
  assert.equal(state1['tag:gmail.google.com,2004:1002'].inFeed, true);

  // 1 minute later: message 1002 disappears from feed (marked read/archived)
  const t1 = t0 + 60_000;
  const state2 = mergeMessages(state1, [feed1.entries[0]], t1);
  assert.equal(state2['tag:gmail.google.com,2004:1001'].inFeed, true);
  assert.equal(state2['tag:gmail.google.com,2004:1002'].inFeed, false);
  assert.equal(state2['tag:gmail.google.com,2004:1002'].leftFeedAt, t1);

  // 6 days later: message 1002 is still retained (grayed out)
  const t2 = t1 + 6 * 24 * 60 * 60 * 1000;
  const state3 = mergeMessages(state2, [feed1.entries[0]], t2);
  assert.ok(state3['tag:gmail.google.com,2004:1002']);
  assert.equal(state3['tag:gmail.google.com,2004:1002'].inFeed, false);
  assert.equal(state3['tag:gmail.google.com,2004:1002'].leftFeedAt, t1);

  // Just past 7 days: message 1002 is pruned
  const t3 = t1 + RETENTION_MS + 1000;
  const state4 = mergeMessages(state3, [feed1.entries[0]], t3);
  assert.equal(state4['tag:gmail.google.com,2004:1002'], undefined);
  assert.equal(state4['tag:gmail.google.com,2004:1001'].inFeed, true);
});

test('mergeMessages restores a seen message to active if it reappears in feed', () => {
  const t0 = Date.parse('2026-12-10T12:00:00Z');
  const feed = parseGmailAtom(SAMPLE_FEED);
  const s1 = mergeMessages({}, feed.entries, t0);
  const s2 = mergeMessages(s1, [], t0 + 60_000);
  assert.equal(s2['tag:gmail.google.com,2004:1001'].inFeed, false);

  const s3 = mergeMessages(s2, [feed.entries[0]], t0 + 120_000);
  assert.equal(s3['tag:gmail.google.com,2004:1001'].inFeed, true);
  assert.equal(s3['tag:gmail.google.com,2004:1001'].leftFeedAt, null);
});

test('mergeMessages preserves dismissed state while in feed and clears it once read in Gmail', () => {
  const t0 = Date.parse('2026-12-10T12:00:00Z');
  const feed = parseGmailAtom(SAMPLE_FEED);
  const s1 = mergeMessages({}, feed.entries, t0);

  // User manually dismisses message 1001 in JuniorMail
  s1['tag:gmail.google.com,2004:1001'].dismissed = true;
  s1['tag:gmail.google.com,2004:1001'].dismissedAt = t0 + 10_000;
  assert.equal(isMessageSeen(s1['tag:gmail.google.com,2004:1001']), true);

  // Next poll: 1001 is still in the Atom feed -> stays dismissed (in Seen) and restorable (inFeed: true)
  const s2 = mergeMessages(s1, feed.entries, t0 + 60_000);
  assert.equal(s2['tag:gmail.google.com,2004:1001'].inFeed, true);
  assert.equal(s2['tag:gmail.google.com,2004:1001'].dismissed, true);
  assert.equal(isMessageSeen(s2['tag:gmail.google.com,2004:1001']), true);

  // Later poll: user reads 1001 in Gmail -> leaves Atom feed, stays in Seen, no longer restorable
  const s3 = mergeMessages(s2, [feed.entries[1]], t0 + 120_000);
  assert.equal(s3['tag:gmail.google.com,2004:1001'].inFeed, false);
  assert.equal(s3['tag:gmail.google.com,2004:1001'].dismissed, false);
  assert.equal(isMessageSeen(s3['tag:gmail.google.com,2004:1001']), true);
});

test('mergeMessages expires manually dismissed messages after 7 days without resurrecting them', () => {
  const t0 = Date.parse('2026-12-10T12:00:00Z');
  const feed = parseGmailAtom(SAMPLE_FEED);
  const s1 = mergeMessages({}, feed.entries, t0);

  // User manually dismisses message 1001 in JuniorMail
  s1['tag:gmail.google.com,2004:1001'].dismissed = true;
  s1['tag:gmail.google.com,2004:1001'].dismissedAt = t0;

  // 6 days later, still in Atom feed -> still visible in Seen and restorable
  const s2 = mergeMessages(s1, feed.entries, t0 + 6 * 24 * 60 * 60 * 1000);
  assert.equal(s2['tag:gmail.google.com,2004:1001'].expired, false);
  assert.equal(sortMessages(s2).some((m) => m.id === 'tag:gmail.google.com,2004:1001'), true);

  // Past 7 days, still in Atom feed -> marked expired and hidden from UI (does not resurrect in Unread)
  const s3 = mergeMessages(s2, feed.entries, t0 + RETENTION_MS + 1000);
  assert.equal(s3['tag:gmail.google.com,2004:1001'].expired, true);
  assert.equal(sortMessages(s3).some((m) => m.id === 'tag:gmail.google.com,2004:1001'), false);

  // Once finally read/removed from Gmail Atom feed -> pruned from storage completely
  const s4 = mergeMessages(s3, [feed.entries[1]], t0 + RETENTION_MS + 60_000);
  assert.equal(s4['tag:gmail.google.com,2004:1001'], undefined);
});

test('buildReplyMailto prefixes Re: once and quotes the preview body', () => {
  const url1 = buildReplyMailto({
    authorEmail: 'maya@company.com',
    title: 'Q4 Budget',
    summary: 'Line one\nLine two',
  });
  assert.equal(
    url1,
    'mailto:maya@company.com?subject=Re%3A%20Q4%20Budget&body=%0A%0A%3E%20Line%20one%0A%3E%20Line%20two'
  );

  const url2 = buildReplyMailto({
    authorEmail: 'maya@company.com',
    title: 'RE: Already a reply',
    summary: 'Sounds good.',
  });
  assert.equal(
    url2,
    'mailto:maya@company.com?subject=RE%3A%20Already%20a%20reply&body=%0A%0A%3E%20Sounds%20good.'
  );

  assert.equal(buildReplyMailto({ authorEmail: '' }), '');

  const composeUrl = buildGmailComposeUrl(
    { authorEmail: 'maya@company.com', title: 'Q4 Budget', summary: 'Hello' },
    2
  );
  assert.equal(
    composeUrl,
    'https://mail.google.com/mail/u/2/?view=cm&fs=1&to=maya%40company.com&su=Re%3A%20Q4%20Budget&body=%0A%0A%3E%20Hello'
  );

  assert.equal(
    buildGmailNewMessageUrl('maya@company.com', 2),
    'https://mail.google.com/mail/u/2/?view=cm&fs=1&to=maya%40company.com'
  );
});

test('kept messages survive indefinitely past 7 days and sort between unread and seen', () => {
  const t0 = Date.parse('2026-12-10T12:00:00Z');
  const feed = parseGmailAtom(SAMPLE_FEED);
  const s1 = mergeMessages({}, feed.entries, t0);

  // Mark 1001 as kept
  s1['tag:gmail.google.com,2004:1001'].kept = true;
  s1['tag:gmail.google.com,2004:1001'].keptAt = t0;

  // 30 days later, 1001 has left the Atom feed -> still retained and kept!
  const s2 = mergeMessages(s1, [feed.entries[1]], t0 + 30 * 24 * 60 * 60 * 1000);
  assert.ok(s2['tag:gmail.google.com,2004:1001']);
  assert.equal(isMessageKept(s2['tag:gmail.google.com,2004:1001']), true);
  assert.equal(isMessageSeen(s2['tag:gmail.google.com,2004:1001']), false);
  assert.equal(isMessageUnread(s2['tag:gmail.google.com,2004:1002']), true);

  // Sorting puts unread (1002), then kept (1001), then seen (1003)
  s2.seen1 = { id: 'seen1', inFeed: false, issued: '2026-12-20T00:00:00Z' };
  const order = sortMessages(s2).map((m) => m.id);
  assert.deepEqual(order, ['tag:gmail.google.com,2004:1002', 'tag:gmail.google.com,2004:1001', 'seen1']);
});

test('mergeMessages routes newly arriving messages matching Always-Seen and Always-Kept rules', () => {
  const t0 = Date.parse('2026-12-10T12:00:00Z');
  const feed = parseGmailAtom(SAMPLE_FEED);
  const rules = {
    alwaysMarkKept: ['maya@company.com'],
    alwaysMarkSeen: ['sam@example.org'],
  };

  const s1 = mergeMessages({}, feed.entries, t0, RETENTION_MS, rules);
  assert.equal(isMessageKept(s1['tag:gmail.google.com,2004:1001']), true);
  assert.equal(isMessageSeen(s1['tag:gmail.google.com,2004:1002']), true);
  assert.equal(s1['tag:gmail.google.com,2004:1002'].dismissed, true);

  // If user manually dismisses the kept message, next poll respects their choice
  s1['tag:gmail.google.com,2004:1001'].kept = false;
  s1['tag:gmail.google.com,2004:1001'].dismissed = true;
  s1['tag:gmail.google.com,2004:1001'].dismissedAt = t0 + 10_000;
  const s2 = mergeMessages(s1, feed.entries, t0 + 60_000, RETENTION_MS, rules);
  assert.equal(isMessageKept(s2['tag:gmail.google.com,2004:1001']), false);
  assert.equal(isMessageSeen(s2['tag:gmail.google.com,2004:1001']), true);
});

test('mergeMessages Never-Mark-Seen whitelist sends non-matching senders to Seen', () => {
  const t0 = Date.parse('2026-12-10T12:00:00Z');
  const feed = parseGmailAtom(SAMPLE_FEED);
  const rules = {
    neverMarkSeen: ['@company.com'],
  };

  const s1 = mergeMessages({}, feed.entries, t0, RETENTION_MS, rules);
  // maya@company.com matches @company.com -> stays Unread
  assert.equal(isMessageUnread(s1['tag:gmail.google.com,2004:1001']), true);
  // sam@example.org does NOT match -> sent directly to Seen
  assert.equal(isMessageSeen(s1['tag:gmail.google.com,2004:1002']), true);
  assert.equal(s1['tag:gmail.google.com,2004:1002'].dismissed, true);
});

test('normalizeSettings sanitizes toggles, selects, and email/@domain rules', () => {
  const normalized = normalizeSettings({
    fitCardsToMessages: true,
    showUnreadOnNew: false,
    markSeenOnOpen: false,
    moveRepliedTo: 'kept',
    seenRetentionDays: 14,
    pollIntervalMinutes: 5,
    alwaysMarkSeen: [' Alerts@Example.com ', 'alerts@example.com', '@Newsletter.org', 'not-an-email'],
    alwaysMarkKept: ['BOSS@Company.com', '@client.io'],
  });
  assert.deepEqual(normalized, {
    fitCardsToMessages: true,
    accordionSections: false,
    showUnreadOnNew: false,
    markSeenOnOpen: false,
    moveRepliedTo: 'kept',
    seenRetentionDays: 14,
    pollIntervalMinutes: 5,
    enableAlwaysMarkSeen: true,
    enableNeverMarkSeen: false,
    enableAlwaysMarkKept: true,
    enableAlwaysHide: false,
    alwaysMarkSeen: ['address:alerts@example.com', 'address:*@newsletter.org'],
    neverMarkSeen: [],
    alwaysMarkKept: ['address:boss@company.com', 'address:*@client.io'],
    alwaysHide: [],
  });

  // Invalid options fall back to defaults
  const fallback = normalizeSettings({
    seenRetentionDays: 999,
    pollIntervalMinutes: 42,
    moveRepliedTo: 'bogus',
  });
  assert.equal(fallback.seenRetentionDays, 7);
  assert.equal(fallback.pollIntervalMinutes, 1);
  assert.equal(fallback.markSeenOnOpen, true);
  assert.equal(fallback.moveRepliedTo, 'none');
});

test('matchesSenderRule supports both exact emails and @domain rules without false partial matches', () => {
  assert.equal(matchesSenderRule('maya@company.com', ['@company.com']), true);
  assert.equal(matchesSenderRule('maya@notcompany.com', ['@company.com']), false);
  assert.equal(matchesSenderRule('maya@company.com', ['maya@company.com']), true);
  assert.equal(matchesSenderRule('other@company.com', ['maya@company.com']), false);
});

test('matchesMessageRule supports name:, subject:, body: wildcards and blank matching', () => {
  const normalMsg = {
    authorName: 'Maya Lin',
    authorEmail: 'maya@company.com',
    title: 'Q4 Budget Report',
    summary: 'Please review the attached spreadsheet.',
  };

  // Wildcards must match the entire field (anchored) and are case-insensitive
  assert.equal(matchesMessageRule(normalMsg, ['address:maya*@*.com']), true);
  assert.equal(matchesMessageRule(normalMsg, ['ADDRESS:MAYA@COMPANY.COM']), true);
  assert.equal(matchesMessageRule(normalMsg, ['address:maya']), false);
  assert.equal(matchesMessageRule(normalMsg, ['name:maya*']), true);
  assert.equal(matchesMessageRule(normalMsg, ['NAME:MAYA LIN']), true);
  assert.equal(matchesMessageRule(normalMsg, ['name:Maya']), false);
  assert.equal(matchesMessageRule(normalMsg, ['subject:*budget*']), true);
  assert.equal(matchesMessageRule(normalMsg, ['SUBJECT:q? budget report']), true);
  assert.equal(matchesMessageRule(normalMsg, ['body:*SPREADSHEET.']), true);
  assert.equal(matchesMessageRule(normalMsg, ['body:spreadsheet']), false);
  assert.equal(matchesMessageRule(normalMsg, ['name:']), false);
  assert.equal(matchesMessageRule(normalMsg, ['subject:']), false);
  assert.equal(matchesMessageRule(normalMsg, ['body:']), false);

  // Blank fields: missing sender name (falls back to email), (no subject), empty body
  const blankMsg = {
    authorName: 'anon@example.com',
    authorEmail: 'anon@example.com',
    title: '(no subject)',
    summary: '  \u00A0 ',
  };
  assert.equal(matchesMessageRule(blankMsg, ['name:']), true);
  assert.equal(matchesMessageRule(blankMsg, ['subject:']), true);
  assert.equal(matchesMessageRule(blankMsg, ['body:']), true);
  assert.equal(matchesMessageRule(blankMsg, ['name:*']), true);
});

test('extractEmailsFromText pulls deduplicated emails from CSV and plain text', () => {
  const csv = [
    'Name,E-mail 1 - Type,E-mail 1 - Value,E-mail 2 - Value',
    'Maya Lin,Work,Maya@Company.com,maya.alt@gmail.com',
    'Duplicate,Home,maya@company.com,',
    'Sam,"",sam@example.org',
  ].join('\n');
  assert.deepEqual(extractEmailsFromText(csv), [
    'maya@company.com',
    'maya.alt@gmail.com',
    'sam@example.org',
  ]);
});

test('mergeMessages Always-Hide routes matching new messages straight to Hidden', () => {
  const t0 = Date.parse('2026-12-10T12:00:00Z');
  const feed = parseGmailAtom(SAMPLE_FEED);
  const s1 = mergeMessages({}, feed.entries, t0, RETENTION_MS, {
    alwaysHide: ['subject:*Budget*'],
  });
  assert.equal(isMessageHidden(s1['tag:gmail.google.com,2004:1001']), true);
  assert.equal(isMessageUnread(s1['tag:gmail.google.com,2004:1002']), true);
});

test('trash messages expire based on hiddenAt using the configured retention period', () => {
  const dayMs = 24 * 60 * 60 * 1000;
  const retention3d = 3 * dayMs;
  const t0 = Date.parse('2026-12-01T12:00:00Z');
  const feed = parseGmailAtom(SAMPLE_FEED);

  // Message 1001 left feed on Day 0, then moved to Trash on Day 2
  const s1 = {
    'tag:gmail.google.com,2004:1001': {
      ...feed.entries[0],
      inFeed: false,
      leftFeedAt: t0,
      seenAt: t0,
      hidden: true,
      hiddenAt: t0 + 2 * dayMs,
    },
  };

  // Day 4 (4 days since leftFeedAt, but only 2 days since moved to Trash) -> still kept
  const s2 = mergeMessages(s1, [], t0 + 4 * dayMs, retention3d);
  assert.ok(s2['tag:gmail.google.com,2004:1001']);

  // Day 5 + 1s (> 3 days since moved to Trash) -> auto-deleted!
  const s3 = mergeMessages(s2, [], t0 + 5 * dayMs + 1000, retention3d);
  assert.equal(s3['tag:gmail.google.com,2004:1001'], undefined);
});

test('hidden messages sort last and restored messages sort to the top of Seen by seenAt', () => {
  const messages = {
    unread1: { id: 'unread1', inFeed: true, issued: '2026-12-18T10:00:00Z' },
    kept1: { id: 'kept1', inFeed: false, kept: true, issued: '2026-12-18T09:00:00Z' },
    seenNewerDate: {
      id: 'seenNewerDate',
      inFeed: false,
      seenAt: 1000,
      issued: '2026-12-18T16:00:00Z',
    },
    seenRestored: {
      id: 'seenRestored',
      inFeed: false,
      seenAt: 5000,
      issued: '2026-12-10T08:00:00Z',
    },
    hidden1: {
      id: 'hidden1',
      inFeed: false,
      hidden: true,
      hiddenAt: 2000,
      issued: '2026-12-18T17:00:00Z',
    },
  };

  assert.equal(isMessageHidden(messages.hidden1), true);
  assert.equal(isMessageSeen(messages.hidden1), false);

  const order = sortMessages(messages).map((m) => m.id);
  assert.deepEqual(order, ['unread1', 'kept1', 'seenRestored', 'seenNewerDate', 'hidden1']);
});

test('sortMessages places active feed items before seen items, newest first', () => {
  const messages = {
    a: { id: 'a', inFeed: false, issued: '2026-12-18T15:00:00Z' },
    b: { id: 'b', inFeed: true, issued: '2026-12-18T12:00:00Z' },
    c: { id: 'c', inFeed: true, issued: '2026-12-18T14:00:00Z' },
    d: { id: 'd', inFeed: false, issued: '2026-12-18T16:00:00Z' },
  };
  const sorted = sortMessages(messages).map((m) => m.id);
  assert.deepEqual(sorted, ['c', 'b', 'd', 'a']);
});
