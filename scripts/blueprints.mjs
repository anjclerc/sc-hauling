// Blueprints de fabrication scmdb (crafting_blueprints-<version>.json) → fichier compact pour l'onglet Missions › Blueprints.
// Sortie : { v, B: [{ n: produit, g: catégorie (fpsgear, vehiclegear…), ty: type, st: sous-type, mf: fabricant, t: durée (s),
//                     sl: [[emplacement, 'r' ressource | 'i' objet, nom, quantité, qualité min., effets de la qualité]], d: 1 si connu par défaut,
//                     effets : [[caractéristique, 1 si ajout (sinon multiplicateur en % d'écart à ×1), effet à 750, effet à 1000]],
//                     m: [missions qui le donnent (index dans missions.json)] }] }
// Les missions reçoivent en retour M[i].bl = [blueprints offerts].
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
// Effet d'une caractéristique à une qualité donnée : les modificateurs scmdb sont des paliers [début, fin] où la valeur
// varie en ligne droite de modifierAtStart à modifierAtEnd. additive = valeur ajoutée (ex. +1 Power Pips), sinon multiplicateur.
function qualityAt(mods, q) {
  const m = mods.find(x => q >= x.startQuality && q <= x.endQuality)
    || mods.reduce((a, x) => Math.abs(x.endQuality - q) < Math.abs(a.endQuality - q) ? x : a);
  const t = m.endQuality > m.startQuality ? Math.min(1, Math.max(0, (q - m.startQuality) / (m.endQuality - m.startQuality))) : 0;
  return m.modifierAtStart + (m.modifierAtEnd - m.modifierAtStart) * t;
}
function qualityEffects(mods) {
  const by = new Map();
  for (const m of (mods || [])) { const k = clean(m.propertyName || m.propertyKey); if (k) (by.get(k) || by.set(k, []).get(k)).push(m); }
  return [...by].map(([k, ms]) => {
    const add = ms.some(m => m.additive) ? 1 : 0;
    const f = q => { const v = qualityAt(ms, q); return Math.round((add ? v : (v - 1) * 100) * 10) / 10; };
    return [k, add, f(750), f(1000)];
  });
}

export function buildBlueprints(cb, version, missions) {
  const bpGroups = missions?.bpGroups || new Map();
  const B = [];
  for (const b of (cb.blueprints || [])) {
    const name = clean(b.cigDataError ? (b.suggestedName || b.productName) : b.productName);
    if (!name) continue;
    const tier = (b.tiers || [])[0] || {};
    const o = { n: name, g: b.gear || '', ty: b.type || '', st: b.subtype || '', t: tier.craftTimeSeconds || 0,
                sl: (tier.slots || []).map(sl => { const op = (sl.options || [])[0] || {};
                  const r = [clean(sl.name), op.type === 'item' ? 'i' : 'r', clean(op.resourceName || op.itemName), +op.quantity || 0, op.minQuality || 0];
                  const qe = qualityEffects(sl.modifiers); if (qe.length) r.push(qe); return r; }) };
    if (b.manufacturer) o.mf = clean(b.manufacturer);
    if (b.isDefault) o.d = 1;
    const ms = bpGroups.get(b.guid);
    if (ms?.length) o.m = [...new Set(ms)];
    B.push(o);
  }
  B.sort((a, b) => a.n.localeCompare(b.n));
  if (missions?.M) {
    missions.M.forEach(m => { delete m.bl; });
    B.forEach((b, i) => (b.m || []).forEach(j => { const m = missions.M[j]; if (m) (m.bl ||= []).push(i); }));
  }
  return { v: version || cb.version, B };
}

// Miniatures des blueprints : image principale de la page du wiki starcitizen.tools (API MediaWiki « pageimages »,
// 50 titres par requête). Sortie : { nom du produit: chemin du fichier sur media.starcitizen.tools, ex. « 1/1d/Fichier.png » }.
// L'appli en tire les miniatures 120 px (liste) et 400 px (détail) : https://media.starcitizen.tools/thumb/<chemin>/<n>px-<fichier>.webp
export async function fetchBpImages(names, getJson) {
  const out = {}, list = [...new Set(names)];
  for (let i = 0; i < list.length; i += 50) {
    const chunk = list.slice(i, i + 50);
    const j = await getJson('https://starcitizen.tools/api.php?action=query&format=json&redirects=1&prop=pageimages&piprop=thumbnail&pithumbsize=120&titles='
      + encodeURIComponent(chunk.join('|')));
    const back = new Map();
    (j.query?.normalized || []).forEach(x => back.set(x.to, x.from));
    (j.query?.redirects || []).forEach(x => back.set(x.to, back.get(x.from) || x.from));
    Object.values(j.query?.pages || {}).forEach(p => {
      const m = /\/thumb\/([0-9a-f]\/[0-9a-f]{2}\/[^/]+)\//.exec(p.thumbnail?.source || '');
      const name = back.get(p.title) || p.title;
      if (m && chunk.includes(name)) out[name] = decodeURIComponent(m[1]);
    });
    await new Promise(r => setTimeout(r, 300));
  }
  return out;
}
