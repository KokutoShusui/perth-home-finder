/* Perth Home Finder — stage 1: suburb ranking map.
   All scoring runs in the browser; data comes from data/*.json built monthly by pipeline/build.py. */
(() => {
  'use strict';

  const STORE_KEY = 'phf-profile-v1';
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ------------------------------------------------------------------ factor model
  const CATS = [
    { id: 'schools', label: 'Schools', note: 'Nearby public, Catholic and independent schools and their ICSEA (socio-educational advantage). Public intake zones and NAPLAN/ATAR arrive in a later stage.' },
    { id: 'future', label: 'Future growth', note: 'New and planned train stations near homes, local income growth (ATO), population growth since 2021 (ABS), and 10-year price growth when price data is connected.' },
    { id: 'commute', label: 'Commute', note: 'The longer of your workplace drives, estimated for peak hour.' },
    { id: 'family', label: 'Young family', note: 'Childcare, playgrounds, parks, pools and sport, and how many children live there.' },
    { id: 'lifestyle', label: 'Liveability', note: 'Beach, river, parks, shops, GPs, cafés, train stations and libraries.' },
    { id: 'quiet', label: 'Quiet streets', note: 'Share of homes away from freeways, main roads, rail lines, shopping centres, industry and nightlife.' },
    { id: 'community', label: 'Community', note: 'Local incomes (ATO 2023–24), socio-economic advantage and home ownership. WA Police no longer publish suburb-level crime in bulk, so crime is not scored.' },
    { id: 'climate', label: 'Climate resilience', note: 'Sea-breeze proximity, green space, bushfire-prone and flood-prone land.' },
    { id: 'block', label: 'Block size', note: 'Estimated typical block for a house and how much of the suburb is separate houses.' },
  ];

  const F = {
    dist: (v) => v == null ? '—' : v < 1000 ? `${Math.round(v / 10) * 10} m` : `${(v / 1000).toFixed(1)} km`,
    pct: (v) => v == null ? '—' : `${Math.round(v * 100)}%`,
    pctpa: (v) => v == null ? '—' : `${(v * 100).toFixed(1)}% a year`,
    num: (v) => v == null ? '—' : Math.round(v).toLocaleString('en-AU'),
    dec: (v) => v == null ? '—' : (Math.round(v * 10) / 10).toLocaleString('en-AU'),
    min: (v) => v == null ? '—' : `${Math.round(v)} min`,
    m2: (v) => v == null ? '—' : `${Math.round(v / 10) * 10} m²`,
    money: (v) => v == null ? '—' : v >= 1e6 ? `$${(v / 1e6).toFixed(2)}m` : `$${Math.round(v / 1000)}k`,
    noise: (v) => v == null ? '—' : (Math.round(v * 100) / 100).toFixed(2),
  };

  // id, category, label, direction (+1 higher is better), format, sub-weight, source key, sector
  const METRICS = [
    ['icsea_public_primary', 'schools', 'Nearest public primary: ICSEA', 1, 'num', 1.5, 'schools', 'public'],
    ['dist_public_primary_m', 'schools', 'Nearest public primary', -1, 'dist', 1, 'schools', 'public'],
    ['icsea_public_secondary', 'schools', 'Nearest public high school: ICSEA', 1, 'num', 1.5, 'schools', 'public'],
    ['dist_public_secondary_m', 'schools', 'Nearest public high school', -1, 'dist', 1, 'schools', 'public'],
    ['top_courses_public_secondary', 'schools', 'Nearest public high school: ATAR courses with top results', 1, 'dec', 1.5, 'scsa', 'public'],
    ['best_top_courses_10km', 'schools', 'Strongest ATAR school within 10 km (any sector)', 1, 'dec', 1, 'scsa'],
    ['best_catholic_icsea_5km', 'schools', 'Best Catholic school within 5 km: ICSEA', 1, 'num', 1, 'schools', 'catholic'],
    ['catholic_schools_5km', 'schools', 'Catholic schools within 5 km', 1, 'dec', 0.5, 'schools', 'catholic'],
    ['dist_catholic_m', 'schools', 'Nearest Catholic school', -1, 'dist', 0.5, 'schools', 'catholic'],
    ['best_independent_icsea_5km', 'schools', 'Best independent school within 5 km: ICSEA', 1, 'num', 1, 'schools', 'independent'],
    ['independent_schools_5km', 'schools', 'Independent schools within 5 km', 1, 'dec', 0.5, 'schools', 'independent'],
    ['dist_independent_m', 'schools', 'Nearest independent school', -1, 'dist', 0.5, 'schools', 'independent'],

    ['new_station_share', 'future', 'Homes within 2.5 km of a new or planned station', 1, 'pct', 1, 'infrastructure'],
    ['dist_new_station_m', 'future', 'Nearest new or planned station', -1, 'dist', 1, 'infrastructure'],
    ['growth_10y_pa', 'future', 'House price growth, last 10 years', 1, 'pctpa', 1.5, 'prices'],
    ['income_growth_pa', 'future', 'Local income growth, last 5 years', 1, 'pctpa', 1, 'ato_income'],
    ['pop_growth_pa', 'future', 'Population growth since 2021', 1, 'pctpa', 0.6, 'erp'],

    ['commute_worst', 'commute', 'Longer of your commutes (peak estimate)', -1, 'min', 1, 'drive_times'],

    ['dist_childcare_m', 'family', 'Nearest childcare or kindy', -1, 'dist', 1, 'osm_places', undefined, 'dist_good_ldc_m'],
    ['dist_good_ldc_m', 'family', 'Nearest long day care rated Meeting or Exceeding', -1, 'dist', 1, 'childcare'],
    ['ldc_places_2km', 'family', 'Long day care places within 2 km', 1, 'dec', 0.5, 'childcare'],
    ['dist_playground_m', 'family', 'Nearest playground', -1, 'dist', 1, 'osm_places'],
    ['playgrounds_1km', 'family', 'Playgrounds within 1 km', 1, 'dec', 0.7, 'osm_places'],
    ['dist_park_m', 'family', 'Nearest park or reserve', -1, 'dist', 1, 'mesh_blocks'],
    ['dist_pool_m', 'family', 'Nearest public pool', -1, 'dist', 0.6, 'osm_places'],
    ['dist_sport_m', 'family', 'Nearest sports or leisure centre', -1, 'dist', 0.6, 'osm_places'],
    ['kids_share_now', 'family', 'Residents aged 0–14', 1, 'pct', 0.6, 'erp'],
    ['kids_share', 'family', 'Residents aged 0–14 (2021)', 1, 'pct', 0.6, 'census', null, 'kids_share_now'],

    ['dist_beach_m', 'lifestyle', 'Nearest ocean beach', -1, 'dist', 1, 'osm_roads_rail'],
    ['dist_river_m', 'lifestyle', 'Nearest river foreshore', -1, 'dist', 0.6, 'osm_roads_rail'],
    ['park_share', 'lifestyle', 'Parkland share of the suburb', 1, 'pct', 1, 'mesh_blocks'],
    ['dist_supermarket_m', 'lifestyle', 'Nearest supermarket', -1, 'dist', 1, 'osm_places'],
    ['dist_gp_m', 'lifestyle', 'Nearest GP or clinic', -1, 'dist', 0.8, 'osm_places'],
    ['dist_pharmacy_m', 'lifestyle', 'Nearest pharmacy', -1, 'dist', 0.5, 'osm_places'],
    ['cafes_1km', 'lifestyle', 'Cafés and restaurants within 1 km', 1, 'dec', 0.7, 'osm_places'],
    ['dist_station_m', 'lifestyle', 'Nearest train station', -1, 'dist', 0.8, 'osm_places'],
    ['dist_library_m', 'lifestyle', 'Nearest library', -1, 'dist', 0.4, 'osm_places'],
    ['dist_hospital_m', 'lifestyle', 'Nearest hospital', -1, 'dist', 0.3, 'osm_places'],

    ['quiet_share', 'quiet', 'Homes in quiet spots', 1, 'pct', 1.5, 'osm_roads_rail'],
    ['noise_index', 'quiet', 'Average traffic and activity noise score (0 = quiet)', -1, 'noise', 1, 'osm_roads_rail'],
    ['share_near_freeway', 'quiet', 'Homes within 150 m of a freeway or highway', -1, 'pct', 1, 'osm_roads_rail'],
    ['share_near_main_road', 'quiet', 'Homes within 60 m of a main road', -1, 'pct', 0.7, 'osm_roads_rail'],
    ['share_near_rail', 'quiet', 'Homes within 100 m of a rail line', -1, 'pct', 0.7, 'osm_roads_rail'],
    ['infill_rate', 'quiet', 'Apartments and townhouses approved since mid-2021, per 100 homes', -1, 'dec', 0.6, 'approvals'],

    ['median_taxable_income', 'community', 'Median taxable income (postcode)', 1, 'money', 1, 'ato_income'],
    ['irsad_score', 'community', 'Socio-economic advantage (SEIFA IRSAD)', 1, 'num', 0.6, 'seifa'],
    ['owner_share', 'community', 'Homes owned or being bought', 1, 'pct', 0.4, 'census'],
    ['crime_rate', 'community', 'Recorded crime per 1,000 residents', -1, 'dec', 1.5, 'crime'],

    ['dist_coast_m', 'climate', 'Distance to the coast (sea breeze)', -1, 'dist', 1, 'osm_roads_rail'],
    ['park_share', 'climate', 'Green space share of the suburb', 1, 'pct', 0.5, 'mesh_blocks'],
    ['share_bushfire', 'climate', 'Homes in bushfire-prone areas', -1, 'pct', 1, 'bushfire'],
    ['share_flood', 'climate', 'Homes in mapped floodplain', -1, 'pct', 1, 'flood'],

    ['est_block_m2', 'block', 'Estimated typical block (land per home), scored against your minimum', 1, 'm2', 2, 'mb_counts'],
    ['house_share', 'block', 'Separate houses (share of homes)', 1, 'pct', 1, 'census'],
  ].map(([id, cat, label, dir, fmt, w, src, sector, supersededBy]) => ({ id, cat, label, dir, fmt, w, src, sector, supersededBy }));

  // public schools entered only by academic selection (no local intake area)
  const SELECTIVE = new Set(['Perth Modern School']);

  const PRESETS = {
    young_family: { label: 'Young family', w: { schools: 18, future: 12, commute: 13, family: 10, lifestyle: 10, quiet: 9, community: 4, climate: 4, block: 20 } },
    professional: { label: 'Professional couple', w: { schools: 4, future: 15, commute: 25, family: 3, lifestyle: 25, quiet: 10, community: 8, climate: 5, block: 5 } },
    first_home: { label: 'First-home buyer', w: { schools: 12, future: 20, commute: 20, family: 10, lifestyle: 13, quiet: 8, community: 7, climate: 5, block: 5 } },
    retiree: { label: 'Retiree', w: { schools: 0, future: 5, commute: 0, family: 3, lifestyle: 30, quiet: 25, community: 12, climate: 15, block: 10 } },
    investor: { label: 'Investor', w: { schools: 10, future: 35, commute: 15, family: 5, lifestyle: 15, quiet: 5, community: 10, climate: 0, block: 5 } },
  };

  const DEALBREAKERS = [
    { id: 'aircraft', label: 'Aircraft noise', hint: 'Remove suburbs where over 20% of homes are inside the Perth Airport ANEF 20+ noise contours.',
      test: (p) => p.share_aircraft_noise != null && p.share_aircraft_noise > 0.2, why: (p) => `${F.pct(p.share_aircraft_noise)} of homes inside airport noise contours` },
    { id: 'freewayRail', label: 'Freeway or rail noise', hint: 'Remove suburbs where over 35% of homes are within 150 m of a freeway or 100 m of a rail line. Individual addresses are checked in the address report.',
      test: (p) => (p.share_near_freeway ?? 0) + (p.share_near_rail ?? 0) > 0.35, why: (p) => `${F.pct((p.share_near_freeway ?? 0) + (p.share_near_rail ?? 0))} of homes beside a freeway or rail line` },
    { id: 'hazards', label: 'Bushfire or flood risk', hint: 'Remove suburbs where 80% or more of homes are bushfire-prone or in a mapped floodplain. Smaller shares lower the Climate resilience score instead.',
      test: (p) => (p.share_bushfire ?? 0) >= 0.8 || (p.share_flood ?? 0) >= 0.8, why: (p) => (p.share_bushfire ?? 0) >= 0.8 ? `${F.pct(p.share_bushfire)} of homes bushfire-prone` : `${F.pct(p.share_flood)} of homes in a floodplain` },
    { id: 'infill', label: 'Heavy infill and apartments', hint: 'Remove suburbs where flats and apartments are over 25% of homes (2021 Census, rolled forward with apartments and townhouses approved since).',
      test: (p) => (p.flat_share_now ?? p.flat_share) != null && (p.flat_share_now ?? p.flat_share) > 0.25, why: (p) => `About ${F.pct(p.flat_share_now ?? p.flat_share)} of homes are flats or apartments` },
    { id: 'budget', label: 'Over my budget', hint: 'Remove suburbs whose median house price is above your maximum. Needs price data.',
      test: (p, prof) => p.median_house_price != null && p.median_house_price > prof.budgetMax, why: (p) => `Median house ${F.money(p.median_house_price)}` },
    { id: 'minBlock', label: 'Small blocks', hint: 'Remove suburbs whose estimated typical block is under your minimum land size (set under Homes for sale).',
      test: (p, prof) => p.est_block_m2 != null && p.est_block_m2 < (prof.homes.minLand || 600), why: (p) => `Typical block about ${F.m2(p.est_block_m2)}` },
  ];

  const DEFAULT_PROFILE = {
    v: 2,
    preset: 'young_family',
    weights: { ...PRESETS.young_family.w },
    sectors: { public: true, catholic: true, independent: true },
    deal: { aircraft: true, freewayRail: true, hazards: true, infill: true, budget: true, minBlock: false },
    budgetMax: 1750000,
    minBlockM2: 500,
    peakFactor: 1.4,
    workplaces: null, // filled from meta
    customTimes: {},
    basemap: 'map',
    fillMode: 'fill', // 'fill' = coloured suburbs, 'outline' = coloured outlines only (streets and roofs stay visible)
    layers: { stations: true, schools: false, forsale: true, roads: { hwy: false, art: false, art2: false, loc: false } },
    homes: { minLand: 600, minBeds: 3, onlyPassing: true, needLand: false },
    shortlist: [],
    addresses: [],
    notes: {},
    areas: {},
    family: null, // filled from FAMILY_DEFAULT
  };

  // ------------------------------------------------------------------ state
  const S = {
    feats: [], byCode: new Map(), meta: null, schools: [], stations: null,
    profile: null, res: new Map(), ranked: [], excluded: [], binsCut: [],
    selected: null, tab: 'rank', filter: '', showExcluded: false, picking: null,
    listings: null, homes: [], homesShown: 40,
  };

  function loadProfile(meta) {
    let p = null;
    try { p = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (e) { p = null; }
    const base = JSON.parse(JSON.stringify(DEFAULT_PROFILE));
    base.family = { ...FAMILY_DEFAULT, pick: {} };
    base.workplaces = Object.entries(meta.workplaces || {}).map(([id, w]) => ({ id, label: w.label, lat: w.lat, lon: w.lon, custom: false }));
    if (!p || (p.v !== 1 && p.v !== 2)) return base;
    if (p.v === 1) {
      // version 2: block size became a strong factor in the Young family profile
      if (p.preset === 'young_family') p.weights = { ...PRESETS.young_family.w };
      p.v = 2;
    }
    return { ...base, ...p, weights: { ...base.weights, ...p.weights }, sectors: { ...base.sectors, ...p.sectors },
      deal: { ...base.deal, ...p.deal }, layers: { ...base.layers, ...p.layers, roads: { ...base.layers.roads, ...(p.layers?.roads || {}) } }, homes: { ...base.homes, ...p.homes },
      shortlist: Array.isArray(p.shortlist) ? p.shortlist : [],
      addresses: Array.isArray(p.addresses) ? p.addresses : [],
      notes: p.notes && typeof p.notes === 'object' ? p.notes : {},
      areas: p.areas && typeof p.areas === 'object' ? p.areas : {},
      family: { ...FAMILY_DEFAULT, ...(p.family || {}), pick: { ...(p.family?.pick || {}) } },
      workplaces: p.workplaces && p.workplaces.length ? p.workplaces : base.workplaces };
  }
  function keepScroll(fn) {
    const el = $('#results-body'); const y = el ? el.scrollTop : 0;
    fn();
    if (el) el.scrollTop = y;
  }
  function saveProfile() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(S.profile)); } catch (e) { /* storage unavailable */ }
  }

  // ------------------------------------------------------------------ scoring
  function sourceOk(src) {
    if (src === 'drive_times') return true;
    const s = S.meta.sources[src];
    return !!(s && s.ok);
  }

  function activeMetrics() {
    const sec = S.profile.sectors;
    const has = (id) => S.feats.some((f) => f.properties[id] != null);
    return METRICS.filter((m) => (!m.sector || sec[m.sector]) && has(m.id) && !(m.supersededBy && has(m.supersededBy)));
  }

  function commuteTimes(p) {
    const out = [];
    for (const w of S.profile.workplaces) {
      let t = null;
      if (w.custom) t = S.profile.customTimes[w.id]?.[p.sal_code];
      else t = p[`drive_${w.id}_min`];
      const measured = w.custom ? null : p[`peak_${w.id}_min`];
      if (t != null) out.push({ w, offpeak: t, peak: measured ?? t * S.profile.peakFactor, measured: measured != null });
    }
    return out;
  }

  // Score any set of properties (a suburb, or an address built on top of its suburb) against Perth's suburbs.
  function pctile(id, v) {
    const a = S.sorted[id];
    if (!a || !a.length || v == null) return null;
    let lo = 0, hi = a.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (a[mid] < v) lo = mid + 1; else hi = mid; }
    let eq = lo; while (eq < a.length && a[eq] === v) eq++;
    return (lo + (eq - lo) / 2) / a.length;
  }
  function scoreProps(p) {
    const prof = S.profile;
    const cats = {}, mres = {};
    for (const cat of CATS) {
      let num = 0, den = 0;
      for (const m of S.metrics.filter((x) => x.cat === cat.id)) {
        let s;
        if (m.id === 'est_block_m2' && p[m.id] != null) {
          // full marks at or above your minimum land size, falling to zero at half of it
          const t = prof.homes.minLand || 600;
          s = Math.max(0, Math.min(1, (p[m.id] - t / 2) / (t / 2)));
        } else {
          const q = pctile(m.id, p[m.id]);
          if (q == null) continue;
          s = m.dir > 0 ? q : 1 - q;
        }
        mres[`${cat.id}:${m.id}`] = s;
        num += s * m.w; den += m.w;
      }
      cats[cat.id] = den ? (num / den) * 100 : null;
    }
    let num = 0, den = 0;
    for (const cat of CATS) {
      const w = prof.weights[cat.id] || 0;
      if (cats[cat.id] == null || !w) continue;
      num += cats[cat.id] * w; den += w;
    }
    const wsum = Object.values(prof.weights).reduce((x, y) => x + y, 0) || 1;
    return { score: den ? num / den : null, cats, mres, coverage: den / wsum };
  }

  function computeAll() {
    const prof = S.profile;
    for (const f of S.feats) {
      const p = f.properties;
      const c = commuteTimes(p);
      p.commute_worst = c.length ? Math.max(...c.map((x) => x.peak)) : null;
    }
    S.metrics = activeMetrics();
    S.sorted = {};
    for (const m of S.metrics) {
      S.sorted[m.id] = S.feats.map((f) => f.properties[m.id]).filter((v) => v != null && isFinite(v)).sort((a, b) => a - b);
    }
    S.res.clear();
    for (const f of S.feats) {
      const p = f.properties;
      const r = scoreProps(p);
      r.reasons = DEALBREAKERS.filter((d) => prof.deal[d.id] && d.test(p, prof)).map((d) => d.why(p));
      const wantAreas = AREA_TYPES.filter((x) => prof.areas && prof.areas[x.id]);
      if (wantAreas.length && !wantAreas.some((x) => x.test(p))) r.reasons.push(`Not ${wantAreas.map((x) => x.label.toLowerCase()).join(' or ')}`);
      S.res.set(p.sal_code, r);
    }
    const ok = S.feats.filter((f) => !S.res.get(f.properties.sal_code).reasons.length && S.res.get(f.properties.sal_code).score != null);
    ok.sort((a, b) => S.res.get(b.properties.sal_code).score - S.res.get(a.properties.sal_code).score);
    ok.forEach((f, i) => { S.res.get(f.properties.sal_code).rank = i + 1; });
    S.ranked = ok;
    S.excluded = S.feats.filter((f) => !ok.includes(f));
    S.excluded.sort((a, b) => a.properties.name.localeCompare(b.properties.name));
    const n = ok.length;
    S.binsCut = [0.1, 0.25, 0.5, 0.75].map((q) => Math.max(1, Math.round(n * q)));
    filterHomes();
    if (S.addr && S.addr.data) S.addr.result = scoreAddress(S.addr.data);
  }

  // ------------------------------------------------------------------ homes for sale (Domain listings)
  function prepListings() {
    if (!S.listings) return;
    const byName = new Map(S.feats.map((f) => [f.properties.name.toLowerCase(), f]));
    for (const l of S.listings.listings) {
      let f = byName.get(String(l.suburb || '').toLowerCase());
      if (!f || (l.lat != null && !pointIn([l.lon, l.lat], f.geometry))) {
        f = l.lat != null ? S.feats.find((x) => pointIn([l.lon, l.lat], x.geometry)) || f : f;
      }
      l.sal = f ? f.properties.sal_code : null;
    }
  }
  function priceFits(l, budget) {
    if (l.pmin != null) return l.pmin <= budget;
    if (l.band) return l.band[0] < budget;
    return true;
  }
  function homePasses(l) {
    const h = S.profile.homes;
    if (!priceFits(l, S.profile.budgetMax)) return false;
    if (l.land != null ? l.land < h.minLand : h.needLand) return false;
    if (l.beds != null && l.beds < h.minBeds) return false;
    const r = l.sal ? S.res.get(l.sal) : null;
    if (h.onlyPassing && (!r || r.reasons.length || r.rank == null)) return false;
    return true;
  }
  function filterHomes() {
    if (!S.listings) { S.homes = []; return; }
    S.homes = S.listings.listings.filter(homePasses);
    S.homes.sort((a, b) => (S.res.get(a.sal)?.rank ?? 1e9) - (S.res.get(b.sal)?.rank ?? 1e9)
      || (a.pmin ?? a.band?.[0] ?? 0) - (b.pmin ?? b.band?.[0] ?? 0));
  }
  function when(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  }
  function homeCardHTML(l, compact, inPopup) {
    const f = S.byCode.get(l.sal), r = l.sal ? S.res.get(l.sal) : null;
    const spec = [l.beds != null && `${l.beds} bed`, l.baths != null && `${l.baths} bath`, l.cars != null && `${l.cars} car`,
      l.land != null ? `${F.num(l.land)} m²` : 'land size not stated'].filter(Boolean).join(' · ');
    const range = l.pmin == null && l.band ? ` <span class="na">(searchable in ${F.money(l.band[0] || 0)}–${F.money(l.band[1])})</span>` : '';
    const match = r && r.rank ? `<span class="score-pill mini" style="${pillStyle(r.rank)}">${Math.round(r.score)}</span> ${esc(f.properties.name)} ranks ${r.rank} of ${S.ranked.length}`
      : f ? `${esc(f.properties.name)} · removed by your dealbreakers` : 'Outside the suburbs covered';
    const insp = l.insp ? `Inspect ${when(l.insp)}` : l.auction ? `Auction ${when(l.auction)}` : '';
    return `<div class="home${compact ? ' compact' : ''}">
      ${l.img ? `<img src="${esc(l.img)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<div class="noimg" aria-hidden="true"></div>'}
      <div class="home-body"><b>${esc(l.price || 'Contact agent')}</b>${range}
        <span class="addr">${esc(l.addr || '')}</span><span class="spec">${esc(spec)}</span>
        <span class="match">${match}</span>${insp ? `<span class="spec">${esc(insp)}</span>` : ''}
        <span class="row" style="margin-top:4px"><a class="btn small" href="${esc(l.url)}" target="_blank" rel="noopener">View on Domain</a>
        ${l.lat != null && !inPopup ? `<button type="button" class="btn small" data-home="${esc(l.id)}">Show on map</button>` : ''}
        ${l.lat != null ? `<button type="button" class="btn small" data-check="${l.lat},${l.lon}" data-label="${esc(l.addr || 'Listing')}">Check this address</button>` : ''}</span></div></div>`;
  }
  function deepLinks(p, budget) {
    const slug = p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const pc = p.postcode || '';
    const beds = S.profile.homes.minBeds;
    return [
      ['Domain', `https://www.domain.com.au/sale/${slug}-wa-${pc}/house/?price=0-${budget}&ssubs=0`],
      ['realestate.com.au', `https://www.realestate.com.au/buy/property-house-in-${encodeURIComponent(p.name.toLowerCase()).replace(/%20/g, '+')},+wa+${pc}/list-1`],
      ['REIWA', `https://reiwa.com.au/for-sale/${slug}/houses/?minbeds=${beds}`],
      ['REIWA median prices', `https://reiwa.com.au/suburb/${slug}/`],
    ];
  }

  // colour bins by rank: top 10%, 10-25%, 25-50%, 50-75%, bottom 25%
  const BIN_COLORS = ['#1f5a2b', '#3f8a46', '#7db66f', '#c3dfae', '#eef4e4'];
  const BIN_LABELS = ['Top 10%', '10–25%', '25–50%', '50–75%', 'Bottom 25%'];
  function binOf(rank) {
    if (!rank) return -1;
    const c = S.binsCut;
    return rank <= c[0] ? 0 : rank <= c[1] ? 1 : rank <= c[2] ? 2 : rank <= c[3] ? 3 : 4;
  }
  function pillStyle(rank) {
    const b = binOf(rank);
    if (b < 0) return 'background:#eceae4;color:#8b9088';
    return `background:${BIN_COLORS[b]};color:${b <= 1 ? '#fff' : '#1d1f1c'}`;
  }

  // ------------------------------------------------------------------ map
  let map, subLayer, labelLayer, baseLayers = {}, overlayLayers = {}, addrMarker, wpLayer;

  const BASEMAPS = {
    map: { label: 'Map', make: () => [L.tileLayer('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png', {
      maxZoom: 20, subdomains: 'abcd', attribution: '© OpenStreetMap contributors © CARTO' })] },
    satellite: { label: 'Satellite', make: () => [esriImagery()] },
    hybrid: { label: 'Hybrid', make: () => [esriImagery(), L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_only_labels/{z}/{x}/{y}{r}.png', {
      maxZoom: 20, subdomains: 'abcd', attribution: '© OpenStreetMap contributors © CARTO', pane: 'labels' })] },
    landgate: { label: 'WA aerial', make: () => [landgate()] },
  };
  function esriImagery() {
    return L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 20, maxNativeZoom: 19, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' });
  }
  function landgate() {
    const Export = L.TileLayer.extend({
      getTileUrl(c) {
        const size = this.getTileSize();
        const nw = this._map.unproject(c.scaleBy(size), c.z);
        const se = this._map.unproject(c.add([1, 1]).scaleBy(size), c.z);
        const a = L.CRS.EPSG3857.project(nw), b = L.CRS.EPSG3857.project(se);
        return 'https://public-services.slip.wa.gov.au/public/rest/services/SLIP_Public_Services/Locate/MapServer/export'
          + `?bbox=${a.x},${b.y},${b.x},${a.y}&bboxSR=3857&imageSR=3857&size=256,256&format=jpg&f=image`;
      },
    });
    return new Export('', { maxZoom: 20, attribution: 'Aerial imagery © Landgate (personal use licence)' });
  }

  function initMap() {
    map = L.map('map', { zoomControl: false, preferCanvas: true, minZoom: 9 }).setView([-31.95, 115.86], 10);
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    map.createPane('labels'); map.getPane('labels').style.zIndex = 450; map.getPane('labels').style.pointerEvents = 'none';
    subLayer = L.geoJSON({ type: 'FeatureCollection', features: S.feats }, {
      style: styleFor,
      onEachFeature: (f, layer) => {
        layer.on('click', () => select(f.properties.sal_code, { zoom: false }));
        layer.bindTooltip(() => tipFor(f), { sticky: true, className: 'sub-tip' });
      },
    }).addTo(map);
    map.fitBounds(subLayer.getBounds(), { padding: [10, 10] });
    map.createPane('sublabels'); map.getPane('sublabels').style.zIndex = 460; map.getPane('sublabels').style.pointerEvents = 'none';
    labelLayer = L.layerGroup();
    for (const f of S.feats) {
      const p = f.properties;
      if (p.rep_lat == null) continue;
      L.marker([p.rep_lat, p.rep_lon], { pane: 'sublabels', interactive: false, keyboard: false,
        icon: L.divIcon({ className: 'sub-label', html: `<span>${esc(p.name)}</span>`, iconSize: null }) }).addTo(labelLayer);
    }
    const syncLabels = () => {
      const show = map.getZoom() >= 12;
      if (show && !map.hasLayer(labelLayer)) labelLayer.addTo(map);
      if (!show && map.hasLayer(labelLayer)) map.removeLayer(labelLayer);
      map.getContainer().classList.toggle('sat', S.profile.basemap !== 'map');
    };
    let lastZin = map.getZoom() >= 12;
    map.on('zoomend', () => { if (roadLayer) roadLayer.setStyle((f) => ({ weight: roadWeight(f.properties.c) }));
      syncLabels(); const z = map.getZoom() >= 12; if (z !== lastZin) { lastZin = z; syncOverlays(); } });
    syncLabels(); S.syncLabels = syncLabels;
    wpLayer = L.layerGroup().addTo(map);
    map.on('click', (e) => {
      if (S.picking) finishPick(e.latlng);
    });
    map.getContainer().addEventListener('click', (e) => {
      const b = e.target.closest('button[data-check]'); if (!b) return;
      const [la, lo] = b.dataset.check.split(',').map(Number); map.closePopup(); openAddress(la, lo, b.dataset.label);
    });
    map.on('contextmenu', (e) => openAddress(e.latlng.lat, e.latlng.lng, `Spot at ${e.latlng.lat.toFixed(5)}, ${e.latlng.lng.toFixed(5)}`));
    setBasemap(S.profile.basemap);
    renderMapControls();
    syncOverlays();
  }

  function styleFor(f) {
    const r = S.res.get(f.properties.sal_code);
    const sel = S.selected === f.properties.sal_code;
    const sat = S.profile.basemap !== 'map';
    const outlineOnly = S.profile.fillMode === 'outline';
    const b = binOf(r?.rank);
    const col = b < 0 ? '#8f8b80' : BIN_COLORS[b];
    if (!sel && isStarred(f.properties.sal_code)) {
      const base = S.profile.fillMode === 'outline' ? { fillOpacity: 0 } : { fillColor: col, fillOpacity: sat ? 0.38 : 0.68 };
      return { ...base, color: '#d4a017', weight: 3.5, opacity: 1, dashArray: null };
    }
    if (outlineOnly) {
      // coloured boundary lines only, so streets and houses stay visible underneath
      return { color: sel ? (sat ? '#fff200' : '#111') : (b < 0 ? (sat ? '#d8d4ca' : '#8f8b80') : (sat && b >= 3 ? '#e8f3dc' : col)),
        weight: sel ? 4 : (b >= 0 && b <= 1 ? 3 : 2), opacity: 1, fillOpacity: sel ? 0.08 : 0, fillColor: '#fff',
        dashArray: b < 0 ? '4 4' : null };
    }
    const edge = sat ? '#ffffff' : '#3e4a3f';
    if (b < 0) {
      return { color: sel ? '#111' : edge, weight: sel ? 3.5 : 1.2, opacity: sat ? 0.9 : 0.55, fillColor: '#9a968c', fillOpacity: sat ? 0.12 : 0.3, dashArray: '3 3' };
    }
    return { color: sel ? (sat ? '#fff200' : '#111') : edge, weight: sel ? 3.5 : 1.2, opacity: sat ? 0.95 : 0.6,
      fillColor: col, fillOpacity: sat ? 0.38 : 0.68 };
  }
  function tipFor(f) {
    const p = f.properties, r = S.res.get(p.sal_code);
    if (r.reasons.length) return `<b>${esc(p.name)}</b><br>Removed: ${esc(r.reasons[0])}`;
    return `<b>${esc(p.name)}</b><br>Match ${Math.round(r.score)} · rank ${r.rank} of ${S.ranked.length}`;
  }
  function restyle() { subLayer.setStyle(styleFor); }

  function setBasemap(id) {
    if (!BASEMAPS[id]) id = 'map';
    Object.values(baseLayers).flat().forEach((l) => map.removeLayer(l));
    baseLayers = { [id]: BASEMAPS[id].make() };
    baseLayers[id].forEach((l) => l.addTo(map).bringToBack());
    S.profile.basemap = id; saveProfile();
    if (subLayer) restyle();
    if (S.syncLabels) S.syncLabels();
    renderMapControls();
  }

  function renderMapControls() {
    $('#basemap-seg').innerHTML = Object.entries(BASEMAPS).map(([id, b]) =>
      `<button type="button" data-bm="${id}" aria-pressed="${S.profile.basemap === id}">${b.label}</button>`).join('');
    $('#fill-seg').innerHTML = [['fill', 'Shaded'], ['outline', 'Outlines']].map(([id, l]) =>
      `<button type="button" data-fill="${id}" aria-pressed="${S.profile.fillMode === id}">${l}</button>`).join('');
    $('#layer-chips').innerHTML = [['forsale', 'For sale'], ['stations', 'Train stations'], ['schools', 'Schools']].filter(([id]) => id !== 'forsale' || S.listings).map(([id, l]) =>
      `<button type="button" class="chip" data-layer="${id}" aria-pressed="${!!S.profile.layers[id]}">${l}</button>`).join('');
    const rl = S.profile.layers.roads;
    $('#road-chips').innerHTML = `<span class="lbl">Roads</span>${ROAD_CLASSES.map((r) =>
      `<button type="button" class="chip road" data-road="${r.id}" aria-pressed="${!!rl[r.id]}" title="${esc(r.desc)}"><i style="background:${r.color}"></i>${r.short}</button>`).join('')}`;
    const lb = $('#layers-btn');
    if (lb) lb.setAttribute('aria-expanded', String($('#map-controls').classList.contains('open')));
    $('#legend').innerHTML = `Match to your priorities<div class="legend-bar">${BIN_COLORS.map((c, i) =>
      `<span class="sw" style="background:${c}" title="${BIN_LABELS[i]}"></span>`).join('')}<span class="sw" style="background:#cfcbc2" title="Removed by a dealbreaker"></span></div>
      <div class="legend-bar" style="justify-content:space-between"><span>Best</span><span>Removed</span></div>
      ${ROAD_CLASSES.filter((r) => rl[r.id]).map((r) => `<div class="legend-road"><i style="background:${r.color};height:${Math.max(2, r.w - 1)}px"></i>${esc(r.label)}</div>`).join('')}`;
  }

  function syncOverlays() {
    Object.values(overlayLayers).forEach((l) => map.removeLayer(l));
    overlayLayers = {};
    if (S.profile.layers.stations && S.stations) {
      const g = L.layerGroup();
      const zin = map.getZoom() >= 12;
      if (zin) for (const s of S.stations.stations || []) {
        L.circleMarker([s.lat, s.lon], { radius: 4, color: '#1d1f1c', weight: 1.5, fillColor: '#fff', fillOpacity: 1 })
          .bindTooltip(esc(s.name)).addTo(g);
      }
      for (const s of S.stations.new || []) {
        L.circleMarker([s.lat, s.lon], { radius: zin ? 7 : 4.5, color: '#fff', weight: zin ? 2 : 1.2, fillColor: s.status === 'planned' ? '#b26b00' : '#1f5a2b', fillOpacity: 1 })
          .bindTooltip(`<b>${esc(s.name)}</b><br>${esc(s.project)} · ${s.status === 'planned' ? 'planned' : `opened ${esc(s.date)}`}`).addTo(g);
      }
      overlayLayers.stations = g.addTo(map);
    }
    if (S.profile.layers.schools && S.schools.length) {
      const g = L.layerGroup();
      const col = { Public: '#2b62c9', Catholic: '#7a3fb0', Independent: '#c4561d' };
      for (const s of S.schools) {
        const sec = (s.sector || '').toLowerCase();
        if (!S.profile.sectors[sec]) continue;
        L.circleMarker([s.lat, s.lon], { radius: 5, color: '#fff', weight: 1.2, fillColor: col[s.sector] || '#555', fillOpacity: 0.95 })
          .bindTooltip(`<b>${esc(s.name)}</b><br>${esc(s.sector)} ${esc((s.type || '').toLowerCase())} · ICSEA ${s.icsea ?? 'n/a'}`)
          .bindPopup(() => `<b>${esc(s.name)}</b><br>${esc(s.sector)} ${esc((s.type || '').toLowerCase())}${s.years ? ` · ${esc(s.years)}` : ''}<br>ICSEA ${s.icsea ?? 'n/a'}${s.enrolments ? ` · ${s.enrolments} students` : ''}${s.top_courses ? `<br>Top results in ${s.top_courses} ATAR course${s.top_courses > 1 ? 's' : ''} (SCSA 2025)` : ''}${SELECTIVE.has(s.name) ? '<br>Selective: entry by exam only' : ''}<br><span style="font-size:12.5px">${schoolLinks(s)}</span>`).addTo(g);
      }
      overlayLayers.schools = g.addTo(map);
    }
    if (S.profile.layers.forsale && S.homes.length) {
      const g = L.layerGroup();
      for (const l of S.homes) {
        if (l.lat == null) continue;
        const m = L.circleMarker([l.lat, l.lon], { radius: 6, color: '#fff', weight: 1.5, fillColor: '#b4232c', fillOpacity: 0.95 });
        m.bindPopup(() => homeCardHTML(l, true, true), { maxWidth: 300, minWidth: 240 });
        m.bindTooltip(esc(l.price || 'Contact agent'));
        m._homeId = l.id;
        m.addTo(g);
      }
      overlayLayers.forsale = g.addTo(map);
    }
    drawRoads();
    drawWorkplaces();
  }
  // ---- main roads (Main Roads WA hierarchy), toggled per class
  const ROAD_CLASSES = [
    { id: 'hwy', short: 'Freeways & highways', label: 'Freeways and highways', color: '#c62828', w: 5, desc: 'Primary distributors: freeways, highways and other state roads' },
    { id: 'art', short: 'Main arterials', label: 'Main arterial roads', color: '#ef6c00', w: 4, desc: 'District distributor A and regional distributor roads' },
    { id: 'art2', short: 'Secondary arterials', label: 'Secondary arterial roads', color: '#f2b705', w: 3, desc: 'District distributor B roads' },
    { id: 'loc', short: 'Busy local streets', label: 'Busy local streets', color: '#7e57c2', w: 2.2, desc: 'Local distributors: streets that collect local traffic' },
  ];
  let roadLayer = null, roadsLoading = false;
  function roadWeight(c) {
    const z = map.getZoom(), base = ROAD_CLASSES.find((r) => r.id === c)?.w || 2;
    return Math.max(1, base * (z >= 15 ? 1.6 : z >= 13 ? 1.2 : z >= 11 ? 0.8 : 0.55));
  }
  function drawRoads() {
    const on = S.profile.layers.roads || {};
    const any = ROAD_CLASSES.some((r) => on[r.id]);
    if (roadLayer) { map.removeLayer(roadLayer); roadLayer = null; }
    if (!any) return;
    if (!S.roads) {
      if (!roadsLoading) {
        roadsLoading = true;
        fetch('data/roads.geojson').then((r) => r.ok ? r.json() : null).then((j) => {
          roadsLoading = false; S.roads = j || { features: [] };
          if (!j) console.warn('roads.geojson not available yet');
          drawRoads();
        }).catch(() => { roadsLoading = false; });
      }
      return;
    }
    if (!map.getPane('roads')) { map.createPane('roads'); map.getPane('roads').style.zIndex = 450; }
    const col = Object.fromEntries(ROAD_CLASSES.map((r) => [r.id, r.color]));
    const lbl = Object.fromEntries(ROAD_CLASSES.map((r) => [r.id, r.label]));
    roadLayer = L.geoJSON({ type: 'FeatureCollection', features: S.roads.features.filter((f) => on[f.properties.c]) }, {
      pane: 'roads', renderer: L.canvas({ pane: 'roads', tolerance: 6 }), interactive: true,
      style: (f) => ({ color: col[f.properties.c], weight: roadWeight(f.properties.c), opacity: 0.92, lineCap: 'round' }),
      onEachFeature: (f, l) => l.bindTooltip(`<b>${esc(f.properties.n || 'Unnamed road')}</b><br>${esc(lbl[f.properties.c])}`, { sticky: true }),
    }).addTo(map);
  }
  function showHome(id) {
    const g = overlayLayers.forsale;
    const l = S.listings?.listings.find((x) => String(x.id) === String(id));
    if (!l) return;
    if (!g) { S.profile.layers.forsale = true; renderMapControls(); syncOverlays(); }
    const mk = overlayLayers.forsale?.getLayers().find((x) => String(x._homeId) === String(id));
    map.setView([l.lat, l.lon], Math.max(map.getZoom(), 16));
    setSheet('peek');
    if (mk) mk.openPopup(); else L.popup({ maxWidth: 300 }).setLatLng([l.lat, l.lon]).setContent(homeCardHTML(l, true, true)).openOn(map);
  }

  function drawWorkplaces() {
    wpLayer.clearLayers();
    S.profile.workplaces.forEach((w, i) => {
      L.marker([w.lat, w.lon], { icon: L.divIcon({ className: '', iconSize: [26, 26], iconAnchor: [13, 13],
        html: `<div style="width:26px;height:26px;border-radius:50%;background:#1d1f1c;color:#fff;display:grid;place-items:center;font-size:12px;font-weight:700;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.3)">W${i + 1}</div>` }) })
        .bindTooltip(`Workplace ${i + 1}: ${esc(w.label)}`).addTo(wpLayer);
    });
  }

  // ------------------------------------------------------------------ settings panel
  const AREA_TYPES = [
    { id: 'coastal', label: 'Coastal', hint: 'most homes within 3 km of the ocean', test: (p) => p.dist_beach_m != null && p.dist_beach_m <= 3000 },
    { id: 'river', label: 'Riverside', hint: 'most homes within 1.5 km of the Swan or Canning', test: (p) => p.dist_river_m != null && p.dist_river_m <= 1500 },
    { id: 'inner', label: 'Established inner', hint: 'within about 20 minutes’ drive of the CBD (off-peak)', test: (p) => p.drive_cbd_min != null && p.drive_cbd_min <= 20 },
  ];
  const groupOpen = (id, dflt) => (S.openGroups && id in S.openGroups ? S.openGroups[id] : dflt);
  const group = (id, title, dflt, body, sub) => `<details class="group" data-group="${id}" ${groupOpen(id, dflt) ? 'open' : ''}>
      <summary><span>${title}</span>${sub ? `<small>${sub}</small>` : ''}</summary><div class="group-body">${body}</div></details>`;

  function renderSettings() {
    const p = S.profile;
    const total = Object.values(p.weights).reduce((a, b) => a + b, 0) || 1;
    const hasPrice = S.feats.some((f) => f.properties.median_house_price != null);
    const areas = p.areas || {};
    const areaSel = AREA_TYPES.filter((x) => areas[x.id]).map((x) => x.label.toLowerCase());
    const top = CATS.slice().sort((x, y) => (p.weights[y.id] || 0) - (p.weights[x.id] || 0)).slice(0, 3).map((c) => c.label.toLowerCase());
    $('#settings-body').innerHTML = `
      ${group('must', 'Must-haves', true, `
        <div class="row">
          <label class="field" style="flex:1">Maximum price
            <input type="number" inputmode="numeric" step="50000" min="200000" id="budget" value="${p.budgetMax}"></label>
          <label class="field" style="flex:1">Minimum land (m²)<input type="number" inputmode="numeric" step="50" min="0" id="h-land" value="${p.homes.minLand}"></label>
          <label class="field" style="flex:0 0 92px">Bedrooms<input type="number" inputmode="numeric" step="1" min="0" max="8" id="h-beds" value="${p.homes.minBeds}"></label>
        </div>
        <p class="hint">Minimum land also sets the block size target: full marks at or above it.${!hasPrice ? ' Prices aren’t connected yet, so the maximum price only filters homes for sale.' : ''}</p>
        <h4>Only show these kinds of area</h4>
        <div class="preset-row">${AREA_TYPES.map((x) => `<button type="button" data-area="${x.id}" aria-pressed="${!!areas[x.id]}" title="${esc(x.hint)}">${x.label}</button>`).join('')}</div>
        <p class="hint">${areaSel.length ? `Showing suburbs that are ${areaSel.join(' or ')}. ` : 'Pick any to narrow the map; leave all off to see everywhere. '}${AREA_TYPES.map((x) => `${x.label}: ${x.hint}.`).join(' ')}</p>
        <h4>Dealbreakers</h4>
        ${DEALBREAKERS.map((d) => `
          <label class="check"><input type="checkbox" data-deal="${d.id}" ${p.deal[d.id] ? 'checked' : ''}>
            <span>${d.label}<small>${esc(d.hint)}${d.id === 'budget' && !hasPrice ? ' <b>Needs price data, which isn’t connected yet.</b>' : ''}</small></span></label>`).join('')}
      `, [F.money(p.budgetMax), `${p.homes.minLand} m²+`, `${p.homes.minBeds}+ bed`, ...areaSel].join(' · '))}
      ${group('weights', 'What matters most', true, `
        <div class="preset-row">${Object.entries(PRESETS).map(([id, pr]) =>
          `<button type="button" data-preset="${id}" aria-pressed="${p.preset === id}">${pr.label}</button>`).join('')}</div>
        <p class="hint">Start from a profile, then adjust. Weights always add up to 100%.</p>
        ${CATS.map((c) => `
          <div class="weight">
            <label for="w-${c.id}" title="${esc(c.note)}">${c.label}</label>
            <output class="pct" id="o-${c.id}">${Math.round((p.weights[c.id] / total) * 100)}%</output>
            <input id="w-${c.id}" type="range" min="0" max="40" step="1" value="${p.weights[c.id]}" data-weight="${c.id}">
          </div>`).join('')}`, `Top: ${top.join(', ')}`)}
      ${group('schools', 'Schools', false, `
        ${[['public', 'Public'], ['catholic', 'Catholic'], ['independent', 'Independent (private)']].map(([id, l]) =>
          `<label class="check"><input type="checkbox" data-sector="${id}" ${p.sectors[id] ? 'checked' : ''}> ${l}</label>`).join('')}`,
        ['public', 'catholic', 'independent'].filter((x) => p.sectors[x]).join(', '))}
      ${group('work', 'Workplaces and commute', false, `
        <p class="hint">Commutes use the slower of your workplaces, so neither of you ends up with a long trip.</p>
        ${p.workplaces.map((w, i) => `
          <div class="workplace"><div><b>W${i + 1}</b> ${esc(w.label)}<br><small>${w.custom ? (p.customTimes[w.id] ? 'Drive times calculated' : 'Drive times not calculated yet') : 'Built-in drive times'}</small></div>
          <div class="row"><button class="btn small" data-wp-move="${i}">Move</button>${p.workplaces.length > 1 ? `<button class="btn small" data-wp-del="${i}" aria-label="Remove workplace ${i + 1}">✕</button>` : ''}</div></div>`).join('')}
        <div class="row">${p.workplaces.length < 3 ? '<button class="btn small" id="wp-add">Add workplace</button>' : ''}<button class="btn small" id="wp-reset">Reset to defaults</button></div>
        <div class="weight">
          <label for="peak">Peak-hour traffic factor</label><output id="o-peak">×${p.peakFactor.toFixed(2)}</output>
          <input id="peak" type="range" min="1" max="2" step="0.05" value="${p.peakFactor}">
        </div>
        <p class="hint">${S.meta.peak_ratio ? `Built-in workplaces use real weekday 8am drive times from TomTom traffic history. The factor only applies to workplaces you add and to the address check, which uses the typical Perth ratio of ×${S.meta.peak_ratio.toFixed(2)}.` : 'Drive times come from OpenStreetMap routing without traffic. The factor scales them to an estimated peak-hour time.'}</p>`,
        p.workplaces.map((w, i) => `W${i + 1} ${w.label.split(/[,/]/)[0]}`).join(' · '))}
      ${group('homes', 'Homes for sale', false, `
        ${S.listings ? `<p class="hint">${S.listings.count.toLocaleString('en-AU')} Perth houses for sale from Domain, updated ${esc(when(S.listings.generated))}.</p>` : '<p class="hint">Live listings switch on once a free Domain API key is added. Until then, each suburb page links to current listings on Domain, realestate.com.au and REIWA.</p>'}
        <label class="check"><input type="checkbox" id="h-pass" ${p.homes.onlyPassing ? 'checked' : ''}><span>Only in suburbs that pass my must-haves</span></label>
        <label class="check"><input type="checkbox" id="h-needland" ${p.homes.needLand ? 'checked' : ''}><span>Hide listings that don’t state a land size</span></label>`, S.listings ? 'Live from Domain' : 'Not connected')}
      ${(() => { const k = p.family; const opt = (v, cur, l) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${l}</option>`;
        return group('kids', 'Kids and costs', false, `
        <p class="hint">Used for the kids' pathway (daycare to Year 12) on each suburb and address. Stays on this device.</p>
        <div class="grid2">
          <div><label for="k-income">Family income (before tax)</label><input id="k-income" type="number" inputmode="numeric" step="5000" min="0" value="${k.income}"></div>
          <div><label for="k-kids">Children</label><input id="k-kids" type="number" inputmode="numeric" min="1" max="4" value="${k.kids}"></div>
          <div><label for="k-days">Daycare days a week</label><input id="k-days" type="number" inputmode="numeric" min="0" max="5" value="${k.careDays}"></div>
          <div><label for="k-fee">Daycare fee per day ($)</label><input id="k-fee" type="number" inputmode="numeric" min="0" step="5" value="${k.dailyFee}"></div>
          <div><label for="k-start">Start daycare at age</label><select id="k-start">${opt(0, k.startAge, 'Under 1')}${opt(1, k.startAge, '1')}${opt(2, k.startAge, '2')}${opt(3, k.startAge, '3')}</select></div>
          <div><label for="k-y1112">Years 11–12 public course charges ($/yr)</label><input id="k-y1112" type="number" inputmode="numeric" min="0" step="50" value="${k.y1112}"></div>
          <div><label for="k-primary">Primary school</label><select id="k-primary">${opt('public', k.primary, 'Public')}${opt('catholic', k.primary, 'Catholic')}${opt('independent', k.primary, 'Independent')}</select></div>
          <div><label for="k-secondary">High school</label><select id="k-secondary">${opt('public', k.secondary, 'Public')}${opt('catholic', k.secondary, 'Catholic')}${opt('independent', k.secondary, 'Independent')}</select></div>
        </div>
        <label class="check"><input type="checkbox" id="k-work" ${k.bothWork ? 'checked' : ''}><span>Both parents work or study more than 48 hours a fortnight (100 subsidised hours instead of 72)</span></label>
        <p class="hint">Child Care Subsidy at this income: ${ccsStd(k.income)}% for the eldest child${k.kids > 1 ? `, ${ccsHigher(k.income)}% for younger children` : ''} (${CCS.year} rates).</p>`,
        `${k.careDays} days care · ${k.primary === k.secondary ? k.primary : `${k.primary} then ${k.secondary}`}`); })()}
      ${group('share', 'Share with your partner', false, `
        <p class="hint">Settings, shortlist, saved addresses and notes are saved on this device. Send them to your partner's phone as a link; opening it asks before replacing anything.</p>
        <div class="row" style="margin:8px 0"><button class="btn small primary" id="io-share">Share my setup</button><button class="btn small" id="io-copy">Copy as code</button><button class="btn small" id="io-load">Paste code</button><button class="btn small" id="io-reset">Start over</button></div>
        <textarea class="profile-io" id="io-text" placeholder="Paste a copied settings code here, then press Paste code" aria-label="Settings text"></textarea>`)}`;
  }

  function onSettingsInput(e) {
    const t = e.target, p = S.profile;
    if (t.dataset.weight) {
      p.weights[t.dataset.weight] = +t.value; p.preset = null;
      const total = Object.values(p.weights).reduce((a, b) => a + b, 0) || 1;
      CATS.forEach((c) => { const o = $(`#o-${c.id}`); if (o) o.textContent = `${Math.round((p.weights[c.id] / total) * 100)}%`; });
      document.querySelectorAll('[data-preset]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
      scheduleUpdate();
    } else if (t.id === 'peak') {
      p.peakFactor = +t.value; $('#o-peak').textContent = `×${p.peakFactor.toFixed(2)}`; scheduleUpdate();
    }
  }
  function onSettingsChange(e) {
    const t = e.target, p = S.profile;
    if (t.id && t.id.startsWith('k-')) {
      const k = p.family, num = (min, max) => Math.max(min, Math.min(max, +t.value || 0));
      if (t.id === 'k-income') k.income = num(0, 2e6);
      else if (t.id === 'k-kids') k.kids = num(1, 4);
      else if (t.id === 'k-days') k.careDays = num(0, 5);
      else if (t.id === 'k-fee') k.dailyFee = num(0, 1000);
      else if (t.id === 'k-start') k.startAge = num(0, 3);
      else if (t.id === 'k-y1112') k.y1112 = num(0, 10000);
      else if (t.id === 'k-primary') k.primary = t.value;
      else if (t.id === 'k-secondary') k.secondary = t.value;
      else if (t.id === 'k-work') k.bothWork = t.checked;
      saveProfile(); keepScroll(renderResults); renderSettings();
      return;
    }
    if (t.dataset.sector) { p.sectors[t.dataset.sector] = t.checked; update(); syncOverlays(); }
    else if (t.dataset.deal) { p.deal[t.dataset.deal] = t.checked; update(); }
    else if (t.id === 'budget') { p.budgetMax = Math.max(0, +t.value || 0); update(); }
    else if (t.id === 'minblock') { p.minBlockM2 = Math.max(0, +t.value || 0); update(); }
    else if (t.id === 'h-land') { p.homes.minLand = Math.max(0, +t.value || 0); update(); }
    else if (t.id === 'h-beds') { p.homes.minBeds = Math.max(0, +t.value || 0); update(); }
    else if (t.id === 'h-pass') { p.homes.onlyPassing = t.checked; update(); }
    else if (t.id === 'h-needland') { p.homes.needLand = t.checked; update(); }
  }
  function onSettingsClick(e) {
    const t = e.target.closest('button'); if (!t) return;
    const p = S.profile;
    if (t.dataset.area) {
      p.areas = p.areas || {};
      p.areas[t.dataset.area] = !p.areas[t.dataset.area];
      renderSettings(); update(); return;
    }
    if (t.dataset.preset) {
      p.preset = t.dataset.preset; p.weights = { ...PRESETS[p.preset].w }; renderSettings(); update();
    } else if (t.dataset.wpMove != null) {
      startPick(+t.dataset.wpMove);
    } else if (t.dataset.wpDel != null) {
      const w = p.workplaces.splice(+t.dataset.wpDel, 1)[0];
      if (w?.custom) delete p.customTimes[w.id];
      renderSettings(); update(); drawWorkplaces();
    } else if (t.id === 'wp-add') {
      startPick(p.workplaces.length);
    } else if (t.id === 'wp-reset') {
      p.workplaces = Object.entries(S.meta.workplaces || {}).map(([id, w]) => ({ id, label: w.label, lat: w.lat, lon: w.lon, custom: false }));
      p.customTimes = {}; renderSettings(); update(); drawWorkplaces();
    } else if (t.id === 'io-share') {
      shareSetup(t);
    } else if (t.id === 'io-copy') {
      const txt = btoa(unescape(encodeURIComponent(JSON.stringify(p))));
      $('#io-text').value = txt;
      navigator.clipboard?.writeText(txt).then(() => { t.textContent = 'Copied'; }).catch(() => { t.textContent = 'Select and copy the text below'; });
    } else if (t.id === 'io-load') {
      try {
        const obj = JSON.parse(decodeURIComponent(escape(atob($('#io-text').value.trim()))));
        if (obj.v !== 1 && obj.v !== 2) throw new Error('bad');
        S.profile = { ...S.profile, ...obj }; renderSettings(); update(); setBasemap(S.profile.basemap); syncOverlays();
      } catch (err) { $('#io-text').value = ''; $('#io-text').placeholder = 'That text isn’t a valid settings code. Copy it again and paste it here.'; }
    } else if (t.id === 'io-reset') {
      try { localStorage.removeItem(STORE_KEY); } catch (er) { /* ignore */ }
      S.profile = loadProfile(S.meta); renderSettings(); update(); setBasemap(S.profile.basemap); syncOverlays();
    }
  }

  // custom workplace picking + live drive times
  function startPick(index) {
    S.picking = { index };
    closeSettingsOnPhone();
    const b = document.createElement('div');
    b.className = 'pick-banner'; b.id = 'pick-banner';
    b.innerHTML = `Tap the map to place workplace ${index + 1} <button class="btn small" style="margin-left:8px">Cancel</button>`;
    b.querySelector('button').onclick = cancelPick;
    $('#map-wrap').appendChild(b);
    map.getContainer().style.cursor = 'crosshair';
  }
  function cancelPick() {
    S.picking = null; $('#pick-banner')?.remove(); map.getContainer().style.cursor = '';
  }
  async function finishPick(latlng) {
    const { index } = S.picking; cancelPick();
    const id = `wp${Date.now().toString(36)}`;
    const w = { id, label: `Pinned location ${latlng.lat.toFixed(4)}, ${latlng.lng.toFixed(4)}`, lat: latlng.lat, lon: latlng.lng, custom: true };
    const old = S.profile.workplaces[index];
    if (old?.custom) delete S.profile.customTimes[old.id];
    S.profile.workplaces[index] = w;
    drawWorkplaces(); renderSettings();
    reverseLabel(w).then(() => { renderSettings(); drawWorkplaces(); saveProfile(); });
    await computeCustomTimes(w);
  }
  async function reverseLabel(w) {
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${w.lat}&lon=${w.lon}&zoom=17`, { headers: { Accept: 'application/json' } });
      const j = await r.json();
      const a = j.address || {};
      w.label = [a.road, a.suburb || a.town || a.city].filter(Boolean).join(', ') || w.label;
    } catch (e) { /* keep coordinates as label */ }
  }
  async function computeCustomTimes(w) {
    const pts = S.feats.map((f) => [f.properties.rep_lon, f.properties.rep_lat, f.properties.sal_code]).filter((x) => x[0] != null);
    const out = {};
    const banner = document.createElement('div');
    banner.className = 'pick-banner'; banner.id = 'calc-banner';
    $('#map-wrap').appendChild(banner);
    try {
      for (let i = 0; i < pts.length; i += 90) {
        banner.textContent = `Calculating drive times… ${Math.round((i / pts.length) * 100)}%`;
        const chunk = pts.slice(i, i + 90);
        const coords = chunk.map((x) => `${x[0].toFixed(5)},${x[1].toFixed(5)}`).concat([`${w.lon.toFixed(5)},${w.lat.toFixed(5)}`]).join(';');
        const src = chunk.map((_, k) => k).join(';');
        const r = await fetch(`https://router.project-osrm.org/table/v1/driving/${coords}?sources=${src}&destinations=${chunk.length}&annotations=duration`);
        if (!r.ok) throw new Error(`routing ${r.status}`);
        const j = await r.json();
        chunk.forEach((x, k) => { const d = j.durations[k][0]; if (d != null) out[x[2]] = d / 60; });
        await new Promise((res) => setTimeout(res, 1100));
      }
      S.profile.customTimes[w.id] = out;
      banner.remove();
    } catch (e) {
      banner.textContent = 'Couldn’t calculate drive times right now (the free routing service may be busy). Try moving the workplace again in a minute.';
      setTimeout(() => banner.remove(), 6000);
    }
    renderSettings(); update();
  }

  // ------------------------------------------------------------------ results panel
  function renderResults() {
    const body = $('#results-body');
    if (S.incoming) { body.innerHTML = sharedBannerHTML(); return; }
    if (S.addr) { body.innerHTML = addressHTML(); return; }
    if (S.selected) { body.innerHTML = detailHTML(S.selected); return; }
    const tabs = `<div class="tabs" role="tablist">
        <button type="button" data-tab="rank" aria-pressed="${S.tab === 'rank'}">Ranking</button>
        <button type="button" data-tab="short" aria-pressed="${S.tab === 'short'}">Shortlist${(S.profile.shortlist.length + (S.profile.addresses || []).length) ? ` (${S.profile.shortlist.length + (S.profile.addresses || []).length})` : ''}</button>
        ${S.listings ? `<button type="button" data-tab="homes" aria-pressed="${S.tab === 'homes'}">For sale (${S.homes.length})</button>` : ''}
        <button type="button" data-tab="data" aria-pressed="${S.tab === 'data'}">Sources</button></div>`;
    if (S.tab === 'data') { body.innerHTML = tabs + dataHTML(); return; }
    if (S.tab === 'short') { body.innerHTML = tabs + compareHTML() + addressCompareHTML(); return; }
    if (S.tab === 'homes' && S.listings) {
      body.innerHTML = `${tabs}<p class="summary">${S.homes.length} houses for sale match your price, land and bedroom settings${S.profile.homes.onlyPassing ? ' in suburbs that pass your dealbreakers' : ''}, best-matching suburbs first. Listings from Domain, updated ${esc(when(S.listings.generated))}.</p>
        ${S.homes.slice(0, S.homesShown).map((l) => homeCardHTML(l)).join('')}
        ${S.homes.length > S.homesShown ? '<p><button class="btn small" id="more-homes">Show more</button></p>' : ''}
        <p class="hint" style="margin-top:10px">Some agents only list on realestate.com.au or REIWA. Each suburb's page links to those searches.</p>`;
      return;
    }
    const q = S.filter.trim().toLowerCase();
    const rows = (S.showExcluded ? S.excluded : S.ranked).filter((f) => !q || f.properties.name.toLowerCase().includes(q));
    const limit = q ? 400 : 60;
    body.innerHTML = `${tabs}
      <p class="summary">${S.ranked.length} suburbs match your settings${S.excluded.length ? `, ${S.excluded.length} removed by dealbreakers (${removedBreakdown()})` : ''}.</p>
      <input class="filter-input" id="filter" type="search" placeholder="Filter by suburb name" value="${esc(S.filter)}" aria-label="Filter suburbs">
      <ul class="list">${rows.slice(0, limit).map(rowHTML).join('')}</ul>
      ${rows.length > limit ? `<p class="hint" style="margin-top:8px">Showing the first ${limit}. Type a name to find others.</p>` : ''}
      <p style="margin-top:12px"><button class="btn small" id="toggle-excl">${S.showExcluded ? 'Show ranked suburbs' : `Show removed suburbs (${S.excluded.length})`}</button></p>`;
  }

  const isStarred = (code) => S.profile.shortlist.includes(code);
  function toggleStar(code) {
    const l = S.profile.shortlist;
    const i = l.indexOf(code);
    if (i >= 0) l.splice(i, 1); else l.push(code);
    saveProfile(); restyle(); renderResults();
  }
  function starBtn(code, big) {
    const on = isStarred(code);
    return `<button type="button" class="star${big ? ' big' : ''}" data-star="${code}" aria-pressed="${on}" aria-label="${on ? 'Remove from' : 'Add to'} shortlist">${on ? '★' : '☆'}</button>`;
  }

  function compareHTML() {
    const codes = S.profile.shortlist.filter((c) => S.byCode.has(c));
    if (!codes.length) return '<p class="hint" style="margin-top:8px">Tap ☆ next to any suburb to add it to your shortlist. Shortlisted suburbs are compared here side by side and outlined in gold on the map.</p>';
    const cols = codes.map((c) => ({ c, p: S.byCode.get(c).properties, r: S.res.get(c) }));
    const best = (vals, dir) => { const v = vals.filter((x) => x != null); if (!v.length) return null; return dir > 0 ? Math.max(...v) : Math.min(...v); };
    const row = (label, get, fmt, dir) => {
      const vals = cols.map(get);
      const b = cols.length > 1 ? best(vals, dir) : null;
      return `<tr><th scope="row">${esc(label)}</th>${vals.map((v) => `<td class="${b != null && v === b && dir ? 'win' : ''}">${v == null ? '—' : esc(fmt(v))}</td>`).join('')}</tr>`;
    };
    const commute = (p, i) => { const c = commuteTimes(p)[i]; return c ? c.peak : null; };
    return `<p class="summary">Comparing ${cols.length} shortlisted suburb${cols.length > 1 ? 's' : ''}. Best in each row is highlighted.</p>
      <div class="cmp-wrap"><table class="cmp">
        <thead><tr><th></th>${cols.map(({ c, p }) => `<th scope="col"><button type="button" class="linkish" data-sal="${c}">${esc(p.name)}</button> ${starBtn(c)}</th>`).join('')}</tr></thead>
        <tbody>
          ${row('Match score', (x) => x.r.score == null ? null : Math.round(x.r.score), (v) => String(v), 1)}
          ${row('Rank', (x) => x.r.rank ?? null, (v) => `${v} of ${S.ranked.length}`, -1)}
          ${cols.some((x) => x.r.reasons.length) ? `<tr><th scope="row">Removed by</th>${cols.map((x) => `<td class="na">${esc(x.r.reasons[0] || '')}</td>`).join('')}</tr>` : ''}
          ${CATS.map((cat) => row(cat.label, (x) => x.r.cats[cat.id] == null ? null : Math.round(x.r.cats[cat.id]), (v) => String(v), 1)).join('')}
          <tr class="sep"><th colspan="${cols.length + 1}">Key facts</th></tr>
          ${row('Median house price', (x) => x.p.median_house_price ?? null, F.money, -1)}
          ${row('Typical block', (x) => x.p.est_block_m2 ?? null, F.m2, 1)}
          ${S.profile.workplaces.map((w, i) => row(`Peak drive to W${i + 1}`, (x) => commute(x.p, i), F.min, -1)).join('')}
          ${row('Nearest train station', (x) => x.p.dist_station_m ?? null, F.dist, -1)}
          ${row('Nearest ocean beach', (x) => x.p.dist_beach_m ?? null, F.dist, -1)}
          ${row('Homes in quiet spots', (x) => x.p.quiet_share ?? null, F.pct, 1)}
          ${row('Public primary ICSEA', (x) => x.p.icsea_public_primary ?? null, F.num, 1)}
          ${row('Public high school ICSEA', (x) => x.p.icsea_public_secondary ?? null, F.num, 1)}
          ${row('Kids, birth to Year 12 (per child)', (x) => x.p.rep_lat == null ? null : pathwayPlan(x.p.rep_lat, x.p.rep_lon, S.profile.family).total1, kfmt, -1)}
          ${row('Long day care places within 2 km', (x) => x.p.ldc_places_2km ?? null, F.num, 1)}
          ${row('Median taxable income', (x) => x.p.median_taxable_income ?? null, F.money, 1)}
          ${row('Population growth', (x) => x.p.pop_growth_pa ?? null, F.pctpa, 1)}
          ${row('Bushfire-prone homes', (x) => x.p.share_bushfire ?? null, F.pct, -1)}
          ${row('Floodplain homes', (x) => x.p.share_flood ?? null, F.pct, -1)}
          <tr><th scope="row">Your notes</th>${cols.map((x) => `<td class="notecell">${esc(S.profile.notes[noteKey.suburb(x.c)] || '')}</td>`).join('')}</tr>
        </tbody></table></div>`;
  }

  function schoolLinks(sc) {
    const site = sc.url ? (String(sc.url).startsWith('http') ? sc.url : `https://${sc.url}`) : null;
    const links = [[`https://www.myschool.edu.au/school/${encodeURIComponent(sc.id)}`, 'NAPLAN and finances (My School)']];
    if (site) links.push([site, 'School website (fees, results)']);
    if (sc.sector === 'Public' && !SELECTIVE.has(sc.name)) links.push([`https://www.google.com/search?q=${encodeURIComponent(`${sc.name} local intake area`)}`, 'Find its intake area']);
    return links.map(([u, l]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(l)}</a>`).join(' · ');
  }
  function schoolsNear(lat, lon) {
    const sch = S.schools.map((x) => ({ ...x, d: distM([lat, lon], [x.lat, x.lon]) }));
    const lvl = (x, re) => re.test((x.type || '').toLowerCase());
    const pub = (x) => x.sector === 'Public' && !SELECTIVE.has(x.name);
    return {
      pubPrimary: sch.filter((x) => pub(x) && lvl(x, /primary|combined/)).sort((a, b) => a.d - b.d).slice(0, 2),
      pubSecondary: sch.filter((x) => pub(x) && lvl(x, /secondary|combined/)).sort((a, b) => a.d - b.d).slice(0, 2),
      selective: sch.filter((x) => SELECTIVE.has(x.name) && x.d <= 10000),
      topAtar: sch.filter((x) => x.top_courses && x.d <= 10000 && !SELECTIVE.has(x.name)).sort((a, b) => b.top_courses - a.top_courses || a.d - b.d),
      catholic: sch.filter((x) => x.sector === 'Catholic' && x.d <= 5000).sort((a, b) => (b.icsea || 0) - (a.icsea || 0)),
      independent: sch.filter((x) => x.sector === 'Independent' && x.d <= 5000).sort((a, b) => (b.icsea || 0) - (a.icsea || 0)),
    };
  }
  function schoolsTableHTML(s, showAll) {
    const isPri = (x) => /primary/i.test(x.type || '') && !/combined/i.test(x.type || '');
    const row = (lbl, x) => x ? `<tr><td>${lbl}</td><td><b>${esc(x.name)}</b><br><span class="na">${schoolLinks(x)}</span></td><td>${F.dist(x.d)}</td><td>${x.icsea ?? '—'}</td><td>${isPri(x) ? '' : (x.top_courses || 0)}</td></tr>` : '';
    const pr = S.profile.sectors;
    const shown = new Set();
    const mark = (x) => { if (x) shown.add(x.id); return x; };
    const body = `${pr.public || showAll ? row('Nearest public primary', mark(s.pubPrimary[0])) + row('Next public primary', mark(s.pubPrimary[1])) + row('Nearest public high', mark(s.pubSecondary[0])) + row('Next public high', mark(s.pubSecondary[1])) : ''}
      ${pr.public || showAll ? (s.selective || []).map((x) => row('Selective entry (exam only)', mark(x))).join('') : ''}`;
    return `<table class="tbl schools"><thead><tr><th></th><th>School</th><th>Distance</th><th>ICSEA</th><th title="Year 12 ATAR courses where the school was listed for the highest share of students in the top 15% statewide (SCSA 2025)">Top ATAR courses</th></tr></thead><tbody>
      ${body}
      ${pr.catholic || showAll ? s.catholic.slice(0, 2).map((x, i) => row(i ? 'Catholic within 5 km' : 'Top Catholic within 5 km', mark(x))).join('') : ''}
      ${pr.independent || showAll ? s.independent.slice(0, 3).map((x, i) => row(i ? 'Independent within 5 km' : 'Top independent within 5 km', mark(x))).join('') : ''}
      ${(s.topAtar || []).filter((x) => !shown.has(x.id) && (showAll || (x.sector === 'Public' ? pr.public : x.sector === 'Catholic' ? pr.catholic : pr.independent))).slice(0, 2).map((x) => row('Strong ATAR results within 10 km', x)).join('')}
    </tbody></table>
    <p class="hint"><b>Top ATAR courses</b>: in how many Year 12 ATAR courses the school was listed by SCSA (2025) for having the highest share of students in the top 15% statewide. Perth Modern leads with 22; 10 or more is exceptional. WA stopped publishing school median ATARs in 2022, so this is the most recent official measure across all sectors. ICSEA measures students' socio-educational advantage (average 1,000). NAPLAN results and finances are on each school's My School page. WA doesn't publish public school intake zones as open data, and the nearest school isn't always the intake school, so check each school's intake area before you buy.</p>`;
  }

  // ---- kids' pathway: daycare → kindy → primary → high school, with costs
  // Child Care Subsidy 2026–27 (education.gov.au): hourly cap for centre-based day care below school age,
  // standard rate 90% up to $88,520 falling 1% per $5,000 to 0% at $538,520; higher rate for second and
  // younger children aged 5 or under. 72 subsidised hours a fortnight for everyone (3 Day Guarantee),
  // 100 hours with more than 48 hours of work or study a fortnight.
  const CCS = { year: '2026–27', cap: 15.19, hrsDay: 10, weeks: 48 };
  function ccsStd(inc) {
    if (inc <= 88520) return 90;
    if (inc >= 538520) return 0;
    return Math.max(0, 90 - Math.ceil((inc - 88520) / 5000));
  }
  function ccsHigher(inc) {
    if (inc <= 146437) return 95;
    if (inc < 191437) return 95 - Math.ceil((inc - 146437) / 3000);
    if (inc < 270727) return 80;
    if (inc < 360727) return 80 - Math.ceil((inc - 270727) / 3000);
    if (inc < 370727) return 50;
    return ccsStd(inc);
  }
  // WA public schools: voluntary contribution capped at $60 (K–6) and $235 (Years 7–10); Year 11–12 course charges vary.
  const PUBLIC_COST = { kindy: 60, primary: 60, mid: 235 };
  // Catholic primary defaults from 2026 CEWA school fee schedules (tuition + levies, roughly $1.6k–2.6k a year)
  const CATHOLIC_DEFAULT = { kindy: 1300, primary: 2200 };
  const FAMILY_DEFAULT = { income: 200000, kids: 1, careDays: 3, dailyFee: 149, startAge: 1, bothWork: true,
    primary: 'public', secondary: 'public', y1112: 400, pick: {} };

  function careCost(fam, days, higher) {
    days = Math.max(0, Math.min(5, days));
    if (!days) return { gross: 0, ccs: 0, net: 0, rate: 0 };
    const hourly = fam.dailyFee / CCS.hrsDay;
    const subsidised = Math.min(days * CCS.hrsDay, (fam.bothWork ? 100 : 72) / 2);
    const rate = (higher ? ccsHigher(fam.income) : ccsStd(fam.income)) / 100;
    const gross = days * fam.dailyFee * CCS.weeks;
    const ccs = rate * Math.min(hourly, CCS.cap) * subsidised * CCS.weeks;
    return { gross, ccs, net: gross - ccs, rate };
  }
  function feeMedians() {
    if (S._feeMed) return S._feeMed;
    const med = (a) => { a = a.filter((x) => x).sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : null; };
    const by = (sec, k) => med(S.schools.filter((s) => s.sector === sec).map((s) => s[k]));
    S._feeMed = { Catholic: { y7: by('Catholic', 'fee_y7'), y12: by('Catholic', 'fee_y12') },
      Independent: { y7: by('Independent', 'fee_y7'), y12: by('Independent', 'fee_y12') } };
    return S._feeMed;
  }
  const SECTOR_OF = { public: 'Public', catholic: 'Catholic', independent: 'Independent' };
  // candidate schools for a level and sector near a point; public = nearest non-selective school
  function pathwaySchools(lat, lon, level, sector) {
    const re = level === 'primary' ? /primary|combined/i : /secondary|combined/i;
    const sec = SECTOR_OF[sector];
    return S.schools.filter((s) => s.sector === sec && re.test(s.type || '') && !(sector === 'public' && SELECTIVE.has(s.name)))
      .map((s) => ({ ...s, d: distM([lat, lon], [s.lat, s.lon]) }))
      .filter((s) => s.d <= (sector === 'public' ? 8000 : 12000))
      .sort((a, b) => a.d - b.d);
  }
  function pickSchool(lat, lon, level, sector) {
    const list = pathwaySchools(lat, lon, level, sector);
    if (sector === 'public') return { list: list.slice(0, 2), pick: list[0] || null };
    const fam = S.profile.family;
    const want = fam.pick?.[`${level}:${sector}`];
    // default: nearest school with published fees (mainstream K–12 or secondary), else nearest
    const pick = list.find((s) => s.id === want) || list.find((s) => s.fee_y7) || list[0] || null;
    return { list: list.slice(0, 10), pick };
  }
  // yearly fee for a stage at a school; est = true when estimated rather than published
  function schoolFee(s, sector, stage) {
    const fam = S.profile.family;
    if (sector === 'public') {
      if (stage === 'kindy') return { fee: PUBLIC_COST.kindy, est: false, how: 'Free kindy (15 hours a week); voluntary contribution up to $60' };
      if (stage === 'primary') return { fee: PUBLIC_COST.primary, est: false, how: 'Voluntary contribution up to $60 a year' };
      if (stage === 'mid') return { fee: PUBLIC_COST.mid, est: false, how: 'Voluntary contribution up to $235 a year' };
      return { fee: PUBLIC_COST.mid + (fam.y1112 || 0), est: true, how: `$235 contribution plus your estimate of $${(fam.y1112 || 0).toLocaleString('en-AU')} for course charges` };
    }
    const med = feeMedians()[SECTOR_OF[sector]];
    const y7 = s?.fee_y7, y12 = s?.fee_y12;
    if (stage === 'mid') return y7 ? { fee: y7, est: false, how: '2026 Year 7 tuition' } : { fee: med.y7 || 0, est: true, how: `No published fee on file; typical Perth ${sector} Year 7 fee` };
    if (stage === 'senior') return y12 ? { fee: y12, est: false, how: '2026 Year 12 tuition' } : { fee: med.y12 || 0, est: true, how: `No published fee on file; typical Perth ${sector} Year 12 fee` };
    const isCombined = /combined/i.test(s?.type || '');
    if (sector === 'catholic' && !(isCombined && y7)) {
      return { fee: CATHOLIC_DEFAULT[stage], est: true, how: 'Typical Catholic primary fee (2026 CEWA school schedules)' };
    }
    const base = y7 || med.y7 || 0;
    const f = stage === 'kindy' ? 0.5 : 0.65;
    return { fee: Math.round(base * f / 100) * 100, est: true, how: `Estimated at ${Math.round(f * 100)}% of the Year 7 fee (junior years are usually 30–40% cheaper; kindy is part-time)` };
  }
  function childcareNear(lat, lon, km = 3) {
    return (S.childcare || []).map((c) => ({ ...c, d: distM([lat, lon], [c.lat, c.lon]) })).filter((c) => c.d <= km * 1000).sort((a, b) => a.d - b.d);
  }
  const RATING_LBL = ['Significant improvement required', 'Working towards', 'Meeting', 'Exceeding'];
  function ratingBadge(r) {
    if (r == null) return '<span class="rt none">Not yet rated</span>';
    return `<span class="rt r${r}">${RATING_LBL[r]}</span>`;
  }
  const money0 = (v) => `$${Math.round(v).toLocaleString('en-AU')}`;
  const kfmt = (v) => v >= 1e6 ? `$${(v / 1e6).toFixed(2)}m` : v >= 1000 ? `$${Math.round(v / 1000)}k` : money0(v);

  function pathwayPlan(lat, lon, fam, override) {
    fam = { ...fam, ...(override || {}) };
    const start = Math.max(0, Math.min(3, fam.startAge));
    const pri = pickSchool(lat, lon, 'primary', fam.primary);
    const sec = pickSchool(lat, lon, 'secondary', fam.secondary);
    const kindyFee = schoolFee(pri.pick, fam.primary, 'kindy');
    const stages = [];
    for (const higher of [false, true]) {
      const care = careCost(fam, fam.careDays, higher);
      const kindyCare = careCost(fam, Math.max(0, fam.careDays - 2), higher);
      const rows = [
        { id: 'care', label: 'Daycare', ages: start < 4 ? `${start === 0 ? 'Under 1' : start}–3` : '', years: 4 - start, per: care.net, gross: care.gross, ccs: care.ccs, rate: care.rate },
        { id: 'kindy', label: 'Kindy', ages: '4', years: 1, per: kindyFee.fee + kindyCare.net, est: kindyFee.est, school: pri.pick, extra: kindyCare.net, gross: kindyCare.gross, ccs: kindyCare.ccs },
        { id: 'primary', label: 'Pre-primary to Year 6', ages: '5–11', years: 7, ...(() => { const f = schoolFee(pri.pick, fam.primary, 'primary'); return { per: f.fee, est: f.est, how: f.how }; })(), school: pri.pick },
        { id: 'mid', label: 'Years 7–10', ages: '12–15', years: 4, ...(() => { const f = schoolFee(sec.pick, fam.secondary, 'mid'); return { per: f.fee, est: f.est, how: f.how }; })(), school: sec.pick },
        { id: 'senior', label: 'Years 11–12', ages: '16–17', years: 2, ...(() => { const f = schoolFee(sec.pick, fam.secondary, 'senior'); return { per: f.fee, est: f.est, how: f.how }; })(), school: sec.pick },
      ].filter((r) => r.years > 0);
      rows.forEach((r) => { r.total = r.per * r.years; });
      stages.push(rows);
    }
    const first = stages[0], second = stages[1];
    const total1 = first.reduce((a, r) => a + r.total, 0);
    const total2 = second.reduce((a, r) => a + r.total, 0);
    const kids = Math.max(1, Math.min(4, fam.kids || 1));
    return { fam, pri, sec, kindyFee, rows: first, total1, total2, family: total1 + (kids - 1) * total2, kids };
  }

  function pathwayHTML(lat, lon, where) {
    const fam = S.profile.family;
    const plan = pathwayPlan(lat, lon, fam);
    const allPublic = pathwayPlan(lat, lon, fam, { primary: 'public', secondary: 'public' });
    const cc = childcareNear(lat, lon, 3);
    const ldc = cc.filter((c) => c.t.includes('L'));
    const places2 = ldc.filter((c) => c.d <= 2000).reduce((a, c) => a + (c.pl || 0), 0);
    const oshc = plan.pri.pick ? (S.childcare || []).filter((c) => c.t.includes('O') && distM([c.lat, c.lon], [plan.pri.pick.lat, plan.pri.pick.lon]) <= 400) : [];
    const sbLink = (n) => `https://www.google.com/search?q=${encodeURIComponent(`site:startingblocks.gov.au "${n}"`)}`;
    const schoolLine = (s, sector, level) => {
      if (!s) return '<span class="na">No school found nearby</span>';
      const p = pickSchool(lat, lon, level, sector);
      const sel = sector !== 'public' && p.list.length > 1
        ? `<select data-pick="${level}:${sector}" aria-label="Choose a ${sector} school">${p.list.map((x) => `<option value="${esc(x.id)}" ${x.id === s.id ? 'selected' : ''}>${esc(x.name)} · ${F.dist(x.d)}${x.fee_y12 ? ` · ${kfmt(x.fee_y12)}` : ''}</option>`).join('')}</select>`
        : '';
      return `<b>${esc(s.name)}</b> <span class="na">${F.dist(s.d)} · ICSEA ${s.icsea ?? 'n/a'}${s.top_courses ? ` · top results in ${s.top_courses} ATAR course${s.top_courses > 1 ? 's' : ''}` : ''}</span>
        ${sel}<div class="na" style="font-size:12.5px">${schoolLinks(s)}</div>`;
    };
    const chips = (level) => `<div class="chips small" role="group" aria-label="${level} school sector">${['public', 'catholic', 'independent'].map((k) =>
      `<button type="button" class="chip ${fam[level] === k ? 'on' : ''}" data-ksec="${level}:${k}" aria-pressed="${fam[level] === k}">${k[0].toUpperCase() + k.slice(1)}</button>`).join('')}</div>`;
    const r = Object.fromEntries(plan.rows.map((x) => [x.id, x]));
    const ccsPct = r.care ? Math.round(r.care.rate * 100) : Math.round(careCost(fam, 1, false).rate * 100);
    const stage = (n, title, ages, body) => `<div class="stage"><div class="stage-h"><span class="num">${n}</span><b>${title}</b><span class="na">${ages}</span></div>${body}</div>`;
    const costRow = (x) => `<tr><td>${esc(x.label)}<br><span class="na">${x.ages ? `age ${x.ages} · ` : ''}${x.years} yr${x.years > 1 ? 's' : ''}</span></td>
      <td class="num">${money0(x.per)}${x.est ? '<sup title="Estimate">e</sup>' : ''}</td><td class="num"><b>${kfmt(x.total)}</b></td></tr>`;
    const diff = plan.total1 - allPublic.total1;
    return `<section class="pathway" aria-label="Kids' pathway">
      <h3>Kids' pathway from ${esc(where)}</h3>
      <p class="hint">Where your children would go at each age, and roughly what it costs per child in today's dollars. Change your income, care days and school choices under Priorities → Kids and costs.</p>
      ${stage(1, 'Daycare', `from age ${fam.startAge} · ${fam.careDays} days a week`, `
        <p class="na" style="margin:2px 0 6px;font-size:13.5px">${ldc.filter((c) => c.d <= 2000).length} long day care centres within 2 km, ${places2.toLocaleString('en-AU')} places in total.</p>
        ${ldc.length ? `<ul class="cc">${ldc.slice(0, 4).map((c) => `<li><div><b>${esc(c.n)}</b> ${ratingBadge(c.r)}<br><span class="na">${F.dist(c.d)}${c.ax ? ' (approx.)' : ''} · ${c.pl} places${c.h ? ` · ${esc(c.h)}` : ''}</span></div>
          <a href="${sbLink(c.n)}" target="_blank" rel="noopener">Fees and vacancies</a></li>`).join('')}</ul>` : `<p class="na">${S.childcare ? 'No long day care within 3 km.' : 'Childcare data is still loading into the site.'}</p>`}`)}
      ${stage(2, 'Kindy', 'age 4 · 15 hours a week', fam.primary === 'public'
        ? `<p style="margin:2px 0">Free kindy at your local public primary school:</p>${schoolLine(plan.pri.pick, 'public', 'primary')}${fam.careDays > 2 ? `<p class="na" style="font-size:12.5px">Costs include ${fam.careDays - 2} day${fam.careDays - 2 > 1 ? 's' : ''} a week of daycare on non-kindy days.</p>` : ''}`
        : `<p style="margin:2px 0">Kindy at the ${fam.primary} school you pick for primary (below).</p>`)}
      ${stage(3, 'Primary school', 'Pre-primary to Year 6 · ages 5–11', `${chips('primary')}${schoolLine(plan.pri.pick, fam.primary, 'primary')}
        ${fam.primary === 'public' && plan.pri.list[1] ? `<p class="na" style="font-size:12.5px">Next nearest: ${esc(plan.pri.list[1].name)} (${F.dist(plan.pri.list[1].d)}). The nearest school isn't always your intake school — check with <a href="https://www.det.wa.edu.au/schoolsonline/home.do" target="_blank" rel="noopener">Schools Online</a> before you buy.</p>` : ''}
        ${plan.pri.pick ? `<p class="na" style="font-size:12.5px">Before and after school care at or next to this school: ${oshc.length ? esc(oshc.map((o) => o.n).join(', ')) : S.childcare ? 'none listed' : 'loading'}.</p>` : ''}`)}
      ${stage(4, 'High school', 'Years 7–12 · ages 12–17', `${chips('secondary')}${schoolLine(plan.sec.pick, fam.secondary, 'secondary')}
        ${fam.secondary === 'public' ? `<p class="na" style="font-size:12.5px">Check the intake area on <a href="https://www.det.wa.edu.au/schoolsonline/home.do" target="_blank" rel="noopener">Schools Online</a>. Perth Modern is entry by exam from anywhere in WA.</p>` : ''}`)}
      <h3 style="margin-top:14px">Cost per child</h3>
      <table class="tbl costs"><thead><tr><th>Stage</th><th class="num">Per year</th><th class="num">Total</th></tr></thead><tbody>
        ${plan.rows.map(costRow).join('')}
        <tr class="sum"><td><b>Birth to Year 12</b></td><td></td><td class="num"><b>${kfmt(plan.total1)}</b></td></tr>
      </tbody></table>
      ${plan.kids > 1 ? `<p><b>${plan.kids} children: about ${kfmt(plan.family)}</b> <span class="na">(younger children get the higher Child Care Subsidy; school sibling discounts not included)</span></p>` : ''}
      ${diff > 1000 ? `<p class="na">All-public pathway from here: ${kfmt(allPublic.total1)} per child, so your school choices add about <b>${kfmt(diff)}</b> per child.</p>` : ''}
      <details class="howcalc"><summary>How this is worked out</summary>
        <ul>
          ${r.care ? `<li>Daycare: ${fam.careDays} days × $${fam.dailyFee} a day × ${CCS.weeks} weeks = ${money0(r.care.gross)} a year, less Child Care Subsidy of ${money0(r.care.ccs)} (${ccsPct}% at a $${fam.income.toLocaleString('en-AU')} family income, on up to $${CCS.cap.toFixed(2)} an hour for ${fam.bothWork ? 100 : 72} hours a fortnight, ${CCS.year} rates).</li>` : ''}
          <li>The default $${FAMILY_DEFAULT.dailyFee} a day is WA's average childcare fee (about $14.90 an hour, June quarter 2026) for a 10-hour day. Inner-west centres often charge more, so check each centre's fees on StartingBlocks and set your own.</li>
          ${plan.rows.filter((x) => x.how).map((x) => `<li>${esc(x.label)}: ${esc(x.how)}${x.school ? ` at ${esc(x.school.name)}` : ''}.</li>`).join('')}
          <li>Private fees are 2026 tuition only (uniforms, levies, camps, devices and music not included), from schools' published schedules via Compare Private Schools. <sup>e</sup> = estimate.</li>
        </ul></details>
    </section>`;
  }

  // ---- share setup with a partner (link carries settings, shortlist, saved addresses and notes)
  const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const unb64url = (str) => Uint8Array.from(atob(str.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  async function packSetup() {
    const { customTimes, ...rest } = S.profile;
    const raw = new TextEncoder().encode(JSON.stringify(rest));
    if (window.CompressionStream) {
      const buf = await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer();
      return `z${b64url(new Uint8Array(buf))}`;
    }
    return `p${b64url(raw)}`;
  }
  async function unpackSetup(code) {
    const bytes = unb64url(code.slice(1));
    let raw = bytes;
    if (code[0] === 'z') raw = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    const obj = JSON.parse(new TextDecoder().decode(raw));
    if (obj.v !== 1 && obj.v !== 2) throw new Error('not a setup');
    return obj;
  }
  async function shareSetup(btn) {
    const url = `${location.origin}${location.pathname}#setup=${await packSetup()}`;
    try {
      if (navigator.share) { await navigator.share({ title: 'Our Perth Home Finder setup', text: 'Open this to load my shortlist and settings', url }); return; }
    } catch (e) { if (e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(url); btn.textContent = 'Link copied'; } catch (e) { $('#io-text').value = url; btn.textContent = 'Copy the link below'; }
  }
  function sharedBannerHTML() {
    const x = S.incoming; if (!x) return '';
    const ns = (x.shortlist || []).length, na = (x.addresses || []).length, nn = Object.keys(x.notes || {}).length;
    return `<div class="incoming"><b>Shared setup received</b><p>${ns} shortlisted suburb${ns === 1 ? '' : 's'}, ${na} saved address${na === 1 ? '' : 'es'}, ${nn} note${nn === 1 ? '' : 's'}${x.preset ? `, profile: ${esc(PRESETS[x.preset]?.label || x.preset)}` : ''}.</p>
      <div class="row"><button class="btn small primary" id="in-merge">Add to mine</button><button class="btn small" id="in-replace">Replace mine</button><button class="btn small" id="in-ignore">Ignore</button></div>
      <p class="hint">“Add to mine” keeps your settings and adds their shortlist, addresses and notes.</p></div>`;
  }
  function takeIncoming(mode) {
    const x = S.incoming; S.incoming = null;
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* ignore */ }
    if (!x || mode === 'ignore') { renderResults(); return; }
    const p = S.profile;
    if (mode === 'replace') {
      S.profile = { ...p, ...x, customTimes: p.customTimes, v: 2 };
    } else {
      p.shortlist = [...new Set([...p.shortlist, ...(x.shortlist || [])])];
      const key = (a) => `${a.lat},${a.lon}`;
      const have = new Set(p.addresses.map(key));
      p.addresses = [...p.addresses, ...(x.addresses || []).filter((a) => !have.has(key(a)))];
      for (const [k, v] of Object.entries(x.notes || {})) {
        if (!v) continue;
        p.notes[k] = p.notes[k] && p.notes[k] !== v ? `${p.notes[k]}\n— Partner: ${v}` : v;
      }
    }
    saveProfile(); renderSettings(); update(); setBasemap(S.profile.basemap); syncOverlays();
    S.profile.workplaces.filter((w) => w.custom && !S.profile.customTimes[w.id]).forEach((w) => computeCustomTimes(w));
  }

  // ---- notes on suburbs and addresses
  const noteKey = { suburb: (code) => `s:${code}`, addr: (lat, lon) => `a:${lat},${lon}` };
  function noteHTML(key, label) {
    return `<label class="field note"><span>${esc(label)}</span><textarea data-note="${esc(key)}" rows="2" placeholder="e.g. visited Saturday, street felt quiet, big gum trees">${esc(S.profile.notes[key] || '')}</textarea></label>`;
  }

  function removedBreakdown() {
    const n = {};
    for (const f of S.excluded) {
      const p = f.properties;
      const d = DEALBREAKERS.find((x) => S.profile.deal[x.id] && x.test(p, S.profile));
      const r = S.res.get(p.sal_code);
      const k = d ? d.label.toLowerCase() : (r.reasons[0] && r.reasons[0].startsWith('Not ') ? 'outside your preferred areas' : 'no data');
      n[k] = (n[k] || 0) + 1;
    }
    return Object.entries(n).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${v} ${k}`).join(', ');
  }

  function rowHTML(f) {
    const p = f.properties, r = S.res.get(p.sal_code);
    const c = commuteTimes(p);
    const bits = [];
    if (p.median_house_price != null) bits.push(F.money(p.median_house_price));
    if (c.length) bits.push(`${Math.round(Math.max(...c.map((x) => x.peak)))} min commute`);
    if (p.est_block_m2 != null) bits.push(`~${F.m2(p.est_block_m2)} blocks`);
    const sub = r.reasons.length ? `Removed: ${r.reasons[0]}` : `${p.lga}${bits.length ? ' · ' + bits.join(' · ') : ''}`;
    return `<li class="${r.reasons.length ? 'excluded' : ''}">${starBtn(p.sal_code)}<button type="button" data-sal="${p.sal_code}">
      <span class="rank"></span><span class="nm">${r.rank ? `<span class="rk">${r.rank}.</span> ` : ''}${esc(p.name)}</span>
      <span class="score-pill" style="${pillStyle(r.rank)}">${r.score == null ? '–' : Math.round(r.score)}</span>
      <span class="sub">${esc(sub)}</span></button></li>`;
  }

  function detailHTML(code) {
    const f = S.byCode.get(code); if (!f) return '';
    const p = f.properties, r = S.res.get(code), prof = S.profile;
    const total = Object.values(prof.weights).reduce((a, b) => a + b, 0) || 1;
    const c = commuteTimes(p);
    const flags = [];
    r.reasons.forEach((x) => flags.push(`<div class="flag bad">Removed by your dealbreakers: ${esc(x)}</div>`));
    if (!r.reasons.length) {
      if (p.share_aircraft_noise > 0) flags.push(`<div class="flag warn">${F.pct(p.share_aircraft_noise)} of homes are inside airport noise contours.</div>`);
      if (p.share_bushfire > 0.1) flags.push(`<div class="flag warn">${F.pct(p.share_bushfire)} of homes are in bushfire-prone areas.</div>`);
      if (p.share_flood > 0.03) flags.push(`<div class="flag warn">${F.pct(p.share_flood)} of homes are in a mapped floodplain.</div>`);
      if ((p.share_near_freeway ?? 0) > 0.12) flags.push(`<div class="flag warn">${F.pct(p.share_near_freeway)} of homes are within 150 m of a freeway or highway. Check individual streets.</div>`);
    }
    if (r.coverage < 0.85) flags.push(`<div class="flag warn">Some factors have no data yet, so this score uses ${Math.round(r.coverage * 100)}% of your weighting.</div>`);
    const facts = [
      [p.median_house_price != null ? F.money(p.median_house_price) : '__reiwa__', p.median_house_price != null ? `Median house price${p.house_sales_12m ? ` (${p.house_sales_12m} sales)` : ''}` : 'Median price on REIWA'],
      [F.m2(p.est_block_m2), 'Estimated typical block'],
      ...c.map((x, i) => [`${Math.round(x.peak)} min`, `Drive to W${i + 1} at peak (${Math.round(x.offpeak)} min off-peak)`]),
      [F.dist(p.dist_station_m), 'Nearest train station'],
      ...(p.pop_growth_pa != null ? [[F.pctpa(p.pop_growth_pa), 'Population growth since 2021']] : []),
      ...(p.median_taxable_income != null ? [[F.money(p.median_taxable_income), `Median taxable income (${S.meta.sources.ato_income?.as_of || 'ATO'})`]] : []),
      [F.pct(p.quiet_share), 'Homes in quiet spots'],
      [p.icsea_public_primary != null ? F.num(p.icsea_public_primary) : '—', 'Nearest public primary ICSEA'],
    ];
    const sv = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${p.rep_lat},${p.rep_lon}`;
    const gm = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.name + ' WA ' + (p.postcode || ''))}`;
    return `<button type="button" class="back" id="back">‹ All suburbs</button>
      <div class="detail-head"><div><h2>${esc(p.name)} ${starBtn(code, true)}</h2><div class="meta">${esc(p.lga)}${p.postcode ? ' · ' + esc(p.postcode) : ''}${p.population ? ` · ${F.num(p.population)} residents` : ''}</div></div>
        <div class="big-score" style="color:${r.rank ? BIN_COLORS[Math.min(binOf(r.rank), 1)] : '#8b9088'}">${r.score == null ? '–' : Math.round(r.score)}<small>${r.rank ? `Rank ${r.rank} of ${S.ranked.length}` : 'Not ranked'}</small></div></div>
      ${flags.join('')}
      ${(() => {
        if (!r.score) return '';
        const items = [];
        for (const m of METRICS) {
          const key = `${m.cat}:${m.id}`;
          if (r.mres[key] == null || !(prof.weights[m.cat] > 0) || items.some((x) => x.m.id === m.id)) continue;
          items.push({ m, s: r.mres[key] });
        }
        const good = items.filter((x) => x.s >= 0.85).sort((a, b) => b.s * prof.weights[b.m.cat] - a.s * prof.weights[a.m.cat]).slice(0, 4);
        const bad = items.filter((x) => x.s <= 0.2).sort((a, b) => a.s / prof.weights[a.m.cat] - b.s / prof.weights[b.m.cat]).slice(0, 4);
        const li = (x, good) => `<li><b>${esc(x.m.label)}:</b> ${esc(F[x.m.fmt](p[x.m.id]))} <span class="na">(${good ? 'better than' : 'worse than'} ${good ? Math.round(x.s * 100) : Math.round((1 - x.s) * 100)}% of suburbs)</span></li>`;
        return `<div class="sw-grid">${good.length ? `<div class="sw good"><h3>Strengths</h3><ul>${good.map((x) => li(x, true)).join('')}</ul></div>` : ''}
          ${bad.length ? `<div class="sw bad"><h3>Watch-outs</h3><ul>${bad.map((x) => li(x, false)).join('')}</ul></div>` : ''}</div>`;
      })()}
      <div class="facts">${facts.map(([v, l]) => v === '__reiwa__'
        ? `<a class="fact" href="https://reiwa.com.au/suburb/${p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}/" target="_blank" rel="noopener"><b>Check price ↗</b><span>${esc(l)}</span></a>`
        : `<div class="fact"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('')}</div>
      ${noteHTML(noteKey.suburb(code), 'Your notes on this suburb')}
      ${p.rep_lat != null && S.schools.length ? pathwayHTML(p.rep_lat, p.rep_lon, `the centre of ${p.name}`) : ''}
      <h3>Score by factor</h3>
      ${CATS.map((cat) => {
        const v = r.cats[cat.id], w = prof.weights[cat.id] || 0;
        const ms = METRICS.filter((m) => m.cat === cat.id && (!m.sector || prof.sectors[m.sector]) && !(m.supersededBy && p[m.supersededBy] != null));
        const rows = ms.map((m) => {
          const s = r.mres[`${cat.id}:${m.id}`];
          const src = S.meta.sources[m.src];
          if (p[m.id] == null) {
            return `<div class="metric"><span>${esc(m.label)}</span><span class="v na">${src && !src.ok ? 'Source unavailable' : 'No data'}</span><span class="p"></span></div>`;
          }
          return `<div class="metric"><span>${esc(m.label)}</span><span class="v">${esc(F[m.fmt](p[m.id]))}</span><span class="p" title="Better than this share of Perth suburbs">${s == null ? '' : Math.round(s * 100)}</span>
            ${src ? `<span class="src">${esc(src.label)}${src.as_of ? ' · ' + esc(src.as_of) : ''}</span>` : ''}</div>`;
        }).join('');
        return `<div class="cat"><button type="button" data-cat="${cat.id}" aria-expanded="false">
            <span>${cat.label} <span class="wt">${Math.round((w / total) * 100)}%</span></span>
            <span class="bar"><i style="width:${v == null ? 0 : v}%;background:${v == null ? '#ccc' : v >= 66 ? '#2f6b3a' : v >= 40 ? '#8bbf73' : '#d9a441'}"></i></span>
            <span class="val">${v == null ? '–' : Math.round(v)}</span></button>
          <div class="metrics" hidden><p class="hint" style="margin-bottom:6px">${esc(cat.note)} Numbers on the right: better than this % of Perth suburbs.</p>${rows}</div></div>`;
      }).join('')}
      ${p.rep_lat != null && S.schools.length ? `<h3 style="margin-top:16px">Schools near the centre of ${esc(p.name)}</h3>${schoolsTableHTML(schoolsNear(p.rep_lat, p.rep_lon))}` : ''}
      ${(() => {
        const here = S.homes.filter((l) => l.sal === code);
        const links = deepLinks(p, prof.budgetMax);
        return `<h3 style="margin-top:16px">Homes for sale in ${esc(p.name)}</h3>
          ${S.listings ? (here.length ? here.slice(0, 6).map((l) => homeCardHTML(l, true)).join('') + (here.length > 6 ? `<p class="hint">${here.length - 6} more on the map.</p>` : '')
            : `<p class="hint">No Domain listings here match your price, land and bedroom settings right now.</p>`) : ''}
          <p class="hint" style="margin:8px 0 4px">See every current listing:</p>
          <div class="row">${links.map(([n, u]) => `<a class="btn small" href="${esc(u)}" target="_blank" rel="noopener">${n}</a>`).join('')}</div>`;
      })()}
      <div class="actions">
        <button class="btn" id="zoom-to">Zoom to suburb</button>
        <a class="btn" href="${sv}" target="_blank" rel="noopener">Street View</a>
        <a class="btn" href="${gm}" target="_blank" rel="noopener">Google Maps</a>
      </div>
      <p class="hint">Suburb figures are measured from every block of homes in ${esc(p.name)}, not just its centre. Individual streets can differ: the address report (next stage) checks a specific home.</p>`;
  }

  function dataHTML() {
    const src = S.meta.sources;
    return `<p class="summary">Data last rebuilt ${esc(S.meta.generated)}. It refreshes automatically each month.</p>
      <ul class="sources">${Object.values(src).map((s) => `<li><span class="${s.ok ? 'ok' : 'no'}">${s.ok ? '●' : '○'}</span> ${esc(s.label)}${s.ok ? (s.as_of ? ` · ${esc(s.as_of)}` : '') : ' · <b>unavailable this month</b>'}${s.layer ? `<br><small>${esc(s.layer)}</small>` : ''}</li>`).join('')}
      ${src.prices ? '' : '<li><span class="no">○</span> House prices · not connected</li>'}
      ${S.listings ? `<li><span class="ok">●</span> Homes for sale: Domain · ${S.listings.count} listings · updated ${esc(when(S.listings.generated))}</li>` : '<li><span class="no">○</span> Homes for sale (Domain) · not connected</li>'}
      <li><span class="no">○</span> Suburb crime rates (WA Police) · not yet included</li></ul>
      <p class="hint" style="margin-top:8px">The 2026 Census results are due from June 2027. Until then, Census figures (home types, ownership, SEIFA) are from 2021, and newer ABS population estimates, building approvals and ATO incomes are blended in where they exist. Each measure shows its data year.</p>
      <h3 style="margin-top:16px">How scores work</h3>
      <p class="hint">Each measure is compared across all ${S.feats.length} Perth metro suburbs and turned into a 0–100 score: 80 means better than 80% of suburbs. Measures are averaged into factors, and factors are combined using your weights. Dealbreakers remove suburbs before ranking. Map colours show rank groups: top 10%, next 15%, and so on.</p>
      <p class="hint" style="margin-top:8px">Distances are measured from every residential mesh block (small groups of homes, ABS 2021) and averaged, so large suburbs aren't judged by their centre point. Block sizes are estimated from residential land and the number of houses (2021 Census) and are approximate.</p>
      <p class="hint" style="margin-top:8px">Map data © OpenStreetMap contributors. Statistics © Australian Bureau of Statistics (CC BY 4.0). School data © ACARA. Hazard layers © Government of Western Australia (CC BY 4.0).</p>`;
  }

  // ------------------------------------------------------------------ search
  // ---- search: suburbs from the map data, street addresses from Esri's Australian address
  // service (G-NAF based, suggestions as you type), with Photon (OpenStreetMap) as a fallback.
  let searchTimer, searchSeq = 0;
  const ESRI = 'https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer';
  const PERTH_EXT = JSON.stringify({ xmin: 115.55, ymin: -32.6, xmax: 116.45, ymax: -31.4, spatialReference: { wkid: 4326 } });
  // "3/18 Thomas St" or "Unit 3, 18 Thomas St" → search "18 Thomas St", keep "Unit 3" for the label
  function splitUnit(q) {
    let m = q.match(/^\s*(?:unit|u|apt|apartment|villa|townhouse|lot)?\s*([0-9]+[a-z]?)\s*\/\s*(\d.*)$/i);
    if (m) return { unit: m[1], q: m[2] };
    m = q.match(/^\s*(?:unit|u|apt|apartment|villa|townhouse)\s*([0-9]+[a-z]?)\s*,?\s+(\d.*)$/i);
    if (m) return { unit: m[1], q: m[2] };
    return { unit: null, q };
  }
  const shortAddr = (t) => t.replace(/, (AUS|Australia)$/, '').replace(/, Perth, Western Australia, (\d{4})$/, ' WA $1').replace(/, Western Australia, (\d{4})$/, ' WA $1');
  function suburbMatches(q) {
    const ql = q.toLowerCase();
    const starts = S.feats.filter((f) => f.properties.name.toLowerCase().startsWith(ql));
    const has = S.feats.filter((f) => !f.properties.name.toLowerCase().startsWith(ql) && f.properties.name.toLowerCase().includes(ql));
    return [...starts, ...has].slice(0, 4);
  }
  function renderSearchBox(q, subs, addrs, state) {
    const box = $('#search-results');
    const coord = q.match(/^\s*(-3[12]\.\d+)\s*,\s*(11[56]\.\d+)\s*$/);
    let html = '';
    if (coord) html += `<button type="button" data-ll="${coord[1]},${coord[2]}">Check this point<small>${esc(coord[1])}, ${esc(coord[2])}</small></button>`;
    const subNames = new Set(subs.map((f) => f.properties.name.toLowerCase()));
    const addrHtml = addrs.map((a, i) => subNames.has(a.label.toLowerCase()) ? '' : `<button type="button" data-sug="${i}"><span class="ic" aria-hidden="true">⌂</span>${esc(a.label)}<small>${esc(a.sub)}</small></button>`).join('');
    const subHtml = subs.map((f) => `<button type="button" data-sal="${f.properties.sal_code}"><span class="ic" aria-hidden="true">◱</span>${esc(f.properties.name)}<small>Suburb · ${esc(f.properties.lga)}</small></button>`).join('');
    html += /\d/.test(q) ? addrHtml + subHtml : subHtml + addrHtml;
    if (state === 'loading' && !addrs.length) html += '<button type="button" disabled>Looking up addresses…</button>';
    if (state === 'none' && !subs.length && !coord) html += '<button type="button" disabled>No Perth address found. Check the street number and suburb.</button>';
    if (state === 'error' && !subs.length) html += '<button type="button" disabled>Address search is unavailable right now. Try again shortly.</button>';
    box.innerHTML = html; box.hidden = !html;
    box._addrs = addrs;
  }
  async function suggestAddresses(q) {
    const { unit, q: sq } = splitUnit(q);
    try {
      const u = `${ESRI}/suggest?f=json&countryCode=AUS&maxSuggestions=6&category=${encodeURIComponent('Address,Street Name,Postal,Populated Place')}&searchExtent=${encodeURIComponent(PERTH_EXT)}&location=115.86,-31.95&text=${encodeURIComponent(sq)}`;
      const j = await (await fetch(u)).json();
      if (j.error) throw new Error(j.error.message);
      return (j.suggestions || []).filter((x) => !x.isCollection).map((x) => {
        const t = shortAddr(x.text); const parts = t.split(', ');
        return { src: 'esri', text: x.text, magicKey: x.magicKey, unit,
          label: (unit ? `Unit ${unit}/` : '') + parts[0], sub: parts.slice(1).join(', ') };
      });
    } catch (e) {
      // fallback: Photon (OpenStreetMap). Streets and places are reliable; house numbers are patchy.
      const u = `https://photon.komoot.io/api/?limit=5&lang=en&bbox=115.55,-32.6,116.45,-31.4&q=${encodeURIComponent(sq)}`;
      const j = await (await fetch(u)).json();
      return (j.features || []).map((f) => {
        const p = f.properties;
        const line1 = [p.housenumber, p.street || p.name].filter(Boolean).join(' ') || p.name || '';
        return { src: 'photon', lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0], unit,
          label: (unit ? `Unit ${unit}/` : '') + line1, sub: [p.district || p.city, p.postcode].filter(Boolean).join(' ') };
      });
    }
  }
  function onSearchInput() {
    clearTimeout(searchTimer);
    const q = $('#search-input').value.trim();
    if (q.length < 2) { $('#search-results').hidden = true; return; }
    const subs = suburbMatches(q);
    const looksAddress = /\d/.test(q) || q.length >= 4;
    renderSearchBox(q, subs, [], looksAddress ? 'loading' : 'idle');
    if (!looksAddress) return;
    const seq = ++searchSeq;
    searchTimer = setTimeout(async () => {
      try {
        const addrs = await suggestAddresses(q);
        if (seq !== searchSeq) return;
        renderSearchBox(q, subs, addrs, addrs.length ? 'ok' : 'none');
      } catch (e) {
        if (seq === searchSeq) renderSearchBox(q, subs, [], 'error');
      }
    }, 250);
  }
  async function chooseAddress(a) {
    const box = $('#search-results');
    box.hidden = true;
    let lat = a.lat, lon = a.lon, label = `${a.label}, ${a.sub}`;
    if (a.src === 'esri') {
      const u = `${ESRI}/findAddressCandidates?f=json&outSR=4326&maxLocations=1&outFields=Addr_type&singleLine=${encodeURIComponent(a.text)}&magicKey=${encodeURIComponent(a.magicKey)}`;
      try {
        const j = await (await fetch(u)).json();
        const c = j.candidates?.[0];
        if (!c) throw new Error('not found');
        lat = c.location.y; lon = c.location.x;
        const t = shortAddr(c.address).split(', ');
        label = (a.unit ? `Unit ${a.unit}/` : '') + t[0] + (t[1] ? `, ${t[1]}` : '');
      } catch (e) {
        renderSearchBox($('#search-input').value.trim(), [], [], 'error'); return;
      }
    }
    if (addrMarker) { map.removeLayer(addrMarker); addrMarker = null; }
    $('#search-input').blur();
    openAddress(+lat, +lon, label);
  }
  // Enter / Go on the keyboard: exact suburb → open it; otherwise the best address match
  async function geocode(q) {
    const exact = S.feats.find((f) => f.properties.name.toLowerCase() === q.toLowerCase());
    if (exact) { $('#search-results').hidden = true; $('#search-input').blur(); select(exact.properties.sal_code); return; }
    const coord = q.match(/^\s*(-3[12]\.\d+)\s*,\s*(11[56]\.\d+)\s*$/);
    if (coord) { $('#search-results').hidden = true; openAddress(+coord[1], +coord[2], 'Selected point'); return; }
    const box = $('#search-results');
    if (box._addrs?.length && !box.hidden) { chooseAddress(box._addrs[0]); return; }
    renderSearchBox(q, suburbMatches(q), [], 'loading');
    try {
      const addrs = await suggestAddresses(q);
      if (addrs.length) chooseAddress(addrs[0]); else renderSearchBox(q, suburbMatches(q), [], 'none');
    } catch (e) { renderSearchBox(q, [], [], 'error'); }
  }
  function pointIn(pt, geom) {
    const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : [];
    return polys.some((rings) => ring(pt, rings[0]) && !rings.slice(1).some((h) => ring(pt, h)));
    function ring([x, y], r) {
      let inside = false;
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const [xi, yi] = r[i], [xj, yj] = r[j];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    }
  }

  // ------------------------------------------------------------------ address check
  // Everything here runs live in the browser: OpenStreetMap (Overpass) for nearby places, roads and rail;
  // Landgate cadastre and planning zones, and WA hazard maps (SLIP); OSRM for drive times.
  const SLIP = 'https://public-services.slip.wa.gov.au/public/rest/services/SLIP_Public_Services';
  const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter'];
  let addrLayer;

  async function fetchJSON(url, opts = {}, ms = 30000) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    try {
      const r = await fetch(url, { ...opts, signal: ctl.signal });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } finally { clearTimeout(t); }
  }
  async function overpassQuery(q) {
    let last;
    for (const u of OVERPASS) {
      try {
        return await fetchJSON(u, { method: 'POST', body: `data=${encodeURIComponent(q)}`,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }, 45000);
      } catch (e) { last = e; }
    }
    throw last;
  }
  function slipPoint(layerUrl, lat, lon, geom) {
    return fetchJSON(`${layerUrl}/query?geometry=${lon},${lat}&geometryType=esriGeometryPoint&inSR=4326`
      + `&spatialRel=esriSpatialRelIntersects&outFields=*&returnGeometry=${geom ? 'true' : 'false'}&outSR=4326&f=json`, {}, 20000);
  }

  // small geometry helpers (metres, local flat projection; fine within a few km)
  const toXY = (lat, lon, lat0) => [lon * 111320 * Math.cos((lat0 * Math.PI) / 180), lat * 110540];
  function distM(a, b) {
    const lat0 = (a[0] + b[0]) / 2, p = toXY(a[0], a[1], lat0), q = toXY(b[0], b[1], lat0);
    return Math.hypot(p[0] - q[0], p[1] - q[1]);
  }
  function distToLine(pt, line) {
    const P = toXY(pt[0], pt[1], pt[0]);
    let best = Infinity;
    for (let i = 1; i < line.length; i++) {
      const A = toXY(line[i - 1][0], line[i - 1][1], pt[0]), B = toXY(line[i][0], line[i][1], pt[0]);
      const dx = B[0] - A[0], dy = B[1] - A[1], L2 = dx * dx + dy * dy;
      let t = L2 ? ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / L2 : 0;
      t = Math.max(0, Math.min(1, t));
      best = Math.min(best, Math.hypot(P[0] - (A[0] + t * dx), P[1] - (A[1] + t * dy)));
    }
    return best;
  }
  function ringsArea(rings, lat0) {
    let total = 0;
    for (const ring of rings) {
      const pts = ring.map(([x, y]) => toXY(y, x, lat0));
      let a = 0;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += (pts[j][0] + pts[i][0]) * (pts[j][1] - pts[i][1]);
      total += a / 2;
    }
    return Math.abs(total);
  }
  function inRings(pt, rings) {
    let inside = false;
    for (const r of rings) {
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const [xi, yi] = r[i], [xj, yj] = r[j];
        if ((yi > pt[0]) !== (yj > pt[0]) && pt[1] < ((xj - xi) * (pt[0] - yi)) / (yj - yi) + xi) inside = !inside;
      }
    }
    return inside;
  }

  function poiKind(t) {
    const a = t.amenity, sh = t.shop, l = t.leisure;
    if (a === 'kindergarten' || a === 'childcare') return 'childcare';
    if (a === 'doctors' || a === 'clinic') return 'gp';
    if (a === 'pharmacy') return 'pharmacy';
    if (a === 'hospital') return 'hospital';
    if (a === 'cafe' || a === 'restaurant') return 'cafe';
    if (a === 'pub' || a === 'bar' || a === 'nightclub') return 'nightlife';
    if (a === 'library') return 'library';
    if (a === 'school') return 'school';
    if (sh === 'supermarket') return 'supermarket';
    if (sh === 'mall' || sh === 'department_store') return 'mall';
    if (l === 'playground') return 'playground';
    if (l === 'sports_centre' || l === 'stadium') return 'sport';
    if (l === 'swimming_pool') return t.name && t.access !== 'private' && t.access !== 'no' ? 'pool' : null;
    if ((t.railway === 'station' || t.railway === 'halt') && !['subway', 'light_rail', 'monorail'].includes(t.station) && t.usage !== 'tourism') return 'station';
    return null;
  }

  async function gatherAddress(lat, lon) {
    const q = `[out:json][timeout:40];
(
 nwr(around:2500,${lat},${lon})["amenity"~"^(kindergarten|childcare|doctors|clinic|pharmacy|hospital|cafe|restaurant|library|pub|bar|nightclub|school)$"];
 nwr(around:2500,${lat},${lon})["shop"~"^(supermarket|mall|department_store)$"];
 nwr(around:2500,${lat},${lon})["leisure"~"^(playground|sports_centre|swimming_pool|stadium)$"];
 nwr(around:4000,${lat},${lon})["railway"~"^(station|halt)$"];
);
out center tags;
(
 way(around:450,${lat},${lon})["highway"~"^(motorway|trunk|primary|secondary|motorway_link|trunk_link)$"];
 way(around:450,${lat},${lon})["railway"="rail"]["service"!~"."];
 way(around:450,${lat},${lon})["landuse"="industrial"];
 way(around:900,${lat},${lon})["leisure"~"^(park|nature_reserve)$"];
);
out geom tags;`;
    const ws = S.profile.workplaces;
    const src = S.meta.sources || {};
    const hazardUrls = {
      aircraft: src.airport_noise?.url || `${SLIP}/Property_and_Planning/MapServer/77`,
      bushfire: src.bushfire?.url, flood: src.flood?.url,
    };
    const jobs = {
      osm: overpassQuery(q),
      lot: slipPoint(`${SLIP}/Property_and_Planning/MapServer/2`, lat, lon, true),
      zone: slipPoint(`${SLIP}/Property_and_Planning/MapServer/112`, lat, lon, false),
      routes: Promise.all(ws.map((w) => fetchJSON(`https://router.project-osrm.org/route/v1/driving/${lon},${lat};${w.lon},${w.lat}?overview=false`, {}, 20000)
        .then((j) => j.routes?.[0]?.duration / 60).catch(() => null))),
    };
    for (const [k, u] of Object.entries(hazardUrls)) if (u) jobs[`haz_${k}`] = slipPoint(u, lat, lon, false);
    const keys = Object.keys(jobs);
    const settled = await Promise.allSettled(Object.values(jobs));
    const out = { lat, lon, errors: {} };
    keys.forEach((k, i) => {
      if (settled[i].status === 'fulfilled') out[k] = settled[i].value;
      else out.errors[k] = String(settled[i].reason?.message || settled[i].reason);
    });
    return out;
  }

  function analyseAddress(raw) {
    const pt = [raw.lat, raw.lon];
    const a = { pt, near: {}, counts: {}, noise: [], parks: [], roads: [], lot: null, zone: null, hazards: {} };
    // places
    if (raw.osm) {
      for (const el of raw.osm.elements) {
        const t = el.tags || {};
        if (el.type !== 'node' && !el.center && !el.geometry) continue;
        if (el.geometry) {
          const line = el.geometry.filter(Boolean).map((g) => [g.lat, g.lon]);
          if (line.length < 2) continue;
          const d = distToLine(pt, line);
          if (t.leisure === 'park' || t.leisure === 'nature_reserve') {
            const closed = line.length > 3 && line[0][0] === line[line.length - 1][0] && line[0][1] === line[line.length - 1][1];
            const inside = closed && inRings([pt[0], pt[1]], [line.map(([y, x]) => [x, y])]);
            a.parks.push({ name: t.name, d: inside ? 0 : d, line });
            continue;
          }
          let cls = null;
          if (/^(motorway|trunk)/.test(t.highway || '')) cls = 'Freeway or highway';
          else if (t.highway === 'primary') cls = 'Main road';
          else if (t.highway === 'secondary') cls = 'Busy local road';
          else if (t.railway === 'rail') cls = 'Rail line';
          else if (t.landuse === 'industrial') cls = 'Industrial area';
          if (cls) a.roads.push({ cls, name: t.name || t.ref || '', d, line });
          continue;
        }
        const lat = el.lat ?? el.center?.lat, lon = el.lon ?? el.center?.lon;
        const k = poiKind(t);
        if (!k || lat == null) continue;
        const d = distM(pt, [lat, lon]);
        if (!a.near[k] || d < a.near[k].d) a.near[k] = { d, name: t.name || '', lat, lon };
        if (d <= 1000) a.counts[k] = (a.counts[k] || 0) + 1;
      }
    }
    // nearest per noise class
    const byCls = {};
    for (const r of a.roads) if (!byCls[r.cls] || r.d < byCls[r.cls].d) byCls[r.cls] = r;
    a.nearestRoad = byCls;
    a.parks.sort((x, y) => x.d - y.d);
    const D = (k) => byCls[k]?.d ?? 1e9;
    const dmall = a.near.mall?.d ?? 1e9, dnight = a.near.nightlife?.d ?? 1e9, dschool = a.near.school?.d ?? 1e9;
    const band = (d, steps) => steps.reduce((s, [dist, val]) => (d < dist && s < val ? val : s), 0);
    const parts = [
      ['Freeway or highway', D('Freeway or highway'), band(D('Freeway or highway'), [[300, 0.3], [200, 0.6], [100, 1.0]])],
      ['Main road', D('Main road'), band(D('Main road'), [[200, 0.2], [100, 0.5], [50, 0.9]])],
      ['Busy local road', D('Busy local road'), band(D('Busy local road'), [[80, 0.25], [40, 0.5]])],
      ['Rail line', D('Rail line'), band(D('Rail line'), [[150, 0.35], [80, 0.7]])],
      ['Shopping centre', dmall, band(dmall, [[150, 0.35]])],
      ['Industrial area', D('Industrial area'), band(D('Industrial area'), [[200, 0.35]])],
      ['Pubs, bars or nightclubs', dnight, band(dnight, [[100, 0.25]])],
      ['School (drop-off traffic)', dschool, band(dschool, [[100, 0.15]])],
    ];
    a.noiseParts = parts;
    a.noise = Math.min(1.5, parts.reduce((s, x) => s + x[2], 0));
    // lot (cadastre): the smallest parcel containing the point
    const feats = raw.lot?.features || [];
    const lots = feats.filter((f) => f.geometry?.rings).map((f) => ({ rings: f.geometry.rings, area: ringsArea(f.geometry.rings, raw.lat) }))
      .filter((x) => x.area > 40).sort((x, y) => x.area - y.area);
    if (lots.length) a.lot = lots[0];
    // zoning
    const z = raw.zone?.features?.[0]?.attributes;
    if (z) {
      const pick = Object.entries(z).filter(([k, v]) => v != null && v !== '' && typeof v === 'string' && /zone|code|density|scheme|reserve|desc|name/i.test(k));
      a.zone = pick.slice(0, 4).map(([, v]) => v).filter((v, i, arr) => arr.indexOf(v) === i).join(' · ');
      const rc = JSON.stringify(z).match(/\bR\s?-?(\d{1,3}(?:\.\d)?)\b/);
      if (rc) a.rcode = `R${rc[1]}`;
    }
    for (const k of ['aircraft', 'bushfire', 'flood']) {
      const h = raw[`haz_${k}`];
      a.hazards[k] = h ? (h.features || []).length > 0 : null;
    }
    a.routes = raw.routes || [];
    a.schools = schoolsNear(raw.lat, raw.lon);
    return a;
  }

  function scoreAddress(d) {
    const a = d.a, base = d.suburb ? { ...d.suburb.properties } : {};
    const near = (k, fallbackKey, radius) => (a.near[k] ? a.near[k].d : (base[fallbackKey] ?? radius));
    const p = { ...base,
      dist_supermarket_m: near('supermarket', 'dist_supermarket_m', 2500), dist_gp_m: near('gp', 'dist_gp_m', 2500),
      dist_pharmacy_m: near('pharmacy', 'dist_pharmacy_m', 2500), dist_childcare_m: near('childcare', 'dist_childcare_m', 2500),
      dist_playground_m: near('playground', 'dist_playground_m', 2500), dist_pool_m: near('pool', 'dist_pool_m', 2500),
      dist_sport_m: near('sport', 'dist_sport_m', 2500), dist_library_m: near('library', 'dist_library_m', 2500),
      dist_hospital_m: near('hospital', 'dist_hospital_m', 2500), dist_station_m: near('station', 'dist_station_m', 4000),
      playgrounds_1km: a.counts.playground || 0, cafes_1km: a.counts.cafe || 0,
      noise_index: a.noise, quiet_share: a.noise < 0.2 ? 1 : 0,
      share_near_freeway: (a.nearestRoad['Freeway or highway']?.d ?? 1e9) < 150 ? 1 : 0,
      share_near_main_road: (a.nearestRoad['Main road']?.d ?? 1e9) < 60 ? 1 : 0,
      share_near_rail: (a.nearestRoad['Rail line']?.d ?? 1e9) < 100 ? 1 : 0,
    };
    if (a.parks.length) p.dist_park_m = a.parks[0].d;
    if (a.lot && a.lot.area > 100 && a.lot.area < 20000) p.est_block_m2 = a.lot.area;
    if (a.hazards.aircraft != null) p.share_aircraft_noise = a.hazards.aircraft ? 1 : 0;
    if (a.hazards.bushfire != null) p.share_bushfire = a.hazards.bushfire ? 1 : 0;
    if (a.hazards.flood != null) p.share_flood = a.hazards.flood ? 1 : 0;
    const s = a.schools;
    if (s.pubPrimary[0]) { p.dist_public_primary_m = s.pubPrimary[0].d; p.icsea_public_primary = s.pubPrimary[0].icsea ?? p.icsea_public_primary; }
    if (s.pubSecondary[0]) { p.dist_public_secondary_m = s.pubSecondary[0].d; p.icsea_public_secondary = s.pubSecondary[0].icsea ?? p.icsea_public_secondary; }
    p.catholic_schools_5km = s.catholic.length; p.independent_schools_5km = s.independent.length;
    p.best_catholic_icsea_5km = s.catholic[0]?.icsea ?? null; p.best_independent_icsea_5km = s.independent[0]?.icsea ?? null;
    if (s.pubSecondary[0]) p.top_courses_public_secondary = s.pubSecondary[0].top_courses || 0;
    p.best_top_courses_10km = s.topAtar.length ? s.topAtar[0].top_courses : 0;
    if (S.childcare) {
      const cc = childcareNear(a.pt[0], a.pt[1], 6).filter((c) => c.t.includes('L') && !c.ax);
      p.ldc_places_2km = cc.filter((c) => c.d <= 2000).reduce((t, c) => t + (c.pl || 0), 0);
      const good = cc.find((c) => c.r != null && c.r >= 2);
      if (good) p.dist_good_ldc_m = good.d;
    }
    const times = a.routes.map((t) => (t == null ? null : t * (S.meta.peak_ratio || S.profile.peakFactor)));
    if (times.some((t) => t != null)) p.commute_worst = Math.max(...times.filter((t) => t != null));
    const r = scoreProps(p);
    r.p = p;
    r.times = times;
    r.reasons = DEALBREAKERS.filter((x) => S.profile.deal[x.id] && x.id !== 'budget' && x.id !== 'infill' && x.test(p, S.profile)).map((x) => x.why(p));
    r.wouldRank = r.score == null ? null : S.ranked.filter((f) => S.res.get(f.properties.sal_code).score > r.score).length + 1;
    return r;
  }

  async function openAddress(lat, lon, label) {
    const f = S.feats.find((x) => pointIn([lon, lat], x.geometry));
    const prev = S.addr ? S.addr.prev : S.selected;
    S.addr = { lat, lon, label, suburb: f || null, status: 'loading', prev };
    S.selected = f ? f.properties.sal_code : null;
    renderResults(); restyle(); setSheet('half');
    drawAddressLayer();
    try {
      const raw = await gatherAddress(lat, lon);
      if (S.addr?.lat !== lat || S.addr?.lon !== lon) return;
      const a = analyseAddress(raw);
      S.addr.data = { raw, a, suburb: f };
      S.addr.result = scoreAddress(S.addr.data);
      S.addr.status = 'done';
    } catch (e) {
      S.addr.status = 'error'; S.addr.error = String(e.message || e);
    }
    renderResults(); drawAddressLayer();
  }

  function drawAddressLayer() {
    if (addrLayer) map.removeLayer(addrLayer);
    if (!S.addr) return;
    addrLayer = L.layerGroup().addTo(map);
    L.circleMarker([S.addr.lat, S.addr.lon], { radius: 9, color: '#fff', weight: 3, fillColor: '#111', fillOpacity: 1 })
      .bindTooltip(esc(S.addr.label)).addTo(addrLayer);
    const a = S.addr.data?.a;
    if (!a) return;
    if (a.lot) L.polygon(a.lot.rings.map((r) => r.map(([x, y]) => [y, x])), { color: '#ffd400', weight: 3, fillOpacity: 0.1 }).bindTooltip(`Block about ${F.num(a.lot.area)} m²`).addTo(addrLayer);
    const col = { 'Freeway or highway': '#c62828', 'Main road': '#ef6c00', 'Busy local road': '#f9a825', 'Rail line': '#6a1b9a', 'Industrial area': '#5d4037' };
    for (const r of Object.values(a.nearestRoad)) {
      if (r.d > 300) continue;
      L.polyline(r.line, { color: col[r.cls] || '#c62828', weight: 5, opacity: 0.85 }).bindTooltip(`${r.cls}${r.name ? `: ${esc(r.name)}` : ''} · ${F.dist(r.d)}`).addTo(addrLayer);
    }
    const icons = { supermarket: 'S', gp: 'GP', childcare: 'C', playground: 'P', station: 'T', cafe: '☕' };
    for (const [k, v] of Object.entries(a.near)) {
      if (!icons[k] || v.d > 2500) continue;
      L.marker([v.lat, v.lon], { icon: L.divIcon({ className: '', iconSize: [24, 24], iconAnchor: [12, 12],
        html: `<div class="amen">${icons[k]}</div>` }) }).bindTooltip(`${esc(v.name || k)} · ${F.dist(v.d)}`).addTo(addrLayer);
    }
    map.setView([S.addr.lat, S.addr.lon], Math.max(map.getZoom(), 16));
  }

  function addressHTML() {
    const A = S.addr;
    const back = `<button type="button" class="back" id="addr-close">‹ Back</button>`;
    const sv = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${A.lat},${A.lon}`;
    const head = `<div class="detail-head"><div><h2>${esc(A.label)}</h2><div class="meta">${A.suburb ? `In ${esc(A.suburb.properties.name)} · ${esc(A.suburb.properties.lga)}` : 'Outside the suburbs covered'}</div></div>`;
    if (A.status === 'loading') return `${back}${head}</div><p class="summary"><span class="spinner inline"></span> Checking the block, noise sources, schools, shops and commutes around this address…</p>`;
    if (A.status === 'error') return `${back}${head}</div><div class="flag bad">Couldn’t check this address right now (${esc(A.error)}). The free map services may be busy, so try again in a minute.</div>`;
    const { a } = A.data, r = A.result, p = r.p;
    const sub = A.suburb ? S.res.get(A.suburb.properties.sal_code) : null;
    const total = Object.values(S.profile.weights).reduce((x, y) => x + y, 0) || 1;
    const nr = a.nearestRoad;
    const noiseRows = a.noiseParts.filter((x) => x[1] < 1000).sort((x, y) => x[1] - y[1]).map(([lbl, d, s]) => {
      const nm = (nr[lbl] && nr[lbl].name) ? `: ${nr[lbl].name}` : (lbl === 'Shopping centre' && a.near.mall?.name ? `: ${a.near.mall.name}` : '');
      return `<tr class="${s >= 0.5 ? 'hot' : s > 0 ? 'warm' : ''}"><td>${esc(lbl + nm)}</td><td>${F.dist(d)}</td><td>${s >= 0.5 ? 'Loud' : s > 0 ? 'Some noise' : 'Far enough'}</td></tr>`;
    }).join('') || '<tr><td colspan="3">No freeways, main roads, rail, shopping centres or industry within 1 km.</td></tr>';
    const needs = [['supermarket', 'Supermarket'], ['gp', 'GP or clinic'], ['pharmacy', 'Pharmacy'], ['childcare', 'Childcare or kindy'],
      ['playground', 'Playground'], ['station', 'Train station'], ['pool', 'Public pool'], ['sport', 'Sports or leisure centre'], ['library', 'Library'], ['cafe', 'Café or restaurant']]
      .map(([k, l]) => `<tr><td>${l}</td><td>${a.near[k] ? F.dist(a.near[k].d) : '<span class="na">none nearby</span>'}</td><td class="na">${esc(a.near[k]?.name || '')}</td></tr>`).join('');
    const park = a.parks[0];
    const schRow = (lbl, s) => s ? `<tr><td>${lbl}</td><td>${esc(s.name)}</td><td>${F.dist(s.d)}</td><td>${s.icsea ?? '—'}</td></tr>` : '';
    const s = a.schools;
    const flags = [];
    r.reasons.forEach((x) => flags.push(`<div class="flag bad">Hits your dealbreakers: ${esc(x)}</div>`));
    if (a.hazards.aircraft) flags.push('<div class="flag warn">Inside Perth Airport ANEF 20+ noise contours.</div>');
    if (a.hazards.bushfire) flags.push('<div class="flag warn">Inside a designated bushfire-prone area (extra building requirements, BAL assessment).</div>');
    if (a.hazards.flood) flags.push('<div class="flag warn">Inside the mapped 1-in-100-year floodplain.</div>');
    const failed = Object.keys(A.data.raw.errors);
    return `${back}${head}
      <div class="big-score" style="color:#1f5a2b">${r.score == null ? '–' : Math.round(r.score)}<small>Address score${sub?.score != null ? ` · suburb ${Math.round(sub.score)}` : ''}</small></div></div>
      <p class="summary">${r.wouldRank ? `This address scores like the <b>#${r.wouldRank}</b> suburb of ${S.ranked.length}.` : ''} Local measures (noise, block, distances, schools, commutes) are for this exact spot; incomes, growth and community figures are the suburb’s.</p>
      ${flags.join('')}
      <div class="facts">
        <div class="fact"><b>${a.lot ? `${F.num(a.lot.area)} m²` : '—'}</b><span>Block size (Landgate cadastre)</span></div>
        <div class="fact"><b>${esc(a.rcode || '—')}</b><span>${esc(a.zone ? a.zone.slice(0, 60) : 'Planning zone')}</span></div>
        ${S.profile.workplaces.map((w, i) => `<div class="fact"><b>${r.times[i] == null ? '—' : F.min(r.times[i])}</b><span>Peak drive to W${i + 1} (${a.routes[i] == null ? '—' : F.min(a.routes[i])} off-peak)</span></div>`).join('')}
        <div class="fact"><b>${a.noise < 0.2 ? 'Quiet' : a.noise < 0.6 ? 'Some noise' : 'Noisy'}</b><span>Traffic and activity noise (score ${a.noise.toFixed(2)})</span></div>
        <div class="fact"><b>${park ? (park.d === 0 ? 'In a park' : F.dist(park.d)) : '—'}</b><span>Nearest park${park?.name ? `: ${esc(park.name)}` : ''}</span></div>
      </div>
      ${noteHTML(noteKey.addr(A.lat, A.lon), 'Your notes on this address')}
      <h3>Noise and traffic sources</h3>
      <table class="tbl"><tbody>${noiseRows}</tbody></table>
      <p class="hint">Distances are to the nearest edge of each road, rail line or area. Coloured lines on the map show the closest ones.</p>
      ${S.profile.family ? pathwayHTML(A.lat, A.lon, 'this address') : ''}
      <h3 style="margin-top:14px">All schools nearby</h3>
      ${schoolsTableHTML(s)}
      <h3 style="margin-top:14px">Daily needs</h3>
      <table class="tbl"><tbody>${needs}</tbody></table>
      <h3 style="margin-top:14px">Score by factor</h3>
      ${CATS.map((cat) => { const v = r.cats[cat.id], w = S.profile.weights[cat.id] || 0; const sv2 = sub?.cats[cat.id];
        return `<div class="cat"><div class="catrow"><span>${cat.label} <span class="wt">${Math.round((w / total) * 100)}%</span></span>
          <span class="bar"><i style="width:${v == null ? 0 : v}%;background:${v == null ? '#ccc' : v >= 66 ? '#2f6b3a' : v >= 40 ? '#8bbf73' : '#d9a441'}"></i></span>
          <span class="val">${v == null ? '–' : Math.round(v)}${sv2 != null ? `<small class="na"> (${Math.round(sv2)})</small>` : ''}</span></div></div>`; }).join('')}
      <p class="hint">Numbers in brackets are the suburb average.</p>
      ${failed.length ? `<p class="hint">Not available just now: ${esc(failed.join(', '))}. The free services may be busy.</p>` : ''}
      <div class="actions noprint">
        <button class="btn primary" id="addr-save">${(S.profile.addresses || []).some((x) => x.lat === A.lat && x.lon === A.lon) ? 'Saved ★' : 'Save to shortlist'}</button>
        <button class="btn" id="addr-print">Save as PDF</button>
        <a class="btn" href="${sv}" target="_blank" rel="noopener">Street View</a>
        ${A.suburb ? `<button class="btn" data-sal="${A.suburb.properties.sal_code}">Suburb details</button>` : ''}
      </div>
      <p class="hint print-only">Perth Home Finder · ${new Date().toLocaleDateString('en-AU')} · Sources: OpenStreetMap, Landgate, Government of WA, ACARA, ABS, ATO, ACECQA; address search by Esri.</p>`;
  }

  function saveAddress() {
    const A = S.addr; if (!A?.result) return;
    const list = S.profile.addresses || (S.profile.addresses = []);
    const i = list.findIndex((x) => x.lat === A.lat && x.lon === A.lon);
    if (i >= 0) { list.splice(i, 1); } else {
      const { a } = A.data, r = A.result;
      list.push({ lat: A.lat, lon: A.lon, label: A.label, suburb: A.suburb?.properties.name || '', score: r.score,
        lot: a.lot?.area ?? null, rcode: a.rcode || null, noise: a.noise, times: r.times,
        pri: a.schools.pubPrimary[0]?.name || '', priIcsea: a.schools.pubPrimary[0]?.icsea ?? null,
        sec: a.schools.pubSecondary[0]?.name || '', secIcsea: a.schools.pubSecondary[0]?.icsea ?? null,
        station: a.near.station?.d ?? null, supermarket: a.near.supermarket?.d ?? null,
        hazards: Object.entries(a.hazards).filter(([, v]) => v).map(([k]) => k).join(', '), saved: new Date().toISOString().slice(0, 10),
        kids: (() => { try { return Math.round(pathwayPlan(A.lat, A.lon, S.profile.family).total1); } catch (e) { return null; } })() });
      if (list.length > 8) list.shift();
    }
    saveProfile(); renderResults();
  }

  function addressCompareHTML() {
    const L_ = S.profile.addresses || [];
    if (!L_.length) return '';
    const row = (lbl, f) => `<tr><th scope="row">${esc(lbl)}</th>${L_.map((x) => `<td>${f(x)}</td>`).join('')}</tr>`;
    return `<h3 style="margin-top:18px">Saved addresses</h3><div class="cmp-wrap"><table class="cmp">
      <thead><tr><th></th>${L_.map((x, i) => `<th scope="col"><button type="button" class="linkish" data-addr="${i}">${esc(x.label.split(',')[0])}</button> <button type="button" class="star" data-addr-del="${i}" aria-label="Remove saved address">★</button></th>`).join('')}</tr></thead>
      <tbody>
        ${row('Suburb', (x) => esc(x.suburb))}
        ${row('Address score', (x) => (x.score == null ? '—' : Math.round(x.score)))}
        ${row('Block', (x) => (x.lot ? `${F.num(x.lot)} m²` : '—'))}
        ${row('Zoning', (x) => esc(x.rcode || '—'))}
        ${row('Noise', (x) => (x.noise < 0.2 ? 'Quiet' : x.noise < 0.6 ? 'Some' : 'Noisy'))}
        ${S.profile.workplaces.map((w, i) => row(`Peak drive W${i + 1}`, (x) => (x.times?.[i] == null ? '—' : F.min(x.times[i])))).join('')}
        ${row('Public primary', (x) => `${esc(x.pri)}${x.priIcsea ? ` (${x.priIcsea})` : ''}`)}
        ${row('Public high', (x) => `${esc(x.sec)}${x.secIcsea ? ` (${x.secIcsea})` : ''}`)}
        ${row('Kids, birth to Year 12', (x) => { try { return kfmt(pathwayPlan(x.lat, x.lon, S.profile.family).total1) + ' per child'; } catch (e) { return '—'; } })}
        ${row('Train station', (x) => F.dist(x.station))}
        ${row('Supermarket', (x) => F.dist(x.supermarket))}
        ${row('Hazards', (x) => esc(x.hazards || 'None found'))}
        ${row('Checked', (x) => esc(x.saved))}
        ${row('Your notes', (x) => `<span class="notecell">${esc(S.profile.notes[noteKey.addr(x.lat, x.lon)] || '')}</span>`)}
      </tbody></table></div><p class="hint">Scores were worked out with your settings on the day you saved them. Tap an address to check it again.</p>`;
  }

  // ------------------------------------------------------------------ selection, sheet, wiring
  function select(code, opts = {}) {
    S.selected = code;
    renderResults(); restyle();
    $('#results-body').scrollTop = 0;
    const f = S.byCode.get(code);
    if (f && opts.zoom !== false) {
      const lyr = subLayer.getLayers().find((l) => l.feature === f);
      if (lyr) map.fitBounds(lyr.getBounds(), { padding: [40, 40], maxZoom: 15 });
    }
    setSheet(opts.sheet || 'half');
    try { history.replaceState(null, '', `#s${code}`); } catch (e) { /* ignore */ }
  }
  function deselect() {
    S.selected = null; renderResults(); restyle();
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* ignore */ }
  }

  const isPhone = () => window.matchMedia('(max-width: 760px)').matches;
  let sheetState = 'peek';
  function sheetY(state) {
    const h = $('#results').getBoundingClientRect().height;
    return state === 'full' ? 0 : state === 'half' ? h * 0.48 : h - 215;
  }
  function setSheet(state) {
    if (!isPhone()) return;
    sheetState = state;
    $('#results').style.transform = `translateY(${sheetY(state)}px)`;
  }
  function initSheet() {
    const el = $('#results'), handle = $('.sheet-handle');
    let startY = 0, startT = 0, dragging = false;
    const cur = () => new DOMMatrix(getComputedStyle(el).transform).m42;
    const down = (e) => { if (!isPhone()) return; dragging = true; startY = e.clientY; startT = cur(); el.classList.add('dragging'); handle.setPointerCapture?.(e.pointerId); };
    const move = (e) => { if (!dragging) return; const y = Math.max(0, startT + (e.clientY - startY)); el.style.transform = `translateY(${y}px)`; };
    const up = (e) => {
      if (!dragging) return; dragging = false; el.classList.remove('dragging');
      const y = cur(), moved = Math.abs(e.clientY - startY);
      if (moved < 6) { setSheet(sheetState === 'peek' ? 'half' : sheetState === 'half' ? 'full' : 'peek'); return; }
      const opts = ['full', 'half', 'peek'].map((s) => [s, Math.abs(sheetY(s) - y)]).sort((a, b) => a[1] - b[1]);
      setSheet(opts[0][0]);
    };
    handle.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('resize', () => { if (isPhone()) setSheet(sheetState); else el.style.transform = ''; });
    setSheet('peek');
  }
  function closeSettingsOnPhone() { $('#settings').classList.remove('open'); }

  let upd;
  function scheduleUpdate() { clearTimeout(upd); upd = setTimeout(update, 120); }
  function update() {
    computeAll(); restyle(); renderResults(); saveProfile();
    if (S.profile.layers.forsale) syncOverlays();
  }

  function wire() {
    const sb = $('#settings-body');
    sb.addEventListener('toggle', (e) => {
      const d = e.target.closest && e.target.closest('details[data-group]');
      if (d) { S.openGroups = S.openGroups || {}; S.openGroups[d.dataset.group] = d.open; }
    }, true);
    sb.addEventListener('input', onSettingsInput);
    sb.addEventListener('change', onSettingsChange);
    sb.addEventListener('click', onSettingsClick);
    $('#btn-settings').onclick = () => $('#settings').classList.toggle('open');
    $('.close-settings').onclick = closeSettingsOnPhone;
    $('#map-controls').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.id === 'layers-btn') { $('#map-controls').classList.toggle('open'); b.setAttribute('aria-expanded', String($('#map-controls').classList.contains('open'))); return; }
      if (b.dataset.bm) setBasemap(b.dataset.bm);
      if (b.dataset.fill) { S.profile.fillMode = b.dataset.fill; saveProfile(); restyle(); renderMapControls(); }
      if (b.dataset.layer) { S.profile.layers[b.dataset.layer] = !S.profile.layers[b.dataset.layer]; saveProfile(); renderMapControls(); syncOverlays(); }
      else if (b.dataset.road) { const r = S.profile.layers.roads; r[b.dataset.road] = !r[b.dataset.road]; saveProfile(); renderMapControls(); drawRoads(); }
    });
    const rb = $('#results-body');
    rb.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.id === 'in-merge') { takeIncoming('merge'); return; }
      if (b.id === 'in-replace') { takeIncoming('replace'); return; }
      if (b.id === 'in-ignore') { takeIncoming('ignore'); return; }
      if (b.dataset.star) { toggleStar(b.dataset.star); return; }
      if (b.dataset.ksec) {
        const [level, sector] = b.dataset.ksec.split(':');
        S.profile.family[level] = sector; saveProfile(); keepScroll(renderResults); renderSettings(); return;
      }
      if (b.id === 'addr-close') { S.selected = S.addr.prev || null; S.addr = null; if (addrLayer) map.removeLayer(addrLayer); renderResults(); restyle(); return; }
      if (b.id === 'addr-save') { saveAddress(); return; }
      if (b.id === 'addr-print') { setSheet('full'); setTimeout(() => window.print(), 300); return; }
      if (b.dataset.addr != null) { const x = S.profile.addresses[+b.dataset.addr]; openAddress(x.lat, x.lon, x.label); return; }
      if (b.dataset.addrDel != null) { S.profile.addresses.splice(+b.dataset.addrDel, 1); saveProfile(); renderResults(); return; }
      if (b.dataset.sal && S.addr) { S.addr = null; if (addrLayer) map.removeLayer(addrLayer); }
      if (b.dataset.check) { const [la, lo] = b.dataset.check.split(',').map(Number); openAddress(la, lo, b.dataset.label); return; }
      if (b.dataset.home) showHome(b.dataset.home);
      else if (b.id === 'more-homes') { S.homesShown += 40; renderResults(); }
      else if (b.dataset.sal) select(b.dataset.sal);
      else if (b.dataset.tab) { S.tab = b.dataset.tab; renderResults(); }
      else if (b.id === 'back') deselect();
      else if (b.id === 'toggle-excl') { S.showExcluded = !S.showExcluded; renderResults(); }
      else if (b.id === 'zoom-to') select(S.selected, { zoom: true });
      else if (b.dataset.cat) {
        const m = b.nextElementSibling; m.hidden = !m.hidden; b.setAttribute('aria-expanded', String(!m.hidden));
      }
    });
    rb.addEventListener('input', (e) => {
      if (e.target.dataset && e.target.dataset.note) {
        const k = e.target.dataset.note, v = e.target.value.trim();
        if (v) S.profile.notes[k] = v; else delete S.profile.notes[k];
        clearTimeout(S.noteTimer); S.noteTimer = setTimeout(saveProfile, 400);
        return;
      }
      if (e.target.id === 'filter') {
        S.filter = e.target.value; const pos = e.target.selectionStart;
        renderResults(); const fi = $('#filter'); fi.focus(); fi.setSelectionRange(pos, pos);
      }
    });
    rb.addEventListener('change', (e) => {
      const t = e.target;
      if (t.dataset && t.dataset.pick) { S.profile.family.pick[t.dataset.pick] = t.value; saveProfile(); keepScroll(renderResults); }
    });
    rb.addEventListener('focusin', (e) => { if (e.target.id === 'filter') setSheet('full'); });
    $('#search-input').addEventListener('input', onSearchInput);
    $('#search').addEventListener('submit', (e) => { e.preventDefault(); const q = $('#search-input').value.trim(); if (q.length > 2) geocode(q); });
    $('#search-results').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      const box = $('#search-results');
      if (b.dataset.sal) { box.hidden = true; $('#search-input').blur(); select(b.dataset.sal); }
      else if (b.dataset.sug != null) chooseAddress(box._addrs[+b.dataset.sug]);
      else if (b.dataset.ll) { const [la, lo] = b.dataset.ll.split(','); box.hidden = true; openAddress(+la, +lo, 'Selected point'); }
    });
    document.addEventListener('click', (e) => { if (!e.target.closest('#search')) $('#search-results').hidden = true; });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { $('#search-results').hidden = true; if (S.picking) cancelPick(); } });
  }

  // ------------------------------------------------------------------ boot
  async function boot() {
    try {
      const [geo, meta] = await Promise.all([
        fetch('data/suburbs.geojson').then((r) => { if (!r.ok) throw new Error('suburbs'); return r.json(); }),
        fetch('data/meta.json').then((r) => r.json()),
      ]);
      S.meta = meta;
      S.feats = geo.features.filter((f) => f.properties && f.properties.name);
      S.feats.forEach((f) => S.byCode.set(f.properties.sal_code, f));
      S.profile = loadProfile(meta);
      const [sch, st, li, cc] = await Promise.all([
        fetch('data/schools.json').then((r) => r.ok ? r.json() : null).catch(() => null),
        fetch('data/stations.json').then((r) => r.ok ? r.json() : null).catch(() => null),
        fetch('data/listings.json', { cache: 'no-cache' }).then((r) => r.ok ? r.json() : null).catch(() => null),
        fetch('data/childcare.json').then((r) => r.ok ? r.json() : null).catch(() => null),
      ]);
      S.schools = sch?.schools || []; S.stations = st; S.childcare = cc?.services || null;
      if (li && Array.isArray(li.listings)) { S.listings = li; prepListings(); }
      computeAll();
      initMap();
      renderSettings(); renderResults(); wire(); initSheet();
      $('#loading').classList.add('hidden');
      const h = location.hash.match(/^#s(\d+)$/);
      if (h && S.byCode.has(h[1])) select(h[1]);
      const sh = location.hash.match(/^#setup=([zp][A-Za-z0-9_-]+)$/);
      if (sh) {
        try { S.incoming = await unpackSetup(sh[1]); renderResults(); setSheet('half'); }
        catch (e) { console.warn('bad shared setup', e); }
      }
    } catch (e) {
      console.error(e);
      $('#loading').innerHTML = '<p style="max-width:320px;text-align:center">The suburb data hasn’t been built yet, or couldn’t load. If you just set this up, the first data refresh takes about 20 minutes.</p>';
    }
  }
  boot();
})();
