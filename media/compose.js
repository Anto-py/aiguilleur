/* global acquireVsCodeApi */
const vs = acquireVsCodeApi();
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

const TIERS = [
  { id: 'simple', title: 'Simple', sub: 'Questions brèves, rangement, reformulations' },
  { id: 'moyenne', title: 'Moyenne', sub: 'Travail courant et rédaction' },
  { id: 'difficile', title: 'Difficile', sub: 'Conception, débogage, sécurité, données' },
];
const NAMES = { ollama: 'Ollama Cloud', antigravity: 'Antigravity', codex: 'Codex', claude: 'Claude Code' };

let savedCost = 'equilibre';
let activeCost = 'equilibre';
let savedOrders = {};
let draftOrders = {};
let defaultOrders = {};
let enabled = {};
let status = {};
let prices = {};
let ollamaDefaults = { small: '', large: '' };
let presets = [];
let groups = [];
let filters = { simple: '', moyenne: '', difficile: '' };
let dragState = null;

// Même écriture que dans src/router.js : « ia », « ia:modèle », puis « @niveau » pour Claude et Codex.
// Chez Antigravity, le niveau de réflexion fait partie du nom du modèle (« gemini-4-neon-high ») ;
// « antigravity@high » ne sert qu'au modèle par défaut.
const EFFORT_SUFFIX = /^((?:claude|codex)(?::[^@]*)?|antigravity)@(low|medium|high|xhigh|max)$/;
const AGY_LEVEL = /^(.+)-(low|medium|high|xhigh|max)$/;
const EFFORT_NAMES = { low: 'légère', medium: 'moyenne', high: 'forte', xhigh: 'très forte', max: 'maximale' };

function parseEntry(entry) {
  const text = String(entry).trim();
  const [, base = text, effort = ''] = EFFORT_SUFFIX.exec(text) || [];
  const [provider, ...rest] = base.split(':');
  const model = rest.join(':') || '';
  const hit = provider === 'antigravity' && AGY_LEVEL.exec(model);
  if (hit) return { provider, model: hit[1], base: `${provider}:${hit[1]}`, effort: effort || hit[2] };
  return { provider, model, base, effort };
}
function family(model) {
  const m = /opus|sonnet/i.exec(model || '');
  return m ? m[0].toLowerCase() : undefined;
}
const emptyOrder = () => ({ simple: [], moyenne: [], difficile: [] });
function cloneOrder(o) {
  return { simple: [...(o?.simple || [])], moyenne: [...(o?.moyenne || [])], difficile: [...(o?.difficile || [])] };
}
function cloneOrders(map) {
  return Object.fromEntries(Object.entries(map).map(([k, v]) => [k, cloneOrder(v)]));
}
function currentDraft() {
  if (!draftOrders[activeCost]) draftOrders[activeCost] = emptyOrder();
  return draftOrders[activeCost];
}
function sameOrder(a, b) {
  return TIERS.every(({ id }) => {
    const la = a?.[id] || [], lb = b?.[id] || [];
    return la.length === lb.length && la.every((v, i) => v === lb[i]);
  });
}
function profileDirty(id) {
  return !sameOrder(draftOrders[id], savedOrders[id]);
}
function isDirty() {
  return activeCost !== savedCost || presets.some((p) => profileDirty(p.id));
}

function fmtPrice(n) {
  return Number(n).toLocaleString('fr', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

function setStatus(text, cls = '') {
  const s = $('status');
  s.textContent = text;
  s.className = cls;
}

function updateControls() {
  const dirty = isDirty();
  $('save').disabled = !dirty;
  $('cancel').disabled = !dirty;
  const reset = $('reset-preset');
  if (reset) {
    const def = defaultOrders[activeCost];
    reset.disabled = !def || sameOrder(currentDraft(), def);
  }
  renderPresets();
}

function renderPresets() {
  const box = $('preset-buttons');
  box.textContent = '';
  for (const p of presets) {
    const active = p.id === activeCost;
    const modified = profileDirty(p.id);
    const b = el('button', `ghost preset-btn${active ? ' active' : ''}`, modified ? `${p.label} •` : p.label);
    b.type = 'button';
    b.title = p.description;
    b.setAttribute('aria-pressed', String(active));
    b.onclick = () => {
      if (p.id === activeCost) return;
      activeCost = p.id;
      setStatus(isDirty() ? `Profil « ${p.label} » affiché (non enregistré).` : '');
      renderAll();
    };
    box.append(b);
  }
}

function badgesFor(entry, tier) {
  const { provider, model } = parseEntry(entry);
  const out = [];
  if (enabled[provider] === false) {
    out.push({ text: 'désactivé', cls: 'warn', title: 'Ce service est désactivé dans les réglages.' });
  }
  const st = status[provider] || {};
  // Les modèles Claude d'Antigravity ont un quota à part, sans lien avec celui des autres.
  const apart = provider === 'antigravity' && /^(claude|gpt)/i.test(model);
  const fam = provider === 'claude' ? family(model) : apart ? 'claude' : undefined;
  const own = fam ? st.models?.[fam] : undefined;
  if ((st.blocked && !apart) || own?.blocked) {
    out.push({ text: 'bloqué', cls: 'off', title: 'Limite atteinte pour ce service ou cette famille de modèles.' });
  } else {
    const rem = own?.remaining !== undefined ? own.remaining : apart ? undefined : st.remaining;
    if (typeof rem === 'number') {
      const pct = Math.round(rem * 100);
      out.push({ text: `${pct} %`, cls: pct < 20 ? 'low' : 'ok', title: `${pct} % de quota restant.` });
    }
  }
  if (provider === 'ollama') {
    const eff = model || (tier === 'simple' ? ollamaDefaults.small : ollamaDefaults.large);
    const pr = eff && prices[eff];
    if (Array.isArray(pr) && pr.length === 2) {
      out.push({
        text: `${fmtPrice(pr[0])} / ${fmtPrice(pr[1])} $ / M`,
        cls: '',
        title: `Tarif Ollama Cloud pour ${eff} : entrée / sortie par million de jetons.`,
      });
    }
  }
  return out;
}

function moveEntry(tier, from, to) {
  const list = currentDraft()[tier];
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return;
  const [item] = list.splice(from, 1);
  list.splice(to, 0, item);
  setStatus('');
  renderColumn(tier);
  updateControls();
}

function removeEntry(tier, index) {
  currentDraft()[tier].splice(index, 1);
  setStatus('');
  renderColumn(tier);
  updateControls();
}

// Un modèle ne figure qu'une fois par colonne, quel que soit son niveau de réflexion.
const usedIn = (tier) => new Set(currentDraft()[tier].map((e) => parseEntry(e).base));

function setEffort(tier, index, effort) {
  const list = currentDraft()[tier];
  const { provider, model, base } = parseEntry(list[index]);
  list[index] = effort ? (provider === 'antigravity' && model ? `${base}-${effort}` : `${base}@${effort}`) : base;
  setStatus('');
  renderColumn(tier);
  updateControls();
}

// Les niveaux du modèle ; tant que la liste n'est pas chargée, tous pour Claude et Codex.
// Rien pour Ollama ; pour Antigravity, les variantes annoncées par « agy models ».
function effortsFor(provider, base, model, effort) {
  if (provider === 'antigravity') {
    const found = groups.find((g) => g.provider === 'antigravity')?.items.find((it) => it.model === model && it.efforts?.length);
    if (found) return found.efforts;
    return effort || !model ? Object.keys(EFFORT_NAMES) : [];
  }
  if (provider !== 'claude' && provider !== 'codex') return [];
  const found = groups.find((g) => g.provider === provider)?.items.find((it) => it.entry === base);
  return found?.efforts || Object.keys(EFFORT_NAMES);
}

function effortSelect(tier, index) {
  const { provider, model, base, effort } = parseEntry(currentDraft()[tier][index]);
  const levels = effortsFor(provider, base, model, effort);
  // Un niveau déjà écrit reste visible, même si le modèle ne l'annonce pas.
  const choices = effort && !levels.includes(effort) ? [...levels, effort] : levels;
  if (!choices.length) return undefined;
  const select = el('select', 'effort-select');
  select.setAttribute('aria-label', `Réflexion de ${NAMES[provider]} ${model || 'modèle par défaut'}`);
  select.title = 'Niveau de réflexion de ce modèle. Le menu du panneau, s’il n’est pas sur « auto », l’emporte.';
  for (const value of ['', ...choices]) {
    const o = el('option', '', `Réflexion ${value ? EFFORT_NAMES[value] : 'par défaut'}`);
    o.value = value;
    select.append(o);
  }
  select.value = effort;
  select.onchange = () => setEffort(tier, index, select.value);
  return select;
}

function addEntry(tier, entry) {
  if (!entry || usedIn(tier).has(parseEntry(entry).base)) return;
  currentDraft()[tier].push(entry);
  filters[tier] = '';
  setStatus('');
  renderColumn(tier);
  updateControls();
}

function fillSelect(select, tier) {
  const query = (filters[tier] || '').trim().toLowerCase();
  const used = usedIn(tier);
  select.textContent = '';
  const matched = [];
  const optGroups = [];
  for (const g of groups) {
    const choices = g.items.filter((it) => !used.has(parseEntry(it.entry).base)
      && (!query || it.label.toLowerCase().includes(query) || it.entry.toLowerCase().includes(query)));
    if (!choices.length) continue;
    const og = document.createElement('optgroup');
    og.label = g.name;
    for (const it of choices) {
      const o = el('option', '', it.model || 'modèle par défaut');
      o.value = it.entry;
      og.append(o);
      matched.push(it.entry);
    }
    optGroups.push(og);
  }
  const placeholder = el('option', '',
    !groups.length ? 'Chargement des modèles…'
      : matched.length ? `Ajouter un modèle (${matched.length})…`
        : query ? 'Aucun modèle correspondant' : 'Tous les modèles sont déjà dans cette colonne');
  placeholder.value = '';
  select.append(placeholder, ...optGroups);
  select.disabled = !matched.length;
  return matched;
}

function buildCard(tier, entry, index, total) {
  const { provider, model } = parseEntry(entry);
  const card = el('div', `card${enabled[provider] === false ? ' disabled-provider' : ''}`);
  card.draggable = true;
  card.dataset.tier = tier;
  card.dataset.index = String(index);

  card.addEventListener('dragstart', (e) => {
    dragState = { tier, index };
    card.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', entry);
  });
  card.addEventListener('dragend', () => {
    dragState = null;
    card.classList.remove('dragging');
    document.querySelectorAll('.over-top,.over-bottom').forEach((n) => n.classList.remove('over-top', 'over-bottom'));
  });
  card.addEventListener('dragover', (e) => {
    if (!dragState || dragState.tier !== tier || dragState.index === index) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = card.getBoundingClientRect();
    const after = e.clientY > rect.top + rect.height / 2;
    card.classList.toggle('over-top', !after);
    card.classList.toggle('over-bottom', after);
  });
  card.addEventListener('dragleave', () => {
    card.classList.remove('over-top', 'over-bottom');
  });
  card.addEventListener('drop', (e) => {
    if (!dragState || dragState.tier !== tier) return;
    e.preventDefault();
    const rect = card.getBoundingClientRect();
    const after = e.clientY > rect.top + rect.height / 2;
    let target = after ? index + 1 : index;
    if (dragState.index < target) target -= 1;
    const from = dragState.index;
    dragState = null;
    moveEntry(tier, from, target);
  });

  const grip = el('span', 'grip', '⋮⋮');
  grip.setAttribute('aria-hidden', 'true');
  const rank = el('span', 'rank', String(index + 1));

  const info = el('div', 'info');
  info.append(el('div', 'provider', NAMES[provider] || provider));
  const defaultHint = !model && provider === 'ollama'
    ? (tier === 'simple' ? ollamaDefaults.small : ollamaDefaults.large)
    : '';
  const modelLabel = model || (defaultHint ? `modèle par défaut (${defaultHint})` : 'modèle par défaut');
  info.append(el('div', 'model', modelLabel));
  const effort = effortSelect(tier, index);
  if (effort) info.append(effort);

  const badges = badgesFor(entry, tier);
  if (badges.length) {
    const bwrap = el('div', 'badges');
    for (const b of badges) {
      const span = el('span', `badge${b.cls ? ' ' + b.cls : ''}`, b.text);
      if (b.title) span.title = b.title;
      bwrap.append(span);
    }
    info.append(bwrap);
  }

  const actions = el('div', 'card-actions');
  const up = el('button', 'ghost', '↑');
  up.type = 'button';
  up.disabled = index === 0;
  up.title = 'Monter';
  up.setAttribute('aria-label', `Monter ${NAMES[provider] || provider}`);
  up.onclick = () => moveEntry(tier, index, index - 1);

  const down = el('button', 'ghost', '↓');
  down.type = 'button';
  down.disabled = index === total - 1;
  down.title = 'Descendre';
  down.setAttribute('aria-label', `Descendre ${NAMES[provider] || provider}`);
  down.onclick = () => moveEntry(tier, index, index + 1);

  const del = el('button', 'ghost', '×');
  del.type = 'button';
  del.title = 'Retirer';
  del.setAttribute('aria-label', `Retirer ${NAMES[provider] || provider}`);
  del.onclick = () => removeEntry(tier, index);

  actions.append(up, down, del);
  card.append(grip, rank, info, actions);
  return card;
}

function renderColumn(tier) {
  const col = document.querySelector(`.col[data-tier="${tier}"]`);
  if (!col) return;
  const listEl = col.querySelector('.list');
  listEl.textContent = '';
  const entries = currentDraft()[tier] || [];
  if (!entries.length) {
    listEl.append(el('div', 'empty-col', 'Aucun modèle configuré pour ce niveau.'));
  } else {
    entries.forEach((entry, i) => listEl.append(buildCard(tier, entry, i, entries.length)));
  }
  const input = col.querySelector('.filter-input');
  const select = col.querySelector('.add-select');
  if (input && input.value !== filters[tier]) input.value = filters[tier];
  if (select) fillSelect(select, tier);
}

function buildBoard() {
  const board = $('board');
  board.textContent = '';
  for (const t of TIERS) {
    const col = el('section', 'col');
    col.dataset.tier = t.id;

    const head = el('div', 'col-head');
    head.append(el('h2', '', t.title), el('span', 'col-sub', t.sub));

    const list = el('div', 'list');

    const addBox = el('div', 'add-box');
    const filter = el('input', 'filter-input');
    filter.type = 'search';
    filter.placeholder = 'Filtrer un modèle…';
    filter.setAttribute('aria-label', `Filtrer un modèle pour le niveau ${t.title}`);

    const select = el('select', 'add-select');
    select.setAttribute('aria-label', `Ajouter un modèle au niveau ${t.title}`);

    filter.oninput = () => {
      filters[t.id] = filter.value;
      fillSelect(select, t.id);
    };
    filter.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const matched = fillSelect(select, t.id);
        if (matched.length === 1) addEntry(t.id, matched[0]);
      }
    };
    select.onchange = () => {
      if (select.value) addEntry(t.id, select.value);
    };

    addBox.append(filter, select);
    col.append(head, list, addBox);
    board.append(col);
  }
}

function renderAll() {
  for (const t of TIERS) renderColumn(t.id);
  updateControls();
}

$('save').onclick = () => {
  if (!isDirty()) return;
  $('save').disabled = true;
  setStatus('Enregistrement…');
  vs.postMessage({ type: 'save', cost: activeCost, order: currentDraft(), profiles: draftOrders });
};
$('cancel').onclick = () => {
  activeCost = savedCost;
  draftOrders = cloneOrders(savedOrders);
  setStatus('Modifications annulées.');
  renderAll();
};
$('reset-preset').onclick = () => {
  const def = defaultOrders[activeCost];
  if (!def || sameOrder(currentDraft(), def)) return;
  draftOrders[activeCost] = cloneOrder(def);
  const label = presets.find((p) => p.id === activeCost)?.label || activeCost;
  setStatus(`Ordre par défaut rétabli pour « ${label} » (non enregistré).`);
  renderAll();
};
$('refresh').onclick = () => {
  setStatus('');
  vs.postMessage({ type: 'refresh-models' });
};

buildBoard();

addEventListener('message', ({ data: m }) => {
  if (m.type === 'state') {
    const hadState = presets.length > 0;
    const wasClean = !hadState || !isDirty();
    presets = m.presets || [];
    savedCost = m.cost || 'equilibre';
    savedOrders = Object.fromEntries(presets.map((p) => [p.id, cloneOrder(p.order)]));
    defaultOrders = Object.fromEntries(presets.map((p) => [p.id, cloneOrder(p.defaultOrder || p.order)]));
    if (wasClean) {
      activeCost = savedCost;
      draftOrders = cloneOrders(savedOrders);
    } else {
      for (const p of presets) {
        if (!draftOrders[p.id]) draftOrders[p.id] = cloneOrder(p.order);
      }
    }
    enabled = m.enabled || {};
    status = m.status || {};
    prices = m.prices || {};
    ollamaDefaults = m.ollamaDefaults || { small: '', large: '' };
    renderAll();
  } else if (m.type === 'models-loading') {
    $('loading').hidden = !m.loading;
    $('refresh').disabled = !!m.loading;
  } else if (m.type === 'models') {
    groups = m.groups || [];
    const warn = $('warning');
    if (m.missing?.length) {
      warn.hidden = false;
      warn.textContent = `Liste de modèles indisponible pour : ${m.missing.join(', ')}. L’entrée « modèle par défaut » reste utilisable.`;
    } else {
      warn.hidden = true;
      warn.textContent = '';
    }
    for (const t of TIERS) renderColumn(t.id);
  } else if (m.type === 'saved') {
    if (m.presets?.length) {
      presets = m.presets;
      savedOrders = Object.fromEntries(presets.map((p) => [p.id, cloneOrder(p.order)]));
      defaultOrders = Object.fromEntries(presets.map((p) => [p.id, cloneOrder(p.defaultOrder || p.order)]));
    } else if (m.order) {
      savedOrders[m.cost || activeCost] = cloneOrder(m.order);
    }
    savedCost = m.cost || activeCost;
    activeCost = savedCost;
    draftOrders = cloneOrders(savedOrders);
    setStatus('Enregistré.', 'ok');
    renderAll();
  } else if (m.type === 'error') {
    setStatus(m.text || 'Erreur.', 'err');
    updateControls();
  }
});

vs.postMessage({ type: 'ready' });
