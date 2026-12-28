// Commodités des lieux (stations, villes, avant-postes, points d'intérêt) pour l'onglet Lieu.
//  - UEX (api.uexcorp.uk, sans token) : services du lieu, taille des pads quand elle est renseignée,
//    location / vente de véhicules et taille max des caisses (d'après ses terminaux).
//  - Wiki starcitizen.tools (CC BY-SA) : « Ground vehicle spawning » (pad pour sortir des véhicules terrestres),
//    tableau des pads et des hangars quand UEX ne donne pas les pads.
const UEX = 'https://api.uexcorp.uk/2.0/';
const KINDS = [['space_stations', 's'], ['cities', 'c'], ['outposts', 'o'], ['poi', 'p']];
// Services UEX → lettre (gardée courte : le fichier est chargé par le navigateur)
export const FLAGS = { has_trade_terminal: 'T', has_refuel: 'F', has_repair: 'R', has_refinery: 'Y', has_clinic: 'H', has_food: 'N',
  has_shops: 'B', has_habitation: 'Z', is_armistice: 'A', has_cargo_center: 'C', has_gravity: 'G', has_loading_dock: 'D',
  has_docking_port: 'P', has_freight_elevator: 'E', has_quantum_marker: 'Q' };

const PAD = ['S', 'M', 'L', 'XL'];
// Lit une ligne « Pads » ou « Hangars » du tableau « Landing accomodation » du wiki : "S,M" ; "" = aucun ; null = inconnu
function wikiSizes(t, label) {
  const m = new RegExp("'''" + label + "'''[^\\n]*\\n!Small\\n!Medium\\n!Large\\n!X-large\\n\\|-\\n([\\s\\S]*?)\\n\\|-").exec(t);
  if (!m) return null;
  const cells = m[1].split('\n').map(x => x.replace(/^\|/, '').trim());
  if (cells.length === 4 && cells.every(c => /^[✓✗]$/.test(c))) return PAD.filter((_, i) => cells[i] === '✓').join(',');
  return /unavailable/i.test(m[1]) ? '' : null;
}
export function parseWiki(t) {
  const o = {};
  const v = /\|\s*(?:''')?Ground vehicle spawning(?:''')?\s*\n\|([^\n]*)/i.exec(t);
  if (v) o.veh = /unavailable|✗/i.test(v[1]) || !v[1].trim() ? 0 : 1;
  const p = wikiSizes(t, 'Pads'), h = wikiSizes(t, 'Hangars');
  if (p != null) o.pads = p;
  if (h != null) o.hg = h;
  return o;
}
async function wikiTexts(names, getJson) {
  const out = {}, list = [...new Set(names)];
  for (let i = 0; i < list.length; i += 50) {
    const chunk = list.slice(i, i + 50);
    const j = await getJson('https://starcitizen.tools/api.php?action=query&format=json&formatversion=2&redirects=1&prop=revisions&rvprop=content&rvslots=main&titles='
      + encodeURIComponent(chunk.join('|')));
    const back = new Map();
    (j.query?.normalized || []).forEach(x => back.set(x.to, x.from));
    (j.query?.redirects || []).forEach(x => back.set(x.to, back.get(x.from) || x.from));
    for (const p of j.query?.pages || []) {
      const c = p.revisions?.[0]?.slots?.main?.content, name = back.get(p.title) || p.title;
      if (c && chunk.includes(name)) out[name] = c;
    }
    await new Promise(r => setTimeout(r, 300));
  }
  return out;
}
const normPads = s => s == null ? null : PAD.filter(p => String(s).toUpperCase().split(/[,\s]+/).includes(p)).join(',');

export async function buildLieux(getJson) {
  const places = [];
  for (const [ep, k] of KINDS) {
    const d = (await getJson(UEX + ep)).data || [];
    for (const x of d) {
      if (!x.is_visible || x.is_decommissioned) continue;
      places.push({ k, id: x.id, n: x.name, sy: x.star_system_name || '', pl: x.planet_name || '', mo: x.moon_name || '',
        or: x.orbit_name && x.orbit_name !== x.planet_name ? x.orbit_name : '', x });
    }
  }
  if (places.length < 150) throw new Error(`seulement ${places.length} lieux UEX`);
  // Terminaux : location / achat de véhicules, caisses max (marchandises)
  const terms = (await getJson(UEX + 'terminals')).data || [];
  const keyOf = t => t.id_space_station > 0 ? 's:' + t.id_space_station : t.id_outpost > 0 ? 'o:' + t.id_outpost
    : t.id_poi > 0 ? 'p:' + t.id_poi : t.id_city > 0 ? 'c:' + t.id_city : null;
  const byPlace = {};
  for (const t of terms) {
    if (!t.is_available_live) continue;
    const key = keyOf(t); if (!key) continue;
    const b = byPlace[key] ||= {};
    if (t.type === 'vehicle_rent') b.vr = 1;
    if (t.type === 'vehicle_buy') b.vb = 1;
    if (/^commodity/.test(t.type) && t.max_container_size > (b.box || 0)) b.box = t.max_container_size;
    // Équipements notés au niveau du terminal (plus complet que la fiche du lieu) : quai Hull, monte-charge, port d'amarrage
    for (const [k, l] of [['has_loading_dock', 'D'], ['has_freight_elevator', 'E'], ['has_docking_port', 'P']]) if (t[k] === 1) (b.tf ||= new Set()).add(l);
  }
  const wiki = await wikiTexts(places.map(p => p.n), getJson);
  let nWiki = 0, nVeh = 0;
  const P = places.map(p => {
    const x = p.x, o = { i: p.k + ':' + p.id, n: p.n, k: p.k, sy: p.sy };
    if (p.pl) o.pl = p.pl; if (p.mo) o.mo = p.mo; if (p.or) o.or = p.or;
    const tf = byPlace[p.k + ':' + p.id]?.tf;
    const f = [...new Set([...Object.entries(FLAGS).filter(([key]) => x[key]).map(([, l]) => l), ...(tf || [])])].join('');
    if (f) o.f = f;
    const w = wiki[p.n] ? parseWiki(wiki[p.n]) : null;
    if (wiki[p.n]) { o.w = 1; nWiki++; }
    const uexPads = normPads(x.pad_types);
    if (uexPads) o.pads = uexPads;
    else if (w?.pads != null) { o.pads = w.pads; o.pw = 1; }   // pw : pads lus sur le wiki
    if (w?.hg) o.hg = w.hg;
    if (w?.veh != null) { o.veh = w.veh; if (w.veh) nVeh++; }
    const { tf: _tf, ...bp } = byPlace[o.i] || {}; Object.assign(o, bp);
    return o;
  }).sort((a, b) => a.n.localeCompare(b.n));
  return { data: { src: ['api.uexcorp.uk', 'starcitizen.tools'], P }, count: P.length, wiki: nWiki, vehicles: nVeh };
}

// ---------- Relevé en jeu (data/releve-jeu.json, fait à la main avec le projet local sc-releve) ----------
// Ajoute les lieux que les sources publiques n'ont pas (ex. avant-postes de Nyx I) et complète les autres.
// Renvoie aussi un contrôle : ce qui contredit les sources externes, ce qu'elles savent en plus, et si le relevé est périmé.
const keyName = n => String(n || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/O/g, '0').replace(/I/g, '1');
const minor = v => (String(v || '').match(/^(\d+\.\d+)/) || [])[1] || '';
export function mergeReleve(P, rel, gameVersion, today = new Date()) {
  const ctl = { date: rel?.date, jeu: rel?.jeu, ajoutes: 0, completes: 0, conflits: [], en_plus_ailleurs: [], a_refaire: [] };
  if (!rel?.L?.length) return ctl;
  if (gameVersion && minor(gameVersion) && minor(gameVersion) !== minor(rel.jeu))
    ctl.a_refaire.push(`nouvelle version du jeu : ${gameVersion} (relevé fait en ${rel.jeu})`);
  const age = (today - new Date(rel.date)) / 864e5;
  if (age > 90) ctl.a_refaire.push(`relevé vieux de ${Math.round(age)} jours`);
  const byKey = new Map(P.map(p => [keyName(p.n), p]));
  for (const r of rel.L) {
    const p = byKey.get(keyName(r.n));
    if (!p) {
      const o = { i: 'r:' + keyName(r.n).toLowerCase(), n: r.n, k: r.k, sy: r.sy, rj: r.d };
      if (r.pl) o.pl = r.pl;
      if (r.pads) o.pads = r.pads;
      if (r.pc) o.pc = r.pc;
      if (r.cb) o.cb = r.cb;
      P.push(o); ctl.ajoutes++;
      continue;
    }
    // le lieu existe ailleurs : on complète sans écraser, et on signale les désaccords
    p.rj = r.d;
    if (r.cb) p.cb = r.cb;
    if (r.pc) p.pc = r.pc;
    if (r.pads && !p.pads) { p.pads = r.pads; delete p.pw; ctl.completes++; }
    else if (r.pads && p.pads && p.pads !== r.pads) ctl.conflits.push(`${r.n} : pads ${p.pads} (${p.pw ? 'wiki' : 'UEX'}) ≠ ${r.pads} (relevé)`);
    else if (!r.pads && p.pads) ctl.en_plus_ailleurs.push(`${r.n} : pads ${p.pads} (${p.pw ? 'wiki' : 'UEX'}), aucun lu dans le relevé`);
  }
  P.sort((a, b) => a.n.localeCompare(b.n));
  return ctl;
}
