// Grilles cargo des vaisseaux (onglet 📦 Cargo de l'appli), d'après l'API publique du wiki Star Citizen
// (https://api.star-citizen.wiki/api/v2/vehicles), qui lit les fichiers du jeu.
//
// Pour chaque grille, on calcule à partir de ses dimensions (1 SCU = cube de 1,25 m) :
//  - le nombre maximal de caisses de chaque taille (une seule taille à la fois) ;
//  - un remplissage complet avec le moins de caisses possible (comme le guide RSI « Cargo Grid Reference Guide »).
// Calcul par découpes successives de la grille en blocs (« guillotine ») : c'est une bonne approximation du rangement
// réel, mais certaines grilles peuvent en accepter un peu plus en jeu.
//
// Sortie : { v: version du jeu, V: [vaisseaux] }
//   V[i] = { n: nom, m: constructeur, scu: capacité totale, g: [grilles] }
//   g[j] = { d: [largeur, longueur, hauteur] en cases de 1,25 m, x: plus grosse caisse acceptée (SCU), ext: grille extérieure (1),
//            max: { taille: nombre max }, fill: { taille: nombre } }

export const U = 1.25;                       // côté d'un SCU en mètres
export const BOX = {                         // dimensions des caisses [largeur, longueur, hauteur] en cases de 1,25 m
  1: [1, 1, 1], 2: [1, 2, 1], 4: [2, 2, 1], 8: [2, 2, 2], 16: [2, 4, 2], 24: [2, 6, 2], 32: [2, 8, 2],
};
export const SIZES = Object.keys(BOX).map(Number).sort((a, b) => b - a);   // de la plus grosse à la plus petite

// Les caisses restent posées à plat : elles tournent seulement autour de l'axe vertical.
const perms = ([a, b, c]) => [[a, b, c], [b, a, c]];
const sorted = d => [...d].sort((a, b) => a - b);

// Tailles de caisses autorisées : celles qui tiennent dans la grille (à plat) et ne dépassent pas la limite (SCU).
export function allowedSizes(dims, limit = 32) {
  return SIZES.filter(s => s <= limit && perms(BOX[s]).some(([x, y, z]) => x <= dims[0] && y <= dims[1] && z <= dims[2]));
}

// Nombre maximal de caisses d'une seule taille dans un bloc a×b×c (découpes guillotine).
export function maxBoxes(dims, size) {
  const box = perms(BOX[size]), memo = new Map();
  const f = (a, b, c) => {
    const k = a * 10000 + b * 100 + c;
    if (memo.has(k)) return memo.get(k);
    let best = 0;
    for (const [x, y, z] of box) if (x <= a && y <= b && z <= c) best = Math.max(best, Math.floor(a / x) * Math.floor(b / y) * Math.floor(c / z));
    if (best > 0) {
      for (let i = 1; i <= a >> 1; i++) best = Math.max(best, f(i, b, c) + f(a - i, b, c));
      for (let i = 1; i <= b >> 1; i++) best = Math.max(best, f(a, i, c) + f(a, b - i, c));
      for (let i = 1; i <= c >> 1; i++) best = Math.max(best, f(a, b, i) + f(a, b, c - i));
    }
    memo.set(k, best);
    return best;
  };
  return f(...dims);
}

// Remplissage complet avec le moins de caisses possible (tailles autorisées). Renvoie { taille: nombre }.
export function minFill(dims, sizes) {
  const memo = new Map();
  const add = (p, q) => { const r = { ...p }; for (const s in q) r[s] = (r[s] || 0) + q[s]; return r; };
  const f = (a, b, c) => {
    const k = a * 10000 + b * 100 + c;
    if (memo.has(k)) return memo.get(k);
    let best = null;
    for (const s of sizes) {                               // un bloc entièrement rempli d'une seule taille
      for (const [x, y, z] of perms(BOX[s])) if (a % x === 0 && b % y === 0 && c % z === 0) {
        const n = (a / x) * (b / y) * (c / z);
        if (!best || n < best.n) best = { n, m: { [s]: n } };
      }
    }
    const cut = (p, q) => { const n = p.n + q.n; if (!best || n < best.n) best = { n, m: add(p.m, q.m) }; };
    for (let i = 1; i <= a >> 1; i++) cut(f(i, b, c), f(a - i, b, c));
    for (let i = 1; i <= b >> 1; i++) cut(f(a, i, c), f(a, b - i, c));
    for (let i = 1; i <= c >> 1; i++) cut(f(a, b, i), f(a, b, c - i));
    memo.set(k, best);
    return best;
  };
  return f(...dims).m;
}

const units = m => Math.round(m / U);

// Plus grosse caisse acceptée, quand elle est plus petite que ce que permettent les dimensions.
// La « taille max » donnée par l'API est souvent fausse (ex. Hermes, Golem OX : 1 SCU au lieu de 32), on ne l'utilise pas.
// Ces limites viennent du guide RSI « Cargo Grid Reference Guide » (Erec, document D4.6.0-2, jeu 4.6) ; à corriger d'après le jeu.
// Valeur : un nombre (toutes les grilles) ou une liste (une valeur par grille, dans l'ordre de l'API).
export const LIMITS = {
  'Apollo Triage': 2, 'Apollo Medivac': 2, 'C8 Pisces': 1, 'C8X Pisces Expedition': 1, 'Cutter': 1, 'Clipper': 2,
  'Carrack': 16, 'Carrack Expedition': 16, 'Idris-M': 16, 'Idris-P': 16, 'Reclaimer': 16,
  'Constellation Mk IV Taurus': [2, 32],
};

// Une grille de l'API → grille compacte de l'appli. limit : plus grosse caisse acceptée (SCU).
export function buildGrid(g, { limit = 32 } = {}) {
  const d = [units(g.width), units(g.length), units(g.height)];
  const sizes = allowedSizes(d, limit);
  if (!sizes.includes(1)) sizes.push(1);
  const max = {};
  for (const s of sizes) max[s] = maxBoxes(d, s);
  return { d, x: sizes[0], ...(g.external ? { ext: 1 } : {}), max, fill: minFill(d, sizes) };
}

export function limitOf(name, i) {
  const l = LIMITS[name] ?? LIMITS[name.replace(/ Wikelo .*| PYAM Exec| \d{4} .*/, '')];
  return Array.isArray(l) ? l[i] ?? 32 : l ?? 32;
}

export function buildCargo(vehicles) {
  const out = [], seen = new Set();
  let version = '';
  for (const v of vehicles) {
    const grids = (v.cargo_grids || []).filter(g => g.width && g.length && g.height);
    if (!grids.length) continue;
    const g = grids.map((x, i) => buildGrid(x, { limit: limitOf(v.name, i) }));
    const key = v.name + '|' + JSON.stringify(g);      // variantes identiques (même nom, mêmes grilles) : une seule fois
    if (seen.has(key)) continue;
    seen.add(key);
    if (v.version > version) version = v.version;
    out.push({ n: v.name, m: v.manufacturer?.name || '', scu: v.cargo_capacity, g, c: v.class_name || '' });
  }
  // Même nom pour plusieurs versions (ex. Galaxy selon son module) : on ajoute la fin du nom interne (« Cargo », « Medical »).
  for (const x of out) {
    if (out.filter(y => y.n === x.n).length > 1) {
      const tag = x.c.split('_').pop();
      if (tag && !x.c.endsWith('_' + x.n.replace(/\W+/g, '_'))) x.n += ` (${tag})`;
    }
  }
  for (const x of out) delete x.c;
  out.sort((a, b) => a.n.localeCompare(b.n));
  return { v: version, V: out };
}
