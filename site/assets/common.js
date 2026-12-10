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
