// ─── State ───────────────────────────────────────────────────────────────────
let currentProgram = null;
let currentWeek    = 1;
let maxLoadQueue   = [];
let maxLoadResolve = null;
let chatProgramId  = null;
let currentSession = null; // the session object shown on the session-detail screen, if any

// ─── DOM helpers ─────────────────────────────────────────────────────────────
const $     = id => document.getElementById(id);
const show  = el => el.classList.remove('hidden');
const hide  = el => el.classList.add('hidden');

function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  $(id).classList.add('active');
  window.scrollTo(0, 0);
}

// ─── Toast ───────────────────────────────────────────────────────────────────
function toast(msg, type = 'info') {
  const t = document.createElement('div');
  t.className = `toast toast-${type}`;
  t.textContent = msg;
  $('toast-container').appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => {
    t.classList.remove('show');
    setTimeout(() => t.remove(), 300);
  }, 3800);
}

// ─── Error banner ────────────────────────────────────────────────────────────
function showError(msg) {
  const existing = document.getElementById('error-banner');
  if (existing) existing.remove();
  const banner = document.createElement('div');
  banner.id = 'error-banner';
  banner.className = 'error-banner';
  banner.innerHTML = `<span class="error-banner-msg">Error: ${msg}</span><button class="error-banner-close" aria-label="Dismiss">✕</button>`;
  banner.querySelector('.error-banner-close').onclick = () => banner.remove();
  document.querySelector('main').prepend(banner);
}

// ─── Settings ────────────────────────────────────────────────────────────────
function openSettings() {
  const p = Storage.getProfile();
  $('setting-api-key').value       = p.apiKey || '';
  $('setting-github-token').value  = Storage.getGithubToken();
  $('setting-age').value           = p.age          || 55;
  $('setting-bodyweight').value    = p.bodyweight   || 65;
  $('setting-bar-weight').value    = p.barWeight    ?? 20;
  $('setting-set-min').value       = p.weeklySetMin ?? 9;
  $('setting-set-max').value       = p.weeklySetMax ?? 12;
  renderMaxLoadsList();
  show($('settings-modal'));
}

function closeSettings() {
  hide($('settings-modal'));
}

function clearAllData() {
  if (!confirm('Delete all programs, max loads, and settings?\n\nThis cannot be undone.')) return;
  ['spt_profile','spt_max_loads','spt_accessory_loads','spt_programs','spt_last_comments'].forEach(k => localStorage.removeItem(k));
  currentProgram = null;
  closeSettings();
  hide($('current-program-card'));
  $('previous-comments').value = '';
  showScreen('home-screen');
  toast('All data cleared', 'success');
}

function saveSettings() {
  Storage.saveProfile({
    apiKey:       $('setting-api-key').value.trim(),
    age:          parseInt($('setting-age').value)          || 55,
    bodyweight:   parseFloat($('setting-bodyweight').value) || 65,
    barWeight:    parseFloat($('setting-bar-weight').value) || 0,
    weeklySetMin: parseInt($('setting-set-min').value)      || 9,
    weeklySetMax: parseInt($('setting-set-max').value)      || 12,
  });
  persistMaxLoadsFromForm();
  const token = $('setting-github-token').value.trim();
  Storage.saveGithubToken(token);
  Sync.init(token);
  closeSettings();

  // Max-load edits change what session/program screens display (working
  // weights) — refresh whichever one is currently open so the new numbers
  // show immediately instead of only after navigating away and back.
  if ($('session-screen').classList.contains('active') && currentSession) {
    renderSessionDetail(currentSession);
  } else if ($('program-screen').classList.contains('active') && currentProgram) {
    renderProgramView();
  }

  Sync.save().then(ok => {
    if (!token) toast('Settings saved', 'success');
    else if (ok) toast('Settings saved and synced ↑', 'success');
    else toast('Settings saved on this device, but GitHub sync failed — check your token in Settings', 'error');
  });
}

function renderMaxLoadsList() {
  const container = $('max-loads-list');
  container.innerHTML = '';
  Object.entries(Storage.getMaxLoads()).forEach(([mv, kg]) => {
    container.appendChild(makeMaxLoadRow(mv, kg));
  });
}

function makeMaxLoadRow(movement = '', kg = '') {
  const row = document.createElement('div');
  row.className = 'max-load-row';
  row.innerHTML = `
    <input type="text"   class="ml-name" placeholder="Movement (e.g. deadlift)" value="${movement}">
    <input type="number" class="ml-kg"   placeholder="kg" min="0" step="0.5"      value="${kg}">
    <button class="icon-btn-sm remove-ml" title="Remove">✕</button>
  `;
  row.querySelector('.remove-ml').onclick = () => row.remove();
  return row;
}

function persistMaxLoadsFromForm() {
  const loads = {};
  document.querySelectorAll('.max-load-row').forEach(row => {
    const name = row.querySelector('.ml-name').value.trim().toLowerCase();
    const kg   = parseFloat(row.querySelector('.ml-kg').value);
    if (name && !isNaN(kg) && kg > 0) loads[name] = kg;
  });
  Storage.saveMaxLoads(loads);
}

// ─── Max load prompt flow ────────────────────────────────────────────────────
function collectMissingMaxMovements(program) {
  const saved   = Storage.getMaxLoads();
  const missing = new Set();
  (program.sessions || []).forEach(s =>
    (s.strength || []).forEach(e => {
      if (e.percentOfMax !== null) {
        const key = e.movement.toLowerCase().trim();
        if (!saved[key]) missing.add(e.movement);
      }
    })
  );
  return [...missing];
}

function promptNextMaxLoad() {
  if (!maxLoadQueue.length) {
    maxLoadResolve = null;
    if (currentProgram) renderProgramView();
    return;
  }
  const movement = maxLoadQueue.shift();
  $('ml-modal-title').textContent = `Enter 1RM for: ${movement}`;
  $('ml-modal-desc').textContent  =
    `This program uses "${movement}" at percentage-based loads. ` +
    `Enter your 1-rep max (or recent best × 1.05 as an estimate) so working weights can be calculated.`;
  $('ml-modal-input').value = '';
  show($('max-load-modal'));
  setTimeout(() => $('ml-modal-input').focus(), 50);

  maxLoadResolve = () => {
    const kg = parseFloat($('ml-modal-input').value);
    if (!isNaN(kg) && kg > 0) Storage.setMaxLoad(movement, kg);
    hide($('max-load-modal'));
    promptNextMaxLoad();
  };
}

// ─── Load resolution ─────────────────────────────────────────────────────────
// Movements loaded symmetrically on a barbell/trap bar -- plates split evenly
// each side, so "total kg" can be translated to "kg per side". The schema has
// no explicit equipment field, so this is inferred from the movement name;
// DB/KB/band/landmine/bodyweight movements are excluded since their working
// weight isn't split across two sides the same way (or at all).
function isBarLoaded(movement) {
  const name = (movement || '').toLowerCase();
  const notBar = /\bdb\b|dumbbell|\bkb\b|kettlebell|band|landmine|goblet|pull-?up|push-?up|machine|cable/;
  if (notBar.test(name)) return false;
  const barHint = /barbell|\bbb\b|squat|deadlift|press|bench|\brdl\b|row|good morning|clean|snatch|jerk|thruster|lunge/;
  return barHint.test(name);
}

// Plates needed per side for a given total, assuming the profile's barbell
// weight. Returns null if the total is at or below the bar itself (nothing
// meaningful to display, and negative plates make no sense).
function perSideKg(totalKg) {
  const barWeight = Storage.getProfile().barWeight ?? 20;
  const perSide = Math.round(((totalKg - barWeight) / 2) / 0.5) * 0.5;
  return perSide > 0 ? perSide : null;
}

function resolveLoad(movement, pct) {
  if (pct === null || pct === undefined) return null;
  const max = Storage.getMaxLoad(movement);
  if (!max) return `${pct}%  ·  (save your 1RM to see kg)`;
  const actual = Math.round((max * pct / 100) / 0.5) * 0.5;
  const perSide = isBarLoaded(movement) ? perSideKg(actual) : null;
  return `${actual} kg  (${pct}% of ${max} kg)${perSide != null ? ` / ${perSide} kg e.s.` : ''}`;
}

// ─── Program import ─────────────────────────────────────────────────────────
// Cycles are generated in Claude Code (against the rulebook in programGen.js)
// and pasted in here as JSON, rather than generated by an in-app API call.
function handleImport() {
  const raw = $('import-json').value.trim();
  if (!raw) { toast('Paste the program JSON first', 'error'); return; }

  const comments = $('previous-comments').value.trim();
  if (comments) Storage.saveLastComments(comments);

  let program;
  try {
    program = ProgramGen.parseProgramJSON(raw);
  } catch (err) {
    console.error(err);
    showError(`Could not import program: ${err.message}`);
    return;
  }

  Storage.saveProgram(program);
  currentProgram = program;
  currentWeek    = 1;
  $('import-json').value = '';
  $('previous-comments').value = '';
  renderHomeSummary();
  Sync.save();

  const missing = collectMissingMaxMovements(program);
  if (missing.length) {
    maxLoadQueue = missing;
    renderProgramView();  // show program first, then prompt
    setTimeout(promptNextMaxLoad, 300);
  } else {
    renderProgramView();
  }
  toast('Program imported!', 'success');
}

// ─── Home screen ──────────────────────────────────────────────────────────────
function renderHomeSummary() {
  const prog = Storage.getCurrentProgram();
  const card = $('current-program-card');
  if (!prog) { hide(card); return; }
  show(card);
  $('home-prog-name').textContent  = `${prog.weeks}-Week Strength Program`;
  $('home-prog-model').textContent = `${prog.progressionModel} · ${prog.weeks} weeks · from ${fmtDate(prog.startDate)}`;
}

// ─── Program view ─────────────────────────────────────────────────────────────
function renderProgramView() {
  if (!currentProgram) return;
  $('prog-name').textContent = 'Strength Program';
  $('prog-meta').textContent =
    `${currentProgram.progressionModel} · ${currentProgram.weeks} weeks · starts ${fmtDate(currentProgram.startDate)}`;
  renderMovementSummary();
  renderWeek(currentWeek);
  showScreen('program-screen');
}

function renderMovementSummary() {
  const el = $('movement-summary');
  if (!el || !currentProgram) return;

  // Count appearances of each movement per tier across all sessions
  const counts = { primary: {}, secondary: {}, accessory: {}, metcon: {} };

  for (const s of currentProgram.sessions || []) {
    for (const ex of s.strength || []) {
      const tier = ['primary','main'].includes(ex.type) ? 'primary'
                 : ex.type === 'secondary' ? 'secondary' : 'accessory';
      counts[tier][ex.movement] = (counts[tier][ex.movement] || 0) + 1;
    }
    for (const m of s.metcon?.movements || []) {
      counts.metcon[m.name] = (counts.metcon[m.name] || 0) + 1;
    }
  }

  function tierRows(tierCounts, label, cls) {
    const entries = Object.entries(tierCounts).sort((a, b) => b[1] - a[1]);
    if (!entries.length) return '';
    const pills = entries.map(([mv, n]) =>
      `<span class="mv-pill mv-pill-${cls}">${mv} <span class="mv-count">×${n}</span></span>`
    ).join('');
    return `<div class="mv-tier"><span class="mv-tier-label">${label}</span><div class="mv-pills">${pills}</div></div>`;
  }

  const inner =
    tierRows(counts.primary,   'Primary',   'primary')   +
    tierRows(counts.secondary, 'Secondary', 'secondary') +
    tierRows(counts.accessory, 'Accessory', 'accessory') +
    tierRows(counts.metcon,    'Metcon',    'metcon');

  el.innerHTML = `
    <details class="movement-summary-details">
      <summary class="movement-summary-toggle">Movement Summary <span class="mv-hint">tap to expand</span></summary>
      <div class="movement-summary-body">${inner}</div>
    </details>`;
}

function renderVolumeAudit() {
  const el = $('volume-audit');
  if (!el || !currentProgram) return;

  // ── Session load breakdown (computed from actual session data) ──────────────
  const weekSessions = currentProgram.sessions.filter(s => s.week === currentWeek);
  const sessionLoads = weekSessions.map((s, i) => {
    const sum = (...types) => (s.strength || []).filter(e => types.includes(e.type)).reduce((n, e) => n + (e.sets || 0), 0);
    const primary   = sum('primary', 'main');
    const secondary = sum('secondary');
    const accessory = sum('accessory');
    const total  = primary + secondary + accessory;
    const secAcc = secondary + accessory;
    return { label: s.suggestedDay || `Session ${i + 1}`, primary, secondary, accessory, total, secAcc, flagged: secAcc > 20 };
  });
  const anyLoadFlagged = sessionLoads.some(s => s.flagged);
  const loadRows = sessionLoads.map(s => `
    <tr class="${s.flagged ? 'audit-fail' : ''}">
      <td>${s.label}</td>
      <td>${s.primary}</td>
      <td>${s.secondary}</td>
      <td>${s.accessory}</td>
      <td><strong>${s.total}</strong></td>
      <td class="audit-flag-cell">${s.flagged ? `⚠ Sec+Acc = ${s.secAcc}` : ''}</td>
    </tr>`).join('');

  // ── Muscle group volume — fully client-computed ────────────────────────────
  const TARGETS = [
    { cat: 'GLUTES_HAMSTRINGS',   label: '10–12', min: 10, max: 12 },
    { cat: 'UPPER_BACK_ERECTORS', label: '8–10',  min: 8,  max: 10 },
    { cat: 'QUAD_DOMINANT',       label: '8–10',  min: 8,  max: 10 },
    { cat: 'PUSH',                label: '8–10',  min: 8,  max: 10 },
    { cat: 'VERTICAL_PULL',       label: '6–8',   min: 6,  max: 8  },
    { cat: 'UNILATERAL_LOWER',    label: '6/leg', min: 6,  max: null },
    { cat: 'CORE',                label: '4–6',   min: 4,  max: 6  },
    { cat: 'CARRIES_LOADED',      label: '1–2×',  min: 1,  max: 2, presence: true },
  ];

  // Per-session set counts by category (which tiers count: see countsTowardVolume).
  const allTiers = countsAllTiers(weekSessions);
  const catSets = {};
  weekSessions.forEach((s, si) => {
    (s.strength || []).forEach(e => {
      const cat = e.category;
      if (!cat) return;
      if (!countsTowardVolume(e, allTiers)) return;
      if (!catSets[cat]) catSets[cat] = Array(weekSessions.length).fill(0);
      catSets[cat][si] += (e.sets || 0);
    });
    // Carries: count presence across all tiers
    if ((s.strength || []).some(e => e.category === 'CARRIES_LOADED')) {
      if (!catSets['CARRIES_LOADED']) catSets['CARRIES_LOADED'] = Array(weekSessions.length).fill(0);
      catSets['CARRIES_LOADED'][si] = 1;
    }
  });

  const groupRows = TARGETS.map(t => {
    const breakdown = catSets[t.cat] || Array(weekSessions.length).fill(0);
    const total = breakdown.reduce((n, x) => n + x, 0);
    const meetsTarget = total >= t.min;
    const overMax = t.max !== null && total > t.max;
    const bad  = !meetsTarget;
    const warn = overMax && !bad;
    const flag = bad  ? `${total} of ${t.min} required`
               : warn ? `${total} exceeds max ${t.max}`
               : '';
    const bdStr = `<span class="audit-breakdown">${breakdown.join(' / ')}</span>`;
    const setDisplay = t.presence
      ? (total >= 1 ? `✓ present ${bdStr}` : `✗ missing`)
      : `${total} ${bdStr}`;
    return `<tr class="${bad ? 'audit-fail' : warn ? 'audit-warn' : ''}">
      <td>${catLabel(t.cat)}</td>
      <td>${t.label}</td>
      <td>${setDisplay}</td>
      <td>${meetsTarget ? '✓' : '✗'}</td>
      <td class="audit-flag-cell">${flag}</td>
    </tr>`;
  }).join('');

  const flaggedGroupCount = TARGETS.filter(t => {
    const total = (catSets[t.cat] || []).reduce((n, x) => n + x, 0);
    return total < t.min || (t.max !== null && total > t.max);
  }).length;
  const totalFlags = (anyLoadFlagged ? 1 : 0) + flaggedGroupCount;
  const badgeTxt = totalFlags
    ? `<span class="audit-badge audit-badge-warn">${totalFlags} flag${totalFlags > 1 ? 's' : ''}</span>`
    : '<span class="audit-badge audit-badge-ok">all targets met</span>';

  el.innerHTML = `
    <details class="audit-details">
      <summary class="audit-summary">Volume audit ${badgeTxt}</summary>

      <p class="audit-section-label">Session load — Week ${currentWeek}</p>
      <table class="audit-table">
        <thead><tr><th>Session</th><th>Primary</th><th>Secondary</th><th>Accessory</th><th>Total</th><th>Flag</th></tr></thead>
        <tbody>${loadRows}</tbody>
      </table>

      ${groupRows ? `
      <p class="audit-section-label">Weekly volume by muscle group</p>
      <table class="audit-table">
        <thead><tr><th>Muscle group</th><th>Target</th><th>Sets (by session)</th><th>Met?</th><th>Flag</th></tr></thead>
        <tbody>${groupRows}</tbody>
      </table>` : ''}
    </details>`;
}

const ALL_TIERS_CATS = new Set(['CORE', 'UNILATERAL_LOWER']);

// Programs from Block 8 on (two strength days, sessions tagged with
// sessionType) count every working set toward the weekly targets, matching the
// rulebook. Older three-day programs counted primary + secondary only, except
// for CORE and UNILATERAL_LOWER. Carries are always presence-only.
function countsAllTiers(sessions) {
  return sessions.some(s => s.sessionType);
}

function countsTowardVolume(e, allTiers) {
  if (e.category === 'CARRIES_LOADED') return false;
  return allTiers || ALL_TIERS_CATS.has(e.category) || ['primary', 'main', 'secondary'].includes(e.type);
}

function calcWeekVolume(sessions) {
  const totals = {};
  const allTiers = countsAllTiers(sessions);
  sessions.forEach(s => {
    (s.strength || []).forEach(e => {
      const cat = e.category || 'other';
      if (!countsTowardVolume(e, allTiers)) return;
      totals[cat] = (totals[cat] || 0) + (e.sets || 0);
    });
    if ((s.strength || []).some(e => e.category === 'CARRIES_LOADED'))
      totals['CARRIES_LOADED'] = (totals['CARRIES_LOADED'] || 0) + 1;
  });
  return totals;
}

const CAT_LABELS = {
  GLUTES_HAMSTRINGS:   'Glutes & Hamstrings',
  UPPER_BACK_ERECTORS: 'Upper Back / Erectors',
  QUAD_DOMINANT:       'Quad Dominant',
  PUSH:                'Push',
  VERTICAL_PULL:       'Vertical Pull',
  UNILATERAL_LOWER:    'Unilateral Lower',
  CORE:                'Core',
  CARRIES_LOADED:      'Carries',
  ROTATOR_CUFF:        'Rotator Cuff',
  GRIP:                'Grip',
  BALANCE:             'Balance',
  PLYOMETRIC:          'Plyometric',
};

function catLabel(cat) {
  return CAT_LABELS[cat] || cat.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function capFirst(str) {
  return str ? str.charAt(0).toUpperCase() + str.slice(1) : str;
}

function renderWeek(week) {
  currentWeek = week;
  $('week-label').textContent = `Week ${week} of ${currentProgram.weeks}`;
  $('prev-week-btn').disabled = week <= 1;
  $('next-week-btn').disabled = week >= currentProgram.weeks;
  renderVolumeAudit();

  const sessions = currentProgram.sessions.filter(s => s.week === week);

  const summary = $('week-volume-summary');
  summary.innerHTML = '';
  const volume = calcWeekVolume(sessions);
  Object.entries(volume)
    .sort(([, a], [, b]) => b - a)
    .forEach(([cat, sets]) => {
      const chip = document.createElement('span');
      chip.className = 'vol-chip';
      chip.textContent = `${catLabel(cat)}: ${sets} sets`;
      summary.appendChild(chip);
    });

  const container = $('sessions-list');
  container.innerHTML = '';
  if (!sessions.length) {
    container.innerHTML = '<p class="muted tc">No sessions for this week.</p>';
    return;
  }
  sessions.forEach(s => container.appendChild(makeSessionCard(s)));
}

function sessionWeekStart(session) {
  const d = new Date(currentProgram.startDate);
  d.setDate(d.getDate() + (session.week - 1) * 7);
  return `${d.getDate()}/${d.getMonth() + 1}/${String(d.getFullYear()).slice(2)}`;
}

function makeSessionCard(session) {
  const totalSets = (session.strength || []).reduce((n, e) => n + (e.sets || 0), 0);
  const te = getTimeEstimates(session);
  const card = document.createElement('div');
  card.className = 'session-card card';

  const primaryMove    = (session.strength || []).find(e => e.type === 'primary' || e.type === 'main');
  const secondaryMoves = (session.strength || []).filter(e => e.type === 'secondary');
  const accCount     = (session.strength || []).filter(e => e.type === 'accessory').length;

  const makePreviewRow = (e, cls = '') => {
    const load = e.percentOfMax !== null ? resolveLoad(e.movement, e.percentOfMax) : null;
    return `<div class="preview-row${cls ? ' ' + cls : ''}">
      <span class="preview-name">${e.movement}${e.isUnilateral ? ' <em>(unilateral)</em>' : ''}</span>
      <span class="preview-rx">${e.sets}×${e.reps}${load ? ` @ ${load}` : ''}</span>
    </div>`;
  };

  const primaryBlock = primaryMove ? `
    <p class="preview-tier-label preview-tier-primary">Primary</p>
    ${makePreviewRow(primaryMove, 'preview-primary')}` : '';

  const secondaryBlock = secondaryMoves.length ? `
    <p class="preview-tier-label preview-tier-secondary">Secondary</p>
    ${secondaryMoves.map(e => makePreviewRow(e, 'preview-secondary')).join('')}` : '';

  const accessoryBlock = accCount > 0 ? `
    <p class="preview-tier-label preview-tier-acc">Accessory</p>
    <p class="more-hint">+ ${accCount} exercise${accCount > 1 ? 's' : ''}</p>` : '';

  const preview = primaryBlock + secondaryBlock + accessoryBlock;
  const more = '';

  card.innerHTML = `
    <div class="card-top">
      <div>
        <h3 class="session-label">Session ${session.dayWithinWeek} &mdash; week starting ${sessionWeekStart(session)}</h3>
        <span class="focus-chip">${session.focus}</span>
      </div>
    </div>
    <div class="session-stats">
      <span>${session.strength.length} exercises · ${totalSets} sets</span>
      ${ProgramGen.hasMetconSlot(session) ? `<span class="metcon-chip${hasMetcon(session) ? '' : ' metcon-chip-empty'}">${metconChipText(session)}</span>` : ''}
      <span class="time-chip">~${te.totalMinutes} min total</span>
    </div>
    <div class="strength-preview">${preview}</div>
    <button class="btn btn-primary btn-sm open-session-btn" data-id="${session.sessionNumber}">
      View full session →
    </button>
  `;
  card.querySelector('.open-session-btn').addEventListener('click', () =>
    renderSessionDetail(session)
  );
  return card;
}

// ─── Session detail ───────────────────────────────────────────────────────────
function renderSessionDetail(session) {
  currentSession = session;
  $('session-title').textContent = `Session ${session.dayWithinWeek} — week starting ${sessionWeekStart(session)}`;
  const root = $('session-detail');
  root.innerHTML = '';

  root.appendChild(badge(session.focus, 'focus-badge'));

  const te = getTimeEstimates(session);
  const timeSummary = document.createElement('div');
  timeSummary.className = 'session-time-summary';
  timeSummary.innerHTML = `
    <span class="session-total-time">~${te.totalMinutes} min</span>
    <span class="session-time-breakdown">
      Warm-up ${te.warmupMinutes} · Primary ~${te.primaryMinutes} · Secondary ~${te.secondaryMinutes} · Accessory ~${te.accessoryMinutes} · Metcon ${te.metconMinutes} · Mobility ${te.mobilityMinutes}
    </span>
  `;
  root.appendChild(timeSummary);
  if (session.warmup?.length)   root.appendChild(mkSection(`🔥 Warm-Up · ~${te.warmupMinutes} min`,            renderWarmup(session.warmup),          'warmup'));
  if (session.strength?.length) root.appendChild(mkSection('💪 Strength',                                       renderStrength(session.strength, te),   'strength'));
  if (ProgramGen.hasMetconSlot(session)) root.appendChild(renderMetconSection(session, te));
  if (session.mobility?.length) root.appendChild(mkSection(`🧘 Mobility & Cooldown · ~${te.mobilityMinutes} min`, renderMobility(session.mobility),     'mobility'));

  const logBtn = document.createElement('button');
  logBtn.className = 'btn btn-primary log-weights-btn';
  logBtn.textContent = 'Log Weights';
  logBtn.addEventListener('click', () => openLogWeightsModal(session));
  root.appendChild(logBtn);

  showScreen('session-screen');
}

function badge(text, cls) {
  const el = document.createElement('div');
  el.className = cls;
  el.textContent = text;
  return el;
}

function mkSection(title, content, type) {
  const sec = document.createElement('div');
  sec.className = type ? `session-section section-${type}` : 'session-section';
  const h = document.createElement('h3');
  h.className = 'section-title';
  h.textContent = title;
  sec.appendChild(h);
  sec.appendChild(content);
  return sec;
}

function renderWarmup(items) {
  const wrap = document.createElement('div');
  wrap.className = 'item-list';
  items.forEach(it => {
    const el = document.createElement('div');
    el.className = 'item-row warmup-row';
    const detail = [it.duration, it.reps != null ? `${it.reps} reps` : null].filter(Boolean).join(' · ');
    el.innerHTML = `
      <div class="item-name">${it.name}</div>
      ${detail ? `<div class="item-meta">${detail}</div>` : ''}
      ${it.notes ? `<div class="item-notes">${it.notes}</div>` : ''}
    `;
    wrap.appendChild(el);
  });
  return wrap;
}

function makeStrengthRow(ex, i, hideSupTag) {
  const load = ex.percentOfMax !== null ? resolveLoad(ex.movement, ex.percentOfMax) : null;
  const isAccessory = ex.type === 'accessory';
  const el = document.createElement('div');
  const typeCls = (ex.type === 'primary' || ex.type === 'main') ? ' strength-primary' : ex.type === 'secondary' ? ' strength-secondary' : ' strength-accessory';
  el.className = `item-row strength-row${typeCls}`;

  let accLastUsedHtml = '';
  if (isAccessory) {
    const saved = Storage.getAccessoryLoad(ex.movement);
    if (saved) {
      const parts = [];
      if (saved.kg != null) parts.push(`${saved.kg} kg`);
      if (saved.notes)      parts.push(saved.notes);
      accLastUsedHtml = `<div class="acc-last-used">Last used: ${parts.join(' · ')} &nbsp;<span class="acc-last-date">${fmtShortDate(saved.date)}</span></div>`;
    }
  }

  const ssTag = (!hideSupTag && ex.supersetGroup)
    ? `<span class="pill pill-superset">SS:${ex.supersetGroup}</span>` : '';

  el.innerHTML = `
    <div class="ex-number">${i + 1}</div>
    <div class="ex-body">
      <div class="ex-name">
        ${ex.movement}
        ${ssTag}
        ${ex.isUnilateral ? '<span class="pill pill-uni">Unilateral</span>' : ''}
        <span class="pill pill-cat">${ex.category}</span>
      </div>
      <div class="ex-rx">
        <strong>${ex.sets} sets × ${ex.reps} reps</strong>
        ${load ? `<span class="load-val">${load}</span>` : ''}
        ${fmtRest(ex.restSeconds) ? `<span class="rest-val">Rest ${fmtRest(ex.restSeconds)}</span>` : ''}
      </div>
      ${ex.coachingNotes ? `<div class="coaching-notes">${ex.coachingNotes}</div>` : ''}
      ${accLastUsedHtml}
    </div>
  `;

  return el;
}

function renderStrength(items, te) {
  const wrap = document.createElement('div');
  wrap.className = 'item-list';

  const primary   = items.filter(e => e.type === 'primary' || e.type === 'main');
  const secondary = items.filter(e => e.type === 'secondary');
  const accessory = items.filter(e => e.type === 'accessory');
  let idx = 0;

  function renderTier(exs) {
    const renderedGroups = new Set();
    for (const ex of exs) {
      if (ex.supersetGroup) {
        if (renderedGroups.has(ex.supersetGroup)) continue;
        renderedGroups.add(ex.supersetGroup);
        const group = exs.filter(e => e.supersetGroup === ex.supersetGroup);
        if (group.length > 1) {
          const block = document.createElement('div');
          block.className = 'superset-block';
          const lbl = document.createElement('div');
          lbl.className = 'superset-block-label';
          lbl.textContent = `Superset ${ex.supersetGroup} — alternate sets, rest once`;
          block.appendChild(lbl);
          group.forEach(e => block.appendChild(makeStrengthRow(e, idx++, true)));
          wrap.appendChild(block);
        } else {
          // Partner is in another tier — show SS tag on the solo row
          wrap.appendChild(makeStrengthRow(ex, idx++, false));
        }
      } else {
        wrap.appendChild(makeStrengthRow(ex, idx++, false));
      }
    }
  }

  if (primary.length) {
    const label = document.createElement('p');
    label.className = 'strength-sublabel strength-sublabel-primary';
    label.textContent = te ? `Primary · ~${te.primaryMinutes} min` : 'Primary';
    wrap.appendChild(label);
    renderTier(primary);
  }
  if (secondary.length) {
    const label = document.createElement('p');
    label.className = 'strength-sublabel strength-sublabel-secondary';
    label.textContent = te ? `Secondary · ~${te.secondaryMinutes} min` : 'Secondary';
    wrap.appendChild(label);
    renderTier(secondary);
  }
  if (accessory.length) {
    const label = document.createElement('p');
    label.className = 'strength-sublabel strength-sublabel-acc';
    label.textContent = te ? `Accessory · ~${te.accessoryMinutes} min` : 'Accessory';
    wrap.appendChild(label);
    renderTier(accessory);
  }

  return wrap;
}

// A session "has" a metcon once the trainee entered her own text, or (for
// programs generated before this feature) the AI left legacy structured data.
function hasMetcon(session) {
  return !!(session.metconText || session.metcon?.movements?.length || session.metcon?.description);
}

function metconChipText(session) {
  if (session.metconText) return 'Metcon added';
  if (session.metcon?.movements?.length || session.metcon?.description) {
    return `${session.metcon.format || 'Metcon'}${session.metcon.timeMinutes ? ' ' + session.metcon.timeMinutes + ' min' : ''}`;
  }
  return 'Metcon: add yours';
}

// Prefers the trainee's own entered text; falls back to formatting legacy
// AI-generated structured metcon data for programs from before this feature.
function metconDisplayText(session) {
  if (session.metconText) return session.metconText;
  if (!session.metcon?.description && !session.metcon?.movements?.length) return '';

  const lines = [];
  if (session.metcon.name) lines.push(session.metcon.name);
  const meta = [session.metcon.format, session.metcon.timeMinutes ? `${session.metcon.timeMinutes} min` : null].filter(Boolean).join(' · ');
  if (meta) lines.push(meta);
  if (session.metcon.description) lines.push(session.metcon.description);
  for (const mv of session.metcon.movements || []) {
    const qty = [mv.reps ? `${mv.reps} reps` : null, mv.calories ? `${mv.calories} cal` : null, mv.distance || null].filter(Boolean).join('/');
    const right = [qty, mv.load].filter(Boolean).join(' @ ');
    lines.push(`- ${mv.name}${right ? ` — ${right}` : ''}${mv.notes ? ` (${mv.notes})` : ''}`);
  }
  return lines.join('\n');
}

function renderMetconSection(session, te) {
  const sec = document.createElement('div');
  sec.className = 'session-section section-metcon';

  const h = document.createElement('h3');
  h.className = 'section-title';
  h.textContent = `⚡ Metcon${te ? ` · ~${te.metconMinutes} min` : ''}`;
  sec.appendChild(h);

  function renderMetconReqBody(r) {
    return `
      ${r.guidelines?.length ? `
        <p class="metcon-req-heading">For today's long metcon</p>
        <ul class="metcon-req-list">${r.guidelines.map(g => `<li>${g}</li>`).join('')}</ul>` : ''}
      ${r.worked.length ? `
        <p class="metcon-req-heading">Worked in strength today</p>
        <ul class="metcon-req-list">${r.worked.map(w => `<li>${w}</li>`).join('')}</ul>` : ''}
      ${r.suggestions.length ? `
        <p class="metcon-req-heading">Movements that fit today</p>
        <p class="metcon-suggestions">${r.suggestions.join(', ')}</p>
        <a href="#" class="metcon-reroll-link">🔁 Reselect movements</a>` : ''}
    `;
  }

  const reqEl = document.createElement('div');
  reqEl.className = 'metcon-requirements';
  reqEl.innerHTML = renderMetconReqBody(ProgramGen.buildMetconRequirements(session));
  // Delegated listener survives the innerHTML replacement on each reroll
  reqEl.addEventListener('click', (e) => {
    const link = e.target.closest('.metcon-reroll-link');
    if (!link) return;
    e.preventDefault();
    reqEl.innerHTML = renderMetconReqBody(ProgramGen.buildMetconRequirements(session));
  });
  sec.appendChild(reqEl);

  const currentText = metconDisplayText(session);
  if (currentText) {
    const cur = document.createElement('div');
    cur.className = 'metcon-current';
    cur.innerHTML = `<p class="metcon-req-heading">Current metcon</p><div class="metcon-current-body">${formatChatText(currentText)}</div>`;
    sec.appendChild(cur);
  }

  const editor = document.createElement('div');
  editor.className = 'metcon-editor';
  const textarea = document.createElement('textarea');
  textarea.className = 'metcon-textarea';
  textarea.placeholder = 'Paste or type your metcon here — any format (AMRAP, EMOM, For Time, etc.)';
  textarea.value = session.metconText || '';
  const saveBtn = document.createElement('button');
  saveBtn.className = 'btn btn-primary btn-sm metcon-save-btn';
  saveBtn.textContent = currentText ? 'Replace metcon' : 'Save metcon';
  saveBtn.addEventListener('click', () => saveSessionMetcon(session, textarea.value));
  editor.appendChild(textarea);
  editor.appendChild(saveBtn);
  sec.appendChild(editor);

  return sec;
}

function saveSessionMetcon(session, text) {
  const trimmed = text.trim();
  const sessions = currentProgram.sessions.map(s =>
    s.sessionNumber === session.sessionNumber ? { ...s, metconText: trimmed || null } : s
  );
  const merged = {
    ...currentProgram,
    sessions,
    id:        Date.now().toString(),
    createdAt: new Date().toISOString(),
  };
  Storage.saveProgram(merged);
  currentProgram = merged;
  chatProgramId  = merged.id;
  Chat.updateProgram(merged);
  Sync.save();
  toast(trimmed ? 'Metcon saved' : 'Metcon cleared', 'success');
  renderSessionDetail(sessions.find(s => s.sessionNumber === session.sessionNumber));
}

function renderMobility(items) {
  const wrap = document.createElement('div');
  wrap.className = 'item-list';
  items.forEach(it => {
    const el = document.createElement('div');
    el.className = 'item-row mobility-row';
    el.innerHTML = `
      <div class="item-name">${it.name}</div>
      <div class="item-meta">${it.duration}</div>
      ${it.notes ? `<div class="item-notes">${it.notes}</div>` : ''}
    `;
    wrap.appendChild(el);
  });
  return wrap;
}

// ─── Log weights modal ────────────────────────────────────────────────────────
// RPE 10 = taken to failure (0 reps in reserve); each point below adds ~1 rep
// in reserve. A 1RM estimated from reps completed alone assumes the set was
// taken to failure -- wrong for RPE 7-8 work (the intended target for most
// primary/secondary lifts here), where the trainee deliberately stops short.
// Folding in RPE corrects for that instead of quietly understating the max.
function effectiveReps(actualReps, rpe) {
  if (rpe == null || isNaN(rpe)) return actualReps;
  return actualReps + Math.max(0, 10 - rpe);
}

function openLogWeightsModal(session) {
  const existing = document.getElementById('log-weights-modal');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.id = 'log-weights-modal';
  overlay.className = 'modal-overlay';

  const panel = document.createElement('div');
  panel.className = 'modal log-weights-panel';

  const header = document.createElement('div');
  header.className = 'modal-header';
  header.innerHTML = `<h3 class="modal-title">Log Weights</h3>`;
  const closeBtn = document.createElement('button');
  closeBtn.className = 'icon-btn-sm';
  closeBtn.setAttribute('aria-label', 'Close');
  closeBtn.textContent = '✕';
  closeBtn.addEventListener('click', () => overlay.remove());
  header.appendChild(closeBtn);
  panel.appendChild(header);

  const body = document.createElement('div');
  body.className = 'log-weights-body';

  const tiers = [
    { label: 'Primary',   exercises: (session.strength || []).filter(e => e.type === 'primary' || e.type === 'main'),  isAccessory: false },
    { label: 'Secondary', exercises: (session.strength || []).filter(e => e.type === 'secondary'),                      isAccessory: false },
    { label: 'Accessory', exercises: (session.strength || []).filter(e => e.type === 'accessory'),                      isAccessory: true  },
  ];

  tiers.forEach(({ label, exercises, isAccessory }) => {
    if (!exercises.length) return;
    const sec = document.createElement('div');
    sec.className = 'log-tier-section';
    const tierLabel = document.createElement('p');
    tierLabel.className = 'log-tier-label';
    tierLabel.textContent = label;
    sec.appendChild(tierLabel);

    exercises.forEach(ex => {
      const row = document.createElement('div');
      row.className = 'log-row';

      // Parse reps string to a single number (midpoint of range, ignore time-based)
      function parseLogReps(repsStr) {
        const s = String(repsStr || '').trim();
        const range = s.match(/^(\d+)[–\-](\d+)/);
        if (range) return Math.round((parseInt(range[1]) + parseInt(range[2])) / 2);
        const n = parseInt(s);
        return isNaN(n) ? 8 : n;
      }

      let rxText, inputValue, lastLog;
      if (isAccessory) {
        const saved = Storage.getAccessoryLoad(ex.movement);
        if (saved) {
          const parts = [];
          if (saved.kg != null) parts.push(`${saved.kg} kg`);
          if (saved.notes)      parts.push(saved.notes);
          rxText = `Last used: ${parts.join(' · ')} · ${fmtShortDate(saved.date)}`;
        } else {
          rxText = `${ex.sets}×${ex.reps}`;
        }
        inputValue = saved?.kg ?? '';
      } else {
        const max      = Storage.getMaxLoad(ex.movement);
        const working  = (max && ex.percentOfMax) ? Math.round((max * ex.percentOfMax / 100) / 0.5) * 0.5 : null;
        const workingSide = working != null && isBarLoaded(ex.movement) ? perSideKg(working) : null;
        lastLog        = Storage.getSessionLog(ex.movement);
        const lastKg   = lastLog?.kg ?? null;
        rxText = [
          `${ex.sets}×${ex.reps}`,
          working  ? `planned ${working} kg${workingSide != null ? ` (${workingSide} kg e.s.)` : ''}` : null,
          lastKg   ? `last logged ${lastKg} kg${lastLog.reps ? ` × ${lastLog.reps}` : ''}${lastLog.rpe ? ` @ RPE ${lastLog.rpe}` : ''} · ${fmtShortDate(lastLog.date)}` : null,
        ].filter(Boolean).join(' · ');
        inputValue = lastKg != null ? lastKg : '';
      }

      const info = document.createElement('div');
      info.className = 'log-row-info';
      info.innerHTML = `<span class="log-mv-name">${ex.movement}</span><span class="log-mv-rx">${rxText}</span>`;

      const inputWrap = document.createElement('div');
      inputWrap.className = 'log-row-input';

      const lbl = document.createElement('label');
      lbl.className = 'log-input-label';
      lbl.textContent = 'Weight used (kg)';
      const input = document.createElement('input');
      input.type = 'number';
      input.className = 'log-weight-input';
      input.placeholder = 'kg used';
      input.min = '0';
      input.step = '0.5';
      input.dataset.movement  = ex.movement;
      input.dataset.entryType = isAccessory ? 'accessory' : 'max';
      if (inputValue !== '') input.value = inputValue;
      input.dataset.original  = String(inputValue); // change-detection guard
      inputWrap.appendChild(lbl);
      inputWrap.appendChild(input);

      let repsInput = null;
      if (!isAccessory) {
        // Reps actually completed -- defaults to the prescribed count, but
        // editable, since an estimated 1RM computed from the prescribed reps
        // when you actually completed fewer overstates your true max.
        const repsLbl = document.createElement('label');
        repsLbl.className = 'log-input-label';
        repsLbl.textContent = 'Reps completed';
        repsInput = document.createElement('input');
        repsInput.type = 'number';
        repsInput.className = 'log-reps-input';
        repsInput.min = '1';
        repsInput.step = '1';
        repsInput.dataset.movement = ex.movement;
        const defaultReps = String(lastLog?.reps ?? parseLogReps(ex.reps));
        repsInput.value = defaultReps;
        repsInput.dataset.original = defaultReps; // change-detection guard
        inputWrap.appendChild(repsLbl);
        inputWrap.appendChild(repsInput);

        // RPE (optional) -- how hard the set actually was. Without it, the
        // estimate assumes you took the set to failure, which understates
        // your true max on a properly-executed RPE 7-8 set.
        const rpeLbl = document.createElement('label');
        rpeLbl.className = 'log-input-label';
        rpeLbl.textContent = 'RPE (optional)';
        const rpeInput = document.createElement('input');
        rpeInput.type = 'number';
        rpeInput.className = 'log-rpe-input';
        rpeInput.min = '5';
        rpeInput.max = '10';
        rpeInput.step = '0.5';
        rpeInput.placeholder = 'e.g. 7.5';
        rpeInput.dataset.movement = ex.movement;
        const defaultRpe = lastLog?.rpe != null ? String(lastLog.rpe) : '';
        if (defaultRpe) rpeInput.value = defaultRpe;
        rpeInput.dataset.original = defaultRpe; // change-detection guard
        inputWrap.appendChild(rpeLbl);
        inputWrap.appendChild(rpeInput);

        const hint = document.createElement('span');
        hint.className = 'est-1rm-hint';
        const updateHint = () => {
          const kg = parseFloat(input.value);
          const reps = parseInt(repsInput.value);
          const rpe = rpeInput.value === '' ? null : parseFloat(rpeInput.value);
          if (!isNaN(kg) && kg > 0 && !isNaN(reps) && reps > 0) {
            const eReps = effectiveReps(reps, rpe);
            const est = Math.round((kg * (1 + eReps / 30)) / 0.5) * 0.5;
            hint.textContent = `→ est. 1RM: ~${est} kg`;
          } else {
            hint.textContent = '';
          }
        };
        input.addEventListener('input', updateHint);
        repsInput.addEventListener('input', updateHint);
        rpeInput.addEventListener('input', updateHint);
        updateHint();
        inputWrap.appendChild(hint);
      }

      if (isAccessory) {
        const notesLbl = document.createElement('label');
        notesLbl.className = 'log-input-label';
        notesLbl.textContent = 'Notes (band colour, grip, etc.)';
        const notesInput = document.createElement('input');
        notesInput.type = 'text';
        notesInput.className = 'log-notes-input';
        notesInput.placeholder = 'e.g. blue band, close grip';
        notesInput.dataset.movement = ex.movement;
        const savedEntry = Storage.getAccessoryLoad(ex.movement);
        if (savedEntry?.notes) notesInput.value = savedEntry.notes;
        inputWrap.appendChild(notesLbl);
        inputWrap.appendChild(notesInput);
      }

      row.appendChild(info);
      row.appendChild(inputWrap);
      sec.appendChild(row);
    });

    body.appendChild(sec);
  });

  const footer = document.createElement('div');
  footer.className = 'log-weights-footer';
  const saveBtn = document.createElement('button');
  saveBtn.className = 'btn btn-primary';
  saveBtn.textContent = 'Save & Close';
  saveBtn.addEventListener('click', () => {
    let saved = 0;

    // Primary / secondary — calculate estimated 1RM from weight actually used
    // and reps actually completed (not the prescribed reps — completing fewer
    // than prescribed at a given weight is real, common feedback that a
    // prescribed-reps assumption would silently overstate as a higher max).
    overlay.querySelectorAll('.log-weight-input[data-entry-type="max"]').forEach(input => {
      const movement  = input.dataset.movement;
      const repsInput = overlay.querySelector(`.log-reps-input[data-movement="${movement}"]`);
      const rpeInput  = overlay.querySelector(`.log-rpe-input[data-movement="${movement}"]`);
      const weightChanged = input.value !== input.dataset.original;
      const repsChanged    = repsInput && repsInput.value !== repsInput.dataset.original;
      const rpeChanged      = rpeInput && rpeInput.value !== rpeInput.dataset.original;
      if (!weightChanged && !repsChanged && !rpeChanged) return; // nothing touched — skip

      const kg = parseFloat(input.value);
      if (isNaN(kg) || kg <= 0) return;
      const reps = repsInput ? (parseInt(repsInput.value) || 5) : 5;
      const rpe  = (rpeInput && rpeInput.value !== '') ? parseFloat(rpeInput.value) : null;

      const eReps = effectiveReps(reps, rpe);
      const est1RM = Math.round((kg * (1 + eReps / 30)) / 0.5) * 0.5;
      Storage.setMaxLoad(movement, est1RM);
      Storage.setSessionLog(movement, kg, reps, rpe);
      saved++;
    });

    // Accessory — save kg and/or notes (either field alone is enough to save)
    overlay.querySelectorAll('.log-weight-input[data-entry-type="accessory"]').forEach(kgInput => {
      const movement = kgInput.dataset.movement;
      const kg       = parseFloat(kgInput.value);
      const notesEl  = overlay.querySelector(`.log-notes-input[data-movement="${movement}"]`);
      const notes    = notesEl?.value.trim() || null;
      const hasKg    = !isNaN(kg) && kg > 0;
      if (!hasKg && !notes) return;
      const existing = Storage.getAccessoryLoad(movement);
      Storage.setAccessoryLoad(
        movement,
        hasKg ? kg : (existing?.kg ?? null),
        notes ?? existing?.notes ?? null
      );
      saved++;
    });

    overlay.remove();
    if (saved > 0) {
      toast(`${saved} entr${saved > 1 ? 'ies' : 'y'} saved`, 'success');
      Sync.save().then(ok => {
        if (ok === false) toast('Saved locally — sync failed, push manually to update other devices', 'error');
      });
    }
  });
  footer.appendChild(saveBtn);

  panel.appendChild(body);
  panel.appendChild(footer);
  overlay.appendChild(panel);
  document.body.appendChild(overlay);
  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
}

// ─── Chat ─────────────────────────────────────────────────────────────────────
function openChat() {
  if (!currentProgram) return;
  if (chatProgramId !== currentProgram.id) {
    Chat.init(currentProgram, Storage.getProfile());
    const container = $('chat-messages');
    container.innerHTML = '';
    const intro = document.createElement('p');
    intro.className = 'chat-intro';
    intro.textContent = 'Ask about your program — why something was programmed, request changes, or get coaching advice.';
    container.appendChild(intro);
    chatProgramId = currentProgram.id;
  }
  showScreen('chat-screen');
  setTimeout(() => $('chat-input').focus(), 100);
}

function formatChatText(text) {
  return text
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\n/g, '<br>');
}

function appendChatMessage(role, text, update) {
  const container = $('chat-messages');
  const bubble = document.createElement('div');
  bubble.className = `chat-bubble chat-bubble-${role}`;

  const body = document.createElement('div');
  body.className = 'chat-bubble-body';
  body.innerHTML = formatChatText(text);
  bubble.appendChild(body);

  if (update) {
    const btn = document.createElement('button');
    btn.className = 'btn btn-sm btn-primary chat-apply-btn';
    btn.textContent = 'Apply changes to program';
    btn.onclick = () => applyChatUpdate(update, btn);
    bubble.appendChild(btn);
  }

  container.appendChild(bubble);
  container.scrollTop = container.scrollHeight;
  return body;
}

function showChatTyping() {
  const el = document.createElement('div');
  el.id = 'chat-typing';
  el.className = 'chat-bubble chat-bubble-assistant chat-typing';
  el.innerHTML = '<span></span><span></span><span></span>';
  $('chat-messages').appendChild(el);
  $('chat-messages').scrollTop = $('chat-messages').scrollHeight;
}

function hideChatTyping() {
  const el = $('chat-typing');
  if (el) el.remove();
}

async function handleChatSend() {
  const input = $('chat-input');
  const text  = input.value.trim();
  if (!text) return;

  const profile = Storage.getProfile();
  if (!profile.apiKey) {
    toast('Add your Anthropic API key in Settings first', 'error');
    return;
  }

  input.value = '';
  appendChatMessage('user', text);
  showChatTyping();
  $('chat-send-btn').disabled = true;

  let streamBody = null;
  const onDelta = (fullText) => {
    const visible = Chat.visibleText(fullText);
    if (!visible) return;
    if (!streamBody) {
      hideChatTyping();
      streamBody = appendChatMessage('assistant', visible);
    } else {
      streamBody.innerHTML = formatChatText(visible);
      $('chat-messages').scrollTop = $('chat-messages').scrollHeight;
    }
  };

  try {
    const { text: reply, truncated } = await Chat.send(text, profile.apiKey, onDelta);
    hideChatTyping();
    const update = truncated ? null : Chat.extractUpdate(reply);
    // If parsing failed on a well-formed (closed) tag, show the raw reply so the
    // problem is visible; a truncated or successful update gets the tag stripped.
    let finalText = (update || truncated) ? Chat.stripUpdateTag(reply) : reply;
    if (truncated) {
      finalText += '\n\n_(Response was cut off before the update finished — try asking for a smaller change, e.g. one session at a time.)_';
    }

    if (streamBody) {
      streamBody.innerHTML = formatChatText(finalText);
      if (update) {
        const btn = document.createElement('button');
        btn.className = 'btn btn-sm btn-primary chat-apply-btn';
        btn.textContent = 'Apply changes to program';
        btn.onclick = () => applyChatUpdate(update, btn);
        streamBody.parentElement.appendChild(btn);
      }
    } else {
      appendChatMessage('assistant', finalText, update);
    }
  } catch (err) {
    hideChatTyping();
    if (streamBody) streamBody.closest('.chat-bubble').remove();
    appendChatMessage('assistant', `Sorry, something went wrong: ${err.message}`);
  } finally {
    $('chat-send-btn').disabled = false;
    input.focus();
  }
}

function applyChatUpdate(updatedProgram, btn) {
  // Chat now returns only the session(s) it actually changed (see js/chat.js) —
  // regenerating and re-sending the entire multi-week program on every edit was
  // both slow and prone to truncating mid-JSON on large programs. Splice the
  // returned sessions back into the existing program by sessionNumber.
  const patches = updatedProgram.sessions || [];
  const sessions = currentProgram.sessions.map(existing => {
    const patch = patches.find(p => p.sessionNumber === existing.sessionNumber);
    if (!patch) return existing;
    // Metcons are entered by the trainee via their own save flow, not by chat —
    // always keep the existing metcon/metconText regardless of what chat returned.
    return {
      ...patch,
      metcon:         existing.metcon,
      metconText:     existing.metconText,
      timeEstimates:  ProgramGen.estimateSessionTimes({ ...patch, metcon: existing.metcon }),
    };
  });

  const merged = {
    ...currentProgram,
    sessions,
    id:        Date.now().toString(),
    createdAt: new Date().toISOString(),
  };
  Storage.saveProgram(merged);
  currentProgram = merged;
  chatProgramId  = merged.id;
  Chat.updateProgram(merged);
  renderHomeSummary();
  Sync.save();
  btn.textContent = 'Changes applied ✓';
  btn.disabled = true;
  toast('Program updated!', 'success');
  setTimeout(() => { showScreen('program-screen'); renderProgramView(); }, 800);
}

// ─── HTML Export ─────────────────────────────────────────────────────────────
function exportToHTML() {
  if (!currentProgram) return;
  const loads = Storage.getMaxLoads();

  function rl(movement, pct) {
    if (pct == null) return null;
    const max = loads[movement.toLowerCase().trim()];
    if (!max) return `${pct}%`;
    const kg = Math.round((max * pct / 100) / 0.5) * 0.5;
    const perSide = isBarLoaded(movement) ? perSideKg(kg) : null;
    return `${kg} kg <span class="pct">(${pct}% of ${max} kg)${perSide != null ? ` / ${perSide} kg e.s.` : ''}</span>`;
  }

  function ytUrl(name) {
    return 'https://www.youtube.com/results?search_query=' + encodeURIComponent(name + ' exercise how to');
  }

  function buildStrengthRows(strength) {
    const makeRow = (e, i, inBlock) => {
      const loadStr = rl(e.movement, e.percentOfMax);
      const typeCls = (e.type === 'primary' || e.type === 'main') ? 'ex-primary' : e.type === 'secondary' ? 'ex-secondary' : 'ex-acc';
      const ssTag = (!inBlock && e.supersetGroup) ? ` <span class="tag ss-tag">SS:${e.supersetGroup}</span>` : '';
      const ytTag = e.type === 'accessory' ? ` <a href="${ytUrl(e.movement)}" target="_blank" rel="noopener" class="yt-link">▶ Demo</a>` : '';
      return `<div class="ex ${typeCls}">
        <div class="ex-num">${i + 1}</div>
        <div class="ex-detail">
          <div class="ex-name">${e.movement}${ssTag}${e.isUnilateral ? ' <span class="tag">Unilateral</span>' : ''} <span class="tag cat">${e.category}</span>${ytTag}</div>
          <div class="ex-rx">${e.sets} sets × ${e.reps} reps${loadStr ? ` &nbsp;·&nbsp; <strong class="load">${loadStr}</strong>` : ''}${e.restSeconds ? ` &nbsp;·&nbsp; <span class="rest">Rest ${fmtRest(e.restSeconds)}</span>` : ''}</div>
          ${e.coachingNotes ? `<div class="note">${e.coachingNotes}</div>` : ''}
        </div>
      </div>`;
    };

    function renderTierHTML(exs, startIdx) {
      const renderedGroups = new Set();
      let html = '';
      let idx = startIdx;
      for (const ex of exs) {
        if (ex.supersetGroup) {
          if (renderedGroups.has(ex.supersetGroup)) continue;
          renderedGroups.add(ex.supersetGroup);
          const group = exs.filter(e => e.supersetGroup === ex.supersetGroup);
          if (group.length > 1) {
            html += `<div class="ex-superset-block"><div class="ex-superset-label">Superset ${ex.supersetGroup} — alternate sets, rest once</div>`;
            group.forEach(e => { html += makeRow(e, idx++, true); });
            html += '</div>';
          } else {
            html += makeRow(ex, idx++, false);
          }
        } else {
          html += makeRow(ex, idx++, false);
        }
      }
      return { html, idx };
    }

    const primary   = strength.filter(e => e.type === 'primary' || e.type === 'main');
    const secondary = strength.filter(e => e.type === 'secondary');
    const acc       = strength.filter(e => e.type === 'accessory');
    let html = '';
    let idx = 0;
    if (primary.length) {
      const r = renderTierHTML(primary, idx);
      html += `<p class="ex-sublabel ex-sublabel-primary">Primary</p>${r.html}`;
      idx = r.idx;
    }
    if (secondary.length) {
      const r = renderTierHTML(secondary, idx);
      html += `<p class="ex-sublabel ex-sublabel-secondary">Secondary</p>${r.html}`;
      idx = r.idx;
    }
    if (acc.length) {
      const r = renderTierHTML(acc, idx);
      html += `<p class="ex-sublabel ex-sublabel-acc">Accessory</p>${r.html}`;
    }
    return html;
  }

  // Group sessions by week for the nav/headings
  const weeks = [...new Set(currentProgram.sessions.map(s => s.week))].sort((a, b) => a - b);
  const byWeek = weeks.map(w => {
    const sessions = currentProgram.sessions.filter(s => s.week === w);
    const firstLabel = sessions[0]?.label || '';
    const weekDate = firstLabel.match(/starting (.+)$/)?.[1] || `Week ${w}`;
    const sessionsHTML = sessions.map(s => {
      const te = ProgramGen.estimateSessionTimes(s);
      const warmupRows = (s.warmup || []).map(w => {
        const detail = [w.duration, w.reps != null ? `${w.reps} reps` : null].filter(Boolean).join(' · ');
        return `<li><strong>${w.name}</strong>${detail ? ` — ${detail}` : ''}${w.notes ? `<br><span class="note">${w.notes}</span>` : ''}</li>`;
      }).join('');

      const strengthRows = buildStrengthRows(s.strength || []);

      const metconReq = ProgramGen.buildMetconRequirements(s);
      const metconText = metconDisplayText(s);

      const mobilityRows = (s.mobility || []).map(m =>
        `<li><strong>${m.name}</strong> — ${m.duration} <a href="${ytUrl(m.name)}" target="_blank" rel="noopener" class="yt-link">▶ Demo</a>${m.notes ? `<br><span class="note">${m.notes}</span>` : ''}</li>`
      ).join('');

      return `<details class="session">
        <summary>
          <span class="s-label">${s.label}</span>
          <div class="s-summary-row">
            <span class="s-focus">${s.focus}</span>
            <span class="s-time-badge">~${te.totalMinutes} min</span>
          </div>
          <span class="s-day">${s.suggestedDay}</span>
        </summary>
        <div class="s-body">
          <div class="s-time-breakdown">~${te.totalMinutes} min total &nbsp;·&nbsp; Warm-up ${te.warmupMinutes} &nbsp;·&nbsp; Primary ~${te.primaryMinutes} &nbsp;·&nbsp; Secondary ~${te.secondaryMinutes} &nbsp;·&nbsp; Accessory ~${te.accessoryMinutes} &nbsp;·&nbsp; Metcon ${te.metconMinutes} &nbsp;·&nbsp; Mobility ${te.mobilityMinutes}</div>
          ${warmupRows ? `<section class="sec warmup-sec"><h3>🔥 Warm-Up</h3><ul>${warmupRows}</ul></section>` : ''}
          ${strengthRows ? `<section class="sec strength-sec"><h3>💪 Strength</h3><div class="ex-list">${strengthRows}</div></section>` : ''}
          ${ProgramGen.hasMetconSlot(s) ? `<section class="sec metcon-sec">
            <h3>⚡ Metcon</h3>
            ${metconReq.avoid.length ? `<div class="metcon-avoid"><strong>Avoid:</strong> ${metconReq.avoid.join(' ')}</div>` : ''}
            ${metconText
              ? `<div class="metcon-desc">${formatChatText(metconText)}</div>`
              : `<p class="metcon-desc muted">No metcon entered yet — open the app to add one.</p>`}
          </section>` : ''}
          ${mobilityRows ? `<section class="sec mobility-sec"><h3>🧘 Mobility & Cooldown</h3><ul>${mobilityRows}</ul></section>` : ''}
        </div>
      </details>`;
    }).join('');

    const weekVolume = calcWeekVolume(sessions);
    const volChips = Object.entries(weekVolume)
      .sort(([, a], [, b]) => b - a)
      .map(([cat, sets]) => `<span class="vol-chip">${catLabel(cat)}: ${sets} sets</span>`)
      .join('');

    return `<div class="week-block">
      <h2 class="week-heading">Week ${w} <span class="week-date">— starting ${weekDate}</span></h2>
      ${volChips ? `<div class="vol-summary">${volChips}</div>` : ''}
      ${sessionsHTML}
    </div>`;
  }).join('');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Strength Program</title>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  :root {
    --primary: #e11d48; --bg: #f1f5f9; --surface: #fff;
    --border: #e2e8f0; --text: #0f172a; --muted: #64748b;
    --warmup: #0ea5e9; --strength: #d97706; --metcon: #7c3aed; --mobility: #059669;
  }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    background: var(--bg); color: var(--text); font-size: 17px; line-height: 1.55;
    padding: 16px; max-width: 680px; margin: 0 auto; }
  h1 { font-size: 1.35rem; margin-bottom: 4px; }
  h2 { font-size: 1.1rem; margin-bottom: 12px; }
  h3 { font-size: .9rem; font-weight: 700; text-transform: uppercase;
    letter-spacing: .06em; margin-bottom: 10px; }
  p  { margin-bottom: 8px; }
  ul { padding-left: 18px; }
  li { margin-bottom: 6px; font-size: .95rem; line-height: 1.5; }
  .meta  { color: var(--muted); font-size: .9rem; margin-bottom: 6px; }
  .just  { color: var(--muted); font-size: .82rem; margin-bottom: 4px; }
  .note  { color: var(--muted); font-size: .8rem; font-style: italic; }
  .pct   { color: var(--muted); font-weight: 400; font-size: .85em; }
  .load  { color: var(--primary); }
  .rest  { color: var(--muted); font-size: .85em; }
  .ex-sublabel { font-size: .68rem; font-weight: 800; text-transform: uppercase;
    letter-spacing: .07em; margin: 0; padding: 7px 16px; display: block;
    border-left: 4px solid transparent; }
  .ex-sublabel-primary   { background: rgba(217,119,6,.12); color: #92400e;
    border-left-color: #d97706; }
  .ex-sublabel-secondary { background: rgba(14,165,233,.12); color: #0369a1;
    border-left-color: #0ea5e9; margin-top: 8px; border-top: 2px solid rgba(14,165,233,.25); }
  .ex-sublabel-acc { background: #f1f5f9; color: #475569;
    border-left-color: #94a3b8; margin-top: 8px; border-top: 2px solid #e2e8f0; }
  .ex-primary   { border-left: 4px solid var(--strength); padding-left: 10px; }
  .ex-secondary { border-left: 4px solid #0ea5e9; padding-left: 10px; }
  .ex-acc       { border-left: 3px solid #cbd5e1; padding-left: 10px; opacity: .88; }
  .tag     { background: #f1f5f9; color: var(--muted); font-size: .7rem; font-weight: 700;
    padding: 1px 6px; border-radius: 100px; text-transform: capitalize; }
  .tag.cat { }
  .ss-tag  { background: #ccfbf1; color: #0f766e; font-weight: 700; }
  .ex-superset-block { border-left: 4px solid #0891b2; background: rgba(8,145,178,.05);
    border-radius: 0 10px 10px 0; margin-bottom: 10px; padding: 8px 0; }
  .ex-superset-label { font-size: .65rem; font-weight: 800; text-transform: uppercase;
    letter-spacing: .07em; color: #0891b2; padding: 0 16px 6px 16px; }
  .ex-superset-block .ex { border-left: none; }
  .yt-link { font-size: .72rem; font-weight: 700; color: #dc2626;
    text-decoration: none; background: #fef2f2; border: 1px solid #fecaca;
    border-radius: 100px; padding: 1px 7px; white-space: nowrap; }
  .yt-link:hover { background: #dc2626; color: #fff; }
  .prog-title { font-size: 1.15rem; font-weight: 800; color: #0f172a; margin-bottom: 16px; }
  .week-block  { margin-bottom: 28px; }
  .week-heading { font-size: 1.05rem; font-weight: 800; color: #0f172a;
    border-bottom: 2px solid var(--primary); padding-bottom: 6px; margin-bottom: 8px; }
  .week-date { font-weight: 400; color: var(--muted); font-size: .88rem; }
  .vol-summary { display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: 12px; }
  .vol-chip { font-size: .72rem; background: #f1f5f9; border: 1px solid #e2e8f0;
    border-radius: 100px; padding: 3px 9px; color: #64748b; white-space: nowrap; }
  details.session { background: var(--surface); border-radius: 12px;
    margin-bottom: 12px; box-shadow: 0 1px 3px rgba(0,0,0,.08); overflow: hidden; }
  details.session summary {
    padding: 14px 16px; cursor: pointer; list-style: none;
    display: flex; flex-direction: column; gap: 4px;
    border-left: 4px solid var(--primary);
  }
  details.session summary::-webkit-details-marker { display: none; }
  details.session[open] summary { border-bottom: 1px solid var(--border); }
  .s-label { font-weight: 700; font-size: 1rem; }
  .s-summary-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .s-focus { display: inline-block; background: #fef9c3; color: #854d0e;
    font-size: .72rem; font-weight: 700; padding: 2px 8px; border-radius: 100px; }
  .s-time-badge { font-size: .72rem; font-weight: 700; color: #475569;
    background: #f1f5f9; border: 1px solid #e2e8f0; border-radius: 100px;
    padding: 2px 8px; }
  .s-day   { color: var(--muted); font-size: .82rem; }
  .s-time-breakdown { font-size: .78rem; color: var(--muted); padding: 8px 16px;
    background: #f8fafc; border-bottom: 1px solid var(--border); }
  .s-body  { padding: 0; }
  .sec { padding: 14px 16px; border-bottom: 1px solid var(--bg); }
  .sec:last-child { border-bottom: none; }
  .warmup-sec   { background: #f0f9ff; }
  .strength-sec { background: #fffbeb; }
  .metcon-sec   { background: #ede9fe; }
  .mobility-sec { background: #f0fdf4; }
  .warmup-sec   h3 { color: var(--warmup);   border-left: 4px solid var(--warmup);   padding-left: 8px; }
  .strength-sec h3 { color: var(--strength); border-left: 4px solid var(--strength); padding-left: 8px; }
  .metcon-sec   h3 { color: var(--metcon);   border-left: 4px solid var(--metcon);   padding-left: 8px; }
  .mobility-sec h3 { color: var(--mobility); border-left: 4px solid var(--mobility); padding-left: 8px; }
  .ex-list { display: flex; flex-direction: column; gap: 0; }
  .ex { display: flex; gap: 12px; align-items: flex-start; margin-bottom: 10px; padding: 0 16px; }
  .ex:last-child { margin-bottom: 0; }
  .ex-num { width: 28px; height: 28px; background: var(--strength); color: #fff;
    border-radius: 50%; font-size: .8rem; font-weight: 700; display: flex;
    align-items: center; justify-content: center; flex-shrink: 0; margin-top: 2px; }
  .ex-secondary .ex-num { background: #0ea5e9; }
  .ex-acc .ex-num { background: #94a3b8; }
  .ex-detail { flex: 1; }
  .ex-name { font-weight: 600; font-size: 1rem; margin-bottom: 4px;
    display: flex; flex-wrap: wrap; gap: 5px; align-items: center; }
  .ex-rx   { font-size: .95rem; margin-bottom: 4px; }
  .metcon-avoid { font-size: .82rem; color: #5b21b6; background: #f5f3ff;
    border-radius: 8px; padding: 8px 10px; margin-bottom: 8px; line-height: 1.5; }
  .metcon-desc { font-size: .85rem; color: var(--muted); margin-bottom: 8px; }
  .metcon-desc.muted { font-style: italic; }
  @media (max-width: 640px) {
    body { padding: 12px; font-size: 17px; }
    .sec { padding: 12px 14px; }
    .ex  { padding: 0 12px; }
    h3   { font-size: .92rem; margin-bottom: 8px; }
    .ex-name { font-size: 1.05rem; }
    .ex-rx   { font-size: 1rem; }
    .note    { font-size: .82rem; }
    .ex-sublabel { font-size: .72rem; padding: 8px 14px; }
    .ex-sublabel-secondary,
    .ex-sublabel-acc { margin-top: 10px; }
    li { font-size: 1rem; }
    .s-time-breakdown { font-size: .8rem; }
  }
</style>
</head>
<body>
<h1 class="prog-title">Strength Program</h1>
${byWeek}
</body>
</html>`;

  const blob = new Blob([html], { type: 'text/html' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  const slug = currentProgram.programName.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
  a.href     = url;
  a.download = `${slug}.html`;
  a.click();
  URL.revokeObjectURL(url);
  toast('HTML file downloaded — open it on any device', 'success');
}

// ─── Utilities ────────────────────────────────────────────────────────────────
function fmtRest(seconds) {
  if (!seconds) return null;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return s ? `${m}:${String(s).padStart(2, '0')} min` : `${m} min`;
}

function fmtDate(str) {
  if (!str) return '';
  try {
    return new Date(str + 'T12:00:00').toLocaleDateString('en-US',
      { month: 'long', day: 'numeric', year: 'numeric' });
  } catch { return str; }
}

function getTimeEstimates(session) {
  return session.timeEstimates || ProgramGen.estimateSessionTimes(session);
}

function fmtShortDate(str) {
  if (!str) return '';
  try {
    return new Date(str + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  } catch { return str; }
}

// ─── Init ─────────────────────────────────────────────────────────────────────
async function init() {
  // Init sync — load from GitHub first so we get the latest data on any device
  const ghToken = Storage.getGithubToken();
  Sync.init(ghToken);
  if (ghToken) {
    await Sync.load();
  } else {
    Sync.setStatus('off');
  }

  currentProgram = Storage.getCurrentProgram();
  renderHomeSummary();
  if (currentProgram) show($('current-program-card'));

  // Settings
  $('settings-btn').addEventListener('click', openSettings);
  $('close-settings-btn').addEventListener('click', closeSettings);
  $('settings-overlay').addEventListener('click', closeSettings);
  $('save-settings-btn').addEventListener('click', saveSettings);
  $('clear-data-btn').addEventListener('click',   clearAllData);
  $('sync-push-btn').addEventListener('click', async () => {
    if (!Sync.isConfigured()) { toast('Enter a GitHub token in settings first', 'error'); return; }
    const ok = await Sync.save();
    if (ok) toast('Data pushed to GitHub ↑', 'success');
    else toast('GitHub push failed — check your token in Settings', 'error');
  });
  $('sync-pull-btn').addEventListener('click', async () => {
    if (!Sync.isConfigured()) { toast('Enter a GitHub token in settings first', 'error'); return; }
    if (!confirm('Pull from GitHub? This will overwrite your local data on this device.')) return;
    await Sync.load();
    currentProgram = Storage.getCurrentProgram();
    renderHomeSummary();
    if (currentProgram) show($('current-program-card'));
    closeSettings();
    toast('Data pulled from GitHub ↓', 'success');
  });
  $('download-backup-btn').addEventListener('click', () => {
    const KEYS = ['spt_profile','spt_max_loads','spt_accessory_loads','spt_session_logs','spt_programs','spt_last_comments'];
    const data = {};
    KEYS.forEach(k => {
      try { const v = localStorage.getItem(k); data[k] = v ? JSON.parse(v) : null; } catch { data[k] = null; }
    });
    // Strip API key from backup
    if (data.spt_profile) { const { apiKey, ...rest } = data.spt_profile; data.spt_profile = rest; }
    const blob = new Blob([JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), data }, null, 2)], { type: 'application/json' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = `strength-backup-${new Date().toISOString().slice(0,10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Backup downloaded', 'success');
  });
  $('add-max-load-btn').addEventListener('click', () => {
    const row = makeMaxLoadRow();
    $('max-loads-list').appendChild(row);
    row.querySelector('.ml-name').focus();
  });

  // Import
  $('import-btn').addEventListener('click', handleImport);

  // View current program from home
  $('view-current-prog-btn').addEventListener('click', () => {
    if (currentProgram) renderProgramView();
  });

  // Program screen navigation
  $('prev-week-btn').addEventListener('click',    () => { if (currentWeek > 1) renderWeek(currentWeek - 1); });
  $('next-week-btn').addEventListener('click',    () => { if (currentProgram && currentWeek < currentProgram.weeks) renderWeek(currentWeek + 1); });
  $('back-home-btn').addEventListener('click',    () => showScreen('home-screen'));
  $('chat-btn').addEventListener('click',         openChat);
  $('export-html-btn').addEventListener('click',  exportToHTML);
  $('back-from-chat-btn').addEventListener('click', () => showScreen('program-screen'));
  $('chat-send-btn').addEventListener('click',    handleChatSend);
  $('chat-input').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleChatSend(); }
  });
  $('back-prog-btn').addEventListener('click',    () => showScreen('program-screen'));

  // Max load modal
  $('ml-save-btn').addEventListener('click',  () => { if (maxLoadResolve) maxLoadResolve(); });
  $('ml-skip-btn').addEventListener('click',  () => { hide($('max-load-modal')); promptNextMaxLoad(); });
  $('ml-modal-input').addEventListener('keydown', e => { if (e.key === 'Enter' && maxLoadResolve) maxLoadResolve(); });

  // Keyboard escape for modals
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      hide($('settings-modal'));
      hide($('max-load-modal'));
    }
  });
}

document.addEventListener('DOMContentLoaded', init);
