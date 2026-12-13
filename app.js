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

    ['dist_childcare_m', 'family', 'Nearest childcare or kindy', -1, 'dist', 1, 'osm_places'],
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
    layers: { stations: true, schools: false, forsale: true },
    homes: { minLand: 600, minBeds: 3, onlyPassing: true, needLand: false },
    shortlist: [],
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
    base.workplaces = Object.entries(meta.workplaces || {}).map(([id, w]) => ({ id, label: w.label, lat: w.lat, lon: w.lon, custom: false }));
    if (!p || (p.v !== 1 && p.v !== 2)) return base;
    if (p.v === 1) {
      // version 2: block size became a strong factor in the Young family profile
      if (p.preset === 'young_family') p.weights = { ...PRESETS.young_family.w };
      p.v = 2;
    }
    return { ...base, ...p, weights: { ...base.weights, ...p.weights }, sectors: { ...base.sectors, ...p.sectors },
      deal: { ...base.deal, ...p.deal }, layers: { ...base.layers, ...p.layers }, homes: { ...base.homes, ...p.homes },
      shortlist: Array.isArray(p.shortlist) ? p.shortlist : [],
      workplaces: p.workplaces && p.workplaces.length ? p.workplaces : base.workplaces };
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
      if (t != null) out.push({ w, offpeak: t, peak: t * S.profile.peakFactor });
    }
    return out;
  }

  function computeAll() {
    const prof = S.profile;
    for (const f of S.feats) {
      const p = f.properties;
      const c = commuteTimes(p);
      p.commute_worst = c.length ? Math.max(...c.map((x) => x.peak)) : null;
    }
    const metrics = activeMetrics();
    const sorted = {};
    for (const m of metrics) {
      sorted[m.id] = S.feats.map((f) => f.properties[m.id]).filter((v) => v != null && isFinite(v)).sort((a, b) => a - b);
    }
    const pctile = (id, v) => {
      const a = sorted[id];
      if (!a || !a.length || v == null) return null;
      let lo = 0, hi = a.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (a[mid] < v) lo = mid + 1; else hi = mid; }
      let eq = lo; while (eq < a.length && a[eq] === v) eq++;
      return (lo + (eq - lo) / 2) / a.length;
    };
    const wsum = Object.values(prof.weights).reduce((a, b) => a + b, 0) || 1;
    S.res.clear();
    for (const f of S.feats) {
      const p = f.properties;
      const cats = {};
      const mres = {};
      for (const cat of CATS) {
        let num = 0, den = 0;
        for (const m of metrics.filter((x) => x.cat === cat.id)) {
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
      const score = den ? num / den : null;
      const coverage = den / wsum;
      const reasons = DEALBREAKERS.filter((d) => prof.deal[d.id] && d.test(p, prof)).map((d) => d.why(p));
      S.res.set(p.sal_code, { score, cats, mres, reasons, coverage });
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
        ${l.lat != null && !inPopup ? `<button type="button" class="btn small" data-home="${esc(l.id)}">Show on map</button>` : ''}</span></div></div>`;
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
    map.on('zoomend', () => { syncLabels(); const z = map.getZoom() >= 12; if (z !== lastZin) { lastZin = z; syncOverlays(); } });
    syncLabels(); S.syncLabels = syncLabels;
    wpLayer = L.layerGroup().addTo(map);
    map.on('click', (e) => {
      if (S.picking) finishPick(e.latlng);
    });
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
    const lb = $('#layers-btn');
    if (lb) lb.setAttribute('aria-expanded', String($('#map-controls').classList.contains('open')));
    $('#legend').innerHTML = `Match to your priorities<div class="legend-bar">${BIN_COLORS.map((c, i) =>
      `<span class="sw" style="background:${c}" title="${BIN_LABELS[i]}"></span>`).join('')}<span class="sw" style="background:#cfcbc2" title="Removed by a dealbreaker"></span></div>
      <div class="legend-bar" style="justify-content:space-between"><span>Best</span><span>Removed</span></div>`;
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
          .bindTooltip(`<b>${esc(s.name)}</b><br>${esc(s.sector)} ${esc((s.type || '').toLowerCase())} · ICSEA ${s.icsea ?? 'n/a'}${s.enrolments ? ` · ${s.enrolments} students` : ''}`).addTo(g);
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
    drawWorkplaces();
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
  function renderSettings() {
    const p = S.profile;
    const total = Object.values(p.weights).reduce((a, b) => a + b, 0) || 1;
    const hasPrice = S.feats.some((f) => f.properties.median_house_price != null);
    $('#settings-body').innerHTML = `
      <div class="section">
        <h3>Start from a profile</h3>
        <div class="preset-row">${Object.entries(PRESETS).map(([id, pr]) =>
          `<button type="button" data-preset="${id}" aria-pressed="${p.preset === id}">${pr.label}</button>`).join('')}</div>
        <p class="hint">Then adjust how much each factor matters. Weights always add up to 100%.</p>
      </div>
      <div class="section" id="weights">
        <h3>How much each factor matters</h3>
        ${CATS.map((c) => `
          <div class="weight">
            <label for="w-${c.id}" title="${esc(c.note)}">${c.label}</label>
            <output class="pct" id="o-${c.id}">${Math.round((p.weights[c.id] / total) * 100)}%</output>
            <input id="w-${c.id}" type="range" min="0" max="40" step="1" value="${p.weights[c.id]}" data-weight="${c.id}" aria-describedby="n-${c.id}">
          </div>`).join('')}
      </div>
      <div class="section">
        <h3>School sectors to consider</h3>
        ${[['public', 'Public'], ['catholic', 'Catholic'], ['independent', 'Independent (private)']].map(([id, l]) =>
          `<label class="check"><input type="checkbox" data-sector="${id}" ${p.sectors[id] ? 'checked' : ''}> ${l}</label>`).join('')}
      </div>
      <div class="section">
        <h3>Dealbreakers</h3>
        <p class="hint">These remove suburbs completely instead of lowering their score.</p>
        ${DEALBREAKERS.map((d) => `
          <label class="check"><input type="checkbox" data-deal="${d.id}" ${p.deal[d.id] ? 'checked' : ''}>
            <span>${d.label}<small>${esc(d.hint)}${d.id === 'budget' && !hasPrice ? ' <b>Price data isn’t connected yet, so this has no effect.</b>' : ''}</small></span></label>`).join('')}
        <div class="row">
          <label class="field" style="flex:1">Maximum price
            <input type="number" inputmode="numeric" step="50000" min="200000" id="budget" value="${p.budgetMax}"></label>
        </div>
      </div>
      <div class="section">
        <h3>Homes for sale</h3>
        ${S.listings ? `<p class="hint">${S.listings.count.toLocaleString('en-AU')} Perth houses for sale from Domain, updated ${esc(when(S.listings.generated))}. Showing homes up to your maximum price.</p>` : '<p class="hint">Live listings switch on once a free Domain API key is added.</p>'}
        <div class="row">
          <label class="field" style="flex:1">Minimum land (m²)<input type="number" inputmode="numeric" step="50" min="0" id="h-land" value="${p.homes.minLand}"><small class="hint">Also sets the block size target</small></label>
          <label class="field" style="flex:1">Minimum bedrooms<input type="number" inputmode="numeric" step="1" min="0" max="8" id="h-beds" value="${p.homes.minBeds}"></label>
        </div>
        <label class="check"><input type="checkbox" id="h-pass" ${p.homes.onlyPassing ? 'checked' : ''}><span>Only in suburbs that pass my dealbreakers</span></label>
        <label class="check"><input type="checkbox" id="h-needland" ${p.homes.needLand ? 'checked' : ''}><span>Hide listings that don’t state a land size</span></label>
      </div>
      <div class="section">
        <h3>Workplaces</h3>
        <p class="hint">Commutes use the slower of your workplaces, so neither of you ends up with a long trip.</p>
        ${p.workplaces.map((w, i) => `
          <div class="workplace"><div><b>W${i + 1}</b> ${esc(w.label)}<br><small>${w.custom ? (p.customTimes[w.id] ? 'Drive times calculated' : 'Drive times not calculated yet') : 'Built-in drive times'}</small></div>
          <div class="row"><button class="btn small" data-wp-move="${i}">Move</button>${p.workplaces.length > 1 ? `<button class="btn small" data-wp-del="${i}" aria-label="Remove workplace ${i + 1}">✕</button>` : ''}</div></div>`).join('')}
        <div class="row">${p.workplaces.length < 3 ? '<button class="btn small" id="wp-add">Add workplace</button>' : ''}<button class="btn small" id="wp-reset">Reset to defaults</button></div>
        <div class="weight">
          <label for="peak">Peak-hour traffic factor</label><output id="o-peak">×${p.peakFactor.toFixed(2)}</output>
          <input id="peak" type="range" min="1" max="2" step="0.05" value="${p.peakFactor}">
        </div>
        <p class="hint">Drive times come from OpenStreetMap routing without traffic. The factor scales them to an estimated peak-hour time.</p>
      </div>
      <div class="section">
        <h3>Save or move your settings</h3>
        <p class="hint">Your settings are saved on this device automatically. To use them on another device, copy them here and paste them there.</p>
        <div class="row" style="margin:8px 0"><button class="btn small" id="io-copy">Copy settings</button><button class="btn small" id="io-load">Paste settings</button><button class="btn small" id="io-reset">Start over</button></div>
        <textarea class="profile-io" id="io-text" placeholder="Paste copied settings here, then press Paste settings" aria-label="Settings text"></textarea>
      </div>`;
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
    if (S.selected) { body.innerHTML = detailHTML(S.selected); return; }
    const tabs = `<div class="tabs" role="tablist">
        <button type="button" data-tab="rank" aria-pressed="${S.tab === 'rank'}">Ranking</button>
        <button type="button" data-tab="short" aria-pressed="${S.tab === 'short'}">Shortlist${S.profile.shortlist.length ? ` (${S.profile.shortlist.length})` : ''}</button>
        ${S.listings ? `<button type="button" data-tab="homes" aria-pressed="${S.tab === 'homes'}">For sale (${S.homes.length})</button>` : ''}
        <button type="button" data-tab="data" aria-pressed="${S.tab === 'data'}">Sources</button></div>`;
    if (S.tab === 'data') { body.innerHTML = tabs + dataHTML(); return; }
    if (S.tab === 'short') { body.innerHTML = tabs + compareHTML(); return; }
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
          ${row('Median taxable income', (x) => x.p.median_taxable_income ?? null, F.money, 1)}
          ${row('Population growth', (x) => x.p.pop_growth_pa ?? null, F.pctpa, 1)}
          ${row('Bushfire-prone homes', (x) => x.p.share_bushfire ?? null, F.pct, -1)}
          ${row('Floodplain homes', (x) => x.p.share_flood ?? null, F.pct, -1)}
        </tbody></table></div>`;
  }

  function removedBreakdown() {
    const n = {};
    for (const f of S.excluded) {
      const p = f.properties;
      const d = DEALBREAKERS.find((x) => S.profile.deal[x.id] && x.test(p, S.profile));
      const k = d ? d.label.toLowerCase() : 'no data';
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
  let searchTimer;
  function onSearchInput() {
    clearTimeout(searchTimer);
    const q = $('#search-input').value.trim();
    const box = $('#search-results');
    if (q.length < 2) { box.hidden = true; return; }
    const ql = q.toLowerCase();
    const subs = S.feats.filter((f) => f.properties.name.toLowerCase().startsWith(ql)).slice(0, 5);
    const html = subs.map((f) => `<button type="button" data-sal="${f.properties.sal_code}">${esc(f.properties.name)}<small>Suburb · ${esc(f.properties.lga)}</small></button>`).join('')
      + `<button type="button" data-geocode="1">Search for the address “${esc(q)}”<small>Press Enter to search</small></button>`;
    box.innerHTML = html; box.hidden = false;
  }
  async function geocode(q) {
    const box = $('#search-results');
    box.innerHTML = '<button type="button" disabled>Searching…</button>'; box.hidden = false;
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=6&countrycodes=au&bounded=1&viewbox=115.55,-31.40,116.45,-32.60&q=${encodeURIComponent(q)}`;
      const r = await fetch(url, { headers: { Accept: 'application/json' } });
      const j = await r.json();
      if (!j.length) { box.innerHTML = '<button type="button" disabled>No Perth address found. Try adding the suburb name.</button>'; return; }
      box.innerHTML = j.map((x, i) => `<button type="button" data-hit="${i}">${esc(x.display_name.split(',').slice(0, 3).join(','))}<small>${esc(x.display_name.split(',').slice(3, 5).join(','))}</small></button>`).join('');
      box._hits = j;
    } catch (e) {
      box.innerHTML = '<button type="button" disabled>Address search is unavailable right now. Try again shortly.</button>';
    }
  }
  function goToAddress(hit) {
    const lat = +hit.lat, lon = +hit.lon;
    $('#search-results').hidden = true;
    const f = S.feats.find((x) => pointIn([lon, lat], x.geometry));
    if (addrMarker) map.removeLayer(addrMarker);
    const label = hit.display_name.split(',').slice(0, 3).join(',');
    addrMarker = L.marker([lat, lon]).addTo(map)
      .bindPopup(`<b>${esc(label)}</b><br>${f ? `In ${esc(f.properties.name)}` : 'Outside the Perth metro suburbs covered here'}`).openPopup();
    map.setView([lat, lon], 16);
    if (f) select(f.properties.sal_code, { zoom: false, sheet: 'half' });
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
    });
    const rb = $('#results-body');
    rb.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.star) { toggleStar(b.dataset.star); return; }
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
      if (e.target.id === 'filter') {
        S.filter = e.target.value; const pos = e.target.selectionStart;
        renderResults(); const fi = $('#filter'); fi.focus(); fi.setSelectionRange(pos, pos);
      }
    });
    rb.addEventListener('focusin', (e) => { if (e.target.id === 'filter') setSheet('full'); });
    $('#search-input').addEventListener('input', onSearchInput);
    $('#search').addEventListener('submit', (e) => { e.preventDefault(); const q = $('#search-input').value.trim(); if (q.length > 2) geocode(q); });
    $('#search-results').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      const box = $('#search-results');
      if (b.dataset.sal) { box.hidden = true; select(b.dataset.sal); }
      else if (b.dataset.geocode) geocode($('#search-input').value.trim());
      else if (b.dataset.hit != null) goToAddress(box._hits[+b.dataset.hit]);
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
      const [sch, st, li] = await Promise.all([
        fetch('data/schools.json').then((r) => r.ok ? r.json() : null).catch(() => null),
        fetch('data/stations.json').then((r) => r.ok ? r.json() : null).catch(() => null),
        fetch('data/listings.json', { cache: 'no-cache' }).then((r) => r.ok ? r.json() : null).catch(() => null),
      ]);
      S.schools = sch?.schools || []; S.stations = st;
      if (li && Array.isArray(li.listings)) { S.listings = li; prepListings(); }
      computeAll();
      initMap();
      renderSettings(); renderResults(); wire(); initSheet();
      $('#loading').classList.add('hidden');
      const h = location.hash.match(/^#s(\d+)$/);
      if (h && S.byCode.has(h[1])) select(h[1]);
    } catch (e) {
      console.error(e);
      $('#loading').innerHTML = '<p style="max-width:320px;text-align:center">The suburb data hasn’t been built yet, or couldn’t load. If you just set this up, the first data refresh takes about 20 minutes.</p>';
    }
  }
  boot();
})();
