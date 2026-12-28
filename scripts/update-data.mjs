// Mise à jour des données que l'API UEX ne fournit pas. Lancé par GitHub Actions (.github/workflows/update-data.yml),
// ou à la main : `node scripts/update-data.mjs` depuis la racine du dépôt (Node 18 ou plus récent).
//
//  - data/mining.json  : minage (minerais, signatures, lieux, pourcentages) d'après scmdb.net (via son miroir GitHub),
//                        dernière version « live » du jeu.
//                        Le fichier n'est réécrit que si les données changent.
//  - data/blueprints.json : blueprints de fabrication (ingrédients, missions qui les donnent) d'après scmdb.
//  - data/missions.json : missions (factions, rangs requis, prérequis, ce qu'elles débloquent) d'après scmdb (via son miroir GitHub).
//  - data/sctrade.json : derniers prix relevés par la communauté de SC Trade Tools (14 derniers jours),
//                        pour comparer avec UEX. Seulement si la variable d'environnement SCTT_ENABLED vaut "true".
//  - data/cargo.json   : grilles cargo des vaisseaux et nombre de caisses par taille, d'après l'API du wiki Star Citizen
//                        (api.star-citizen.wiki). Le fichier n'est réécrit que si les données changent.
//  - data/lieux.json   : commodités des lieux (services, pads, hangars, sortie de véhicules) d'après UEX et le wiki
//                        starcitizen.tools. Le fichier n'est réécrit que si les données changent.
//  - data/meta.json    : date et résumé de la dernière mise à jour de chaque source.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { buildMining } from './mining.mjs';
import { buildMissions } from './missions.mjs';
import { buildBlueprints, fetchBpImages } from './blueprints.mjs';
import { buildCargo } from './cargo.mjs';
import { buildLieux, mergeReleve } from './lieux.mjs';

const UA = { 'User-Agent': 'SC-Hauling data updater (https://github.com/anjclerc/sc-hauling)' };
const DATA = new URL('../data/', import.meta.url);
const SCTT_DAYS = 14;

async function getJson(url, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { headers: UA });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      if (i >= tries) throw new Error(`${url} : ${e.message}`);
      await new Promise(res => setTimeout(res, 3000 * i));
    }
  }
}
async function readJson(name) { try { return JSON.parse(await readFile(new URL(name, DATA), 'utf8')); } catch { return null; } }
async function writeJson(name, obj) { await writeFile(new URL(name, DATA), JSON.stringify(obj) + '\n'); }

// ---------- scmdb.net : minage ----------
// Source principale : le miroir GitHub des données scmdb (conseillé par l'équipe scmdb, synchronisé chaque jour) ;
// en secours : scmdb.net directement. Les deux fichiers sont identiques (vérifié le 04.11.2026).
const SCMDB_SOURCES = [
  { name: 'miroir GitHub KrovaxCode/SCMDB_DATA', base: 'https://raw.githubusercontent.com/KrovaxCode/SCMDB_DATA/main/data/' },
  { name: 'scmdb.net', base: 'https://scmdb.net/data/' },
];
async function liveFile(base, kind, prefix) {
  try {   // latest.json : version « live » et nom de ses fichiers
    const live = (await getJson(base + 'latest.json', 1)).channels.live;
    if (live && live.version && live.files && live.files[kind]) return { version: live.version, file: live.files[kind] };
  } catch {}
  const versions = await getJson(base + 'versions.json');   // la liste commence par la plus récente
  const version = versions.map(v => v.version).find(v => /-live\./.test(v));
  if (!version) throw new Error('aucune version « live » dans versions.json');
  return { version, file: `${prefix}-${version}.json` };
}
// Lit un fichier scmdb (miroir puis secours), le convertit et l'écrit dans data/ s'il a changé.
async function updateScmdb({ label, kind, prefix, out, build, check, summary }) {
  const errors = [];
  for (const src of SCMDB_SOURCES) {
    try {
      const { version: live, file } = await liveFile(src.base, kind, prefix);
      const data = build(await getJson(src.base + file), live);
      const bad = check(data); if (bad) throw new Error(bad);
      const old = await readJson(out);
      const changed = JSON.stringify(old) !== JSON.stringify(data);
      if (changed) await writeJson(out, data);
      console.log(`${label} (${src.name}) : version ${live}, ${summary(data)} — ${changed ? 'mis à jour' : 'inchangé'}`);
      return { version: live, source: src.name, changed, data };
    } catch (e) { errors.push(`${src.name} : ${e.message}`); console.warn(`${label} (${src.name}) indisponible, source suivante…`); }
  }
  throw new Error(errors.join(' | '));
}
async function updateMining() {
  const r = await updateScmdb({ label: 'scmdb minage', kind: 'mining_data', prefix: 'mining_data', out: 'mining.json', build: buildMining,
    check: m => (m.L.length < 10 || m.R.length < 10) ? `données de minage suspectes (${m.L.length} lieux, ${m.R.length} ressources)` : null,
    summary: m => `${m.L.length} lieux, ${m.R.length} ressources` });
  return { version: r.version, source: r.source, locations: r.data.L.length, resources: r.data.R.length, changed: r.changed };
}
// Missions + blueprints : construits ensemble (les missions indiquent les blueprints qu'elles donnent et inversement)
async function updateMissions() {
  const errors = [];
  for (const src of SCMDB_SOURCES) {
    try {
      const mf = await liveFile(src.base, 'merged', 'merged'), bf = await liveFile(src.base, 'crafting_blueprints', 'crafting_blueprints');
      const missions = buildMissions(await getJson(src.base + mf.file), mf.version);
      const blueprints = buildBlueprints(await getJson(src.base + bf.file), bf.version, missions);
      if (missions.M.length < 100 || missions.F.length < 5) throw new Error(`missions suspectes (${missions.M.length} missions, ${missions.F.length} factions)`);
      if (blueprints.B.length < 100) throw new Error(`blueprints suspects (${blueprints.B.length})`);
      let changed = false;
      for (const [out, data] of [['missions.json', missions], ['blueprints.json', blueprints]]) {
        if (JSON.stringify(await readJson(out)) !== JSON.stringify(data)) { await writeJson(out, data); changed = true; }
      }
      const viaMission = blueprints.B.filter(b => b.m).length;
      console.log(`scmdb missions (${src.name}) : version ${mf.version}, ${missions.M.length} missions, ${missions.F.length} factions, ${blueprints.B.length} blueprints (${viaMission} via missions) — ${changed ? 'mis à jour' : 'inchangé'}`);
      return { version: mf.version, source: src.name, missions: missions.M.length, factions: missions.F.length, blueprints: blueprints.B.length, changed };
    } catch (e) { errors.push(`${src.name} : ${e.message}`); console.warn(`scmdb missions (${src.name}) indisponible, source suivante…`); }
  }
  throw new Error(errors.join(' | '));
}

// ---------- SC Trade Tools : prix relevés par la communauté ----------
async function updateSctrade() {
  const since = new Date(Date.now() - SCTT_DAYS * 864e5).toISOString();
  const base = 'https://sc-trade.tools/api';
  const shops = await getJson(`${base}/commodity/shops`);
  const items = await getJson(`${base}/commodity/items`);
  const shopName = new Map(shops.map(s => [s.name.toLowerCase(), s.name]));
  const itemName = new Map(items.map(s => [s.name.toLowerCase(), s.name]));
  const listings = [];
  for (let page = 0, pages = 1; page < pages && page < 200; page++) {
    const j = await getJson(`${base}/crowdsource/commodity-listings?page=${page}&submitedAtOrAfter=${encodeURIComponent(since)}`);
    pages = j.page.totalPages; listings.push(...j.content);
  }
  // Dernier relevé par lieu × marchandise × sens. SELLS = le magasin vend (le joueur achète) → « b » ; BUYS → « s ».
  const latest = new Map();
  for (const x of listings) {
    const side = x.transaction === 'SELLS' ? 'b' : x.transaction === 'BUYS' ? 's' : null;
    if (!side || !(x.price > 0)) continue;
    const key = `${x.location}|${x.commodity}|${side}`, ts = Date.parse(x.timestamp);
    const prev = latest.get(key);
    if (!prev || ts > prev.ts) latest.set(key, { x, side, ts });
  }
  const locs = [], coms = [], li = new Map(), ci = new Map();
  const idx = (map, arr, v) => { if (!map.has(v)) { map.set(v, arr.length); arr.push(v); } return map.get(v); };
  const rows = [...latest.values()]
    .sort((a, b) => a.x.location.localeCompare(b.x.location) || a.x.commodity.localeCompare(b.x.commodity) || a.side.localeCompare(b.side))
    .map(({ x, side, ts }) => [
      idx(li, locs, shopName.get(x.location) || x.location),
      idx(ci, coms, itemName.get(x.commodity) || x.commodity),
      side, x.price, x.quantity ?? null, x.saturation == null ? null : Math.round(x.saturation * 100), Math.round(ts / 1000)]);
  await writeJson('sctrade.json', { source: 'https://sc-trade.tools', updated: new Date().toISOString(), days: SCTT_DAYS,
    cols: ['lieu', 'marchandise', 'sens (b = achat joueur, s = vente joueur)', 'prix aUEC/SCU', 'quantité SCU', 'saturation %', 'date (s)'],
    L: locs, C: coms, rows });
  console.log(`SC Trade Tools : ${listings.length} relevés sur ${SCTT_DAYS} jours, ${rows.length} prix, ${locs.length} lieux`);
  return { listings: listings.length, prices: rows.length, locations: locs.length };
}

await mkdir(DATA, { recursive: true });
// ---------- api.star-citizen.wiki : grilles cargo ----------
async function updateCargo() {
  const vehicles = [];
  for (let page = 1, last = 1; page <= last; page++) {
    const r = await getJson(`https://api.star-citizen.wiki/api/v2/vehicles?page%5Bsize%5D=50&page%5Bnumber%5D=${page}`);
    vehicles.push(...r.data);
    last = r.meta?.last_page || 1;
  }
  const data = buildCargo(vehicles);
  if (data.V.length < 50) throw new Error(`seulement ${data.V.length} vaisseaux avec une soute`);
  const changed = JSON.stringify(await readJson('cargo.json')) !== JSON.stringify(data);
  if (changed) await writeJson('cargo.json', data);
  console.log(`wiki grilles cargo : version ${data.v}, ${data.V.length} vaisseaux — ${changed ? 'mis à jour' : 'inchangé'}`);
  return { version: data.v, source: 'api.star-citizen.wiki', ships: data.V.length, changed };
}

// ---------- Miniatures des blueprints (wiki starcitizen.tools) ----------
async function updateBpImages() {
  const bp = await readJson('blueprints.json');
  if (!bp?.B?.length) throw new Error('blueprints.json absent');
  const I = await fetchBpImages(bp.B.map(b => b.n), getJson);
  const n = Object.keys(I).length;
  if (n < 200) throw new Error(`seulement ${n} images trouvées`);
  const data = { src: 'starcitizen.tools', I };
  const changed = JSON.stringify(await readJson('bpimg.json')) !== JSON.stringify(data);
  if (changed) await writeJson('bpimg.json', data);
  console.log(`wiki miniatures blueprints : ${n} / ${new Set(bp.B.map(b => b.n)).size} — ${changed ? 'mis à jour' : 'inchangé'}`);
  return { source: 'starcitizen.tools', images: n, changed };
}

// ---------- Commodités des lieux (UEX + wiki starcitizen.tools) ----------
async function updateLieux() {
  const { data, count, wiki, vehicles } = await buildLieux(getJson);
  if (wiki < 100) throw new Error(`seulement ${wiki} pages wiki trouvées`);
  // Relevé en jeu (fichier fait à la main) : ajouté / comparé ; le contrôle va dans data/releve-controle.json
  const ctl = mergeReleve(data.P, await readJson('releve-jeu.json'), meta.missions?.version);
  if (ctl.date) data.src.push('relevé en jeu ' + ctl.date);
  if (JSON.stringify(await readJson('releve-controle.json')) !== JSON.stringify(ctl)) await writeJson('releve-controle.json', ctl);
  console.log(`relevé en jeu (${ctl.date || 'aucun'}) : ${ctl.ajoutes} ajoutés, ${ctl.completes} complétés, ${ctl.conflits.length} désaccords, ${ctl.en_plus_ailleurs.length} infos en plus ailleurs, ${ctl.a_refaire.length ? 'À REFAIRE' : 'à jour'}`);
  const changed = JSON.stringify(await readJson('lieux.json')) !== JSON.stringify(data);
  if (changed) await writeJson('lieux.json', data);
  console.log(`lieux : ${count} (wiki ${wiki}, sortie de véhicules ${vehicles}) — ${changed ? 'mis à jour' : 'inchangé'}`);
  return { source: 'api.uexcorp.uk + starcitizen.tools' + (ctl.date ? ' + relevé en jeu' : ''), places: data.P.length, releve: ctl.date ? { date: ctl.date, ajoutes: ctl.ajoutes, alertes: ctl.conflits.length + ctl.en_plus_ailleurs.length + ctl.a_refaire.length } : undefined, wiki, vehicles, changed };
}

const meta = (await readJson('meta.json')) || {};
const now = new Date().toISOString();
let failed = false;
try { const m = await updateMining(); meta.mining = { ...m, updated: m.changed ? now : (meta.mining?.updated || now) }; delete meta.mining.changed; }
catch (e) { failed = true; console.error('ÉCHEC scmdb minage :', e.message); }
try { const m = await updateMissions(); meta.missions = { ...m, updated: m.changed ? now : (meta.missions?.updated || now) }; delete meta.missions.changed; }
catch (e) { failed = true; console.error('ÉCHEC scmdb missions :', e.message); }
try { const m = await updateCargo(); meta.cargo = { ...m, updated: m.changed ? now : (meta.cargo?.updated || now) }; delete meta.cargo.changed; }
catch (e) { failed = true; console.error('ÉCHEC wiki grilles cargo :', e.message); }
try { const m = await updateBpImages(); meta.bpimg = { ...m, updated: m.changed ? now : (meta.bpimg?.updated || now) }; delete meta.bpimg.changed; }
catch (e) { failed = true; console.error('ÉCHEC wiki miniatures blueprints :', e.message); }
try { const m = await updateLieux(); meta.lieux = { ...m, updated: m.changed ? now : (meta.lieux?.updated || now) }; delete meta.lieux.changed; }
catch (e) { failed = true; console.error('ÉCHEC lieux (UEX + wiki) :', e.message); }
if (process.env.SCTT_ENABLED === 'true') {
  try { meta.sctrade = { ...(await updateSctrade()), updated: now }; }
  catch (e) { failed = true; console.error('ÉCHEC SC Trade Tools :', e.message); }
} else console.log('SC Trade Tools : désactivé (SCTT_ENABLED ≠ true)');
await writeJson('meta.json', meta);
// En cas d'échec, les fichiers précédents restent en place et l'appli continue avec eux ; le workflow est marqué en échec (mail de GitHub).
if (failed) process.exit(1);
