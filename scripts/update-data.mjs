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

// Íconos: se prueban varias fuentes y se usa la primera que responda con una imagen.
const fileOf = (img) => img.split('/').pop().replace(/\.png$/i, '');
const ucfirst = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const WIKI = 'https://deadbydaylight.wiki.gg/wiki/Special:FilePath/';
const SOURCES = {
  perk: [
    (img) => `https://dbd.tricky.lol/dbdassets/perks/${fileOf(img)}.png`,
    (img) => `${WIKI}${ucfirst(fileOf(img))}.png`,
  ],
  char: [
    (img) => `https://dbd.tricky.lol/dbdassets/charportraits/${fileOf(img)}.png`,
    (img) => `${WIKI}${ucfirst(fileOf(img))}.png`,
  ],
};
const probe = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const statusCount = {};
async function fetchImage(url) {
  // La wiki limita la cantidad de pedidos: vamos despacio y reintentamos ante 429/503.
  for (let attempt = 0; attempt < 6; attempt++) {
    const r = await fetch(url, { headers: UA, redirect: 'follow' }).catch(() => null);
    const type = r?.headers.get('content-type') || '';
    const st = r?.status ?? 0;
    statusCount[st] = (statusCount[st] || 0) + 1;
    probe.push({ url, status: st, type });
    if (st === 429 || st === 503 || st === 0) {
      const wait = Number(r?.headers.get('retry-after')) * 1000 || 2000 * 2 ** attempt;
      await sleep(Math.min(wait, 60000));
      continue;
    }
    if (!r.ok || !type.startsWith('image')) return null;
    await sleep(250);
    return Buffer.from(await r.arrayBuffer());
  }
  return null;
}

let nuevos = 0, faltan = 0;
const deadline = Date.now() + 15 * 60 * 1000; // el resto se baja en la próxima corrida
const all = [...perks.map((p) => ['perk', p]), ...characters.map((c) => ['char', c])];
const order = { perk: [0, 1], char: [0, 1] }; // la fuente que funcionó pasa primero
for (const [kind, item] of all) {
  if (!item.image) continue;
  const file = `${kind}-${item.id.replace(/[^a-zA-Z0-9_-]/g, '_')}.png`;
  const dest = path.join(OUT, 'icons', file);
  if (!existsSync(dest)) {
    if (Date.now() > deadline) { faltan++; continue; }
    let buf = null;
    for (const i of order[kind]) {
      buf = await fetchImage(SOURCES[kind][i](item.image));
      if (buf) { order[kind] = [i, ...order[kind].filter((x) => x !== i)]; break; }
    }
    if (!buf) { faltan++; continue; }
    await writeFile(dest, buf);
    nuevos++;
  }
  item.icon = `icons/${file}`;
}
console.log(`iconos nuevos: ${nuevos}, sin ícono: ${faltan}`, statusCount);
await writeFile(`${RAW}/probe.json`, JSON.stringify({ statusCount, first: probe.slice(0, 10), last: probe.slice(-30) }, null, 1));
const apiIndex = await tryText('https://dbd.tricky.lol/api/');
if (apiIndex.text) await writeFile(`${RAW}/api-index.html`, apiIndex.text);

for (const x of [...perks, ...characters]) delete x.image;

perks.sort((a, b) => a.name.localeCompare(b.name));
const out = { updatedAt: new Date().toISOString(), source: 'https://dbd.tricky.lol', characters, perks };
await writeFile(`${OUT}/dbd.json`, JSON.stringify(out));
console.log(`OK: ${characters.length} personajes, ${perks.length} perks`);
