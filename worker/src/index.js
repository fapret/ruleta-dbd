// Worker de la Ruleta DBD: login con Twitch/Kick, perfiles y relay de webhooks de Kick.

const SESSION_DAYS = 30;
const MAX_CONFIG_BYTES = 256 * 1024;
const EVENT_TTL_MS = 10 * 60 * 1000;
const KICK_EVENTS = ['chat.message.sent', 'kicks.gifted', 'channel.reward.redemption.updated'];

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return cors(new Response(null, { status: 204 }));
    try {
      return cors(await route(request, env, ctx));
    } catch (err) {
      console.error(err);
      const status = err.status || 500;
      return cors(json({ error: err.expose ? err.message : 'Error interno' }, status));
    }
  },
  async scheduled(_event, env) {
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare('DELETE FROM events WHERE created_at < ?').bind(now - EVENT_TTL_MS),
      env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
      env.DB.prepare('DELETE FROM oauth_states WHERE created_at < ?').bind(now - 15 * 60 * 1000),
    ]);
  },
};

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const p = url.pathname.replace(/\/+$/, '') || '/';
  const m = request.method;

  if (p === '/') return json({ ok: true, name: 'ruleta-dbd-api' });

  let r;
  if ((r = p.match(/^\/auth\/(twitch|kick)\/login$/)) && m === 'GET') return authLogin(r[1], url, env);
  if ((r = p.match(/^\/auth\/(twitch|kick)\/callback$/)) && m === 'GET') return authCallback(r[1], url, env, ctx);

  if (p === '/api/me' && m === 'GET') return getMe(request, env);
  if (p === '/api/config' && m === 'PUT') return putConfig(request, env);
  if (p === '/api/overlay-key/rotate' && m === 'POST') return rotateKey(request, env);
  if (p === '/api/logout' && m === 'POST') return logout(request, env);
  if ((r = p.match(/^\/api\/link\/(twitch|kick)$/)) && m === 'POST') return startLink(r[1], request, url, env);
  if ((r = p.match(/^\/api\/unlink\/(twitch|kick)$/)) && m === 'POST') return unlink(r[1], request, env);

  if ((r = p.match(/^\/api\/overlay\/([A-Za-z0-9_-]{10,64})$/)) && m === 'GET') return overlayConfig(r[1], env);
  if ((r = p.match(/^\/api\/overlay\/([A-Za-z0-9_-]{10,64})\/events$/)) && m === 'GET') return overlayEvents(r[1], url, env);
  if ((r = p.match(/^\/api\/overlay\/([A-Za-z0-9_-]{10,64})\/build$/)) && m === 'GET') return getBuild(r[1], env);
  if ((r = p.match(/^\/api\/overlay\/([A-Za-z0-9_-]{10,64})\/build$/)) && m === 'PUT') return putBuild(r[1], request, env);

  if (p === '/webhooks/kick' && m === 'POST') return kickWebhook(request, env);

  return json({ error: 'No encontrado' }, 404);
}

// ---------- utilidades ----------

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}

function cors(res) {
  const h = new Headers(res.headers);
  h.set('Access-Control-Allow-Origin', '*');
  h.set('Access-Control-Allow-Methods', 'GET,POST,PUT,OPTIONS');
  h.set('Access-Control-Allow-Headers', 'Authorization,Content-Type');
  h.set('Access-Control-Max-Age', '86400');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  e.expose = true;
  return e;
}

function b64url(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomToken(n = 32) {
  return b64url(crypto.getRandomValues(new Uint8Array(n)));
}

async function sha256(text) {
  return b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

function redirect(location) {
  return new Response(null, { status: 302, headers: { Location: location } });
}

function siteRedirect(env, hash) {
  return redirect(`${env.SITE_URL}/#${new URLSearchParams(hash)}`);
}

function callbackUrl(provider, url) {
  return `${url.origin}/auth/${provider}/callback`;
}

// ---------- OAuth ----------

async function authLogin(provider, url, env) {
  return redirect(await authorizeUrl(provider, url, env));
}

async function authorizeUrl(provider, url, env, linkUserId = null, withRewards = false) {
  const state = randomToken(24);
  let verifier = null;
  const redirectUri = callbackUrl(provider, url);
  let target;

  if (provider === 'twitch') {
    if (!env.TWITCH_CLIENT_ID) throw httpError(500, 'Falta configurar TWITCH_CLIENT_ID');
    target = new URL('https://id.twitch.tv/oauth2/authorize');
    target.search = new URLSearchParams({
      client_id: env.TWITCH_CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: withRewards ? 'channel:read:redemptions' : '',
      state,
      force_verify: 'false',
    });
  } else {
    if (!env.KICK_CLIENT_ID) throw httpError(500, 'Falta configurar KICK_CLIENT_ID');
    verifier = randomToken(48);
    const challenge = await sha256(verifier);
    target = new URL('https://id.kick.com/oauth/authorize');
    target.search = new URLSearchParams({
      client_id: env.KICK_CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'user:read channel:read channel:rewards:read events:subscribe kicks:read',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
    });
  }

  await env.DB.prepare('INSERT INTO oauth_states (state, provider, verifier, created_at) VALUES (?, ?, ?, ?)')
    .bind(state, provider, verifier, Date.now())
    .run();
  if (linkUserId) await env.DB.prepare('INSERT INTO oauth_link (state, user_id) VALUES (?, ?)').bind(state, linkUserId).run();
  return target.toString();
}

async function authCallback(provider, url, env, ctx) {
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (url.searchParams.get('error') || !code || !state) {
    return siteRedirect(env, { error: url.searchParams.get('error_description') || url.searchParams.get('error') || 'Login cancelado' });
  }
  const row = await env.DB.prepare('SELECT * FROM oauth_states WHERE state = ? AND provider = ?').bind(state, provider).first();
  await env.DB.prepare('DELETE FROM oauth_states WHERE state = ?').bind(state).run();
  if (!row || Date.now() - row.created_at > 15 * 60 * 1000) return siteRedirect(env, { error: 'Login expirado, probá de nuevo' });

  const redirectUri = callbackUrl(provider, url);
  let profile;
  try {
    profile = provider === 'twitch'
      ? await twitchProfile(code, redirectUri, env)
      : await kickProfile(code, redirectUri, row.verifier, env, ctx);
  } catch (err) {
    console.error('oauth', provider, err);
    return siteRedirect(env, { error: `No se pudo iniciar sesión con ${provider}` });
  }

  const now = Date.now();
  const pid = String(profile.id);
  const linkRow = await env.DB.prepare('SELECT user_id FROM oauth_link WHERE state = ?').bind(state).first();
  if (linkRow) await env.DB.prepare('DELETE FROM oauth_link WHERE state = ?').bind(state).run();
  const existing = await env.DB.prepare('SELECT user_id FROM links WHERE provider = ? AND provider_id = ?').bind(provider, pid).first();

  let userId;
  if (linkRow) {
    // Vincular esta cuenta al usuario que ya tenía la sesión iniciada.
    userId = linkRow.user_id;
    if (existing && existing.user_id !== userId) await absorbUser(existing.user_id, userId, env);
  } else if (existing) {
    userId = existing.user_id;
  } else {
    userId = `${provider}:${pid}`;
    await env.DB.prepare(
      `INSERT OR IGNORE INTO users (id, provider, provider_id, login, display_name, avatar, overlay_key, config, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, '{}', ?8, ?8)`
    ).bind(userId, provider, pid, profile.login, profile.displayName, profile.avatar, randomToken(18), now).run();
  }
  await env.DB.prepare(
    `INSERT INTO links (provider, provider_id, user_id, login, display_name, avatar, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
     ON CONFLICT(provider, provider_id) DO UPDATE SET user_id = ?3, login = ?4, display_name = ?5, avatar = ?6`
  ).bind(provider, pid, userId, profile.login, profile.displayName, profile.avatar, now).run();
  await env.DB.prepare('UPDATE users SET updated_at = ? WHERE id = ?').bind(now, userId).run();
  if (profile.rewards) {
    await env.DB.prepare(
      `INSERT INTO rewards_cache (user_id, provider, data, updated_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(user_id, provider) DO UPDATE SET data = ?3, updated_at = ?4`
    ).bind(userId, provider, JSON.stringify(profile.rewards), now).run();
  }
  if (linkRow) return siteRedirect(env, { linked: provider });

  const token = randomToken(32);
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256(token), userId, now + SESSION_DAYS * 86400000)
    .run();
  return siteRedirect(env, { session: token });
}

async function tokenRequest(endpoint, params) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  if (!res.ok) throw new Error(`token ${res.status}: ${await res.text()}`);
  return res.json();
}

async function twitchProfile(code, redirectUri, env) {
  const tok = await tokenRequest('https://id.twitch.tv/oauth2/token', {
    client_id: env.TWITCH_CLIENT_ID,
    client_secret: env.TWITCH_CLIENT_SECRET,
    code,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
  });
  const res = await fetch('https://api.twitch.tv/helix/users', {
    headers: { Authorization: `Bearer ${tok.access_token}`, 'Client-Id': env.TWITCH_CLIENT_ID },
  });
  if (!res.ok) throw new Error(`helix users ${res.status}`);
  const u = (await res.json()).data?.[0];
  if (!u) throw new Error('sin usuario');
  const profile = { id: u.id, login: u.login, displayName: u.display_name, avatar: u.profile_image_url };
  const scopes = Array.isArray(tok.scope) ? tok.scope : String(tok.scope || '').split(' ');
  if (scopes.includes('channel:read:redemptions')) {
    const rr = await fetch(`https://api.twitch.tv/helix/channel_points/custom_rewards?broadcaster_id=${u.id}`, {
      headers: { Authorization: `Bearer ${tok.access_token}`, 'Client-Id': env.TWITCH_CLIENT_ID },
    });
    // Solo afiliados y partners tienen puntos de canal: si no, Twitch responde 403.
    profile.rewards = rr.ok
      ? ((await rr.json()).data || []).map((r) => ({ id: r.id, title: r.title, cost: r.cost, input: !!r.is_user_input_required, enabled: !!r.is_enabled }))
      : { error: rr.status === 403 ? 'Tu canal no tiene puntos de canal (hace falta ser afiliado o partner)' : `Twitch respondió ${rr.status}` };
  }
  return profile;
}

async function kickProfile(code, redirectUri, verifier, env, ctx) {
  const tok = await tokenRequest('https://id.kick.com/oauth/token', {
    grant_type: 'authorization_code',
    client_id: env.KICK_CLIENT_ID,
    client_secret: env.KICK_CLIENT_SECRET,
    redirect_uri: redirectUri,
    code_verifier: verifier,
    code,
  });
  const auth = { Authorization: `Bearer ${tok.access_token}` };
  const ures = await fetch('https://api.kick.com/public/v1/users', { headers: auth });
  if (!ures.ok) throw new Error(`kick users ${ures.status}`);
  const u = (await ures.json()).data?.[0];
  if (!u) throw new Error('sin usuario');

  let slug = u.name;
  const cres = await fetch('https://api.kick.com/public/v1/channels', { headers: auth });
  if (cres.ok) slug = (await cres.json()).data?.[0]?.slug || slug;

  // Suscribirse a los webhooks del canal (chat, Kicks y recompensas).
  ctx.waitUntil(kickSubscribe(auth).catch((e) => console.error('kick subscribe', e)));

  const profile = { id: u.user_id, login: slug, displayName: u.name, avatar: u.profile_picture };
  const rr = await fetch('https://api.kick.com/public/v1/channels/rewards', { headers: auth });
  if (rr.ok) {
    profile.rewards = ((await rr.json()).data || []).map((r) => ({ id: r.id, title: r.title, cost: r.cost, input: !!r.is_user_input_required, enabled: !!r.is_enabled }));
  }
  return profile;
}

async function kickSubscribe(auth) {
  const list = await fetch('https://api.kick.com/public/v1/events/subscriptions', { headers: auth });
  const have = new Set();
  if (list.ok) for (const s of (await list.json()).data || []) have.add(s.event || s.name);
  const missing = KICK_EVENTS.filter((e) => !have.has(e));
  if (!missing.length) return;
  const res = await fetch('https://api.kick.com/public/v1/events/subscriptions', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: 'webhook', events: missing.map((name) => ({ name, version: 1 })) }),
  });
  console.log('kick subscribe', res.status, await res.text());
}

// Pasa las cuentas de otro usuario a este y suma sus perfiles (renombrando si se repite el nombre).
async function absorbUser(fromId, toId, env) {
  const [from, to] = await Promise.all([
    env.DB.prepare('SELECT config FROM users WHERE id = ?').bind(fromId).first(),
    env.DB.prepare('SELECT config FROM users WHERE id = ?').bind(toId).first(),
  ]);
  const toCfg = JSON.parse(to?.config || '{}');
  const stmts = [
    env.DB.prepare('UPDATE links SET user_id = ? WHERE user_id = ?').bind(toId, fromId),
    env.DB.prepare('UPDATE events SET user_id = ? WHERE user_id = ?').bind(toId, fromId),
    env.DB.prepare('UPDATE OR REPLACE rewards_cache SET user_id = ? WHERE user_id = ?').bind(toId, fromId),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(fromId),
    env.DB.prepare('DELETE FROM overlay_state WHERE user_id = ?').bind(fromId),
    env.DB.prepare('DELETE FROM users WHERE id = ?').bind(fromId),
  ];
  const fromCfg = JSON.parse(from?.config || '{}');
  if ((fromCfg.profiles || []).length) {
    const merged = toCfg.profiles?.length ? toCfg : { ...fromCfg, profiles: [] };
    const names = new Set(merged.profiles.map((p) => String(p.name).toLowerCase()));
    for (const p of fromCfg.profiles) {
      let name = p.name, i = 2;
      while (names.has(String(name).toLowerCase())) name = `${p.name}${i++}`;
      names.add(name.toLowerCase());
      merged.profiles.push({ ...p, name });
    }
    stmts.unshift(env.DB.prepare('UPDATE users SET config = ? WHERE id = ?').bind(JSON.stringify(merged), toId));
  }
  await env.DB.batch(stmts);
}

async function startLink(provider, request, url, env) {
  const u = await requireUser(request, env);
  const withRewards = url.searchParams.get('rewards') === '1';
  return json({ url: await authorizeUrl(provider, url, env, u.id, withRewards) });
}

async function unlink(provider, request, env) {
  const u = await requireUser(request, env);
  const { results } = await env.DB.prepare('SELECT provider FROM links WHERE user_id = ?').bind(u.id).all();
  if (results.length < 2) throw httpError(400, 'No podés desvincular tu única cuenta');
  await env.DB.prepare('DELETE FROM links WHERE user_id = ? AND provider = ?').bind(u.id, provider).run();
  return json({ ok: true });
}

async function accountsOf(userId, env) {
  const { results } = await env.DB.prepare(
    'SELECT provider, provider_id, login, display_name, avatar FROM links WHERE user_id = ? ORDER BY created_at'
  ).bind(userId).all();
  return results.map((l) => ({ provider: l.provider, providerId: l.provider_id, login: l.login, displayName: l.display_name, avatar: l.avatar }));
}

// ---------- sesión y configuración ----------

async function requireUser(request, env) {
  const h = request.headers.get('Authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token) throw httpError(401, 'No autenticado');
  const row = await env.DB.prepare(
    `SELECT u.*, s.token_hash FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`
  ).bind(await sha256(token), Date.now()).first();
  if (!row) throw httpError(401, 'Sesión expirada');
  return row;
}

function publicUser(u) {
  return {
    id: u.id,
    provider: u.provider,
    providerId: u.provider_id,
    login: u.login,
    displayName: u.display_name,
    avatar: u.avatar,
  };
}

async function getMe(request, env) {
  const u = await requireUser(request, env);
  const { results } = await env.DB.prepare('SELECT provider, data, updated_at FROM rewards_cache WHERE user_id = ?').bind(u.id).all();
  const rewards = Object.fromEntries(results.map((r) => [r.provider, { list: JSON.parse(r.data), updatedAt: r.updated_at }]));
  return json({ user: publicUser(u), accounts: await accountsOf(u.id, env), rewards, overlayKey: u.overlay_key, config: JSON.parse(u.config || '{}') });
}

async function putConfig(request, env) {
  const u = await requireUser(request, env);
  const text = await request.text();
  if (text.length > MAX_CONFIG_BYTES) throw httpError(413, 'Configuración demasiado grande');
  let cfg;
  try { cfg = JSON.parse(text); } catch { throw httpError(400, 'JSON inválido'); }
  if (!cfg || typeof cfg !== 'object' || !Array.isArray(cfg.profiles)) throw httpError(400, 'Falta profiles');
  await env.DB.prepare('UPDATE users SET config = ?, updated_at = ? WHERE id = ?')
    .bind(JSON.stringify(cfg), Date.now(), u.id).run();
  return json({ ok: true });
}

async function rotateKey(request, env) {
  const u = await requireUser(request, env);
  const key = randomToken(18);
  await env.DB.prepare('UPDATE users SET overlay_key = ? WHERE id = ?').bind(key, u.id).run();
  return json({ overlayKey: key });
}

async function logout(request, env) {
  const u = await requireUser(request, env);
  await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(u.token_hash).run();
  return json({ ok: true });
}

// ---------- overlay (público, con la clave del overlay) ----------

async function overlayUser(key, env) {
  const u = await env.DB.prepare('SELECT * FROM users WHERE overlay_key = ?').bind(key).first();
  if (!u) throw httpError(404, 'Overlay no encontrado');
  return u;
}

async function overlayConfig(key, env) {
  const u = await overlayUser(key, env);
  const last = await env.DB.prepare('SELECT MAX(id) AS id FROM events WHERE user_id = ?').bind(u.id).first();
  return json(
    { user: publicUser(u), accounts: await accountsOf(u.id, env), config: JSON.parse(u.config || '{}'), lastEventId: last?.id || 0 },
    200,
    { 'Cache-Control': 'no-store' }
  );
}

async function overlayEvents(key, url, env) {
  const u = await overlayUser(key, env);
  const after = Number(url.searchParams.get('after') || 0);
  const { results } = await env.DB.prepare(
    'SELECT id, type, payload, created_at FROM events WHERE user_id = ? AND id > ? AND created_at > ? ORDER BY id LIMIT 100'
  ).bind(u.id, after, Date.now() - EVENT_TTL_MS).all();
  return json(
    { events: results.map((e) => ({ id: e.id, type: e.type, at: e.created_at, data: JSON.parse(e.payload) })) },
    200,
    { 'Cache-Control': 'no-store' }
  );
}

// Build compartida entre la fuente de la ruleta (escribe) y la de la build (lee).
async function getBuild(key, env) {
  const u = await overlayUser(key, env);
  const [row, c] = await Promise.all([
    env.DB.prepare('SELECT build, updated_at FROM overlay_state WHERE user_id = ?').bind(u.id).first(),
    env.DB.prepare('SELECT matches, escapes FROM overlay_counters WHERE user_id = ?').bind(u.id).first(),
  ]);
  return json(
    { build: JSON.parse(row?.build || '[]'), counters: { matches: c?.matches || 0, escapes: c?.escapes || 0 }, updatedAt: row?.updated_at || 0 },
    200,
    { 'Cache-Control': 'no-store' }
  );
}

async function putBuild(key, request, env) {
  const u = await overlayUser(key, env);
  const text = await request.text();
  if (text.length > 8192) throw httpError(413, 'Build demasiado grande');
  let body;
  try { body = JSON.parse(text); } catch { throw httpError(400, 'JSON inválido'); }
  const now = Date.now();
  if (body.counters) {
    const n = (x) => Math.max(0, Math.min(1e6, Math.floor(Number(x) || 0)));
    await env.DB.prepare(
      `INSERT INTO overlay_counters (user_id, matches, escapes, updated_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(user_id) DO UPDATE SET matches = ?2, escapes = ?3, updated_at = ?4`
    ).bind(u.id, n(body.counters.matches), n(body.counters.escapes), now).run();
  }
  if (!Array.isArray(body.build)) return json({ ok: true, updatedAt: now });
  await env.DB.prepare(
    `INSERT INTO overlay_state (user_id, build, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT(user_id) DO UPDATE SET build = ?2, updated_at = ?3`
  ).bind(u.id, JSON.stringify(body.build.slice(0, 32)), now).run();
  return json({ ok: true, updatedAt: now });
}

// ---------- webhooks de Kick ----------

let kickKeyCache = null;

async function kickPublicKey(force = false) {
  if (kickKeyCache && !force && Date.now() - kickKeyCache.at < 3600000) return kickKeyCache.key;
  const res = await fetch('https://api.kick.com/public/v1/public-key');
  if (!res.ok) throw new Error(`public-key ${res.status}`);
  const pem = (await res.json()).data.public_key;
  const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('spki', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  kickKeyCache = { key, at: Date.now() };
  return key;
}

async function verifyKick(request, body) {
  const id = request.headers.get('Kick-Event-Message-Id');
  const ts = request.headers.get('Kick-Event-Message-Timestamp');
  const sig = request.headers.get('Kick-Event-Signature');
  if (!id || !ts || !sig) return false;
  const data = new TextEncoder().encode(`${id}.${ts}.${body}`);
  const sigBytes = Uint8Array.from(atob(sig), (c) => c.charCodeAt(0));
  for (const force of [false, true]) {
    const key = await kickPublicKey(force);
    if (await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sigBytes, data)) return true;
  }
  return false;
}

// Alias de comandos configurados por el streamer (ej. "!dvote").
const aliasCache = new Map();
async function matchesAlias(text, userId, env) {
  let entry = aliasCache.get(userId);
  if (!entry || Date.now() - entry.at > 30000) {
    const row = await env.DB.prepare("SELECT json_extract(config, '$.settings.commandAliases') AS a FROM users WHERE id = ?").bind(userId).first();
    const all = Object.values(JSON.parse(row?.a || '{}'))
      .flatMap((v) => String(v || '').split(/[\s,]+/))
      .map((a) => a.trim().toLowerCase())
      .filter(Boolean)
      .map((a) => (a.startsWith('!') ? a : `!${a}`));
    entry = { at: Date.now(), all };
    aliasCache.set(userId, entry);
  }
  const token = text.split(/\s+/)[0].toLowerCase();
  return entry.all.some((a) => token === a || (token.startsWith(a) && /^#?\d+$/.test(token.slice(a.length))));
}

function kickBadges(sender) {
  return (sender?.identity?.badges || []).map((b) => b.type);
}

async function kickWebhook(request, env) {
  const body = await request.text();
  if (!(await verifyKick(request, body))) return json({ error: 'Firma inválida' }, 401);

  const type = request.headers.get('Kick-Event-Type');
  const messageId = request.headers.get('Kick-Event-Message-Id');
  const ev = JSON.parse(body);
  const broadcasterId = ev.broadcaster?.user_id;
  if (!broadcasterId) return json({ ok: true });

  const link = await env.DB.prepare("SELECT user_id FROM links WHERE provider = 'kick' AND provider_id = ?").bind(String(broadcasterId)).first();
  if (!link) return json({ ok: true });

  let payload = null;
  if (type === 'chat.message.sent') {
    const text = (ev.content || '').trim();
    // Solo guardamos comandos de la ruleta (o sus alias), el resto del chat no hace falta.
    if (text.startsWith('!') && (/^!dbd/i.test(text) || (await matchesAlias(text, link.user_id, env)))) {
      const badges = kickBadges(ev.sender);
      payload = {
        user: ev.sender?.username,
        userId: ev.sender?.user_id,
        text,
        mod: badges.includes('moderator') || badges.includes('broadcaster') || ev.sender?.user_id === broadcasterId,
        broadcaster: ev.sender?.user_id === broadcasterId || badges.includes('broadcaster'),
      };
    }
  } else if (type === 'kicks.gifted') {
    payload = {
      user: ev.sender?.username,
      userId: ev.sender?.user_id,
      amount: Number(ev.gift?.amount || 0),
      giftName: ev.gift?.name,
      text: ev.gift?.message || '',
    };
  } else if (type === 'channel.reward.redemption.updated') {
    if (ev.status !== 'rejected') {
      payload = {
        redemptionId: ev.id,
        user: ev.redeemer?.username,
        userId: ev.redeemer?.user_id,
        rewardId: ev.reward?.id,
        rewardTitle: ev.reward?.title,
        cost: ev.reward?.cost,
        text: ev.user_input || '',
        status: ev.status,
      };
    }
  }
  if (!payload) return json({ ok: true });

  const u = { id: link.user_id };

  // Un canje de recompensa puede llegar como "pending" y después "accepted": lo guardamos una sola vez.
  const dedupe = type === 'channel.reward.redemption.updated' ? `redemption:${payload.redemptionId}` : messageId;
  await env.DB.prepare('INSERT OR IGNORE INTO events (message_id, user_id, type, payload, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(dedupe, u.id, type, JSON.stringify(payload), Date.now())
    .run();
  return json({ ok: true });
}
