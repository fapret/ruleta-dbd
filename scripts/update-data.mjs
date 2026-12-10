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

// Descubrir dónde se sirven las imágenes.
const sample = perks.find((p) => p.image)?.image || '';
const base = sample.split('/').pop();
const candidates = [
  (img) => `https://dbd.tricky.lol/dbdassets/perks/${img.split('/').pop()}`,
  (img) => `https://dbd.tricky.lol/dbdassets/${img}`,
  (img) => `https://dbd.tricky.lol/${img}`,
  (img) => `https://dbd.tricky.lol/dbdassets/perks/${img.split('/').slice(-2).join('/')}`,
];
const probe = [];
let imgUrl = null;
for (const fn of candidates) {
  const url = fn(sample);
  const r = await fetch(url, { headers: UA }).catch(() => null);
  const ok = r && r.ok && (r.headers.get('content-type') || '').startsWith('image');
  probe.push({ url, status: r?.status, type: r?.headers.get('content-type') });
  if (ok && !imgUrl) imgUrl = fn;
}
const apiIndex = await tryText('https://dbd.tricky.lol/api/');
await writeFile(`${RAW}/probe.json`, JSON.stringify({ sample, base, probe, apiIndexStatus: apiIndex.status }, null, 1));
if (apiIndex.text) await writeFile(`${RAW}/api-index.html`, apiIndex.text);

// Descargar iconos (solo los que faltan).
if (imgUrl) {
  let n = 0;
  const all = [...perks.map((p) => ['perk', p]), ...characters.map((c) => ['char', c])];
  for (const [kind, item] of all) {
    if (!item.image) continue;
    const file = `${kind}-${item.id.replace(/[^a-zA-Z0-9_-]/g, '_')}.png`;
    const dest = path.join(OUT, 'icons', file);
    if (!existsSync(dest)) {
      const r = await fetch(imgUrl(item.image), { headers: UA }).catch(() => null);
      if (!r || !r.ok) { item.icon = null; continue; }
      await writeFile(dest, Buffer.from(await r.arrayBuffer()));
      n++;
    }
    item.icon = `icons/${file}`;
  }
  console.log('iconos nuevos:', n);
}
for (const x of [...perks, ...characters]) delete x.image;

perks.sort((a, b) => a.name.localeCompare(b.name));
const out = { updatedAt: new Date().toISOString(), source: 'https://dbd.tricky.lol', characters, perks };
await writeFile(`${OUT}/dbd.json`, JSON.stringify(out));
console.log(`OK: ${characters.length} personajes, ${perks.length} perks`);
