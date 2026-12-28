// Conversion des missions scmdb (merged-<version>.json) en un fichier compact pour l'onglet Missions de l'appli.
// Les variantes d'une même mission (systèmes, régions, difficulté) sont regroupées :
// même faction, même titre, même échelle de réputation et même plage de rangs.
//
// Sortie : { v, S: échelles de réputation, F: factions, M: missions }
//   S[i] = [nom interne, nom affiché, [noms des rangs], [réputation minimale de chaque rang]]
//   F[i] = nom de la faction
//   M[i] = { t: titre, f: faction, ty: type, ca: catégorie, s: échelle (-1 = aucune), r0: rang min, r1: rang max (null = aucun),
//            u: [récompense min, max] aUEC, bi: coût d'entrée (aUEC), ac: où l'accepter, lo: lieux de la mission (15 max, loN = total), sy: systèmes, n: nombre de variantes, rep: réputation gagnée, rg: [[faction, échelle, quantité]] réputations que la mission fait monter, rf: faction du rang demandé (si ≠ f),
//            il: illégale, once: une seule fois, solo: non partageable,
//            pre: { n: nombre de missions à finir, g: [missions qui débloquent] } | { ev: événement, pts: points },
//            intro: [missions d'introduction à finir], un: [missions débloquées], lk: [blocages de réputation], bp: nb de pools de blueprints,
//            li: [tous les lieux de la mission, index dans LL], z: [zones où elle se déroule, index dans Z],
//            se: index de sa série dans SE,
//            en: [configurations de vaisseaux (3 max)], chaque configuration = [[rôle, index dans SP, min, max, [index dans CM]], …],
//            ho: [[marchandise, SCU min, SCU max, caisse max (SCU, 0 = libre)], …] (hauling) }
//   SP[i] = [noms des vaisseaux possibles]   CM[i] = [nom du manifeste, remplissage min, max, [[ressource, probabilité], …]]
//   SE[i] = [missions de la série, de la plus facile à la plus difficile] : même famille de contrats scmdb
//           (ex. HeadHunters_ShipAmbush_*_Intro / _Easy / … / _Super), on progresse en montant de rang
//   Z[i] = [clé scmdb, nom, système, [lieux principaux]]   zones de scmdb : une par planète de Stanton (avec lunes et L1–L5),
//          régions A à D de Pyro, Nyx ; plus « tout le système » pour les lieux sans zone précise
//   LL[i] = [nom du lieu, type (Planet, Moon, Station, Outpost…), [zones]]

const clean = s => String(s || '').replace(/\s+/g, ' ').trim();

export function buildMissions(md, version) {
  const scopeIds = Object.keys(md.scopes || {});
  const S = scopeIds.map(id => {
    const s = md.scopes[id], ranks = [...(s.ranks || [])].sort((a, b) => a.rankIndex - b.rankIndex);
    return [s.scopeName, s.displayName, ranks.map(r => r.name), ranks.map(r => r.minReputation)];
  });
  const scopeIdx = new Map(scopeIds.map((id, i) => [id, i]));
  const rankOf = new Map();   // guid du rang → [échelle, index]
  scopeIds.forEach((id, si) => (md.scopes[id].ranks || []).forEach(r => rankOf.set(r.guid, [si, r.rankIndex])));

  const facNames = [], facIdx = new Map();
  const fac = guid => {
    const name = clean(md.factions?.[guid]?.name) || 'Sans faction';
    if (!facIdx.has(name)) { facIdx.set(name, facNames.length); facNames.push(name); }
    return facIdx.get(name);
  };

  // Missions retenues : visibles (mobiGlas, ou terminal de guilde / tableau d'annonces), pas des sous-missions,
  // pas liées à un événement inactif. Les missions des halls de guilde sont « masquées du mobiGlas » mais ont un « board ».
  const live = (md.contracts || []).filter(c => (!c.hideInMobiGlas || c.board) && !c.parentId &&
    !(c.requiredScenarios?.length && !c.requiredScenarios.some(s => s.enabled)));

  // ---- Zones (régions scmdb) et table des lieux ----
  const ZONE_KEYS = ['Stanton1', 'Stanton2', 'Stanton3', 'Stanton4', 'RegionA', 'RegionB', 'RegionC', 'RegionD', 'Nyx'];
  const SYS_ZONE = { Stanton: 'Stanton', Pyro: 'Pyro', Nyx: 'Nyx' };
  const okName = n => n && !/^[@<]/.test(n);
  const Z = [], zoneIdx = new Map(), zonesOfName = new Map();
  for (const k of ZONE_KEYS) {
    const r = md.regions?.[k]; if (!r) continue;
    const locs = (r.locations || []).filter(l => okName(clean(l.name)));
    const sys = r.system || 'Nyx';
    const name = k.startsWith('Region') ? `Pyro ${k.slice(6)}` : k === 'Nyx' ? 'Nyx' : clean(locs[0]?.name);
    const main = locs.filter(l => ['Planet', 'Moon', 'Station'].includes(l.navIcon) || /Station|Checkmate|Orbituary|Ruin|Gaslight|Rat's Nest|Patch City|Starlight/.test(l.name))
      .map(l => clean(l.name)).filter(n => n !== name && !/Clinic|System$/.test(n));
    zoneIdx.set(k, Z.length); Z.push([k, name, sys, [...new Set(main)].slice(0, 6)]);
    for (const l of locs) { const n = clean(l.name); if (!zonesOfName.has(n)) zonesOfName.set(n, new Set()); zonesOfName.get(n).add(Z.length - 1); }
  }
  // Régions par planète de Pyro (lieux absents des régions A à D) → zone A à D de la planète
  for (const [k, z] of [['Pyro1', 'RegionA'], ['Pyro2', 'RegionA'], ['Pyro3', 'RegionB'], ['Pyro5', 'RegionC'], ['Pyro6', 'RegionD']]) {
    const zi = zoneIdx.get(z); if (zi == null) continue;
    for (const l of (md.regions?.[k]?.locations || [])) { const n = clean(l.name); if (okName(n) && !zonesOfName.has(n)) zonesOfName.set(n, new Set([zi])); }
  }
  for (const sys of Object.keys(SYS_ZONE)) if (sys !== 'Nyx') { zoneIdx.set(sys, Z.length); Z.push([sys, `${sys} (tout le système)`, sys, []]); }
  const zoneNames = [...zonesOfName.keys()].sort((a, b) => b.length - a.length);
  // Villes, stations et sites connus absents des régions scmdb (contrôlé à la main le 01.12.2026)
  const PLACE_RULES = [
    [/Lorville|Everus Harbor|Teasa|HDPC|Stanton I\b|S1DC|Maria Pure of Heart|Ariel/, 'Stanton1'],
    [/Orison|Seraphim|August Dunlow|Grim HEX|Kareah|Stanton II\b|S2DC/, 'Stanton2'],
    [/Area ?18|Riker|Baijini|Stanton III\b|S3DC/, 'Stanton3'],
    [/New Babbage|NB Int|Port Tressler|Stanton IV\b|S4DC|Sakura Sun/, 'Stanton4'],
    [/RR_P3_/, 'RegionB'], [/Pyro 5[a-f] /, 'RegionC'],
  ];
  const wordIn = (n, w) => new RegExp('(^|[^A-Za-z])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^A-Za-z]|$)').test(n);
  const zonesFor = v => {
    const n = clean(v.name).replace(/^(ARC|CRU|HUR|MIC)-L(\d)\b/, '$1 L$2').replace(/^P(\d) L(\d)_/, 'PYR$1 L$2 ');
    for (const k of [n, v.moon, v.planet].filter(Boolean)) if (zonesOfName.has(clean(k))) return [...zonesOfName.get(clean(k))];
    const pre = zoneNames.find(x => x.length > 3 && n.startsWith(x + ' '));   // « Checkmate Clinic » → Checkmate
    if (pre) return [...zonesOfName.get(pre)];
    const rule = PLACE_RULES.find(([re]) => re.test(n));
    if (rule && zoneIdx.has(rule[1])) return [zoneIdx.get(rule[1])];
    const word = zoneNames.find(x => x.length >= 3 && wordIn(n, x));   // « the Cellin wreck site » → Cellin
    if (word) return [...zonesOfName.get(word)];
    const sz = v.system && zoneIdx.get(SYS_ZONE[v.system]);
    return sz != null ? [sz] : [];
  };
  const LL = [], llByName = new Map(), llOfId = new Map();
  const locIdx = id => {
    if (llOfId.has(id)) return llOfId.get(id);
    const v = md.locationPools?.[id], n = v && clean(v.name);
    let i = -1;
    if (v && okName(n)) {
      const zs = zonesFor(v);
      if (llByName.has(n)) { i = llByName.get(n); const e = LL[i]; e[2] = [...new Set([...e[2], ...zs])]; if (e[1] === 'Destination' && v.type !== 'Destination') e[1] = v.type; }
      else { i = LL.length; llByName.set(n, i); LL.push([n, v.type, zs]); }
    }
    llOfId.set(id, i); return i;
  };

  // ---- Vaisseaux rencontrés et cargaisons (tables partagées) ----
  const SP = [], spIdx = new Map(), CMt = [], cmIdx = new Map();
  const spOf = id => { if (spIdx.has(id)) return spIdx.get(id); const l = md.shipPools?.[id]; const i = Array.isArray(l) && l.length ? SP.push([...l].sort()) - 1 : -1; spIdx.set(id, i); return i; };
  const cmOf = key => {
    if (cmIdx.has(key)) return cmIdx.get(key);
    const k = key.split('/').pop(), c = md.cargoManifestPools?.[k];
    let i = -1;
    if (c) i = CMt.push([k, c.fillMin ?? 0, c.fillMax ?? 0, (c.resources || []).filter(r => r.name && !/^[0-9a-f]{8}$/.test(r.name)).map(r => [clean(r.name), +(+r.prob || 0).toFixed(3)])]) - 1;
    cmIdx.set(key, i); return i;
  };
  const encOf = c => {
    const gs = c.shipEncounters?.spawnConfig?.groups || [];
    const out = [];
    for (const g of gs) {
      let mn = 0, mx = 0; const cms = new Set();
      for (const w of g.waves || []) { mn += +w.minShips || 0; mx += +w.maxShips || 0; for (const sl of w.slots || []) for (const m of [].concat(sl.cargoManifest || [])) { const ci = cmOf(m); if (ci >= 0) cms.add(ci); } }
      const sp = spOf(g.poolId); if (sp < 0) continue;
      out.push([clean(g.role), sp, mn, mx, [...cms]]);
    }
    return out;
  };

  const groups = [], gByKey = new Map(), gOfContract = new Map(), gByDebug = new Map();
  // Séries : contrats de la même famille avec un niveau de difficulté en suffixe
  const DIFF = ['Intro', 'VeryEasy', 'Easy', 'Medium', 'Hard', 'VeryHard', 'Super', 'Extreme'];
  const SERIES_RE = new RegExp(`_(${DIFF.join('|')})$`);
  const SYS_TOKEN = /^(Stanton\d?|Pyro\d?|Nyx|PyroAndNyx|StantonAndPyro|StantonAndNyx|StantonPyroNyx|Region[A-D])$/;
  const series = new Map();   // famille → Map(groupe → niveau)
  for (const c of live) {
    const st = c.minStanding ? rankOf.get(c.minStanding.guid) : null;
    const mx = c.maxStanding ? rankOf.get(c.maxStanding.guid) : null;
    const s = st ? st[0] : (mx ? mx[0] : (c.minStanding?.scopeGuid ? scopeIdx.get(c.minStanding.scopeGuid) ?? -1 : -1));
    const r0 = st ? st[1] : 0, r1 = mx ? mx[1] : null;
    const f = fac(c.factionGuid), title = clean(c.title) || c.debugName;
    const key = [f, title, s, r0, r1].join('|');
    let g = gByKey.get(key);
    // faction chez qui le rang est demandé (ex. mission de la Mercenary Guild qui demande un rang chez Eckhart Security)
    const rgu = (c.minStanding || c.maxStanding)?.factions?.[0]?.guid, rf = rgu ? fac(rgu) : f;
    if (!g) {
      g = { rf, t: title, f, ty: clean(c.missionType), ca: c.category, s, r0, r1, u: [Infinity, 0], sy: new Set(), n: 0, rep: 0, rg: new Map(),
            il: 0, once: 0, solo: 0, gb: new Set(), nb: 0, mg: 0, _pre: [], _intro: new Set(), _give: new Set(), lk: new Set(), bp: 0, bi: 0, _bps: new Set(), ac: new Set(), lo: new Set(), li: new Set(), z: new Set(), _en: new Map(), _ho: new Map() };
      gByKey.set(key, g); groups.push(g);
    }
    g.n++;
    if (c.rewardUEC > 0) { g.u[0] = Math.min(g.u[0], c.rewardUEC); g.u[1] = Math.max(g.u[1], c.rewardUEC); }
    for (const sy of (c.systems || c.availableSystems || [])) g.sy.add(sy);
    if (c.illegal) g.il = 1;
    if (c.buyIn > g.bi) g.bi = c.buyIn;
    for (const l of (c.prerequisites?.location || [])) if (l?.name && l.navIcon !== 'Star') g.ac.add(clean(l.name));   // un système entier n'est pas un lieu précis   // où accepter la mission
    const ids = [...(c.locations || []), ...(c.destinations || []), ...(c.locationSets || []).flatMap(x => [...(x.locations || []), ...(x.destinations || [])])];
    for (const id of ids) { const n = clean(md.locationPools?.[id]?.name); if (n) g.lo.add(n); const li = locIdx(id); if (li >= 0) g.li.add(li); }   // où elle se déroule
    for (const r of (c.pyroRegion || [])) { const z = zoneIdx.get('Region' + r); if (z != null) g.z.add(z); }
    if (c.onceOnly) g.once = 1;
    // Où l'accepter : terminal d'une guilde (hall de guilde), tableau d'annonces, ou mobiGlas
    const board = c.board && md.boardPools?.[c.board.id];
    if (board?.kind === 'notice') g.nb = 1;
    else if (board) for (const t of (board.terminals || [])) { const n = clean(md.factions?.[t.guildGuid]?.name); if (n) g.gb.add(n); }
    if (!c.hideInMobiGlas) g.mg = 1;
    if (c.canBeShared === false) g.solo = 1;
    const fr = md.factionRewardsPools?.[c.factionRewardsIndex];
    if (Array.isArray(fr)) {
      const own = fr.find(x => x.factionGuid === c.factionGuid) || fr[0]; if (own?.amount > g.rep) g.rep = own.amount;
      // Toutes les réputations que la mission fait monter : faction + échelle (Standing, Security, Hauling, guilde…) + quantité max
      for (const x of fr) { const si = scopeIdx.get(x.scopeGuid); if (si == null || !(x.amount > 0)) continue;
        const k = fac(x.factionGuid) + '|' + si; if (!(g.rg.get(k) >= x.amount)) g.rg.set(k, x.amount); }
    }
    const cct = c.prerequisites?.completedContractTags;
    if (cct?.tags?.length) g._pre.push(cct);
    for (const it of (c.requiredIntros || [])) g._intro.add(it.debugName);
    for (const t of (c.completionTags || [])) g._give.add(t.tag);
    for (const l of (c.reputationLockout || [])) g.lk.add(`${clean(l.factionName)} : ${clean(l.minStanding?.name)}${l.maxStanding?.name ? ' – ' + clean(l.maxStanding.name) : ''}`);
    g.bp = Math.max(g.bp, (c.blueprintRewards || []).length);
    for (const br of (c.blueprintRewards || [])) for (const b of (md.blueprintPools?.[br.blueprintPool]?.blueprints || [])) g._bps.add(b.blueprintRecord);
    gOfContract.set(c.id, g); gByDebug.set(c.debugName, g);
    const en = encOf(c); if (en.length) g._en.set(JSON.stringify(en), en);
    const hos = Array.isArray(c.haulingOrders) ? c.haulingOrders : (c.haulingOrders?.options || []).flat();   // « or » : une des options
    for (const h of hos) {
      if (!h || typeof h !== 'object') continue;
      const n = clean(md.resourcePools?.[h.resource]?.name); if (!n) continue;
      const cur = g._ho.get(n) || [n, Infinity, 0, 0];
      cur[1] = Math.min(cur[1], +(h.minSCU ?? h.minAmount) || 0); cur[2] = Math.max(cur[2], +(h.maxSCU ?? h.maxAmount) || 0); cur[3] = Math.max(cur[3], h.maxContainerSize > 0 ? +h.maxContainerSize : 0);
      g._ho.set(n, cur);
    }
    const sm = SERIES_RE.exec(c.debugName || '');
    if (sm) {   // famille sans le système : HeadHunters_ShipAmbush_Stanton_Medium → HeadHunters_ShipAmbush
      const fam = c.debugName.slice(0, sm.index).split('_').filter(x => !SYS_TOKEN.test(x)).join('_');
      if (!series.has(fam)) series.set(fam, new Map());
      const lvl = DIFF.indexOf(sm[1]);
      const cur = series.get(fam).get(g);
      if (cur == null || lvl < cur) series.get(fam).set(g, lvl);
    }
  }

  const idx = new Map(groups.map((g, i) => [g, i]));
  const givers = new Map();   // tag → missions qui le donnent
  for (const g of groups) for (const t of g._give) { if (!givers.has(t)) givers.set(t, new Set()); givers.get(t).add(idx.get(g)); }

  const M = groups.map((g, i) => {
    const o = { t: g.t, f: g.f, ty: g.ty, ca: g.ca, s: g.s, r0: g.r0, r1: g.r1,
                u: g.u[1] ? [g.u[0], g.u[1]] : null, sy: [...g.sy].sort(), n: g.n };
    if (g.rep) o.rep = g.rep;
    if (g.rf !== g.f && g.s >= 0) o.rf = g.rf;   // rang demandé chez une autre faction que celle de la mission
    if (g.rg.size) o.rg = [...g.rg].map(([k, a]) => [...k.split('|').map(Number), a]);   // [faction, échelle, quantité]
    if (g.il) o.il = 1;
    if (g.bi) o.bi = g.bi;
    if (g.ac.size) o.ac = [...g.ac].sort();
    if (g.gb.size) o.gb = [...g.gb].sort();   // guildes dont le terminal (hall de guilde) propose la mission
    if (g.nb) o.nb = 1;                       // tableau d'annonces (Nyx I)
    if ((g.gb.size || g.nb) && !g.mg) o.hm = 1;   // absente du mobiGlas : seulement au terminal
    if (g.lo.size) { const lo = [...g.lo].sort(); o.lo = lo.slice(0, 15); if (lo.length > 15) o.loN = lo.length; }
    if (g.li.size) o.li = [...g.li].sort((a, b) => a - b);
    const zs = new Set(g.z); for (const li of g.li) for (const z of LL[li][2]) zs.add(z);
    if (zs.size) o.z = [...zs].sort((a, b) => a - b);
    if (g._en.size) o.en = [...g._en.values()].slice(0, 3);
    if (g._ho.size) o.ho = [...g._ho.values()].map(h => [h[0], h[1] === Infinity ? 0 : h[1], h[2], h[3]]);
    if (g.once) o.once = 1;
    if (g.solo) o.solo = 1;
    if (g.bp) o.bp = g.bp;
    if (g.lk.size) o.lk = [...g.lk];
    // Prérequis : la condition la plus courante parmi les variantes
    if (g._pre.length) {
      const p = g._pre[0], ev = md.eventScopes?.[p.tags[0]];
      if (ev) o.pre = { ev: clean(ev.eventName), pts: p.requiredCountValue || 0 };
      else {
        const gs = new Set();
        for (const t of p.tags) for (const j of (givers.get(t) || [])) if (j !== i) gs.add(j);
        if (gs.size) o.pre = { n: p.requiredCountValue || 1, g: [...gs] };
      }
    }
    const intro = [...g._intro].map(d => gByDebug.get(d)).filter(Boolean).map(x => idx.get(x)).filter(j => j !== i);
    if (intro.length) o.intro = [...new Set(intro)];
    return o;
  });
  // Séries (au moins 2 titres différents), triées par niveau puis par rang
  const SE = [];
  for (const [, mp] of series) {
    const items = [...mp].map(([g, lvl]) => ({ i: idx.get(g), lvl, g })).sort((a, b) => a.lvl - b.lvl || a.g.r0 - b.g.r0);
    const seen = new Set(), list = [];
    for (const x of items) { const k = x.g.t; if (seen.has(k)) continue; seen.add(k); list.push(x.i); }
    if (list.length < 2) continue;
    const key = list.join(',');
    let si = SE.findIndex(l => l.join(',') === key);
    if (si < 0) { si = SE.length; SE.push(list); }
    for (const x of items) if (M[x.i].se == null) M[x.i].se = si;
  }
  // Missions débloquées (sens inverse des prérequis)
  M.forEach((o, i) => { for (const j of [...(o.pre?.g || []), ...(o.intro || [])]) (M[j].un ||= []).includes(i) || M[j].un.push(i); });
  const out = { v: version || md.version, S, F: facNames, Z, LL, SE, SP, CM: CMt, M };
  // Blueprints offerts par chaque mission (guid → missions), non publié tel quel : sert à relier les deux fichiers
  const bpGroups = new Map();
  groups.forEach((g, i) => { for (const b of g._bps) { if (!bpGroups.has(b)) bpGroups.set(b, []); bpGroups.get(b).push(i); } });
  Object.defineProperty(out, 'bpGroups', { value: bpGroups, enumerable: false });
  return out;
}
