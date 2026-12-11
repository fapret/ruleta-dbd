// Código compartido entre la web de configuración y el overlay.

export const API_URL = (window.RULETA_API_URL || 'https://dbd-ruleta-api.fapret.com').replace(/\/$/, '');

export const ROLES = { survivor: 'Superviviente', killer: 'Asesino' };

let dataPromise = null;
export function loadData() {
  dataPromise ||= fetch(new URL('../data/dbd.json?v=__V__', import.meta.url)).then((r) => {
    if (!r.ok) throw new Error('No se pudieron cargar los datos de DBD');
    return r.json();
  }).then((d) => {
    d.perkById = Object.fromEntries(d.perks.map((p) => [p.id, p]));
    d.charById = Object.fromEntries(d.characters.map((c) => [c.id, c]));
    return d;
  });
  return dataPromise;
}

export function iconUrl(item) {
  return item?.icon ? new URL(`../data/${item.icon}`, import.meta.url).href : null;
}

export function perkName(p) {
  return p ? (p.nameEs || p.name) : '?';
}

export function charName(c) {
  return c ? (c.nameEs || c.name) : '?';
}

export function newProfile(name = 'principal') {
  return {
    id: crypto.randomUUID(),
    name,
    role: 'survivor',
    characters: [],
    includeGeneric: true,
    extraPerks: [],
    excludedPerks: [],
    buyable: [],
    aliases: {},
    bitsCost: 100,
    kicksCost: 100,
  };
}

export function defaultConfig() {
  return {
    settings: {
      spinPermission: 'mods', // 'mods' | 'everyone'
      voteSeconds: 45,
      optionCount: 4,
      defaultProfile: null,
      twitchRewardId: '',
      kickRewardTitle: '',
      noticeTitle: '',
      showBuild: true,
      buildSize: 4,
      buildSeparatorEvery: 0,
      repeatAcrossGroups: false,
      rerollSetAllowSame: true,
      showCounters: false,
      escapeAddsMatch: false,
      countersPosition: 'br', // tl | tr | bl | br
      commandAliases: {}, // { spin: '!dr, !ruleta', vote: '!dvote', ... }
    },
    profiles: [],
  };
}

export function normalizeConfig(cfg) {
  const base = defaultConfig();
  const out = { settings: { ...base.settings, ...(cfg?.settings || {}) }, profiles: [] };
  // Migración: antes había un título de aviso por plataforma (o se usaba el de la recompensa de Kick).
  const s = cfg?.settings || {};
  if (s.noticeTitle === undefined) {
    out.settings.noticeTitle = s.kickNoticeTitle || s.twitchRewardTitle || s.kickRewardTitle || '';
  }
  delete out.settings.kickNoticeTitle;
  delete out.settings.twitchRewardTitle;
  for (const p of cfg?.profiles || []) out.profiles.push({ ...newProfile(p.name), ...p });
  return out;
}

export function slug(s) {
  return (s || '').toString().trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, '');
}

/** Perks disponibles de un perfil para un rol. Devuelve ids. */
export function profilePerks(profile, role, data) {
  const owned = new Set(profile.characters || []);
  const excluded = new Set(profile.excludedPerks || []);
  const extra = new Set(profile.extraPerks || []);
  const out = [];
  for (const p of data.perks) {
    if (p.role !== role) continue;
    if (excluded.has(p.id)) continue;
    const auto = p.character === null ? profile.includeGeneric !== false : owned.has(p.character);
    if (auto || extra.has(p.id)) out.push(p.id);
  }
  return out;
}

/** Estado de una perk dentro de un perfil: 'auto' | 'extra' | 'excluded' | 'off'. */
export function perkState(profile, perk) {
  if ((profile.excludedPerks || []).includes(perk.id)) return 'excluded';
  if ((profile.extraPerks || []).includes(perk.id)) return 'extra';
  const auto = perk.character === null ? profile.includeGeneric !== false : (profile.characters || []).includes(perk.character);
  return auto ? 'auto' : 'off';
}

export function normText(s) {
  return (s || '')
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Busca qué perk comprable menciona un mensaje.
 * Compara contra nombre en inglés, en español y los alias del perfil.
 */
export function matchBuyable(text, profile, data) {
  const msg = ` ${normText(text)} `;
  if (!msg.trim()) return null;
  let best = null;
  for (const id of profile.buyable || []) {
    const p = data.perkById[id];
    if (!p) continue;
    const names = [p.name, p.nameEs, ...String(profile.aliases?.[id] || '').split(',')]
      .map(normText)
      .filter((n) => n.length >= 2);
    for (const n of names) {
      if (msg.includes(` ${n} `) && (!best || n.length > best.len)) best = { id, len: n.length };
    }
  }
  return best?.id || null;
}

export const COMMANDS = {
  spin: '!dbdroullete',
  spinSet: '!dbdroulleteset',
  vote: '!dbdvote',
  buy: '!dbdbuy',
  reroll: '!dbdreroll',
  rerollSet: '!dbdrerollset',
  reset: '!dbdreset',
  cancel: '!dbdcancel',
  addMatch: '!dbdaddmatch',
  addEscape: '!dbdaddescape',
  resetMatches: '!dbdresetmatches',
};

export function aliasList(value) {
  return String(value || '')
    .split(/[\s,]+/)
    .map((a) => a.trim().toLowerCase())
    .filter(Boolean)
    .map((a) => (a.startsWith('!') ? a : `!${a}`));
}

/**
 * Traduce un alias al comando original: "!dvote1" -> "!dbdvote 1", "!dr fapret" -> "!dbdroullete fapret".
 * También acepta el número pegado al comando original ("!dbdreroll5").
 */
export function canonicalCommand(text, aliases = {}) {
  const t = String(text || '').trim();
  const m = t.match(/^(\S+)(.*)$/s);
  if (!m) return t;
  const token = m[1].toLowerCase();
  const pairs = [];
  for (const [key, canon] of Object.entries(COMMANDS)) {
    pairs.push([canon, canon]);
    for (const a of aliasList(aliases[key])) pairs.push([a, canon]);
  }
  pairs.sort((a, b) => b[0].length - a[0].length);
  for (const [alias, canon] of pairs) {
    if (token === alias) return canon + m[2];
    if (token.startsWith(alias) && /^#?\d+$/.test(token.slice(alias.length))) return `${canon} ${token.slice(alias.length).replace('#', '')}${m[2]}`;
  }
  return t;
}

export function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
