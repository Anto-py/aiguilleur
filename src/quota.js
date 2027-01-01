'use strict';
// Garde ce qu'on sait des limites de chaque service.

const { family } = require('./router');
// « seven_day_opus » vise une famille ; « seven_day » vise tout le service.
const limitFamily = (type) => /_(opus|sonnet)$/.exec(type || '')?.[1];

// Chaque service nomme ses périodes à sa façon : « five_hour » ou « 5h », « seven_day », « weekly » ou « 7d ».
const periodOf = (name) => (/^(five_hour|\d+h)$/.test(name) ? 'session' : /^(seven_day|weekly|7d)$/.test(name) ? 'week' : undefined);

class Quota {
  constructor(store) { this.store = store; this.d = store.get('quota') || {}; }
  save() { return this.store.update('quota', this.d); }
  s(p) { return (this.d[p] = this.d[p] || {}); }

  // Avec une famille (« opus », ou « claude » chez Antigravity), seuls ses modèles sont bloqués.
  block(p, resetsAtMs, fam) {
    const inOneHour = Date.now() + 3600e3; // réessai si le service ne dit pas quand il revient
    const s = this.s(p), target = fam ? ((s.models = s.models || {})[fam] = s.models[fam] || {}) : s;
    target.blockedUntil = resetsAtMs && resetsAtMs > Date.now() ? resetsAtMs : inOneHour;
    this.save();
  }
  unblock(p, model) {
    const s = this.s(p), fam = family(model, p);
    // Les modèles Claude d'Antigravity ont un quota à part : leur succès ne dit rien des autres.
    if (p !== 'antigravity' || !fam) delete s.blockedUntil;
    delete s.models?.[fam];
    this.save();
  }

  fromClaude(i) {
    const s = this.s('claude');
    const reset = i.resetsAt ? i.resetsAt * 1000 : undefined;
    if (typeof i.utilization === 'number') {
      const u = i.utilization > 1 ? i.utilization / 100 : i.utilization;
      s.windows = { ...s.windows, [i.rateLimitType || 'limite']: { remaining: Math.max(0, 1 - u), reset } };
    }
    // Hors avertissement, l'usage de chaque période n'est que là, en fraction.
    for (const [name, w] of Object.entries(i.unifiedWindows || {})) {
      if (typeof w?.utilization !== 'number') continue;
      s.windows = { ...s.windows, [name]: { remaining: Math.max(0, 1 - w.utilization), reset: w.resetsAt ? w.resetsAt * 1000 : undefined } };
    }
    if (i.status === 'rejected' || i.isUsingOverage) this.block('claude', reset, limitFamily(i.rateLimitType));
    this.save();
  }

  // Deux groupes, chacun avec ses périodes : les modèles Gemini, puis « Claude and GPT models ».
  fromAntigravity(doc) {
    const groups = doc?.command?.data?.groups;
    if (!Array.isArray(groups) || !groups.length) return false;
    const s = this.s('antigravity');
    for (const g of groups) {
      const fam = /claude|gpt/i.test(g.name || JSON.stringify(g.buckets || '')) ? 'claude' : undefined;
      const w = {};
      for (const b of g.buckets || []) {
        if (b.disabled || typeof b.remaining_fraction !== 'number') continue;
        const t = Date.parse(b.reset_time);
        w[b.window || b.name || b.id] = { remaining: b.remaining_fraction, reset: Number.isNaN(t) ? undefined : t };
      }
      s[fam ? 'claudeWindows' : 'windows'] = w;
      const empty = Object.values(w).filter((x) => x.remaining <= 0);
      if (empty.length) this.block('antigravity', Math.max(...empty.map((x) => x.reset || 0)), fam);
      else if (Object.keys(w).length) { if (fam) delete s.models?.[fam]; else delete s.blockedUntil; }
    }
    this.save();
    return true;
  }

  // Réponse de « account/rateLimits/read » : une ou deux périodes, en pourcentage utilisé.
  fromCodex(doc) {
    const w = {};
    for (const b of [doc?.rateLimits?.primary, doc?.rateLimits?.secondary]) {
      if (typeof b?.usedPercent !== 'number') continue;
      const min = b.windowDurationMins;
      const name = !min ? 'limite' : min >= 1440 ? `${Math.round(min / 1440)}d` : `${Math.round(min / 60)}h`;
      w[name] = { remaining: Math.max(0, 1 - b.usedPercent / 100), reset: b.resetsAt ? b.resetsAt * 1000 : undefined };
    }
    if (!Object.keys(w).length) return false;
    const s = this.s('codex');
    s.windows = w;
    // Un blocage ne se lève que sur l'accord du service, pas sur les pourcentages.
    const empty = Object.values(w).filter((x) => x.remaining <= 0);
    if (doc.ordinaryUsageAllowed === false || (empty.length && doc.ordinaryUsageAllowed !== true)) {
      this.block('codex', Math.max(0, ...(empty.length ? empty : Object.values(w)).map((x) => x.reset || 0)));
    } else if (doc.ordinaryUsageAllowed === true) delete s.blockedUntil;
    this.save();
    return true;
  }

  // Réponse de « /api/balance » : session et semaine (anciens forfaits), ou crédits du mois en dollars.
  fromOllama(doc) {
    const i = doc?.included, w = {};
    const add = (name, remaining, at) => {
      if (!Number.isFinite(remaining)) return;
      const t = Date.parse(at);
      w[name] = { remaining: Math.min(1, Math.max(0, remaining)), reset: Number.isNaN(t) ? undefined : t };
    };
    add('5h', i?.session?.remaining_percent / 100, i?.session?.resets_at);
    add('weekly', i?.weekly?.remaining_percent / 100, i?.weekly?.resets_at);
    if (i?.allowance_usd > 0) add('credits', i.balance_usd / i.allowance_usd, i.period?.until);
    if (!Object.keys(w).length) return false;
    const s = this.s('ollama');
    s.windows = w;
    // Des crédits achetés prennent le relais du forfait épuisé.
    const empty = Object.values(w).filter((x) => x.remaining <= 0);
    if (empty.length && !(doc.purchased?.balance_usd > 0)) {
      this.block('ollama', Math.max(...empty.map((x) => x.reset || 0)));
      s.spent = true;
    } else if (s.spent) { delete s.blockedUntil; delete s.spent; } // un refus du service, lui, garde son délai
    this.save();
    return true;
  }

  static periodStart(day, now = new Date()) {
    const at = (y, m) => new Date(y, m, Math.min(day, new Date(y, m + 1, 0).getDate()));
    const cur = at(now.getFullYear(), now.getMonth());
    return (cur <= now ? cur : at(now.getFullYear(), now.getMonth() - 1)).getTime();
  }

  addOllama(model, u, day) {
    const s = this.s('ollama'), start = Quota.periodStart(day);
    if (s.period !== start) { s.period = start; s.tokens = {}; }
    const t = (s.tokens[model] = s.tokens[model] || [0, 0]);
    t[0] += u.input; t[1] += u.output;
    this.save();
  }

  ollamaSpend(prices, day) {
    const s = this.s('ollama');
    const tokens = s.period === Quota.periodStart(day) ? s.tokens : {};
    let usd = 0, total = 0, complete = true;
    for (const [m, [i, o]] of Object.entries(tokens || {})) {
      total += i + o;
      if (prices[m]) usd += (i * prices[m][0] + o * prices[m][1]) / 1e6; else complete = false;
    }
    return { usd, total, complete };
  }

  status(cfg) {
    const now = Date.now(), out = {};
    for (const p of ['claude', 'antigravity', 'codex', 'ollama']) {
      const s = this.s(p);
      if (s.blockedUntil && s.blockedUntil <= now) delete s.blockedUntil;
      const current = Object.entries(s.windows || {}).filter(([, w]) => !w.reset || w.reset > now);
      const live = current.filter(([name]) => !limitFamily(name));
      const o = { blocked: !!s.blockedUntil, until: s.blockedUntil };
      if (live.length) {
        const [name, w] = live.reduce((a, b) => (b[1].remaining < a[1].remaining ? b : a));
        Object.assign(o, { remaining: w.remaining, window: name, reset: w.reset });
      }
      // Pour l'affichage : une période échue depuis la dernière lecture est repartie à neuf.
      for (const [name, w] of Object.entries(s.windows || {})) {
        const period = periodOf(name), renewed = !!w.reset && w.reset <= now;
        if (period) (o.periods = o.periods || {})[period] = renewed ? { remaining: 1, renewed } : { remaining: w.remaining, reset: w.reset };
      }
      for (const [name, w] of current) {
        const fam = limitFamily(name);
        if (fam) ((o.models = o.models || {})[fam] = o.models[fam] || {}).remaining = w.remaining;
      }
      const apart = Object.values(s.claudeWindows || {}).filter((w) => !w.reset || w.reset > now);
      if (apart.length) o.models = { ...o.models, claude: { remaining: Math.min(...apart.map((w) => w.remaining)) } };
      for (const [fam, m] of Object.entries(s.models || {})) {
        if (m.blockedUntil <= now) delete s.models[fam];
        else Object.assign(((o.models = o.models || {})[fam] = o.models[fam] || {}), { blocked: true, until: m.blockedUntil });
      }
      out[p] = o;
    }
    const sp = this.ollamaSpend(cfg.prices, cfg.resetDay);
    out.ollama.tokens = sp.total;
    // Une fois le vrai quota lu, l'estimation ne le remplace plus, même si la dernière lecture a vieilli.
    if (this.s('ollama').windows) return out;
    out.ollama.estimated = true;
    if (sp.complete && cfg.budget > 0) Object.assign(out.ollama, { usd: sp.usd, remaining: Math.max(0, 1 - sp.usd / cfg.budget) });
    return out;
  }
}
module.exports = { Quota, limitFamily };
