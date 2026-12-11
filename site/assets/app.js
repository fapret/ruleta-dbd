import {
  API_URL, loadData, iconUrl, perkName, charName, newProfile, normalizeConfig,
  profilePerks, perkState, normText, escapeHtml,
} from './common.js?v=__V__';

const $ = (id) => document.getElementById(id);
const TOKEN_KEY = 'ruleta-dbd:session';

const st = {
  token: localStorage.getItem(TOKEN_KEY),
  me: null,
  overlayKey: null,
  config: null,
  data: null,
  sel: null,
  perkRole: 'survivor',
  dirty: false,
};

// ---------- sesión ----------

function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get('session')) {
    st.token = h.get('session');
    localStorage.setItem(TOKEN_KEY, st.token);
  }
  if (h.get('error')) {
    $('login-error').textContent = h.get('error');
    $('login-error').hidden = false;
  }
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
}

async function api(path, opts = {}) {
  const r = await fetch(API_URL + path, {
    ...opts,
    headers: { ...(opts.headers || {}), Authorization: `Bearer ${st.token}` },
  });
  if (r.status === 401) {
    localStorage.removeItem(TOKEN_KEY);
    st.token = null;
    showLogin();
    throw new Error('Sesión expirada');
  }
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `Error ${r.status}`);
  return body;
}

function showLogin() {
  $('login').hidden = false;
  $('app').hidden = true;
  $('me').hidden = true;
  $('savebar').hidden = true;
  $('login-twitch').href = `${API_URL}/auth/twitch/login`;
  $('login-kick').href = `${API_URL}/auth/kick/login`;
}

async function main() {
  readHash();
  if (!st.token) return showLogin();
  try {
    const [me, data] = await Promise.all([api('/api/me'), loadData()]);
    st.me = me.user;
    st.accounts = me.accounts?.length ? me.accounts : [me.user];
    st.rewards = me.rewards || {};
    st.overlayKey = me.overlayKey;
    st.config = normalizeConfig(me.config);
    st.data = data;
  } catch (e) {
    if (st.token) { $('login-error').textContent = e.message; $('login-error').hidden = false; showLogin(); }
    return;
  }
  st.sel = st.config.profiles[0]?.id || null;
  renderAccounts();
  $('login').hidden = true;
  $('app').hidden = false;
  $('me').hidden = false;
  $('me-avatar').src = st.me.avatar || '';
  $('me-name').textContent = st.me.displayName || st.me.login;
  renderOverlay();
  renderSettings();
  renderAliases();
  renderRewards();
  renderProfiles();
}

// ---------- cuentas vinculadas ----------

const PROVIDER_NAME = { twitch: 'Twitch', kick: 'Kick' };

function renderAccounts() {
  const has = new Set(st.accounts.map((a) => a.provider));
  document.body.classList.toggle('has-twitch', has.has('twitch'));
  document.body.classList.toggle('has-kick', has.has('kick'));
  $('accounts').innerHTML = ['twitch', 'kick'].map((p) => {
    const a = st.accounts.find((x) => x.provider === p);
    if (a) {
      const rm = st.accounts.length > 1 ? `<button class="x" data-unlink="${p}" title="Desvincular ${PROVIDER_NAME[p]}">✕</button>` : '';
      return `<span class="acc ${p}">${PROVIDER_NAME[p]}: ${escapeHtml(a.displayName || a.login)}${rm}</span>`;
    }
    return `<button class="acc ${p} link" data-link="${p}">+ Vincular ${PROVIDER_NAME[p]}</button>`;
  }).join('');
}

$('accounts').onclick = async (e) => {
  const link = e.target.closest('[data-link]');
  const un = e.target.closest('[data-unlink]');
  try {
    if (link) {
      if (st.dirty && !confirm('Tenés cambios sin guardar que se van a perder. ¿Seguir?')) return;
      st.dirty = false;
      const { url } = await api(`/api/link/${link.dataset.link}`, { method: 'POST' });
      location.href = url;
    } else if (un) {
      const p = un.dataset.unlink;
      if (!confirm(`¿Desvincular tu cuenta de ${PROVIDER_NAME[p]}? El overlay va a dejar de leer ese chat.`)) return;
      await api(`/api/unlink/${p}`, { method: 'POST' });
      st.accounts = st.accounts.filter((a) => a.provider !== p);
      renderAccounts();
    }
  } catch (err) { alert(err.message); }
};

// ---------- overlay ----------

function overlayUrl() {
  return new URL(`overlay.html?key=${st.overlayKey}`, location.href).href;
}

function renderOverlay() {
  $('overlay-url').value = overlayUrl();
  $('preview').href = `${overlayUrl()}&debug=1`;
  $('url-roulette').value = `${overlayUrl()}&only=roulette`;
  $('url-build').value = `${overlayUrl()}&only=build`;
  $('url-counters').value = `${overlayUrl()}&only=counters`;
}

document.querySelectorAll('[data-copy]').forEach((b) => {
  b.onclick = async () => {
    await navigator.clipboard.writeText($(b.dataset.copy).value);
    b.textContent = '¡Copiada!';
    setTimeout(() => (b.textContent = 'Copiar'), 1500);
  };
});

$('copy-url').onclick = async () => {
  await navigator.clipboard.writeText(overlayUrl());
  $('copy-url').textContent = '¡Copiada!';
  setTimeout(() => ($('copy-url').textContent = 'Copiar'), 1500);
};

$('rotate-key').onclick = async () => {
  if (!confirm('La URL actual del overlay dejará de funcionar. ¿Generar una nueva?')) return;
  const r = await api('/api/overlay-key/rotate', { method: 'POST' });
  st.overlayKey = r.overlayKey;
  renderOverlay();
};

$('logout').onclick = async () => {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  localStorage.removeItem(TOKEN_KEY);
  st.token = null;
  showLogin();
};

// ---------- ajustes ----------

const SETTINGS = [
  ['s-perm', 'spinPermission', 'value'],
  ['s-secs', 'voteSeconds', 'number'],
  ['s-count', 'optionCount', 'number'],
  ['s-build', 'buildSize', 'number'],
  ['s-build-sep', 'buildSeparatorEvery', 'number'],
  ['s-repeat-groups', 'repeatAcrossGroups', 'checked'],
  ['s-rerollset-same', 'rerollSetAllowSame', 'checked'],
  ['s-counters', 'showCounters', 'checked'],
  ['s-escape-match', 'escapeAddsMatch', 'checked'],
  ['s-counters-pos', 'countersPosition', 'value'],
  ['s-showbuild', 'showBuild', 'checked'],
  ['s-notice-title', 'noticeTitle', 'value'],
];

function renderSettings() {
  for (const [id, key, kind] of SETTINGS) {
    const el = $(id);
    if (kind === 'checked') el.checked = !!st.config.settings[key];
    else el.value = st.config.settings[key] ?? '';
    el.oninput = el.onchange = () => {
      st.config.settings[key] = kind === 'checked' ? el.checked : kind === 'number' ? Number(el.value) : el.value.trim();
      markDirty();
    };
  }
}

// ---------- alias de comandos ----------

const ALIAS_LABELS = [
  ['spin', '!dbdRoullete', 'ej. !dr, !ruleta'],
  ['spinSet', '!dbdRoulleteSet', 'ej. !set'],
  ['vote', '!dbdVote', 'ej. !dvote, !v'],
  ['buy', '!dbdBuy', 'ej. !comprar'],
  ['reroll', '!dbdReroll', 'ej. !rr'],
  ['rerollSet', '!dbdRerollSet', 'ej. !rrset'],
  ['reset', '!dbdReset', ''],
  ['cancel', '!dbdCancel', ''],
  ['addMatch', '!dbdAddMatch', 'ej. !partida'],
  ['addEscape', '!dbdAddEscape', 'ej. !escape'],
  ['resetMatches', '!dbdResetMatches', ''],
];

function renderAliases() {
  const al = st.config.settings.commandAliases || {};
  $('aliases').innerHTML = ALIAS_LABELS.map(([k, cmd, ph]) =>
    `<label><code>${cmd}</code><input data-alias="${k}" value="${escapeHtml(al[k] || '')}" placeholder="${ph}"></label>`).join('');
}

$('aliases').oninput = (e) => {
  const k = e.target.dataset.alias;
  if (!k) return;
  st.config.settings.commandAliases = { ...(st.config.settings.commandAliases || {}), [k]: e.target.value };
  markDirty();
};

// ---------- recompensas de puntos de canal (opcional) ----------

const REWARD_FIELD = { twitch: ['twitchRewardId', 'id'], kick: ['kickRewardTitle', 'title'] };

function renderRewards() {
  for (const prov of ['twitch', 'kick']) {
    const sel = $(`rw-${prov}`);
    const msg = $(`rw-${prov}-msg`);
    const cache = st.rewards[prov];
    const [key, by] = REWARD_FIELD[prov];
    const current = st.config.settings[key] || '';
    // Solo sirven las recompensas que piden texto: ahí el chat escribe qué perk quiere.
    const all = Array.isArray(cache?.list) ? cache.list : [];
    const list = all.filter((r) => r.input);
    const opts = ['<option value="">Ninguna (sin compras con puntos)</option>'];
    for (const r of list) {
      const extra = [`${r.cost} pts`, r.enabled ? '' : 'desactivada'].filter(Boolean).join(' · ');
      opts.push(`<option value="${escapeHtml(r[by])}" ${r[by] === current ? 'selected' : ''}>${escapeHtml(r.title)} (${extra})</option>`);
    }
    // Valor guardado que no está en la lista (por ejemplo, antes de cargar las recompensas).
    if (current && !list.some((r) => r[by] === current)) {
      opts.push(`<option value="${escapeHtml(current)}" selected>${escapeHtml(prov === 'kick' ? current : 'Recompensa guardada')} (actual)</option>`);
    }
    sel.innerHTML = opts.join('');
    let text = '';
    if (!cache) text = 'Tocá "Cargar mis recompensas" para elegir la recompensa que el chat usa para comprar perks.';
    else if (!Array.isArray(cache.list)) text = cache.list?.error || 'No se pudieron leer las recompensas.';
    else if (!list.length) text = all.length
      ? 'Ninguna de tus recompensas pide texto al espectador. Creá una que lo pida y volvé a cargarlas.'
      : 'No tenés recompensas creadas. Creá una que pida texto al espectador y volvé a cargarlas.';
    msg.textContent = text;
  }
}

document.querySelectorAll('select[id^="rw-"]').forEach((sel) => {
  sel.onchange = () => {
    const prov = sel.id.slice(3);
    const [key, by] = REWARD_FIELD[prov];
    st.config.settings[key] = sel.value;
    const r = (st.rewards[prov]?.list || []).find((x) => x[by] === sel.value);
    if (r && !st.config.settings.noticeTitle) { st.config.settings.noticeTitle = r.title; $('s-notice-title').value = r.title; }
    markDirty();
    renderRewards();
  };
});

document.querySelectorAll('[data-load-rewards]').forEach((b) => {
  b.onclick = async () => {
    if (st.dirty && !confirm('Tenés cambios sin guardar que se van a perder. ¿Seguir?')) return;
    st.dirty = false;
    try {
      const { url } = await api(`/api/link/${b.dataset.loadRewards}?rewards=1`, { method: 'POST' });
      location.href = url;
    } catch (e) { alert(e.message); }
  };
});

// ---------- perfiles ----------

function profile() {
  return st.config.profiles.find((p) => p.id === st.sel) || null;
}

function renderProfiles() {
  const ps = st.config.profiles;
  const def = st.config.settings.defaultProfile || ps[0]?.id;
  $('profile-tabs').innerHTML = ps.map((p) =>
    `<button data-id="${p.id}" class="${p.id === st.sel ? 'on' : ''}">${escapeHtml(p.name)}${p.id === def ? ' ★' : ''}</button>`
  ).join('');
  $('profile-empty').hidden = ps.length > 0;
  $('editor').hidden = !profile();
  if (profile()) renderEditor();
}

$('profile-tabs').onclick = (e) => {
  const b = e.target.closest('button[data-id]');
  if (!b) return;
  st.sel = b.dataset.id;
  renderProfiles();
};

$('add-profile').onclick = () => {
  const base = st.config.profiles.length ? `perfil${st.config.profiles.length + 1}` : (st.me.login || 'principal');
  const p = newProfile(uniqueName(base.toLowerCase()));
  st.config.profiles.push(p);
  st.sel = p.id;
  markDirty();
  renderProfiles();
};

function uniqueName(name, skipId) {
  let n = name.replace(/\s+/g, '').slice(0, 25) || 'perfil';
  let i = 2;
  const taken = (x) => st.config.profiles.some((p) => p.id !== skipId && normText(p.name) === normText(x));
  while (taken(n)) n = `${name}${i++}`;
  return n;
}

$('p-name').oninput = () => {
  const p = profile();
  p.name = $('p-name').value.replace(/\s+/g, '');
  markDirty();
  renderTabsOnly();
};
$('p-name').onchange = () => {
  const p = profile();
  p.name = uniqueName(p.name || 'perfil', p.id);
  $('p-name').value = p.name;
  renderTabsOnly();
};
$('p-role').onchange = () => {
  profile().role = $('p-role').value;
  st.perkRole = profile().role;
  markDirty();
  renderEditor();
};
$('p-generic').onchange = () => {
  profile().includeGeneric = $('p-generic').checked;
  markDirty();
  renderPerks();
};
$('p-bits').oninput = () => { profile().bitsCost = Number($('p-bits').value); markDirty(); };
$('p-kicks').oninput = () => { profile().kicksCost = Number($('p-kicks').value); markDirty(); };

$('p-default').onclick = () => {
  st.config.settings.defaultProfile = profile().id;
  markDirty();
  renderProfiles();
};
$('p-dup').onclick = () => {
  const src = profile();
  const p = { ...structuredClone(src), id: crypto.randomUUID(), name: uniqueName(`${src.name}2`) };
  st.config.profiles.push(p);
  st.sel = p.id;
  markDirty();
  renderProfiles();
};
$('p-delete').onclick = () => {
  const p = profile();
  if (!confirm(`¿Borrar el perfil ${p.name}?`)) return;
  st.config.profiles = st.config.profiles.filter((x) => x.id !== p.id);
  if (st.config.settings.defaultProfile === p.id) st.config.settings.defaultProfile = null;
  st.sel = st.config.profiles[0]?.id || null;
  markDirty();
  renderProfiles();
};

function renderTabsOnly() {
  const p = profile();
  const b = $('profile-tabs').querySelector(`[data-id="${p.id}"]`);
  const def = st.config.settings.defaultProfile || st.config.profiles[0]?.id;
  if (b) b.textContent = p.name + (p.id === def ? ' ★' : '');
}

function renderEditor() {
  const p = profile();
  const def = st.config.settings.defaultProfile || st.config.profiles[0]?.id;
  $('p-name').value = p.name;
  $('p-role').value = p.role;
  $('p-generic').checked = p.includeGeneric !== false;
  $('p-bits').value = p.bitsCost;
  $('p-kicks').value = p.kicksCost;
  $('p-default').textContent = p.id === def ? '★ Perfil por defecto' : 'Usar por defecto';
  $('p-default').disabled = p.id === def;
  renderChars();
  renderPerks();
  renderBuyables();
}

// ---------- personajes ----------

function renderChars() {
  const p = profile();
  const q = normText($('char-search').value);
  const owned = new Set(p.characters);
  const groups = [['survivor', 'Supervivientes'], ['killer', 'Asesinos']];
  $('chars').innerHTML = groups.map(([role, label]) => {
    const list = st.data.characters
      .filter((c) => c.role === role && (!q || normText(charName(c) + ' ' + c.name).includes(q)))
      .sort((a, b) => charName(a).localeCompare(charName(b)));
    if (!list.length) return '';
    return `<div class="char-group"><h4>${label}</h4><div class="char-grid">${list.map((c) => {
      const url = iconUrl(c);
      return `<button class="char ${owned.has(c.id) ? 'on' : ''}" data-id="${c.id}" title="${escapeHtml(c.name)}">
        ${url ? `<img src="${url}" alt="" loading="lazy">` : '<span class="ph"></span>'}
        <span>${escapeHtml(charName(c))}</span></button>`;
    }).join('')}</div></div>`;
  }).join('');
  const n = p.characters.length;
  $('char-count').textContent = `(${n} de ${st.data.characters.length})`;
}

$('chars').onclick = (e) => {
  const b = e.target.closest('.char');
  if (!b) return;
  const p = profile();
  const id = b.dataset.id;
  p.characters = p.characters.includes(id) ? p.characters.filter((x) => x !== id) : [...p.characters, id];
  b.classList.toggle('on');
  $('char-count').textContent = `(${p.characters.length} de ${st.data.characters.length})`;
  markDirty();
  renderPerks();
};

$('char-search').oninput = renderChars;

document.querySelectorAll('[data-chars]').forEach((b) => {
  b.onclick = () => {
    const p = profile();
    const q = normText($('char-search').value);
    const visible = st.data.characters.filter((c) => !q || normText(charName(c) + ' ' + c.name).includes(q)).map((c) => c.id);
    const set = new Set(p.characters);
    for (const id of visible) b.dataset.chars === 'all' ? set.add(id) : set.delete(id);
    p.characters = [...set];
    markDirty();
    renderChars();
    renderPerks();
  };
});

// ---------- perks ----------

$('perk-role').onclick = (e) => {
  const b = e.target.closest('button[data-role]');
  if (!b) return;
  st.perkRole = b.dataset.role;
  renderPerks();
};
$('perk-search').oninput = () => renderPerks();
$('perk-filter').onchange = () => renderPerks();

function renderPerks() {
  const p = profile();
  document.querySelectorAll('#perk-role button').forEach((b) => b.classList.toggle('on', b.dataset.role === st.perkRole));
  const q = normText($('perk-search').value);
  const f = $('perk-filter').value;
  const buyable = new Set(p.buyable);
  const list = st.data.perks.filter((x) => {
    if (x.role !== st.perkRole) return false;
    if (q && !normText(`${x.name} ${x.nameEs || ''} ${charName(st.data.charById[x.character]) || ''}`).includes(q)) return false;
    const s = perkState(p, x);
    if (f === 'in' && !(s === 'auto' || s === 'extra')) return false;
    if (f === 'out' && (s === 'auto' || s === 'extra')) return false;
    if (f === 'buyable' && !buyable.has(x.id)) return false;
    return true;
  }).sort((a, b) => perkName(a).localeCompare(perkName(b)));
  $('perks').innerHTML = list.map((x) => {
    const s = perkState(p, x);
    const url = iconUrl(x);
    const owner = x.character === null ? 'Genérica' : charName(st.data.charById[x.character]);
    return `<div class="perk-card ${s}" data-id="${x.id}" title="${escapeHtml(x.name)}">
      <button class="perk-toggle">
        <span class="pk"><span class="dm"></span>${url ? `<img src="${url}" alt="" loading="lazy">` : ''}</span>
        <span class="pn">${escapeHtml(perkName(x))}</span>
        <span class="po">${escapeHtml(owner)}${s === 'extra' ? ' · agregada' : s === 'excluded' ? ' · quitada' : ''}</span>
      </button>
      <button class="buy ${buyable.has(x.id) ? 'on' : ''}" title="Comprable por el chat">$</button>
    </div>`;
  }).join('') || '<p class="muted">No hay perks con ese filtro.</p>';
  const counts = ['survivor', 'killer'].map((r) => profilePerks(p, r, st.data).length);
  $('perk-count').textContent = `(${counts[0]} de superviviente, ${counts[1]} de asesino disponibles)`;
}

$('perks').onclick = (e) => {
  const card = e.target.closest('.perk-card');
  if (!card) return;
  const p = profile();
  const id = card.dataset.id;
  const perk = st.data.perkById[id];
  if (e.target.closest('.buy')) {
    p.buyable = p.buyable.includes(id) ? p.buyable.filter((x) => x !== id) : [...p.buyable, id];
    renderBuyables();
  } else {
    const s = perkState(p, perk);
    const del = (arr) => arr.filter((x) => x !== id);
    if (s === 'auto') p.excludedPerks = [...p.excludedPerks, id];
    else if (s === 'excluded') p.excludedPerks = del(p.excludedPerks);
    else if (s === 'extra') p.extraPerks = del(p.extraPerks);
    else p.extraPerks = [...p.extraPerks, id];
  }
  markDirty();
  renderPerks();
};

// ---------- comprables ----------

function renderBuyables() {
  const p = profile();
  const items = p.buyable.map((id) => st.data.perkById[id]).filter(Boolean);
  $('buyables').innerHTML = items.length
    ? items.map((x) => `<div class="buyable" data-id="${x.id}">
        <span class="pk small"><span class="dm"></span>${iconUrl(x) ? `<img src="${iconUrl(x)}" alt="">` : ''}</span>
        <b>${escapeHtml(perkName(x))}</b>
        <input placeholder="Alias (opcional)" value="${escapeHtml(p.aliases?.[x.id] || '')}">
        <button class="ghost rm" title="Quitar">✕</button></div>`).join('')
    : '<p class="muted">Ninguna perk es comprable todavía. Marcalas con <b>$</b> en la lista de arriba.</p>';
}

$('buyables').oninput = (e) => {
  const row = e.target.closest('.buyable');
  if (!row || e.target.tagName !== 'INPUT') return;
  const p = profile();
  p.aliases = { ...(p.aliases || {}), [row.dataset.id]: e.target.value };
  markDirty();
};
$('buyables').onclick = (e) => {
  const row = e.target.closest('.buyable');
  if (!row || !e.target.closest('.rm')) return;
  const p = profile();
  p.buyable = p.buyable.filter((x) => x !== row.dataset.id);
  markDirty();
  renderBuyables();
  renderPerks();
};

// ---------- guardar ----------

function markDirty() {
  st.dirty = true;
  $('savebar').hidden = false;
  $('save-msg').textContent = 'Tenés cambios sin guardar';
  $('save').disabled = false;
}

$('save').onclick = async () => {
  $('save').disabled = true;
  $('save-msg').textContent = 'Guardando…';
  try {
    // Limpia alias de perks que ya no son comprables.
    for (const p of st.config.profiles) {
      p.aliases = Object.fromEntries(Object.entries(p.aliases || {}).filter(([k, v]) => p.buyable.includes(k) && v.trim()));
    }
    await api('/api/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(st.config) });
    st.dirty = false;
    $('save-msg').textContent = 'Guardado ✓ (el overlay se actualiza solo en menos de 30 s)';
    setTimeout(() => { if (!st.dirty) $('savebar').hidden = true; }, 2500);
  } catch (e) {
    $('save-msg').textContent = `No se pudo guardar: ${e.message}`;
    $('save').disabled = false;
  }
};

window.addEventListener('beforeunload', (e) => { if (st.dirty) e.preventDefault(); });

main();
