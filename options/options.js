import {
  SETTINGS_STORAGE_KEY,
  extractEmailsFromText,
  normalizeSettings,
  parseSenderRuleInput,
} from '../src/settings.js';

const THEME_STORAGE_KEY = 'juniormail-color-scheme';

const optionsBrandIconEl = document.getElementById('options-brand-icon');
const saveStatusEl = document.getElementById('save-status');
const pageTabs = Array.from(document.querySelectorAll('.page-tab'));
const pageDisplayEl = document.getElementById('page-display');
const pageRulesEl = document.getElementById('page-rules');
const themeRadios = Array.from(document.querySelectorAll('input[name="theme"]'));
const fitCardsToggleEl = document.getElementById('fit-cards-toggle');
const accordionSectionsToggleEl = document.getElementById('accordion-sections-toggle');
const singleInstanceToggleEl = document.getElementById('single-instance-toggle');
const showUnreadToggleEl = document.getElementById('show-unread-toggle');
const notifyUnreadToggleEl = document.getElementById('notify-unread-toggle');
const notifyKeptToggleEl = document.getElementById('notify-kept-toggle');
const markSeenOnOpenToggleEl = document.getElementById('mark-seen-on-open-toggle');
const moveRepliedSelectEl = document.getElementById('move-replied-select');
const retentionSelectEl = document.getElementById('retention-select');
const shortcutsBtnEl = document.getElementById('shortcuts-btn');

const seenCardEl = document.getElementById('seen-card');
const seenCountEl = document.getElementById('seen-count');
const seenLockNoteEl = document.getElementById('seen-lock-note');
const revertSeenBtnEl = document.getElementById('revert-seen-btn');
const applySeenBtnEl = document.getElementById('apply-seen-btn');
const enableSeenToggleEl = document.getElementById('enable-seen-toggle');
const seenFormEl = document.getElementById('seen-form');
const seenFieldEl = document.getElementById('seen-field');
const seenInputEl = document.getElementById('seen-input');
const seenErrorEl = document.getElementById('seen-error');
const seenListEl = document.getElementById('seen-list');
const seenEmptyEl = document.getElementById('seen-empty');

const neverCardEl = document.getElementById('never-card');
const neverCountEl = document.getElementById('never-count');
const neverLockNoteEl = document.getElementById('never-lock-note');
const revertNeverBtnEl = document.getElementById('revert-never-btn');
const applyNeverBtnEl = document.getElementById('apply-never-btn');
const enableNeverToggleEl = document.getElementById('enable-never-toggle');
const neverFormEl = document.getElementById('never-form');
const neverFieldEl = document.getElementById('never-field');
const neverInputEl = document.getElementById('never-input');
const neverErrorEl = document.getElementById('never-error');
const neverListEl = document.getElementById('never-list');
const neverEmptyEl = document.getElementById('never-empty');

const keptCardEl = document.getElementById('kept-card');
const keptCountEl = document.getElementById('kept-count');
const revertKeptBtnEl = document.getElementById('revert-kept-btn');
const applyKeptBtnEl = document.getElementById('apply-kept-btn');
const enableKeptToggleEl = document.getElementById('enable-kept-toggle');
const keptFormEl = document.getElementById('kept-form');
const keptFieldEl = document.getElementById('kept-field');
const keptInputEl = document.getElementById('kept-input');
const keptErrorEl = document.getElementById('kept-error');
const keptListEl = document.getElementById('kept-list');
const keptEmptyEl = document.getElementById('kept-empty');

const hideCardEl = document.getElementById('hide-card');
const hideCountEl = document.getElementById('hide-count');
const revertHideBtnEl = document.getElementById('revert-hide-btn');
const applyHideBtnEl = document.getElementById('apply-hide-btn');
const enableHideToggleEl = document.getElementById('enable-hide-toggle');
const hideFormEl = document.getElementById('hide-form');
const hideFieldEl = document.getElementById('hide-field');
const hideInputEl = document.getElementById('hide-input');
const hideErrorEl = document.getElementById('hide-error');
const hideListEl = document.getElementById('hide-list');
const hideEmptyEl = document.getElementById('hide-empty');

let settings = normalizeSettings(null);
let savedBannerTimer = null;
let showApplySeen = false;
let showApplyNever = false;
let showApplyKept = false;
let showApplyHide = false;
const importUndoSnapshots = {
  alwaysMarkSeen: null,
  neverMarkSeen: null,
  alwaysMarkKept: null,
  alwaysHide: null,
};

function getStoredThemeChoice() {
  try {
    const val = localStorage.getItem(THEME_STORAGE_KEY);
    return val === 'light' || val === 'dark' ? val : 'auto';
  } catch {
    return 'auto';
  }
}

function applyThemeChoice(choice) {
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) {
    meta.content = choice === 'light' || choice === 'dark' ? choice : 'light dark';
  }
  for (const radio of themeRadios) {
    radio.checked = radio.value === choice;
  }
}

// Keep light/dark theme synced across extension pages
window.addEventListener('storage', (event) => {
  if (event.key !== THEME_STORAGE_KEY) return;
  applyThemeChoice(getStoredThemeChoice());
});

function showSavedIndicator(label = 'Saved') {
  saveStatusEl.textContent = label;
  saveStatusEl.classList.add('is-visible');
  if (savedBannerTimer !== null) clearTimeout(savedBannerTimer);
  savedBannerTimer = setTimeout(() => {
    saveStatusEl.classList.remove('is-visible');
    savedBannerTimer = null;
  }, 1600);
}

async function persistSettings() {
  settings = normalizeSettings(settings);
  try {
    await chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: settings });
    showSavedIndicator('Saved');
  } catch (err) {
    console.error('Failed to save settings:', err);
  }
}

async function applyRulesNow(ruleType) {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'APPLY_SENDER_RULES', ruleType });
    if (ruleType === 'seen') {
      showApplySeen = false;
      importUndoSnapshots.alwaysMarkSeen = null;
    }
    if (ruleType === 'never') {
      showApplyNever = false;
      importUndoSnapshots.neverMarkSeen = null;
    }
    if (ruleType === 'kept') {
      showApplyKept = false;
      importUndoSnapshots.alwaysMarkKept = null;
    }
    if (ruleType === 'hide') {
      showApplyHide = false;
      importUndoSnapshots.alwaysHide = null;
    }
    render();
    const count = res?.count ?? 0;
    showSavedIndicator(count > 0 ? `Applied (${count})` : 'Applied');
  } catch (err) {
    console.error('Failed to apply rules:', err);
  }
}

async function revertImport(targetKey) {
  const snapshot = importUndoSnapshots[targetKey];
  if (!snapshot) return;

  settings[targetKey] = [...snapshot.targetList];
  if (snapshot.otherKey) {
    settings[snapshot.otherKey] = [...snapshot.otherList];
  }
  settings.enableAlwaysMarkSeen = snapshot.enableAlwaysMarkSeen;
  settings.enableNeverMarkSeen = snapshot.enableNeverMarkSeen;

  importUndoSnapshots[targetKey] = null;
  if (targetKey === 'alwaysMarkSeen') showApplySeen = false;
  if (targetKey === 'neverMarkSeen') showApplyNever = false;
  if (targetKey === 'alwaysMarkKept') showApplyKept = false;
  if (targetKey === 'alwaysHide') showApplyHide = false;

  render();
  await persistSettings();
  showSavedIndicator('Import reverted');
}

function renderEmailList(listEl, emptyEl, countEl, emails, onRemove) {
  listEl.replaceChildren();
  emptyEl.hidden = emails.length > 0;
  countEl.hidden = emails.length === 0;
  countEl.textContent = `(${emails.length})`;

  for (const email of emails) {
    const li = document.createElement('li');
    li.className = 'email-chip';

    const span = document.createElement('span');
    span.className = 'email-chip-text';
    span.textContent = email;

    const removeBtn = document.createElement('button');
    removeBtn.className = 'email-chip-remove';
    removeBtn.type = 'button';
    removeBtn.title = `Remove ${email}`;
    removeBtn.setAttribute('aria-label', `Remove ${email}`);
    removeBtn.textContent = '×';
    removeBtn.addEventListener('click', () => onRemove(email));

    li.append(span, removeBtn);
    listEl.appendChild(li);
  }
}

function render() {
  fitCardsToggleEl.checked = settings.fitCardsToMessages;
  accordionSectionsToggleEl.checked = settings.accordionSections;
  singleInstanceToggleEl.checked = settings.singleInstance;
  showUnreadToggleEl.checked = settings.showUnreadOnNew;
  notifyUnreadToggleEl.checked = settings.notifyUnread;
  notifyKeptToggleEl.checked = settings.notifyKept;
  markSeenOnOpenToggleEl.checked = settings.markSeenOnOpen;
  moveRepliedSelectEl.value = settings.moveRepliedTo;
  retentionSelectEl.value = String(settings.seenRetentionDays);
  const neverWhitelistActive = settings.enableNeverMarkSeen && settings.neverMarkSeen.length > 0;
  const alwaysSeenActive = !neverWhitelistActive && settings.enableAlwaysMarkSeen && settings.alwaysMarkSeen.length > 0;

  enableSeenToggleEl.checked = neverWhitelistActive ? false : settings.enableAlwaysMarkSeen;
  enableSeenToggleEl.disabled = neverWhitelistActive;
  seenLockNoteEl.hidden = !neverWhitelistActive;

  enableNeverToggleEl.checked = alwaysSeenActive ? false : settings.enableNeverMarkSeen;
  enableNeverToggleEl.disabled = alwaysSeenActive;
  neverLockNoteEl.hidden = !alwaysSeenActive;

  enableKeptToggleEl.checked = settings.enableAlwaysMarkKept;
  enableHideToggleEl.checked = settings.enableAlwaysHide;
  seenCardEl.classList.toggle('is-rule-disabled', neverWhitelistActive || !settings.enableAlwaysMarkSeen);
  neverCardEl.classList.toggle('is-rule-disabled', alwaysSeenActive || !settings.enableNeverMarkSeen);
  keptCardEl.classList.toggle('is-rule-disabled', !settings.enableAlwaysMarkKept);
  hideCardEl.classList.toggle('is-rule-disabled', !settings.enableAlwaysHide);

  applySeenBtnEl.hidden = !(
    showApplySeen &&
    settings.enableAlwaysMarkSeen &&
    settings.alwaysMarkSeen.length > 0
  );
  applyNeverBtnEl.hidden = !(
    showApplyNever &&
    settings.enableNeverMarkSeen &&
    settings.neverMarkSeen.length > 0
  );
  applyKeptBtnEl.hidden = !(
    showApplyKept &&
    settings.enableAlwaysMarkKept &&
    settings.alwaysMarkKept.length > 0
  );
  applyHideBtnEl.hidden = !(
    showApplyHide &&
    settings.enableAlwaysHide &&
    settings.alwaysHide.length > 0
  );

  revertSeenBtnEl.hidden = !importUndoSnapshots.alwaysMarkSeen;
  revertNeverBtnEl.hidden = !importUndoSnapshots.neverMarkSeen;
  revertKeptBtnEl.hidden = !importUndoSnapshots.alwaysMarkKept;
  revertHideBtnEl.hidden = !importUndoSnapshots.alwaysHide;

  renderEmailList(seenListEl, seenEmptyEl, seenCountEl, settings.alwaysMarkSeen, async (email) => {
    settings.alwaysMarkSeen = settings.alwaysMarkSeen.filter((e) => e !== email);
    render();
    await persistSettings();
  });

  renderEmailList(neverListEl, neverEmptyEl, neverCountEl, settings.neverMarkSeen, async (email) => {
    settings.neverMarkSeen = settings.neverMarkSeen.filter((e) => e !== email);
    render();
    await persistSettings();
  });

  renderEmailList(keptListEl, keptEmptyEl, keptCountEl, settings.alwaysMarkKept, async (email) => {
    settings.alwaysMarkKept = settings.alwaysMarkKept.filter((e) => e !== email);
    render();
    await persistSettings();
  });

  renderEmailList(hideListEl, hideEmptyEl, hideCountEl, settings.alwaysHide, async (email) => {
    settings.alwaysHide = settings.alwaysHide.filter((e) => e !== email);
    render();
    await persistSettings();
  });
}

function showError(errorEl, message) {
  if (message) {
    errorEl.textContent = message;
    errorEl.hidden = false;
  } else {
    errorEl.textContent = '';
    errorEl.hidden = true;
  }
}

async function addRulesToList(rules, targetKey, otherKey) {
  const normalizedRules = rules.map((r) => parseSenderRuleInput(r)).filter(Boolean);
  const existing = new Set(settings[targetKey].map((r) => r.toLowerCase()));
  const added = [];

  for (const rule of normalizedRules) {
    const key = rule.toLowerCase();
    if (!existing.has(key)) {
      existing.add(key);
      added.push(rule);
    }
  }

  let changed = added.length > 0;
  if (added.length > 0) {
    settings[targetKey] = [...settings[targetKey], ...added];
  }

  if (otherKey) {
    const addedSet = new Set(normalizedRules.map((r) => r.toLowerCase()));
    const prevLen = settings[otherKey].length;
    settings[otherKey] = settings[otherKey].filter((e) => !addedSet.has(e.toLowerCase()));
    if (settings[otherKey].length !== prevLen) changed = true;
  }

  if (changed) {
    if (targetKey === 'alwaysMarkSeen') {
      showApplySeen = true;
      if (settings.enableAlwaysMarkSeen && settings.alwaysMarkSeen.length > 0) {
        settings.enableNeverMarkSeen = false;
        showApplyNever = false;
      }
    }
    if (targetKey === 'neverMarkSeen') {
      showApplyNever = true;
      if (settings.enableNeverMarkSeen && settings.neverMarkSeen.length > 0) {
        settings.enableAlwaysMarkSeen = false;
        showApplySeen = false;
      }
    }
    if (targetKey === 'alwaysMarkKept') showApplyKept = true;
    if (targetKey === 'alwaysHide') showApplyHide = true;
    render();
    await persistSettings();
  }

  return added.length;
}

async function handleAddEmail(targetKey, otherKey, fieldEl, inputEl, errorEl) {
  const field = fieldEl.value || 'address';
  const raw = inputEl.value.trim();

  // Submitting a blank input adds a blank-field matcher (e.g. `name:`, `subject:`, `body:`)
  if (!raw) {
    showError(errorEl, '');
    await addRulesToList([`${field}:`], targetKey, otherKey);
    return;
  }

  // Honor explicit prefix if the user typed one directly (e.g. `subject:*Digest*`)
  if (/^(address|name|subject|body):/i.test(raw)) {
    const parsed = parseSenderRuleInput(raw);
    if (!parsed) {
      showError(errorEl, 'Enter a valid rule.');
      return;
    }
    showError(errorEl, '');
    inputEl.value = '';
    await addRulesToList([parsed], targetKey, otherKey);
    return;
  }

  // For Address, allow pasting multiple comma- or whitespace-separated addresses/domains/patterns
  if (field === 'address') {
    const tokens = raw.split(/[\s,;]+/).filter(Boolean);
    const rules = tokens.map((token) => {
      const bare = parseSenderRuleInput(token);
      return bare || `address:${token.toLowerCase()}`;
    });
    showError(errorEl, '');
    inputEl.value = '';
    await addRulesToList(rules, targetKey, otherKey);
    return;
  }

  // For Name, Subject, Body: preserve spaces inside the pattern
  showError(errorEl, '');
  inputEl.value = '';
  await addRulesToList([`${field}:${raw}`], targetKey, otherKey);
}

function wireFileDrop(cardEl, targetKey, otherKey, errorEl) {
  let dragDepth = 0;

  cardEl.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepth++;
    cardEl.classList.add('is-drag-over');
  });

  cardEl.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });

  cardEl.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      cardEl.classList.remove('is-drag-over');
    }
  });

  cardEl.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    cardEl.classList.remove('is-drag-over');

    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length === 0) return;

    try {
      const allExtracted = [];
      for (const file of files) {
        const text = await file.text();
        allExtracted.push(...extractEmailsFromText(text));
      }

      if (allExtracted.length === 0) {
        showError(errorEl, 'No email addresses found in the dropped file.');
        return;
      }

      showError(errorEl, '');
      const snapshot = {
        targetList: [...settings[targetKey]],
        otherKey,
        otherList: otherKey ? [...settings[otherKey]] : [],
        enableAlwaysMarkSeen: settings.enableAlwaysMarkSeen,
        enableNeverMarkSeen: settings.enableNeverMarkSeen,
      };
      const addedCount = await addRulesToList(allExtracted, targetKey, otherKey);
      if (addedCount > 0) {
        importUndoSnapshots[targetKey] = snapshot;
        render();
      }
      showSavedIndicator(
        addedCount > 0
          ? `Imported ${addedCount} ${addedCount === 1 ? 'address' : 'addresses'}`
          : 'All addresses already listed'
      );
    } catch (err) {
      console.error('Failed to import dropped file:', err);
      showError(errorEl, 'Could not read the dropped file.');
    }
  });
}

// --- Event Listeners ---

for (const radio of themeRadios) {
  radio.addEventListener('change', () => {
    if (!radio.checked) return;
    const choice = radio.value;
    try {
      if (choice === 'light' || choice === 'dark') {
        localStorage.setItem(THEME_STORAGE_KEY, choice);
      } else {
        localStorage.removeItem(THEME_STORAGE_KEY);
      }
    } catch {
      // Ignore storage errors
    }
    applyThemeChoice(choice);
    showSavedIndicator('Saved');
  });
}

fitCardsToggleEl.addEventListener('change', async () => {
  settings.fitCardsToMessages = fitCardsToggleEl.checked;
  await persistSettings();
});

accordionSectionsToggleEl.addEventListener('change', async () => {
  settings.accordionSections = accordionSectionsToggleEl.checked;
  await persistSettings();
});

singleInstanceToggleEl.addEventListener('change', async () => {
  settings.singleInstance = singleInstanceToggleEl.checked;
  await persistSettings();
});

showUnreadToggleEl.addEventListener('change', async () => {
  settings.showUnreadOnNew = showUnreadToggleEl.checked;
  await persistSettings();
});

notifyUnreadToggleEl.addEventListener('change', async () => {
  settings.notifyUnread = notifyUnreadToggleEl.checked;
  await persistSettings();
});

notifyKeptToggleEl.addEventListener('change', async () => {
  settings.notifyKept = notifyKeptToggleEl.checked;
  await persistSettings();
});

markSeenOnOpenToggleEl.addEventListener('change', async () => {
  settings.markSeenOnOpen = markSeenOnOpenToggleEl.checked;
  await persistSettings();
});

moveRepliedSelectEl.addEventListener('change', async () => {
  settings.moveRepliedTo = moveRepliedSelectEl.value;
  await persistSettings();
});

retentionSelectEl.addEventListener('change', async () => {
  settings.seenRetentionDays = Number.parseInt(retentionSelectEl.value, 10);
  await persistSettings();
});

shortcutsBtnEl.addEventListener('click', async () => {
  try {
    await chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  } catch (err) {
    console.error('Failed to open Chrome shortcuts page:', err);
  }
});

enableSeenToggleEl.addEventListener('change', async () => {
  if (settings.enableNeverMarkSeen && settings.neverMarkSeen.length > 0) {
    enableSeenToggleEl.checked = false;
    return;
  }
  settings.enableAlwaysMarkSeen = enableSeenToggleEl.checked;
  if (settings.enableAlwaysMarkSeen && settings.alwaysMarkSeen.length > 0) {
    settings.enableNeverMarkSeen = false;
    showApplyNever = false;
  }
  showApplySeen = settings.enableAlwaysMarkSeen && settings.alwaysMarkSeen.length > 0;
  render();
  await persistSettings();
});

enableNeverToggleEl.addEventListener('change', async () => {
  if (settings.enableAlwaysMarkSeen && settings.alwaysMarkSeen.length > 0) {
    enableNeverToggleEl.checked = false;
    return;
  }
  settings.enableNeverMarkSeen = enableNeverToggleEl.checked;
  if (settings.enableNeverMarkSeen && settings.neverMarkSeen.length > 0) {
    settings.enableAlwaysMarkSeen = false;
    showApplySeen = false;
  }
  showApplyNever = settings.enableNeverMarkSeen && settings.neverMarkSeen.length > 0;
  render();
  await persistSettings();
});

enableKeptToggleEl.addEventListener('change', async () => {
  settings.enableAlwaysMarkKept = enableKeptToggleEl.checked;
  showApplyKept = settings.enableAlwaysMarkKept && settings.alwaysMarkKept.length > 0;
  render();
  await persistSettings();
});

enableHideToggleEl.addEventListener('change', async () => {
  settings.enableAlwaysHide = enableHideToggleEl.checked;
  showApplyHide = settings.enableAlwaysHide && settings.alwaysHide.length > 0;
  render();
  await persistSettings();
});

applySeenBtnEl.addEventListener('click', () => applyRulesNow('seen'));
applyNeverBtnEl.addEventListener('click', () => applyRulesNow('never'));
applyKeptBtnEl.addEventListener('click', () => applyRulesNow('kept'));
applyHideBtnEl.addEventListener('click', () => applyRulesNow('hide'));

revertSeenBtnEl.addEventListener('click', () => revertImport('alwaysMarkSeen'));
revertNeverBtnEl.addEventListener('click', () => revertImport('neverMarkSeen'));
revertKeptBtnEl.addEventListener('click', () => revertImport('alwaysMarkKept'));
revertHideBtnEl.addEventListener('click', () => revertImport('alwaysHide'));

seenFormEl.addEventListener('submit', async (e) => {
  e.preventDefault();
  await handleAddEmail('alwaysMarkSeen', 'alwaysMarkKept', seenFieldEl, seenInputEl, seenErrorEl);
});

neverFormEl.addEventListener('submit', async (e) => {
  e.preventDefault();
  await handleAddEmail('neverMarkSeen', null, neverFieldEl, neverInputEl, neverErrorEl);
});

keptFormEl.addEventListener('submit', async (e) => {
  e.preventDefault();
  await handleAddEmail('alwaysMarkKept', 'alwaysMarkSeen', keptFieldEl, keptInputEl, keptErrorEl);
});

hideFormEl.addEventListener('submit', async (e) => {
  e.preventDefault();
  await handleAddEmail('alwaysHide', null, hideFieldEl, hideInputEl, hideErrorEl);
});

seenInputEl.addEventListener('input', () => showError(seenErrorEl, ''));
neverInputEl.addEventListener('input', () => showError(neverErrorEl, ''));
keptInputEl.addEventListener('input', () => showError(keptErrorEl, ''));
hideInputEl.addEventListener('input', () => showError(hideErrorEl, ''));

wireFileDrop(seenCardEl, 'alwaysMarkSeen', 'alwaysMarkKept', seenErrorEl);
wireFileDrop(neverCardEl, 'neverMarkSeen', null, neverErrorEl);
wireFileDrop(keptCardEl, 'alwaysMarkKept', 'alwaysMarkSeen', keptErrorEl);
wireFileDrop(hideCardEl, 'alwaysHide', null, hideErrorEl);

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local' || !changes[SETTINGS_STORAGE_KEY]) return;
  settings = normalizeSettings(changes[SETTINGS_STORAGE_KEY].newValue);
  render();
});

function setActivePage(pageName, updateHash = true) {
  const target = pageName === 'rules' ? 'rules' : 'display';
  pageDisplayEl.hidden = target !== 'display';
  pageRulesEl.hidden = target !== 'rules';
  for (const tab of pageTabs) {
    const isActive = tab.dataset.page === target;
    tab.classList.toggle('is-active', isActive);
    tab.setAttribute('aria-selected', String(isActive));
  }
  if (updateHash && location.hash !== `#${target}`) {
    history.replaceState(null, '', `#${target}`);
  }
}

for (const tab of pageTabs) {
  tab.addEventListener('click', () => {
    setActivePage(tab.dataset.page);
  });
}

window.addEventListener('hashchange', () => {
  setActivePage(location.hash.replace(/^#/, ''), false);
});

optionsBrandIconEl.addEventListener('click', async () => {
  try {
    await chrome.storage.local.set({ hasSeenWelcome: false });
    showSavedIndicator('Welcome screen reset');
  } catch (err) {
    console.error('Failed to reset welcome flag:', err);
  }
});

// Initial load
setActivePage(location.hash.replace(/^#/, ''), false);
applyThemeChoice(getStoredThemeChoice());

(async () => {
  try {
    const data = await chrome.storage.local.get({ [SETTINGS_STORAGE_KEY]: null });
    settings = normalizeSettings(data[SETTINGS_STORAGE_KEY]);
    render();
  } catch (err) {
    console.error('Failed to load settings:', err);
  }
})();
