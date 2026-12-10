// Descarga perks y personajes de Dead by Daylight desde https://dbd.tricky.lol
// y genera site/data/dbd.json + iconos en site/data/icons/.
// Uso: node scripts/update-data.mjs  (Node 20+)
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const API = 'https://dbd.tricky.lol/api';
const UA = { 'User-Agent': 'ruleta-dbd (+https://github.com/fapret/ruleta-dbd)' };
const OUT = 'site/data';
const RAW = 'data-raw';

async function getJson(url) {
  const r = await fetch(url, { headers: UA });
  if (!r.ok) throw new Error(`${url} -> ${r.status}`);
  return r.json();
}

async function tryText(url) {
  try {
    const r = await fetch(url, { headers: UA });
    return { status: r.status, type: r.headers.get('content-type'), text: r.ok ? await r.text() : '' };
  } catch (e) { return { status: 0, error: String(e) }; }
}

await mkdir(OUT, { recursive: true });
await mkdir(RAW, { recursive: true });
await mkdir(path.join(OUT, 'icons'), { recursive: true });

const perksRaw = await getJson(`${API}/perks`);
const charsRaw = await getJson(`${API}/characters`);
await writeFile(`${RAW}/perks.json`, JSON.stringify(perksRaw, null, 1));
await writeFile(`${RAW}/characters.json`, JSON.stringify(charsRaw, null, 1));

// Nombres en español si la API los ofrece.
let perksEs = null, charsEs = null;
for (const q of ['?locale=es', '?lang=es']) {
  try {
    const p = await getJson(`${API}/perks${q}`);
    const first = Object.keys(p)[0];
    if (p[first]?.name && p[first].name !== perksRaw[first]?.name) {
      perksEs = p;
      charsEs = await getJson(`${API}/characters${q}`).catch(() => null);
      console.log('Nombres en español via', q);
      break;
    }
  } catch (e) { console.log('sin', q, String(e)); }
}

const toEntries = (o) => Array.isArray(o) ? o.map((v, i) => [String(v.id ?? i), v]) : Object.entries(o);
const stripTags = (s) => (s || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

// Personajes
const characters = [];
for (const [key, c] of toEntries(charsRaw)) {
  const es = charsEs ? (Array.isArray(charsEs) ? charsEs[key] : charsEs[key]) : null;
  characters.push({
    id: String(key),
    name: c.name,
    nameEs: es?.name && es.name !== c.name ? es.name : undefined,
    role: c.role,
    image: c.image || null,
  });
}

// Perks
const perks = [];
for (const [key, p] of toEntries(perksRaw)) {
  if (!p || !p.name) continue;
  const es = perksEs?.[key];
  const ch = p.character ?? null;
  perks.push({
    id: key,
    name: p.name,
    nameEs: es?.name && es.name !== p.name ? es.name : undefined,
    role: p.role,
    character: ch === null || ch === undefined || ch === -1 ? null : String(ch),
    image: p.image || null,
  });
}

// Íconos: se buscan en la wiki de DBD (wiki.gg) con la API de MediaWiki.
const fileOf = (img) => img.split('/').pop().replace(/\.png$/i, '');
const WIKI_API = 'https://deadbydaylight.wiki.gg/api.php';
const probe = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const statusCount = {};

async function politeFetch(url) {
  // La wiki limita la cantidad de pedidos: vamos despacio y reintentamos ante 429/503.
  for (let attempt = 0; attempt < 6; attempt++) {
    const r = await fetch(url, { headers: UA, redirect: 'follow' }).catch(() => null);
    const st = r?.status ?? 0;
    statusCount[st] = (statusCount[st] || 0) + 1;
    if (st === 429 || st === 503 || st === 0) {
      const wait = Number(r?.headers.get('retry-after')) * 1000 || 3000 * 2 ** attempt;
      await sleep(Math.min(wait, 60000));
      continue;
    }
    await sleep(400);
    return r;
  }
  return null;
}

async function wikiImages(prefix) {
  const out = [];
  let cont = null;
  do {
    const q = new URLSearchParams({ action: 'query', list: 'allimages', aiprefix: prefix, ailimit: '500', aiprop: 'url', format: 'json' });
    if (cont) q.set('aicontinue', cont);
    const r = await politeFetch(`${WIKI_API}?${q}`);
    if (!r || !r.ok) { probe.push({ prefix, status: r?.status }); break; }
    const j = await r.json();
    out.push(...(j.query?.allimages || []).map((i) => ({ name: i.name, url: i.url })));
    cont = j.continue?.aicontinue || null;
  } while (cont);
  probe.push({ prefix, found: out.length, sample: out.slice(0, 3).map((i) => i.name) });
  return out;
}

const imageIndex = new Map(); // nombre en minúsculas -> url
const fuzzyIndex = new Map(); // nombre sin prefijo ni símbolos -> url
const squash = (s) => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
for (const prefix of ['IconPerks', 'Iconperks', 'IconsPerks', 'Iconsperks']) {
  for (const i of await wikiImages(prefix)) {
    imageIndex.set(i.name.toLowerCase(), i.url);
    fuzzyIndex.set(squash(i.name.replace(/^icons?perks_?/i, '').replace(/\.png$/i, '')), i.url);
  }
}

async function resolveUrl(kind, img, item) {
  const base = fileOf(img);
  const exact = imageIndex.get(`${base}.png`.toLowerCase());
  if (exact) return exact;
  if (kind === 'perk') {
    const n = item.name.replace(/&/g, 'and');
    for (const k of [base.replace(/^iconperks_?/i, ''), item.name, item.id, n, n.replace(/^(hex|boon|scourge hook|invocation):\s*/i, ''), n.replace(/l+/gi, 'l')]) {
      const u = fuzzyIndex.get(squash(k));
      if (u) return u;
    }
    // Último recurso: buscador de archivos de la wiki.
    const q = new URLSearchParams({ action: 'query', generator: 'search', gsrnamespace: '6', gsrsearch: `${item.name} perk icon`, gsrlimit: '10', prop: 'imageinfo', iiprop: 'url', format: 'json' });
    const r = await politeFetch(`${WIKI_API}?${q}`);
    if (r && r.ok) {
      const pages = Object.values((await r.json()).query?.pages || {}).sort((a, b) => (a.index || 0) - (b.index || 0));
      const hit = pages.find((pg) => /icons?perks?[ _]/i.test(pg.title) && !/ (map|toolbox|vial|flashlight|key|medkit)\.png$/i.test(pg.title));
      probe.push({ search: item.name, results: pages.map((pg) => pg.title).slice(0, 5) });
      if (hit?.imageinfo?.[0]?.url) return hit.imageinfo[0].url;
    }
  }
  if (kind === 'char') {
    // Los retratos tienen el código del personaje (S01_, K01_…) como prefijo.
    const code = base.split('_')[0];
    if (!imageIndex.has(`__done_${code}`)) {
      imageIndex.set(`__done_${code}`, true);
      for (const i of await wikiImages(`${code}_`)) imageIndex.set(i.name.toLowerCase(), i.url);
    }
    const again = imageIndex.get(`${base}.png`.toLowerCase());
    if (again) return again;
    const opts = [...imageIndex.keys()].filter((k) => k.startsWith(`${code.toLowerCase()}_`) && /portrait/.test(k));
    const best = opts.find((k) => /charselect/.test(k)) || opts[0];
    return best ? imageIndex.get(best) : null;
  }
  return null;
}

async function fetchImage(url) {
  const r = await politeFetch(url);
  const type = r?.headers.get('content-type') || '';
  if (!r || !r.ok || !type.startsWith('image')) { probe.push({ url, status: r?.status, type }); return null; }
  return Buffer.from(await r.arrayBuffer());
}

let nuevos = 0, faltan = 0;
const deadline = Date.now() + 15 * 60 * 1000; // el resto se baja en la próxima corrida
const all = [...perks.map((p) => ['perk', p]), ...characters.map((c) => ['char', c])];
for (const [kind, item] of all) {
  if (!item.image) continue;
  const file = `${kind}-${item.id.replace(/[^a-zA-Z0-9_-]/g, '_')}.png`;
  const dest = path.join(OUT, 'icons', file);
  if (!existsSync(dest)) {
    if (Date.now() > deadline) { faltan++; continue; }
    const url = await resolveUrl(kind, item.image, item);
    const buf = url ? await fetchImage(url) : null;
    if (!url) probe.push({ missing: kind, id: item.id, image: item.image });
    if (!buf) { faltan++; continue; }
    await writeFile(dest, buf);
    nuevos++;
  }
  item.icon = `icons/${file}`;
}
console.log(`iconos nuevos: ${nuevos}, sin ícono: ${faltan}`, statusCount);
await writeFile(`${RAW}/probe.json`, JSON.stringify({ statusCount, probe: probe.slice(0, 120) }, null, 1));
const apiIndex = await tryText('https://dbd.tricky.lol/api/');
if (apiIndex.text) await writeFile(`${RAW}/api-index.html`, apiIndex.text);

for (const x of [...perks, ...characters]) delete x.image;

perks.sort((a, b) => a.name.localeCompare(b.name));
const out = { updatedAt: new Date().toISOString(), source: 'https://dbd.tricky.lol', characters, perks };
await writeFile(`${OUT}/dbd.json`, JSON.stringify(out));
console.log(`OK: ${characters.length} personajes, ${perks.length} perks`);
