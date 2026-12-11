import {
  API_URL, ROLES, loadData, iconUrl, perkName, normalizeConfig, profilePerks,
  matchBuyable, shuffle, slug, escapeHtml, newProfile, canonicalCommand,
} from './common.js?v=__V__';

const params = new URLSearchParams(location.search);
const KEY = params.get('key');
const DEMO = params.has('demo');
const DEBUG = params.has('debug') || DEMO;
const ONLY = params.get('only'); // 'roulette' | 'build' | 'counters' (se pueden combinar con coma)
const PARTS = ONLY ? new Set(ONLY.split(',').map((x) => x.trim())) : null;
const shows = (part) => !PARTS || PARTS.has(part);
// Las fuentes sin la ruleta no leen el chat: copian lo que guarda la fuente de la ruleta.
const MIRROR = !!PARTS && !PARTS.has('roulette');

const $ = (id) => document.getElementById(id);
const state = {
  data: null,
  user: null,
  config: normalizeConfig({}),
  currentProfileId: null,
  role: 'survivor',
  vote: null, // { options, votes: Map, endsAt, profile }
  spinning: false,
  build: [],
  counters: { matches: 0, escapes: 0 },
};

// ---------- arranque ----------

async function main() {
  if (!shows('roulette')) $('roulette').remove();
  if (!shows('build')) $('build').remove();
  if (!shows('counters')) $('counters').remove();
  if (DEBUG && !MIRROR) $('tester').hidden = false;

  state.data = await loadData();
  if (DEMO) {
    const p = newProfile('demo');
    p.characters = state.data.characters.map((c) => c.id);
    p.buyable = state.data.perks.slice(0, 40).map((x) => x.id);
    state.config = normalizeConfig({ settings: { spinPermission: 'everyone' }, profiles: [p] });
    state.user = { provider: params.get('kick') ? 'kick' : 'twitch', login: params.get('twitch') || params.get('kick') || '' };
    status('Modo demo');
    if (MIRROR) startMirror();
    else if (params.get('twitch')) connectTwitch(params.get('twitch'));
  } else {
    if (!KEY) return status('Falta ?key= en la URL del overlay. Copiala desde la web de configuración.', true);
    const info = await fetchConfig();
    if (!info) return;
    if (MIRROR) startMirror();
    else {
      // Con Twitch y Kick vinculados se leen los dos chats a la vez.
      const accounts = info.accounts?.length ? info.accounts : [state.user];
      const twitch = accounts.find((a) => a.provider === 'twitch');
      if (twitch) connectTwitch(twitch.login);
      if (accounts.some((a) => a.provider === 'kick')) pollKick(info.lastEventId || 0);
    }
    setInterval(fetchConfig, 30000);
  }
  loadBuild();
  renderBuild();
  loadCounters();
  renderCounters();
  if (!MIRROR && KEY && !DEMO) syncCountersFromServer();
}

function startMirror() {
  let last = JSON.stringify(state.build);
  const apply = (json) => {
    if (!json || json === last) return;
    const before = state.build.map((b) => JSON.stringify(b));
    last = json;
    try { state.build = JSON.parse(json); } catch { return; }
    localStorage.setItem(buildKey(), json);
    renderBuild(state.build.findIndex((b, i) => before[i] !== JSON.stringify(b)));
  };
  if (DEMO) {
    // En la demo no hay servidor: se sincroniza por localStorage (mismo navegador).
    window.addEventListener('storage', (e) => { if (e.key === buildKey()) apply(e.newValue); });
    setInterval(() => {
      apply(localStorage.getItem(buildKey()));
      try { applyCounters(JSON.parse(localStorage.getItem(countersKey()) || 'null')); } catch {}
    }, 1000);
    return;
  }
  const poll = async () => {
    try {
      const r = await fetch(`${API_URL}/api/overlay/${encodeURIComponent(KEY)}/build`, { cache: 'no-store' });
      if (r.ok) {
        const j = await r.json();
        apply(JSON.stringify(j.build));
        applyCounters(j.counters);
      }
    } catch (e) { log('build poll', e); }
    setTimeout(poll, 1500);
  };
  poll();
}

async function fetchConfig() {
  try {
    const r = await fetch(`${API_URL}/api/overlay/${encodeURIComponent(KEY)}`, { cache: 'no-store' });
    if (r.status === 404) { status('Clave de overlay inválida. Copiá la URL de nuevo desde la web.', true); return null; }
    if (!r.ok) throw new Error(r.status);
    const info = await r.json();
    state.user = info.user;
    state.config = normalizeConfig(info.config);
    if (state.data) { renderBuild(); renderCounters(); }
    if (!state.config.profiles.length) status('Todavía no creaste perfiles en la web de configuración.', true);
    else status('');
    return info;
  } catch (e) {
    status('No se pudo conectar con el servidor, reintentando…', true);
    return state.user ? { lastEventId: 0 } : null;
  }
}

function status(text, warn = false) {
  const el = $('status');
  el.textContent = text;
  el.className = warn ? 'warn' : '';
  el.hidden = !text || (!DEBUG && !warn);
}

function log(...a) { if (DEBUG) console.log('[ruleta]', ...a); }

// ---------- chat de Twitch (IRC anónimo) ----------

function parseIrc(line) {
  const msg = { tags: {}, prefix: '', command: '', params: [] };
  let rest = line;
  if (rest.startsWith('@')) {
    const i = rest.indexOf(' ');
    for (const kv of rest.slice(1, i).split(';')) {
      const [k, v = ''] = kv.split('=');
      msg.tags[k] = v.replace(/\\s/g, ' ').replace(/\\:/g, ';').replace(/\\\\/g, '\\');
    }
    rest = rest.slice(i + 1);
  }
  if (rest.startsWith(':')) {
    const i = rest.indexOf(' ');
    msg.prefix = rest.slice(1, i);
    rest = rest.slice(i + 1);
  }
  const t = rest.indexOf(' :');
  const head = t >= 0 ? rest.slice(0, t) : rest;
  const parts = head.split(' ').filter(Boolean);
  msg.command = parts.shift();
  msg.params = parts;
  if (t >= 0) msg.params.push(rest.slice(t + 2));
  return msg;
}

function connectTwitch(channel, attempt = 0) {
  channel = channel.toLowerCase().replace(/^#/, '');
  const ws = new WebSocket('wss://irc-ws.chat.twitch.tv:443');
  ws.onopen = () => {
    ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
    ws.send('PASS SCHMOOPIIE');
    ws.send(`NICK justinfan${Math.floor(10000 + Math.random() * 80000)}`);
    ws.send(`JOIN #${channel}`);
    attempt = 0;
    log('Twitch conectado a', channel);
  };
  ws.onmessage = (e) => {
    for (const line of String(e.data).split('\r\n')) {
      if (!line) continue;
      if (line.startsWith('PING')) { ws.send(line.replace('PING', 'PONG')); continue; }
      const m = parseIrc(line);
      if (m.command === 'RECONNECT') ws.close();
      if (m.command !== 'PRIVMSG') continue;
      const tags = m.tags;
      const badges = tags.badges || '';
      const user = tags['display-name'] || m.prefix.split('!')[0];
      const text = m.params[1] || '';
      const msg = {
        user,
        userId: tags['user-id'],
        text,
        broadcaster: badges.includes('broadcaster/'),
        mod: tags.mod === '1' || badges.includes('broadcaster/'),
      };
      if (tags.bits && Number(tags.bits) > 0) {
        onPurchase({ ...msg, text: text.replace(/\b[a-z]+\d+\b/gi, ' '), amount: Number(tags.bits), currency: 'bits' });
        continue;
      }
      if (tags['custom-reward-id']) {
        const rid = tags['custom-reward-id'];
        if (rid === state.config.settings.twitchRewardId) {
          onPurchase({ ...msg, amount: 0, currency: 'points' });
        } else if (DEBUG) {
          toast(`Canje con ID de recompensa: <b>${escapeHtml(rid)}</b>`, 'info', 20000);
        }
        continue;
      }
      onChat(msg);
    }
  };
  ws.onclose = () => {
    const wait = Math.min(30000, 1000 * 2 ** attempt);
    log('Twitch desconectado, reintento en', wait);
    setTimeout(() => connectTwitch(channel, attempt + 1), wait);
  };
}

// ---------- eventos de Kick (webhooks vía Worker) ----------

async function pollKick(after) {
  let last = after;
  for (;;) {
    try {
      const r = await fetch(`${API_URL}/api/overlay/${encodeURIComponent(KEY)}/events?after=${last}`, { cache: 'no-store' });
      if (r.ok) {
        const { events } = await r.json();
        for (const ev of events) {
          last = Math.max(last, ev.id);
          handleKickEvent(ev);
        }
      }
    } catch (e) { log('poll error', e); }
    await sleep(2000);
  }
}

function handleKickEvent(ev) {
  const d = ev.data;
  log('kick', ev.type, d);
  if (ev.type === 'chat.message.sent') onChat(d);
  else if (ev.type === 'kicks.gifted') onPurchase({ ...d, currency: 'kicks' });
  else if (ev.type === 'channel.reward.redemption.updated') {
    const want = slug(state.config.settings.kickRewardTitle);
    if (want && slug(d.rewardTitle) === want) onPurchase({ ...d, amount: 0, currency: 'points' });
    else if (DEBUG) toast(`Canje de recompensa: <b>${escapeHtml(d.rewardTitle)}</b>`, 'info', 15000);
  }
}

// ---------- comandos ----------

const ROLE_WORDS = {
  killer: 'killer', asesino: 'killer', k: 'killer', kill: 'killer',
  survivor: 'survivor', superviviente: 'survivor', sobreviviente: 'survivor', surv: 'survivor', s: 'survivor',
};

function findProfile(name) {
  const profiles = state.config.profiles;
  if (name) return profiles.find((p) => slug(p.name) === slug(name)) || null;
  return profiles.find((p) => p.id === state.config.settings.defaultProfile) || profiles[0] || null;
}

function currentProfile() {
  return state.config.profiles.find((p) => p.id === state.currentProfileId) || findProfile(null);
}

function onChat(msg) {
  const text = canonicalCommand(msg.text, state.config.settings.commandAliases);
  let m;
  if ((m = text.match(/^!dbd(?:roull?ete|roulette|ruleta|rulet[ae])(set)?\b\s*(.*)$/i))) {
    if (state.config.settings.spinPermission !== 'everyone' && !msg.mod) return;
    const args = m[2].split(/\s+/).filter(Boolean);
    let role = null, profileName = null;
    for (const a of args) {
      const r = ROLE_WORDS[a.toLowerCase()];
      if (r && !role) role = r; else if (!profileName) profileName = a;
    }
    if (m[1]) spinSet(profileName, role, msg.user); else spin(profileName, role, msg.user);
  } else if ((m = text.match(/^!dbdvot[eo]\s*#?(\d+)/i))) {
    vote(msg.userId || msg.user, Number(m[1]));
  } else if (/^!dbd(reset|limpiar)\b/i.test(text)) {
    if (!msg.mod) return;
    state.build = [];
    saveBuild();
    renderBuild();
    toast('Build reiniciada', 'info');
  } else if (/^!dbd(cancel|cancelar)\b/i.test(text)) {
    if (!msg.mod || !state.vote) return;
    endVote(true);
  } else if ((m = text.match(/^!dbdadd(match|escape)\b\s*([+-]?\d+)?/i))) {
    if (!msg.mod) return;
    const n = m[2] ? Number(m[2]) : 1;
    const key = m[1].toLowerCase() === 'match' ? 'matches' : 'escapes';
    state.counters[key] = Math.max(0, state.counters[key] + n);
    // Opcional: cada escape también cuenta como partida jugada.
    if (key === 'escapes' && state.config.settings.escapeAddsMatch) state.counters.matches = Math.max(0, state.counters.matches + n);
    saveCounters();
    renderCounters(key);
  } else if (/^!dbdresetmatches\b/i.test(text)) {
    if (!msg.mod) return;
    state.counters = { matches: 0, escapes: 0 };
    saveCounters();
    renderCounters();
    toast('Contadores reiniciados', 'info');
  } else if ((m = text.match(/^!dbdrerollset\b\s*#?(\d+)?/i))) {
    if (!msg.mod) return;
    rerollSet(m[1] ? Number(m[1]) : null, msg.user);
  } else if ((m = text.match(/^!dbdreroll\b\s*#?(\d+)?/i))) {
    if (!msg.mod) return;
    reroll(m[1] ? Number(m[1]) : null, msg.user);
  }
}

// Tira la ruleta de nuevo para un puesto de la build: el chat vota y la ganadora lo reemplaza.
// Sin número, es la última perk que salió (no necesariamente la del último puesto).
function reroll(position, by) {
  if (state.spinning || state.vote) return;
  if (!state.build.length) return toast('La build está vacía', 'warn');
  let index;
  if (position === null) {
    index = state.build.reduce((best, b, i) => ((b.at || 0) >= (state.build[best].at || 0) ? i : best), 0);
  } else {
    index = position - 1;
    if (index < 0 || index >= state.build.length) return toast(`No hay perk en el puesto ${position}`, 'warn');
  }
  const profile = currentProfile();
  if (!profile) return toast('No hay perfiles configurados', 'warn');
  const old = state.build[index];
  const role = state.data.perkById[old.perkId]?.role || state.role;
  // Respeta las reglas de repetición: toda la build, o solo el grupo de ese puesto. La perk actual tampoco vuelve a salir.
  let others = state.build;
  if (groupMode()) {
    const every = separatorEvery();
    const start = Math.floor(index / every) * every;
    others = state.build.slice(start, start + every);
  }
  const blocked = new Set(others.map((b) => b.perkId));
  spin(null, role, by, { profile, blocked, replaceIndex: index, replacing: old.perkId });
}

// Reroll de un grupo entero (el tramo entre separadores; sin separador, la build entera).
// Sin número, el grupo de la última perk que salió.
function rerollSet(groupNo, by) {
  if (state.spinning || state.vote) return;
  if (!state.build.length) return toast('La build está vacía', 'warn');
  const every = separatorEvery() || state.build.length;
  let g;
  if (groupNo === null) {
    const last = state.build.reduce((best, b, i) => ((b.at || 0) >= (state.build[best].at || 0) ? i : best), 0);
    g = Math.floor(last / every);
  } else {
    g = groupNo - 1;
    if (g < 0 || g * every >= state.build.length) return toast(`No hay set ${groupNo} en la build`, 'warn');
  }
  const profile = currentProfile();
  if (!profile) return toast('No hay perfiles configurados', 'warn');
  const start = g * every;
  const old = state.build.slice(start, start + every);
  const role = state.data.perkById[old[0].perkId]?.role || state.role;
  // Si no hay repetidas entre grupos, se evitan las del resto de la build. Las del set actual, según el ajuste.
  const allowSame = state.config.settings.rerollSetAllowSame !== false;
  const others = state.build.filter((_, i) => (!groupMode() && (i < start || i >= start + old.length)) || (!allowSame && i >= start && i < start + old.length));
  const blocked = new Set(others.map((b) => b.perkId));
  spinSet(null, role, by, { profile, blocked, size: old.length, replaceStart: start, replacing: old.map((b) => b.perkId) });
}

// ---------- ruleta y votación ----------

// opts.replaceIndex: la ganadora reemplaza ese puesto de la build (reroll). opts.blocked: perks a evitar.
async function spin(profileName, roleArg, by, opts = {}) {
  if (state.spinning || state.vote) return;
  const profile = opts.profile || findProfile(profileName);
  if (!profile) {
    toast(profileName ? `No existe el perfil <b>${escapeHtml(profileName)}</b>` : 'No hay perfiles configurados', 'warn');
    return;
  }
  const role = roleArg || profile.role || 'survivor';
  const blocked = opts.blocked || blockedPerks();
  let pool = profilePerks(profile, role, state.data).filter((id) => !blocked.has(id));
  const count = Math.max(1, Math.min(6, Number(state.config.settings.optionCount) || 4));
  if (pool.length < Math.min(2, count)) {
    toast(`El perfil <b>${escapeHtml(profile.name)}</b> no tiene perks suficientes de ${ROLES[role].toLowerCase()}`, 'warn');
    return;
  }
  const options = shuffle(pool).slice(0, count);
  state.currentProfileId = profile.id;
  state.role = role;
  state.spinning = true;

  const box = $('roulette');
  if (!box) { state.spinning = false; return; }
  box.hidden = false;
  box.classList.remove('done');
  const isReroll = opts.replaceIndex !== undefined;
  $('r-title').textContent = isReroll ? `Reroll del puesto ${opts.replaceIndex + 1}` : 'Ruleta de perks';
  $('r-sub').textContent = `Perfil ${profile.name} · ${ROLES[role]}`;
  $('r-hint').textContent = 'Girando…';
  $('r-timer-bar').style.transition = 'none';
  $('r-timer-bar').style.width = '100%';

  const slots = $('slots');
  slots.innerHTML = '';
  slots.classList.remove('sets');
  const reelLen = 18;
  const reels = options.map((finalId, i) => {
    const filler = shuffle(pool).slice(0, reelLen - 1);
    const strip = [...filler, finalId];
    const el = document.createElement('div');
    el.className = 'slot';
    el.innerHTML = `
      <div class="num">${i + 1}</div>
      <div class="window"><div class="strip">${strip.map((id) => perkIcon(id)).join('')}</div></div>
      <div class="name"></div>
      ${options.length > 1 ? '<div class="bar"><div class="fill"></div><span class="count">0</span></div>' : ''}`;
    slots.appendChild(el);
    return el;
  });

  await sleep(50);
  const stops = reels.map((el, i) => new Promise((resolve) => {
    const strip = el.querySelector('.strip');
    const dur = 1800 + i * 450;
    strip.style.transition = `transform ${dur}ms cubic-bezier(.12,.8,.18,1)`;
    strip.style.transform = `translateY(calc(-${reelLen - 1} * var(--cell)))`;
    setTimeout(() => {
      el.classList.add('stopped');
      el.querySelector('.name').textContent = perkName(state.data.perkById[options[i]]);
      resolve();
    }, dur + 50);
  }));
  await Promise.all(stops);

  state.spinning = false;
  // Con una sola opción no hay votación: la perk se asigna directo.
  if (options.length === 1) {
    state.vote = { options, votes: new Map(), profile, by, replaceIndex: opts.replaceIndex, replacing: opts.replacing, direct: true };
    endVote(false);
    return;
  }
  const secs = Math.max(10, Number(state.config.settings.voteSeconds) || 45);
  state.vote = { options, votes: new Map(), endsAt: Date.now() + secs * 1000, profile, by, replaceIndex: opts.replaceIndex, replacing: opts.replacing };
  $('r-title').textContent = isReroll ? `¡Votá el reemplazo del puesto ${opts.replaceIndex + 1}!` : '¡Votá tu perk!';
  $('r-hint').innerHTML = `Escribí <b>!dbdVote 1</b> a <b>!dbdVote ${options.length}</b> en el chat`;
  const bar = $('r-timer-bar');
  bar.style.transition = 'none';
  bar.style.width = '100%';
  requestAnimationFrame(() => requestAnimationFrame(() => {
    bar.style.transition = `width ${secs}s linear`;
    bar.style.width = '0%';
  }));
  state.vote.timer = setTimeout(() => endVote(false), secs * 1000);
}

// ---------- ruleta de sets (!dbdRoulleteSet) ----------

// Tamaño del set: lo que hay entre separadores; sin separador, la build entera.
function setSize() {
  const size = Math.max(1, Number(state.config.settings.buildSize) || 4);
  return Math.min(separatorEvery() || size, size);
}

// Perks que el set no puede repetir: en modo grupos ninguna (el set es un grupo nuevo);
// si no, las que van a seguir en la build después de agregar el set.
function blockedForSet(n) {
  if (groupMode()) return new Set();
  const size = Math.max(1, Number(state.config.settings.buildSize) || 4);
  const drop = Math.max(0, state.build.length + n - size);
  return new Set(state.build.slice(drop).map((b) => b.perkId));
}

// Arma `count` sets de `n` perks sin repetir dentro de cada set; entre sets se evita repetir mientras alcancen.
function makeSets(pool, count, n) {
  const sets = [];
  let bag = shuffle(pool);
  for (let k = 0; k < count; k++) {
    if (bag.length < n) bag = shuffle(pool);
    sets.push(bag.splice(0, n));
  }
  return sets;
}

async function spinSet(profileName, roleArg, by, opts = {}) {
  if (state.spinning || state.vote) return;
  const profile = opts.profile || findProfile(profileName);
  if (!profile) {
    toast(profileName ? `No existe el perfil <b>${escapeHtml(profileName)}</b>` : 'No hay perfiles configurados', 'warn');
    return;
  }
  const role = roleArg || profile.role || 'survivor';
  const n = opts.size || setSize();
  const blocked = opts.blocked || blockedForSet(n);
  let pool = profilePerks(profile, role, state.data).filter((id) => !blocked.has(id));
  if (pool.length < n) pool = profilePerks(profile, role, state.data);
  if (pool.length < n) {
    toast(`El perfil <b>${escapeHtml(profile.name)}</b> no tiene ${n} perks de ${ROLES[role].toLowerCase()} para armar un set`, 'warn');
    return;
  }
  const count = Math.max(1, Math.min(6, Number(state.config.settings.optionCount) || 4));
  const sets = makeSets(pool, count, n);
  state.currentProfileId = profile.id;
  state.role = role;
  state.spinning = true;

  const box = $('roulette');
  if (!box) { state.spinning = false; return; }
  box.hidden = false;
  box.classList.remove('done');
  const isReroll = opts.replaceStart !== undefined;
  const groupNo = isReroll ? Math.floor(opts.replaceStart / (separatorEvery() || 1)) + 1 : 0;
  $('r-title').textContent = isReroll ? `Reroll del set ${groupNo}` : 'Ruleta de sets';
  $('r-sub').textContent = `Perfil ${profile.name} · ${ROLES[role]} · sets de ${n}`;
  $('r-hint').textContent = 'Girando…';
  $('r-timer-bar').style.transition = 'none';
  $('r-timer-bar').style.width = '100%';

  const slots = $('slots');
  slots.innerHTML = '';
  slots.classList.add('sets');
  const reelLen = 14;
  const cards = sets.map((set, i) => {
    const el = document.createElement('div');
    el.className = 'slot set';
    el.innerHTML = `
      <div class="num">${i + 1}</div>
      <div class="reels">${set.map((finalId) => {
        const strip = [...shuffle(pool).slice(0, reelLen - 1), finalId];
        return `<div class="window"><div class="strip">${strip.map((id) => perkIcon(id)).join('')}</div></div>`;
      }).join('')}</div>
      <div class="names"></div>
      ${sets.length > 1 ? '<div class="bar"><div class="fill"></div><span class="count">0</span></div>' : ''}`;
    slots.appendChild(el);
    return el;
  });

  await sleep(50);
  await Promise.all(cards.map((el, i) => new Promise((resolve) => {
    const dur = 1600 + i * 350;
    el.querySelectorAll('.strip').forEach((strip, j) => {
      strip.style.transition = `transform ${dur + j * 120}ms cubic-bezier(.12,.8,.18,1)`;
      strip.style.transform = `translateY(calc(-${reelLen - 1} * var(--cell)))`;
    });
    setTimeout(() => {
      el.classList.add('stopped');
      el.querySelector('.names').innerHTML = sets[i].map((id) => `<span>${escapeHtml(perkName(state.data.perkById[id]))}</span>`).join('');
      resolve();
    }, dur + (n - 1) * 120 + 50);
  })));

  state.spinning = false;
  const v = { options: sets.map((s) => s[0]), sets, votes: new Map(), profile, by, replaceStart: opts.replaceStart, replacing: opts.replacing, groupNo };
  if (sets.length === 1) {
    state.vote = { ...v, direct: true };
    endVote(false);
    return;
  }
  const secs = Math.max(10, Number(state.config.settings.voteSeconds) || 45);
  state.vote = { ...v, endsAt: Date.now() + secs * 1000 };
  $('r-title').textContent = isReroll ? `¡Votá el reemplazo del set ${groupNo}!` : '¡Votá tu set!';
  $('r-hint').innerHTML = `Escribí <b>!dbdVote 1</b> a <b>!dbdVote ${sets.length}</b> en el chat`;
  const bar = $('r-timer-bar');
  bar.style.transition = 'none';
  bar.style.width = '100%';
  requestAnimationFrame(() => requestAnimationFrame(() => {
    bar.style.transition = `width ${secs}s linear`;
    bar.style.width = '0%';
  }));
  state.vote.timer = setTimeout(() => endVote(false), secs * 1000);
}

function endSetVote(v, win, max, tied, box) {
  box.classList.add('done');
  $('r-timer-bar').style.transition = 'width .4s';
  $('r-timer-bar').style.width = '0%';
  $('r-title').textContent = v.direct ? 'Salió este set' : `Ganó el set ${win + 1}`;
  $('r-hint').textContent = v.direct ? 'Agregado a la build'
    : max ? `${max} voto${max === 1 ? '' : 's'}${tied.length > 1 ? ' (desempate al azar)' : ''}` : 'Nadie votó: elegido al azar';
  const start = v.replaceStart;
  const same = start !== undefined && v.replacing.every((id, i) => state.build[start + i]?.perkId === id);
  if (same) {
    // Reroll: si el grupo sigue igual, se reemplaza entero; si la build cambió mientras tanto, se agrega como set nuevo.
    const at = Date.now();
    state.build.splice(start, v.replacing.length, ...v.sets[win].map((perkId, i) => ({ perkId, how: 'reroll', at: at + i })));
    if (v.direct) $('r-hint').textContent = `Reemplaza el set ${v.groupNo}`;
    saveBuild();
    renderBuild(-1, start);
    const end = start + v.sets[win].length;
    [...document.querySelectorAll('#build-slots .b-slot')].forEach((el, i) => { if (i >= end) el.classList.remove('flash'); });
  } else {
    addSetToBuild(v.sets[win], v.direct ? 'spin' : 'vote');
  }
  setTimeout(() => { if (!state.vote && !state.spinning) box.hidden = true; }, 9000);
}

// Agrega el set entero. Con separadores ocupa el grupo que se está llenando (si estaba a medias, lo reemplaza);
// sin separador reemplaza la build.
function addSetToBuild(perks, how) {
  const at = Date.now();
  const items = perks.map((perkId, i) => ({ perkId, how, at: at + i }));
  const size = Math.max(1, Number(state.config.settings.buildSize) || 4);
  const every = separatorEvery();
  let start;
  if (every) {
    const keep = state.build.slice(0, currentGroupStart());
    const ids = new Set(items.map((b) => b.perkId));
    state.build = (groupMode() ? keep : keep.filter((b) => !ids.has(b.perkId))).concat(items);
    // Si no entra: en modo grupos se borran grupos viejos enteros; si no, las perks más viejas.
    if (groupMode()) while (state.build.length > size) state.build.splice(0, Math.min(every, state.build.length - items.length));
    else if (state.build.length > size) state.build.splice(0, state.build.length - size);
    start = state.build.length - items.length;
  } else {
    state.build = items.slice(0, size);
    start = 0;
  }
  saveBuild();
  renderBuild(-1, start);
}

function vote(voter, n) {
  const v = state.vote;
  if (!v || !voter || n < 1 || n > v.options.length) return;
  v.votes.set(String(voter), n - 1);
  renderVotes();
}

function tally(v = state.vote) {
  const counts = v.options.map(() => 0);
  for (const i of v.votes.values()) counts[i]++;
  return counts;
}

function renderVotes() {
  const counts = tally();
  const total = counts.reduce((a, b) => a + b, 0) || 1;
  [...$('slots').children].forEach((el, i) => {
    el.querySelector('.fill').style.width = `${(counts[i] / total) * 100}%`;
    el.querySelector('.count').textContent = counts[i];
  });
}

function endVote(cancelled) {
  const v = state.vote;
  if (!v) return;
  clearTimeout(v.timer);
  state.vote = null;
  const box = $('roulette');
  if (cancelled) {
    box.hidden = true;
    toast('Ruleta cancelada', 'info');
    return;
  }
  const counts = tally(v);
  const max = Math.max(...counts);
  const tied = counts.map((c, i) => (c === max ? i : -1)).filter((i) => i >= 0);
  const win = tied[Math.floor(Math.random() * tied.length)];
  const perkId = v.options[win];
  const idx = v.replaceIndex;
  [...$('slots').children].forEach((el, i) => el.classList.toggle(i === win ? 'winner' : 'loser', true));
  if (v.sets) return endSetVote(v, win, max, tied, box);
  box.classList.add('done');
  $('r-timer-bar').style.transition = 'width .4s';
  $('r-timer-bar').style.width = '0%';
  $('r-title').textContent = `${v.direct ? 'Salió' : 'Ganó'}: ${perkName(state.data.perkById[perkId])}`;
  $('r-hint').textContent = v.direct ? (idx === undefined ? 'Agregada a la build' : `Reemplaza el puesto ${idx + 1}`) : max ? `${max} voto${max === 1 ? '' : 's'}${tied.length > 1 ? ' (desempate al azar)' : ''}` : 'Nadie votó: elegida al azar';
  // Reroll: si la perk de ese puesto sigue ahí, se reemplaza; si la build cambió mientras tanto, se agrega.
  if (idx !== undefined && state.build[idx]?.perkId === v.replacing) {
    state.build[idx] = { perkId, how: 'reroll', at: Date.now() };
    saveBuild();
    renderBuild(idx);
  } else {
    addToBuild({ perkId, how: v.direct ? 'spin' : 'vote' });
  }
  setTimeout(() => { if (!state.vote && !state.spinning) box.hidden = true; }, 9000);
}

// ---------- compras (Bits, Kicks, puntos de canal) ----------

const CURRENCY = { bits: 'Bits', kicks: 'Kicks', points: 'puntos de canal' };

function onPurchase(p) {
  const profile = currentProfile();
  if (!profile || !(profile.buyable || []).length) return;
  const canon = canonicalCommand(p.text, state.config.settings.commandAliases);
  const text = canon.replace(/^!dbd(buy|comprar)\b/i, '');
  const perkId = matchBuyable(text, profile, state.data);
  if (!perkId) {
    if (/^!dbd(buy|comprar)/i.test(canon)) toast(`${escapeHtml(p.user)}: no encontré esa perk en las comprables`, 'warn');
    return;
  }
  const cost = p.currency === 'bits' ? Number(profile.bitsCost) || 0 : p.currency === 'kicks' ? Number(profile.kicksCost) || 0 : 0;
  if (p.amount < cost) {
    toast(`${escapeHtml(p.user)}: hacen falta ${cost} ${CURRENCY[p.currency]} para comprar una perk`, 'warn');
    return;
  }
  const perk = state.data.perkById[perkId];
  const said = (p.text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const s = state.config.settings;
  const title = s.noticeTitle || 'Compra de perk';
  toast(`${perkIcon(perkId)}<div><span class="t-title">${escapeHtml(title)}</span><b>${escapeHtml(p.user)}</b> compró <b>${escapeHtml(perkName(perk))}</b><small>${p.amount ? `${p.amount} ` : ''}${CURRENCY[p.currency]}</small>${said ? `<q>${escapeHtml(said)}</q>` : ''}</div>`, 'buy', said ? 12000 : 9000);
  addToBuild({ perkId, how: p.currency, by: p.user });
}

// ---------- contadores de partidas y escapes ----------

function countersKey() { return `ruleta-dbd:counters:${KEY || 'demo'}`; }

function loadCounters() {
  try { state.counters = { matches: 0, escapes: 0, ...JSON.parse(localStorage.getItem(countersKey()) || '{}') }; } catch {}
}

function saveCounters() {
  localStorage.setItem(countersKey(), JSON.stringify(state.counters));
  if (KEY && !DEMO) {
    fetch(`${API_URL}/api/overlay/${encodeURIComponent(KEY)}/build`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ counters: state.counters }),
    }).catch((e) => log('counters sync', e));
  }
}

// Al abrir la fuente de la ruleta se toman los contadores del servidor (por si se perdió el localStorage).
async function syncCountersFromServer() {
  try {
    const r = await fetch(`${API_URL}/api/overlay/${encodeURIComponent(KEY)}/build`, { cache: 'no-store' });
    if (r.ok) applyCounters((await r.json()).counters);
  } catch (e) { log('counters load', e); }
}

function applyCounters(c) {
  if (!c) return;
  const changed = ['matches', 'escapes'].find((k) => (c[k] || 0) !== state.counters[k]);
  if (!changed) return;
  state.counters = { matches: c.matches || 0, escapes: c.escapes || 0 };
  localStorage.setItem(countersKey(), JSON.stringify(state.counters));
  renderCounters(changed);
}

function renderCounters(flash) {
  const box = $('counters');
  if (!box) return;
  box.hidden = !state.config.settings.showCounters;
  const { matches, escapes } = state.counters;
  const pct = matches ? Math.round((escapes / matches) * 100) : 0;
  $('c-matches').textContent = matches;
  $('c-escapes').textContent = escapes;
  $('c-rate').textContent = matches ? `${pct}%` : '–';
  layoutCounters();
  for (const [k, id] of [['matches', 'c-matches'], ['escapes', 'c-escapes']]) {
    const el = $(id).parentElement;
    el.classList.remove('flash');
    if (flash === k) { void el.offsetWidth; el.classList.add('flash'); }
  }
}

// Ubica los contadores en la esquina elegida. Abajo, si la build ocupa esa zona, se suben por encima.
// Arriba a la derecha, los avisos bajan para no quedar tapados.
function layoutCounters() {
  const box = $('counters');
  const toasts = $('toasts');
  if (toasts) toasts.style.top = '';
  if (!box || box.hidden) return;
  const pos = ['tl', 'tr', 'bl', 'br'].includes(state.config.settings.countersPosition) ? state.config.settings.countersPosition : 'br';
  const M = 24;
  box.style.top = box.style.bottom = box.style.left = box.style.right = 'auto';
  box.style[pos[0] === 't' ? 'top' : 'bottom'] = `${M}px`;
  box.style[pos[1] === 'l' ? 'left' : 'right'] = `${M}px`;
  const c = box.getBoundingClientRect();
  if (pos[0] === 'b') {
    const build = $('build');
    if (build && !build.hidden) {
      const b = build.getBoundingClientRect();
      const overlapsX = b.left < c.right && b.right > c.left;
      if (overlapsX) box.style.bottom = `${window.innerHeight - b.top + 12}px`;
    }
  } else if (pos === 'tr' && toasts) {
    toasts.style.top = `${c.bottom + 12}px`;
  }
}
window.addEventListener('resize', () => layoutCounters());

// ---------- build ----------

function buildKey() { return `ruleta-dbd:build:${KEY || 'demo'}`; }

function loadBuild() {
  try { state.build = JSON.parse(localStorage.getItem(buildKey()) || '[]'); } catch { state.build = []; }
}

function saveBuild() {
  localStorage.setItem(buildKey(), JSON.stringify(state.build));
  // Las fuentes de OBS no siempre comparten almacenamiento: la build también va al servidor.
  if (KEY && !DEMO) {
    fetch(`${API_URL}/api/overlay/${encodeURIComponent(KEY)}/build`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ build: state.build }),
    }).catch((e) => log('build sync', e));
  }
}

function separatorEvery() {
  return Math.max(0, Math.floor(Number(state.config.settings.buildSeparatorEvery) || 0));
}

// Con "perks repetidas entre grupos", cada tramo entre separadores es una build aparte (ej. un jugador).
function groupMode() {
  return !!state.config.settings.repeatAcrossGroups && separatorEvery() > 0;
}

// Índice donde empieza el grupo que se está llenando ahora.
function currentGroupStart() {
  const every = separatorEvery();
  return Math.floor(state.build.length / every) * every;
}

// Perks que no pueden volver a salir: las de toda la build, o solo las del grupo actual.
function blockedPerks() {
  const items = groupMode() ? state.build.slice(currentGroupStart()) : state.build;
  return new Set(items.map((b) => b.perkId));
}

function addToBuild(item) {
  item = { ...item, at: Date.now() };
  const size = Math.max(1, Number(state.config.settings.buildSize) || 4);
  let index;
  if (groupMode()) {
    const start = currentGroupStart();
    const dup = state.build.findIndex((b, i) => i >= start && b.perkId === item.perkId);
    if (dup >= 0) {
      // Ya está en el grupo actual: solo se actualiza quién la consiguió.
      state.build[dup] = item;
      index = dup;
    } else {
      state.build.push(item);
      // Si se llena, se borra el grupo más viejo entero para que no se corran los separadores.
      const every = separatorEvery();
      while (state.build.length > size) state.build.splice(0, Math.min(every, state.build.length - 1));
      index = state.build.length - 1;
    }
  } else {
    state.build = state.build.filter((b) => b.perkId !== item.perkId);
    state.build.push(item);
    while (state.build.length > size) state.build.shift();
    index = state.build.length - 1;
  }
  saveBuild();
  renderBuild(index);
}

function renderBuild(flashIndex = -1, flashFrom = Infinity) {
  const box = $('build');
  if (!box) return;
  box.hidden = state.config.settings.showBuild === false || !state.build.length;
  const every = separatorEvery();
  $('build-slots').innerHTML = state.build.map((b, i) => {
    const p = state.data.perkById[b.perkId];
    const sep = every && i > 0 && i % every === 0 ? '<div class="b-sep"></div>' : '';
    const tag = b.how === 'vote' ? 'Votada' : b.how === 'spin' ? 'Ruleta' : b.how === 'reroll' ? 'Reroll' : `Comprada${b.by ? ` · ${escapeHtml(b.by)}` : ''}`;
    return `${sep}<div class="b-slot ${!['vote', 'reroll', 'spin'].includes(b.how) ? 'bought' : ''} ${i === flashIndex || i >= flashFrom ? 'flash' : ''}">
      ${perkIcon(b.perkId)}<div class="b-name">${escapeHtml(perkName(p))}</div><div class="b-tag">${tag}</div></div>`;
  }).join('');
  layoutCounters();
}

// ---------- utilidades de UI ----------

function perkIcon(id) {
  const p = state.data.perkById[id];
  const url = iconUrl(p);
  return `<div class="perk"><div class="diamond"></div>${url ? `<img src="${url}" alt="">` : `<span class="noicon">${escapeHtml((perkName(p) || '?')[0])}</span>`}</div>`;
}

function toast(html, kind = 'info', ms = 6000) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.innerHTML = html;
  $('toasts').appendChild(el);
  setTimeout(() => el.classList.add('out'), ms);
  setTimeout(() => el.remove(), ms + 600);
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// Probador manual (?debug=1 o ?demo=1)
$('tester').addEventListener('submit', (e) => {
  e.preventDefault();
  const user = $('tester-user').value || 'tester';
  const text = $('tester-text').value;
  const amount = Number($('tester-amount').value || 0);
  if (amount > 0) onPurchase({ user, text, amount, currency: state.user?.provider === 'kick' ? 'kicks' : 'bits' });
  else onChat({ user, userId: user, text, mod: true, broadcaster: true });
  $('tester-text').value = '';
});

// Para pruebas automáticas.
window.__ruleta = { state, onChat, onPurchase, endVote, reroll, spinSet, rerollSet };

main().catch((e) => { console.error(e); status(`Error: ${e.message}`, true); });
