"""Builds data/*.json for the Perth Home Finder site.

Run:  python pipeline/build.py --out data
Each source is optional: if one fails, the site still builds and shows that factor as unavailable.
"""
import argparse
import datetime as dt
import json
import math
import os
import pickle
import traceback

import geopandas as gpd
import numpy as np
from scipy.spatial import cKDTree
import pandas as pd

import compute as K
import config as C
import fresh as FR
import sources as SRC

HERE = os.path.dirname(os.path.abspath(__file__))
TODAY = dt.date.today().isoformat()
META = {"generated": TODAY, "sources": {}}


def step(name, fn, *a, label=None, as_of=None, cache_dir=None, **kw):
    """Run a source loader, record success/failure, cache result for reruns."""
    cache = os.path.join(cache_dir, f"{name}.pkl") if cache_dir else None
    try:
        if cache and os.path.exists(cache):
            res = pickle.load(open(cache, "rb"))
            print(f"[{name}] from cache")
        else:
            print(f"[{name}] fetching…")
            res = fn(*a, **kw)
            if cache:
                pickle.dump(res, open(cache, "wb"))
        META["sources"][name] = {"label": label or name, "ok": True, "as_of": as_of or TODAY}
        return res
    except Exception as e:  # noqa: BLE001
        traceback.print_exc()
        META["sources"][name] = {"label": label or name, "ok": False, "error": str(e)[:300]}
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="data")
    ap.add_argument("--cache", default=None, help="folder to cache raw downloads between runs")
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    if args.cache:
        os.makedirs(args.cache, exist_ok=True)
    cd = args.cache

    bl = step("boundaries", SRC.suburbs_and_lgas, label="ABS suburbs and council areas (ASGS 2021)",
              as_of="2021 boundaries", cache_dir=cd)
    if bl is None:
        raise SystemExit("Cannot continue without suburb boundaries")
    sal, _lga = bl
    mb = step("mesh_blocks", SRC.mesh_blocks, label="ABS mesh blocks: homes, parks, industry (2021)",
              as_of="2021", cache_dir=cd)
    if mb is None:
        raise SystemExit("Cannot continue without mesh blocks")
    homes = K.Homes(mb, sal)
    mbc = step("mb_counts", SRC.mb_counts, label="ABS Census 2021 dwellings per mesh block", as_of="2021 Census",
               cache_dir=cd)
    if mbc is not None:
        dw = homes.res["mb_code"].astype(str).str.replace(r"\.0$", "", regex=True).map(
            mbc.set_index("mb_code")["dwellings"])
        homes.res["dwellings"] = dw.to_numpy()
        # weight each block of homes by its number of dwellings (blocks empty in 2021 count by area)
        homes.w = np.where(dw.fillna(0).to_numpy() > 0, dw.fillna(0).to_numpy(), homes.res["area"].to_numpy() / 700)
        lot = homes.res["area"].to_numpy() * 0.75 / dw.to_numpy()
        homes.metrics["lot"] = np.where(dw.fillna(0).to_numpy() >= 3, lot, np.nan)

    # residential land per suburb; drop non-residential localities
    res_area = homes.res.groupby("sal_code")["area"].sum() / 1e4
    sal["res_area_ha"] = sal["sal_code"].map(res_area).fillna(0)
    sal = sal[sal["res_area_ha"] >= C.MIN_RESIDENTIAL_HA].copy()
    keep = np.isin(homes.sal, sal["sal_code"].to_numpy())
    homes.res = homes.res[keep].reset_index(drop=True)
    homes.xy, homes.w, homes.sal = homes.xy[keep], homes.w[keep], homes.sal[keep]
    homes.metrics = {k: v[keep] for k, v in homes.metrics.items()}
    print(f"{len(sal)} metro suburbs, {len(homes.xy)} residential mesh blocks")

    # representative point per suburb: residential block nearest the weighted centre of housing
    df = pd.DataFrame({"sal": homes.sal, "x": homes.xy[:, 0], "y": homes.xy[:, 1], "w": homes.w})
    reps = {}
    for code, g in df.groupby("sal"):
        cx, cy = np.average(g.x, weights=g.w), np.average(g.y, weights=g.w)
        j = np.argmin((g.x - cx) ** 2 + (g.y - cy) ** 2)
        reps[code] = (g.x.iloc[j], g.y.iloc[j])
    rp = gpd.GeoSeries(gpd.points_from_xy([v[0] for v in reps.values()], [v[1] for v in reps.values()]),
                       crs=C.METRIC_CRS).to_crs(4326)
    sal["rep_lon"] = sal["sal_code"].map(dict(zip(reps.keys(), rp.x)))
    sal["rep_lat"] = sal["sal_code"].map(dict(zip(reps.keys(), rp.y)))

    specs = {}
    # --- newer-than-Census data by SA2 (population, ages, building approvals)
    if "sa2" in homes.res:
        sa2 = homes.res["sa2"].astype(str).str.replace(r"\.0$", "", regex=True)
        erp = step("erp", FR.erp_sa2, label="ABS estimated resident population by area and age (yearly)",
                   cache_dir=cd)
        if erp is not None:
            META["sources"]["erp"]["as_of"] = f"June {erp.attrs.get('year', '')}"
            e = erp.set_index("sa2")
            homes.metrics["pop_growth"] = sa2.map(e["pop_growth_pa"]).to_numpy(float)
            homes.metrics["kids_now"] = sa2.map(e["kids_share_now"]).to_numpy(float)
            specs["pop_growth_pa"] = ("pop_growth", "mean")
            specs["kids_share_now"] = ("kids_now", "mean")
        ba = step("approvals", FR.approvals_sa2, label="ABS building approvals by area (monthly)", cache_dir=cd)
        if ba is not None and "dwellings" in homes.res:
            META["sources"]["approvals"]["as_of"] = ba.attrs.get("period", "")
            dw = homes.res.assign(sa2=sa2).groupby("sa2")["dwellings"].sum()
            b = ba.set_index("sa2")
            homes.metrics["appr_rate"] = (sa2.map(b["appr_total"]) / sa2.map(dw) * 100).to_numpy(float)
            homes.metrics["infill_rate"] = (sa2.map(b["appr_other"]) / sa2.map(dw) * 100).to_numpy(float)
            specs["new_homes_rate"] = ("appr_rate", "mean")
            specs["infill_rate"] = ("infill_rate", "mean")
    if "lot" in homes.metrics:
        specs["est_block_m2"] = ("lot", "median")

    # --- parks and industry from mesh blocks
    parks_xy = K.densify(homes.parks, 25)
    homes.nearest("d_park", parks_xy)
    specs["dist_park_m"] = ("d_park", "median")
    allm = mb.to_crs(C.METRIC_CRS)
    ind = allm[allm["category"].str.lower().str.startswith("indus")]
    homes.nearest("d_industrial", K.densify(ind, 40))
    park_area = homes.parks.copy()
    park_area["geometry"] = park_area.representative_point()
    park_area = gpd.sjoin(park_area, sal.to_crs(C.METRIC_CRS)[["sal_code", "geometry"]], predicate="within")
    sal["park_share"] = sal["sal_code"].map(park_area.groupby("sal_code")["area"].sum()).fillna(0) \
        / sal["area_m2"]

    # --- OpenStreetMap places
    pois = step("osm_places", SRC.osm_pois, label="OpenStreetMap shops, services, parks and stations",
                cache_dir=cd)
    if pois is not None:
        for kind, key, r in [("supermarket", "d_supermarket", None), ("gp", "d_gp", None),
                             ("pharmacy", "d_pharmacy", None), ("childcare", "d_childcare", None),
                             ("playground", "d_playground", 1000), ("cafe", "d_cafe", 1000),
                             ("station", "d_station", None), ("beach", "d_beach", None),
                             ("pool", "d_pool", None), ("sport", "d_sport", None),
                             ("library", "d_library", None), ("mall", "d_mall", None),
                             ("nightlife", "d_nightlife", None), ("hospital", "d_hospital", None),
                             ("school_osm", "d_school_any", None)]:
            xy = K.to_xy(pois[pois.kind == kind])
            homes.nearest(key, xy)
            if r:
                homes.count_within(f"n_{kind}_{r}", xy, r)
        specs.update({
            "dist_supermarket_m": ("d_supermarket", "median"), "dist_gp_m": ("d_gp", "median"),
            "dist_pharmacy_m": ("d_pharmacy", "median"), "dist_childcare_m": ("d_childcare", "median"),
            "dist_playground_m": ("d_playground", "median"), "playgrounds_1km": ("n_playground_1000", "mean"),
            "cafes_1km": ("n_cafe_1000", "mean"), "dist_station_m": ("d_station", "median"),
            "station_walk_share": ("d_station", "share<1200"),
            "dist_beach_m": ("d_beach", "median"), "dist_pool_m": ("d_pool", "median"),
            "dist_sport_m": ("d_sport", "median"), "dist_library_m": ("d_library", "median"),
            "dist_hospital_m": ("d_hospital", "median"),
        })
        stations = pois[pois.kind == "station"][["name", "lat", "lon"]].dropna(subset=["name"])
        stations = stations.drop_duplicates("name")
    else:
        stations = pd.DataFrame(columns=["name", "lat", "lon"])

    lines = step("osm_roads_rail", SRC.osm_lines, label="OpenStreetMap main roads, rail, coast and river",
                 cache_dir=cd)
    if lines is not None:
        lm = lines.to_crs(C.METRIC_CRS)
        for kind, key, stepm in [("road_major", "d_road_major", 20), ("road_primary", "d_road_primary", 20),
                                 ("road_secondary", "d_road_secondary", 20), ("rail", "d_rail", 20),
                                 ("coast", "d_coast", 50), ("river", "d_river", 40)]:
            homes.nearest(key, K.densify(lm[lm.kind == kind], stepm))
        specs.update({
            "share_near_freeway": ("d_road_major", "share<150"),
            "share_near_main_road": ("d_road_primary", "share<60"),
            "share_near_rail": ("d_rail", "share<100"),
            "dist_coast_m": ("d_coast", "median"), "dist_river_m": ("d_river", "median"),
        })
    if pois is not None or lines is not None:
        homes.metrics["noise"] = K.noise_index(homes.metrics)
        specs["noise_index"] = ("noise", "mean")
        specs["quiet_share"] = ("noise", "share<0.2")
    if "d_coast" in homes.metrics:
        # "beach" means the ocean coast; river beaches count under the river measure instead
        homes.metrics["d_beach"] = homes.metrics["d_coast"] + 100
        specs["dist_beach_m"] = ("d_beach", "median")

    # --- schools
    sch = step("schools", SRC.schools, label="ACARA school profile and locations (ICSEA, enrolments)",
               cache_dir=cd)
    if sch is not None:
        META["sources"]["schools"]["as_of"] = sch.attrs.get("year", "")
        sm = sch.to_crs(C.METRIC_CRS)
        xy = np.c_[sm.geometry.x, sm.geometry.y]
        t = sm["type"].fillna("").str.lower()
        prim = t.str.contains("primary|combined").to_numpy()
        sec = t.str.contains("secondary|combined").to_numpy()
        sector = sm["sector"].to_numpy()
        icsea = sm["icsea"].to_numpy(float)
        # fully academically selective public schools have no local intake area
        selective = sm["name"].isin(C.SELECTIVE_SCHOOLS).to_numpy()
        for lvl, mask in [("primary", prim), ("secondary", sec)]:
            m = (sector == "Public") & mask & ~selective
            if m.any():
                d, i = homes.nearest_idx(xy[m])
                homes.metrics[f"d_pub_{lvl}"] = d
                homes.metrics[f"icsea_pub_{lvl}"] = icsea[m][i]
                specs[f"dist_public_{lvl}_m"] = (f"d_pub_{lvl}", "median")
                specs[f"icsea_public_{lvl}"] = (f"icsea_pub_{lvl}", "mean")
        tree_all = None
        from scipy.spatial import cKDTree
        for sect in ["Catholic", "Independent"]:
            m = sector == sect
            if not m.any():
                continue
            tree = cKDTree(xy[m])
            d, _ = tree.query(homes.xy, k=1)
            homes.metrics[f"d_{sect}"] = d
            near = tree.query_ball_point(homes.xy, 5000)
            ic = icsea[m]
            homes.metrics[f"n_{sect}_5km"] = np.array([len(n) for n in near], float)
            homes.metrics[f"best_{sect}_5km"] = np.array(
                [np.nanmax(ic[n]) if len(n) and np.isfinite(ic[n]).any() else np.nan for n in near])
            specs[f"dist_{sect.lower()}_m"] = (f"d_{sect}", "median")
            specs[f"{sect.lower()}_schools_5km"] = (f"n_{sect}_5km", "mean")
            specs[f"best_{sect.lower()}_icsea_5km"] = (f"best_{sect}_5km", "mean")
        del tree_all
        cols = ["id", "name", "suburb", "sector", "type", "icsea", "enrolments", "years", "url", "lat", "lon"]
        recs = sch[cols].replace({np.nan: None}).to_dict("records")
        # Official SCSA top-15% course listings (latest year), all sectors
        try:
            from . import scsa
        except ImportError:
            import scsa
        try:
            fees = json.load(open(os.path.join(os.path.dirname(__file__), "school_fees.json")))
            fidx = {scsa.norm(n): (y12, y7) for n, y12, y7 in fees["fees"]}
            nfee = 0
            for r_ in recs:
                if (r_.get("type") or "") != "Primary" and scsa.norm(r_["name"]) in fidx:
                    r_["fee_y12"], r_["fee_y7"] = fidx[scsa.norm(r_["name"])]
                    nfee += 1
            META["sources"]["school_fees"] = {"ok": True, "as_of": str(fees["year"]), "label": fees["source"],
                                              "url": fees["url"], "matched": nfee}
        except Exception as e:  # noqa: BLE001
            print("fees match failed:", e)
        try:
            hits, top = scsa.match(recs)
            for i, c in hits.items():
                recs[i]["top_courses"] = c
            tc = np.array([hits.get(i, 0) for i in range(len(recs))], float)
            tc_open = np.where(selective, 0, tc)  # exam-entry schools are open to all, so don't favour nearby suburbs
            # best within 10 km of each home, and the nearest public high school's count
            tree = cKDTree(xy)
            near = tree.query_ball_point(homes.xy, 10000)
            homes.metrics["top_courses_10km"] = np.array([tc_open[n].max() if len(n) else 0 for n in near])
            specs["best_top_courses_10km"] = ("top_courses_10km", "mean")
            m = (sector == "Public") & sec & ~selective
            if m.any():
                _, i = homes.nearest_idx(xy[m])
                homes.metrics["top_courses_pub_sec"] = tc[m][i]
                specs["top_courses_public_secondary"] = ("top_courses_pub_sec", "mean")
            META["sources"]["scsa"] = {"ok": True, "as_of": str(top["year"]), "label": top["source"],
                                       "url": top["url"], "matched": len(hits)}
        except Exception as e:  # never break the build for this
            print("SCSA match failed:", e)
        json.dump({"as_of": sch.attrs.get("year", ""), "schools": recs},
                  open(os.path.join(args.out, "schools.json"), "w"), separators=(",", ":"))

    # --- childcare (ACECQA national register: long day care, kindy, before/after school care)
    try:
        from . import childcare as CC
    except ImportError:
        import childcare as CC
    svc = step("childcare", CC.load, label="ACECQA register of approved childcare services (ratings, places)")
    if svc is not None:
        try:
            reps = {str(n).upper(): (la, lo) for n, la, lo in zip(sal["name"], sal["rep_lat"], sal["rep_lon"])}
            osm_cc = []
            if pois is not None:
                cc = pois[pois.kind == "childcare"]
                osm_cc = list(zip(cc["name"], cc["lat"], cc["lon"]))
            placed = CC.place(svc, reps, osm_cc, C.BBOX)
            json.dump({"as_of": TODAY, "services": [CC.slim(x) for x in placed]},
                      open(os.path.join(args.out, "childcare.json"), "w"), separators=(",", ":"))
            ldc = [x for x in placed if x["ldc"] and not x["approx"]]
            if ldc:
                g = gpd.GeoSeries(gpd.points_from_xy([x["lon"] for x in ldc], [x["lat"] for x in ldc]), crs=4326).to_crs(C.METRIC_CRS)
                tree = cKDTree(np.c_[g.x, g.y])
                places = np.array([x["places"] for x in ldc], float)
                good = np.array([CC.RATING.get(x["rating"], -1) >= 2 for x in ldc])
                near = tree.query_ball_point(homes.xy, 2000)
                homes.metrics["ldc_places_2km"] = np.array([places[n].sum() for n in near])
                specs["ldc_places_2km"] = ("ldc_places_2km", "mean")
                if good.any():
                    d, _ = cKDTree(np.c_[g.x, g.y][good]).query(homes.xy, k=1)
                    homes.metrics["d_ldc_good"] = d
                    specs["dist_good_ldc_m"] = ("d_ldc_good", "median")
            META["sources"]["childcare"]["count"] = len(placed)
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            META["sources"]["childcare"].update(ok=False, error=str(e)[:300])

    # --- main road network for the map (Main Roads WA hierarchy, OSM fallback)
    try:
        from . import roads as RD
    except ImportError:
        import roads as RD
    rd = step("roads", RD.load, label="Main road hierarchy")
    if rd is not None:
        try:
            src, n = RD.write(rd, os.path.join(args.out, "roads.geojson"))
            META["sources"]["roads"].update(label=src, count=n)
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            META["sources"]["roads"].update(ok=False, error=str(e)[:300])

    # --- hazards
    for name, fn, label, key, out in [
        ("airport_noise", SRC.airport_noise, "Perth Airport noise contours, ANEF 20+ (SPP 5.1)",
         "anef", "share_aircraft_noise"),
        ("bushfire", SRC.bushfire, "Bush Fire Prone Areas (DFES / OBRM)", "bpa", "share_bushfire"),
        ("flood", SRC.flood, "Floodplain mapping (DWER)", "flood", "share_flood"),
    ]:
        g = step(name, fn, label=label, cache_dir=cd)
        if g is not None:
            for k in ("layer", "url"):
                if g.attrs.get(k):
                    META["sources"][name][k] = g.attrs[k]
            homes.inside(key, g)
            specs[out] = (key, "mean")

    # --- new infrastructure
    infra = json.load(open(os.path.join(HERE, "infrastructure.json")))["projects"]
    st_lookup = {str(n).lower().replace(" station", "").strip(): (la, lo)
                 for n, la, lo in stations[["name", "lat", "lon"]].itertuples(index=False)}
    infra_pts = []
    for p in infra:
        if p.get("lat") is None:
            key = p["name"].lower()
            ll = st_lookup.get(key) or next((v for k, v in st_lookup.items() if k.startswith(key)), None)
            if not ll:
                print("  infrastructure: no coordinates for", p["name"])
                continue
            p["lat"], p["lon"] = ll
        infra_pts.append(p)
    if infra_pts:
        ig = gpd.GeoDataFrame(infra_pts, geometry=gpd.points_from_xy([p["lon"] for p in infra_pts],
                                                                      [p["lat"] for p in infra_pts]), crs=4326)
        homes.nearest("d_new_station", K.to_xy(ig))
        specs["dist_new_station_m"] = ("d_new_station", "median")
        specs["new_station_share"] = ("d_new_station", "share<2500")
        META["sources"]["infrastructure"] = {"label": "New and planned train stations (METRONET, curated list)",
                                             "ok": True, "as_of": TODAY}
    json.dump({"stations": stations.to_dict("records"), "new": infra_pts},
              open(os.path.join(args.out, "stations.json"), "w"), separators=(",", ":"))

    # --- aggregate home-level measures to suburbs
    agg = homes.aggregate(specs)
    sal = sal.merge(agg, on="sal_code", how="left")

    # --- census + seifa
    cen = step("census", SRC.census, label="ABS Census 2021 (population, ages, homes, tenure)",
               as_of="2021 Census", cache_dir=cd)
    if cen is not None:
        sal = sal.merge(cen, on="sal_code", how="left")
        est = (sal["res_area_ha"] * 1e4 * 0.72) / (
            sal["separate_houses"].fillna(0) + 0.6 * sal["semi_dwellings"].fillna(0)
            + 0.12 * sal["flat_dwellings"].fillna(0)).replace(0, np.nan)
        if "est_block_m2" in sal:
            sal["est_block_m2"] = sal["est_block_m2"].fillna(est).clip(upper=5000)
        else:
            sal["est_block_m2"] = est.clip(upper=5000)
    if cen is not None and "infill_rate" in sal:
        # 2021 share of flats, rolled forward with apartments and townhouses approved since
        sal["flat_share_now"] = ((sal["flat_share"] + sal["infill_rate"].fillna(0) / 100)
                                 / (1 + sal["new_homes_rate"].fillna(0) / 100)).clip(0, 1)
    se = step("seifa", SRC.seifa, label="ABS SEIFA 2021 advantage index (IRSAD)", as_of="2021", cache_dir=cd)
    if se is not None:
        sal = sal.merge(se, on="sal_code", how="left")

    # --- driving times to workplaces
    pts = list(zip(sal["rep_lon"], sal["rep_lat"]))
    dests = [(w["lon"], w["lat"]) for w in C.WORKPLACES.values()]
    dt_ = step("drive_times", SRC.drive_times, pts, dests,
               label="Driving times (OSRM on OpenStreetMap roads, off-peak)", cache_dir=None)
    if dt_ is not None:
        for j, k in enumerate(C.WORKPLACES):
            sal[f"drive_{k}_min"] = dt_[:, j]
    if os.environ.get("TOMTOM_API_KEY", "").strip():
        pk = step("peak_times", SRC.peak_drive_times, pts, dests,
                  label="Peak drive times (TomTom traffic history, Tuesday 8am)", cache_dir=None)
        if pk is not None:
            for j, k in enumerate(C.WORKPLACES):
                sal[f"peak_{k}_min"] = pk[:, j]
            if dt_ is not None:
                ratio = pk / np.where(dt_ > 1, dt_, np.nan)
                META["peak_ratio"] = round(float(np.nanmedian(ratio)), 3)
    META["workplaces"] = C.WORKPLACES

    # --- prices (optional, Domain API)
    poa = step("postcodes", SRC.postcodes, label="ABS postcode areas", cache_dir=cd)
    if poa is not None:
        rp = gpd.GeoDataFrame(sal[["sal_code"]], geometry=gpd.points_from_xy(sal.rep_lon, sal.rep_lat), crs=4326)
        j = gpd.sjoin(rp, poa, predicate="within").drop_duplicates("sal_code")
        sal["postcode"] = sal["sal_code"].map(j.set_index("sal_code")["postcode"])
    if "postcode" in sal:
        inc = step("ato_income", FR.ato_income, label="ATO median taxable income by postcode", cache_dir=cd)
        if inc is not None:
            META["sources"]["ato_income"]["as_of"] = inc.attrs.get("year", "")
            sal = sal.merge(inc, on="postcode", how="left")
        pr = step("prices", SRC.domain_prices, sal[["sal_code", "name", "postcode"]],
                  label="House prices: Domain suburb sales statistics", cache_dir=None)
        if pr is not None:
            sal = sal.merge(pr, on="sal_code", how="left")

    write(sal, args.out)


def clean(v, key=""):
    if v is None:
        return None
    if isinstance(v, (float, np.floating)):
        if not math.isfinite(v):
            return None
        if key.endswith(("_lat", "_lon")):
            return round(float(v), 5)
        return round(float(v), 4 if abs(v) < 10 else 2 if abs(v) < 1000 else 0)
    if isinstance(v, (np.integer,)):
        return int(v)
    return v


def write(sal, out):
    sal = sal.copy()
    sal["geometry"] = sal.to_crs(C.METRIC_CRS).geometry.simplify(12).to_crs(4326)
    drop = {"area_m2"}
    # If a source failed this run, keep last run's values for the measures it would have produced,
    # so one flaky server doesn't silently remove a measure from the map.
    prev, carried = {}, set()
    try:
        old = json.load(open(os.path.join(out, "suburbs.geojson")))
        prev = {f["properties"].get("sal_code"): f["properties"] for f in old["features"]}
    except Exception:
        pass
    feats = []
    for _, r in sal.iterrows():
        props = {k: clean(v, k) for k, v in r.items() if k not in drop and k != "geometry"}
        for k, v in prev.get(props.get("sal_code"), {}).items():
            if v is not None and props.get(k) is None:
                props[k] = v
                carried.add(k)
        props["area_km2"] = round(r["area_m2"] / 1e6, 2)
        geom = json.loads(gpd.GeoSeries([r.geometry]).to_json())["features"][0]["geometry"]
        geom = round_coords(geom)
        feats.append({"type": "Feature", "properties": props, "geometry": geom})
    json.dump({"type": "FeatureCollection", "features": feats},
              open(os.path.join(out, "suburbs.geojson"), "w"), separators=(",", ":"))
    if carried:
        META["carried_over"] = sorted(carried)
        print("Kept last run's values for:", ", ".join(sorted(carried)))
    json.dump(META, open(os.path.join(out, "meta.json"), "w"), indent=1)
    ok = [k for k, v in META["sources"].items() if v["ok"]]
    bad = [k for k, v in META["sources"].items() if not v["ok"]]
    print(f"Wrote {len(feats)} suburbs. OK: {ok}. Unavailable: {bad}")


def round_coords(g):
    def r(c):
        return [round(c[0], 5), round(c[1], 5)] if isinstance(c[0], float) else [r(x) for x in c]
    g["coordinates"] = r(g["coordinates"])
    return g


if __name__ == "__main__":
    main()
