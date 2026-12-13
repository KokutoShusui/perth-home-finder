"""Data sources. Each loader returns plain DataFrames/GeoDataFrames and raises on failure;
build.py decides what to do when a source is unavailable."""
import io
import os
import re
import time
import zipfile

import geopandas as gpd
import numpy as np
import pandas as pd
from shapely.geometry import LineString, Point

import config as C
from fetch import arcgis_layer_info, arcgis_query, download, get, overpass

W, S_, E, N = C.BBOX


def _norm_lga(name):
    name = re.sub(r"\s*\(.*?\)\s*", "", str(name)).strip()
    return re.sub(r"^(City|Town|Shire) of ", "", name)


# ---------------------------------------------------------------- boundaries
def suburbs_and_lgas():
    sal = arcgis_query(f"{C.ABS_GEO}/ASGS2021/SAL/MapServer/0",
                       where="state_code_2021='5'", out_fields="sal_code_2021,sal_name_2021",
                       bbox=C.BBOX, max_offset=0.00005, page=500)
    sal = sal.rename(columns={"sal_code_2021": "sal_code", "sal_name_2021": "name"})
    lga = arcgis_query(f"{C.ABS_GEO}/ASGS2021/LGA/MapServer/0",
                       where="state_code_2021='5'", out_fields="lga_code_2021,lga_name_2021",
                       bbox=C.BBOX, max_offset=0.0001, page=200)
    lga["lga"] = lga["lga_name_2021"].map(_norm_lga)
    lga = lga[lga["lga"].isin(C.METRO_LGAS)][["lga", "geometry"]]
    missing = set(C.METRO_LGAS) - set(lga["lga"])
    if missing:
        print("  WARNING metro LGAs not matched:", missing)
    # Assign each suburb to the metro LGA it overlaps most; drop suburbs mostly outside metro.
    salm = sal.to_crs(C.METRIC_CRS)
    lgam = lga.to_crs(C.METRIC_CRS)
    inter = gpd.overlay(salm[["sal_code", "geometry"]], lgam, how="intersection")
    inter["a"] = inter.area
    best = inter.sort_values("a").groupby("sal_code").tail(1)[["sal_code", "lga", "a"]]
    salm["area_m2"] = salm.area
    salm = salm.merge(best, on="sal_code", how="inner")
    tot = inter.groupby("sal_code")["a"].sum().rename("in_metro")
    salm = salm.merge(tot, on="sal_code")
    salm = salm[salm["in_metro"] / salm["area_m2"] > 0.5].drop(columns=["a", "in_metro"])
    salm["name"] = salm["name"].str.replace(r"\s*\(WA\)$", "", regex=True)
    return salm.to_crs(4326), lga


def mesh_blocks():
    url = f"{C.ABS_GEO}/ASGS2021/MB/MapServer/0"
    info = arcgis_layer_info(url)
    fields = [f["name"] for f in info.get("fields", [])]
    cat = next((f for f in fields if "cat" in f.lower() and "name" in f.lower()), None) \
        or next((f for f in fields if "cat" in f.lower()), None)
    code = next(f for f in fields if f.lower().startswith("mb_code"))
    sa2 = next((f for f in fields if f.lower().startswith("sa2_code")), None)
    print("  MB category field:", cat, "SA2 field:", sa2)
    where = f"state_code_2021='5' AND {cat} IN ('Residential','Parkland','Industrial')"
    mb = arcgis_query(url, where=where, out_fields=",".join(x for x in (code, cat, sa2) if x), bbox=C.BBOX,
                      max_offset=0.00003, page=1000)
    return mb.rename(columns={code: "mb_code", cat: "category", sa2: "sa2"} if sa2 else {code: "mb_code", cat: "category"})


def mb_counts():
    """2021 Census dwelling and person counts for every mesh block (ABS)."""
    page = get("https://www.abs.gov.au/census/guide-census-data/mesh-block-counts/2021").text
    links = re.findall(r'href="([^"]+\.xlsx)"', page, re.I)
    if not links:
        raise RuntimeError("mesh block counts download not found")
    url = links[0] if links[0].startswith("http") else "https://www.abs.gov.au" + links[0]
    print("  mesh block counts:", url)
    sheets = pd.read_excel(download(url), sheet_name=None, header=None)
    frames = []
    for sh in sheets.values():
        hdr = next((i for i in range(min(20, len(sh)))
                    if sh.iloc[i].astype(str).str.contains(r"mb.?code|mesh.?block.?code", case=False, regex=True).any()), None)
        if hdr is None:
            continue
        names = [str(c).strip() for c in sh.iloc[hdr]]
        col = lambda pat: next((j for j, n in enumerate(names) if re.search(pat, n, re.I)), None)  # noqa: E731
        ci, di, pi = col(r"mb.?code|mesh.?block.?code"), col(r"dwelling"), col(r"person")
        if None in (ci, di, pi):
            continue
        body = sh.iloc[hdr + 1:]
        frames.append(pd.DataFrame({"mb_code": pd.to_numeric(body.iloc[:, ci], errors="coerce"),
                                    "dwellings": pd.to_numeric(body.iloc[:, di], errors="coerce"),
                                    "persons": pd.to_numeric(body.iloc[:, pi], errors="coerce")}))
    if not frames:
        raise RuntimeError("mesh block count header not found")
    out = pd.concat(frames, ignore_index=True).dropna(subset=["mb_code"])
    out["mb_code"] = out["mb_code"].astype("int64").astype(str)
    return out[out["mb_code"].str.startswith("5")]


def postcodes():
    poa = arcgis_query(f"{C.ABS_GEO}/ASGS2021/POA/MapServer/0", where="1=1",
                       out_fields="poa_code_2021", bbox=C.BBOX, max_offset=0.0002, page=200)
    return poa.rename(columns={"poa_code_2021": "postcode"})


# ---------------------------------------------------------------- OpenStreetMap
def _bbox_ovp():
    return f"{S_},{W},{N},{E}"


def osm_pois():
    b = _bbox_ovp()
    q = f"""[out:json][timeout:600];
(
 nwr["amenity"~"^(school|kindergarten|childcare|doctors|clinic|pharmacy|hospital|cafe|restaurant|library|community_centre|pub|bar|nightclub)$"]({b});
 nwr["shop"~"^(supermarket|mall|greengrocer|bakery|butcher|department_store)$"]({b});
 nwr["leisure"~"^(playground|sports_centre|swimming_pool|stadium|dog_park)$"]({b});
 nwr["natural"="beach"]({b});
 nwr["railway"~"^(station|halt)$"]({b});
 nwr["public_transport"="station"]({b});
);
out center tags;"""
    data = overpass(q)
    rows = []
    for el in data["elements"]:
        t = el.get("tags", {})
        lat = el.get("lat") or el.get("center", {}).get("lat")
        lon = el.get("lon") or el.get("center", {}).get("lon")
        if lat is None:
            continue
        kind = classify_poi(t)
        if kind:
            rows.append({"kind": kind, "name": t.get("name"), "lat": lat, "lon": lon})
    df = pd.DataFrame(rows).drop_duplicates(["kind", "name", "lat", "lon"])
    return gpd.GeoDataFrame(df, geometry=gpd.points_from_xy(df.lon, df.lat), crs=4326)


def classify_poi(t):
    a, s, l = t.get("amenity"), t.get("shop"), t.get("leisure")
    if a in ("kindergarten", "childcare"):
        return "childcare"
    if a in ("doctors", "clinic"):
        return "gp"
    if a == "pharmacy":
        return "pharmacy"
    if a == "hospital":
        return "hospital"
    if a in ("cafe", "restaurant"):
        return "cafe"
    if a in ("pub", "bar", "nightclub"):
        return "nightlife"
    if a == "library":
        return "library"
    if s in ("supermarket",):
        return "supermarket"
    if s in ("mall", "department_store"):
        return "mall"
    if s in ("greengrocer", "bakery", "butcher"):
        return "food_shop"
    if l == "playground":
        return "playground"
    if l in ("sports_centre", "stadium"):
        return "sport"
    if l == "swimming_pool":
        # Skip backyard pools: keep only named, non-private pools.
        if t.get("name") and t.get("access") not in ("private", "no"):
            return "pool"
        return None
    if l == "dog_park":
        return "dog_park"
    if t.get("natural") == "beach":
        return "beach"
    if t.get("railway") in ("station", "halt") or t.get("public_transport") == "station":
        if t.get("train") == "yes" or t.get("railway") in ("station", "halt"):
            if t.get("station") in ("subway", "light_rail", "monorail", "funicular"):
                return None
            if t.get("usage") == "tourism" or t.get("railway:preserved") == "yes":
                return None
            return "station"
    if a == "school":
        return "school_osm"
    return None


def osm_lines():
    """Major roads, railways, coastline and river edges, with geometry."""
    b = _bbox_ovp()
    q = f"""[out:json][timeout:600];
(
 way["highway"~"^(motorway|trunk|primary|secondary|motorway_link|trunk_link)$"]({b});
 way["railway"="rail"]["service"!~"."]["usage"!~"industrial|military|tourism"]({b});
 way["natural"="coastline"]({b});
 nwr["water"="river"]({b});
);
out geom;"""
    data = overpass(q)
    rows = []
    for el in data["elements"]:
        t = el.get("tags", {})
        kind = None
        h = t.get("highway")
        if h in ("motorway", "trunk", "motorway_link", "trunk_link"):
            kind = "road_major"
        elif h in ("primary",):
            kind = "road_primary"
        elif h in ("secondary",):
            kind = "road_secondary"
        elif t.get("railway") == "rail":
            kind = "rail"
        elif t.get("natural") == "coastline":
            kind = "coast"
        elif t.get("water") == "river":
            kind = "river"
        if not kind:
            continue
        geoms = []
        if "geometry" in el:
            geoms.append(el["geometry"])
        for m in el.get("members", []):
            if "geometry" in m:
                geoms.append(m["geometry"])
        for g in geoms:
            pts = [(p["lon"], p["lat"]) for p in g if p]
            if len(pts) >= 2:
                rows.append({"kind": kind, "name": t.get("name"), "geometry": LineString(pts)})
    return gpd.GeoDataFrame(rows, crs=4326)


# ---------------------------------------------------------------- ABS census + SEIFA
def _pick(df, *needles, exclude=()):
    for c in df.columns:
        lc = c.lower()
        if all(n in lc for n in needles) and not any(x in lc for x in exclude):
            return c
    return None


def census():
    z = zipfile.ZipFile(download(C.CENSUS_GCP_URL))

    def table(tid):
        name = next(n for n in z.namelist()
                    if re.search(rf"_{tid}_WA_SAL\.csv$", n, re.I))
        return pd.read_csv(z.open(name))

    g01, g02, g36, g37 = table("G01"), table("G02"), table("G36"), table("G37")
    key = g01.columns[0]
    out = pd.DataFrame({"sal_code": g01[key].astype(str).str.replace("SAL", "", regex=False)})
    out["population"] = g01["Tot_P_P"]
    out["kids_share"] = (g01["Age_0_4_yr_P"] + g01["Age_5_14_yr_P"]) / g01["Tot_P_P"].replace(0, np.nan)
    m2 = g02.set_index(g02.columns[0])
    for src, dst in [("Median_age_persons", "median_age"),
                     ("Median_mortgage_repay_monthly", "median_mortgage_monthly"),
                     ("Median_tot_hhd_inc_weekly", "median_household_income_weekly"),
                     ("Median_rent_weekly", "median_rent_weekly"),
                     ("Average_household_size", "household_size")]:
        out[dst] = out["sal_code"].map(m2[src].rename(lambda s: str(s).replace("SAL", "")))
    t = g37.set_index(g37.columns[0]).rename(lambda s: str(s).replace("SAL", ""))
    owned = t[_pick(t, "o_or", "total")] + t[_pick(t, "o_mtg", "total")]
    total = t[_pick(t, "total_total")] if _pick(t, "total_total") else t.iloc[:, -1]
    out["owner_share"] = out["sal_code"].map(owned / total.replace(0, np.nan))
    d = g36.set_index(g36.columns[0]).rename(lambda s: str(s).replace("SAL", ""))
    sep = d[_pick(d, "separate_house", "dwellings")]
    semi = d[_pick(d, "sd_", "tot", "dwgs") or _pick(d, "semi", "tot")]
    flats = d[_pick(d, "flt", "tot", "dwgs") or _pick(d, "flat", "tot")]
    tot = d[_pick(d, "total", "dwgs") or _pick(d, "total", "dwellings")]
    out["separate_houses"] = out["sal_code"].map(sep)
    out["semi_dwellings"] = out["sal_code"].map(semi)
    out["flat_dwellings"] = out["sal_code"].map(flats)
    out["house_share"] = out["sal_code"].map(sep / tot.replace(0, np.nan))
    out["flat_share"] = out["sal_code"].map(flats / tot.replace(0, np.nan))
    return out


def seifa():
    raw = pd.read_excel(download(C.SEIFA_SAL_URL), sheet_name=None, header=None)
    sheet = next(v for k, v in raw.items() if "1" in k and "able" in k)
    rows = sheet[pd.to_numeric(sheet[0], errors="coerce").notna()]
    df = pd.DataFrame({
        "sal_code": rows[0].astype(int).astype(str),
        "irsad_score": pd.to_numeric(rows[4], errors="coerce"),
        "irsad_decile": pd.to_numeric(rows[5], errors="coerce"),
    })
    assert df["irsad_score"].between(400, 1400).mean() > 0.9, "SEIFA columns not where expected"
    return df


# ---------------------------------------------------------------- schools (ACARA)
def schools():
    page = get(C.ACARA_PAGE).text
    links = re.findall(r'href="([^"]+\.xlsx[^"]*)"', page, re.I)
    links = [l if l.startswith("http") else "https://acara.edu.au" + l for l in links]

    def latest(word):
        cands = [l for l in links if word in l.lower()]
        print(f"  ACARA {word} files:", [l.split('/')[-1] for l in cands][-6:])
        def key(l):
            yrs = [int(y) for y in re.findall(r"20\d\d", l)] or [0]
            return (max(yrs), -len(yrs))  # newest year; single-year file before a multi-year one
        cands.sort(key=key)
        return cands[-1]

    prof = _read_acara(latest("profile"))
    loc = _read_acara(latest("location"))
    idc = _col(prof, "acara", "id")
    df = prof.merge(loc[[_col(loc, "acara", "id"), _col(loc, "latitude"), _col(loc, "longitude")]],
                    left_on=idc, right_on=_col(loc, "acara", "id"), how="left")
    df = df[df[_col(df, "state", exclude=("sector",))] == "WA"]
    yc = _col(df, "calendar", "year") or _col(df, "year", exclude=("range", "level"))
    if yc is not None:
        df = df.sort_values(yc).drop_duplicates(idc, keep="last")
    out = pd.DataFrame({
        "id": df[idc].astype(str),
        "name": df[_col(df, "school", "name")],
        "suburb": df[_col(df, "suburb")],
        "sector": df[_col(df, "sector")],
        "type": df[_col(df, "school", "type")],
        "icsea": pd.to_numeric(df[_col(df, "icsea", exclude=("percent",))], errors="coerce"),
        "enrolments": pd.to_numeric(df[_col(df, "total", "enrol")], errors="coerce"),
        "years": df[_col(df, "year", "range")] if _col(df, "year", "range") else "",
        "url": df[_col(df, "url") or _col(df, "website")] if (_col(df, "url") or _col(df, "website")) else "",
        "lat": pd.to_numeric(df[_col(df, "latitude")], errors="coerce"),
        "lon": pd.to_numeric(df[_col(df, "longitude")], errors="coerce"),
    }).dropna(subset=["lat", "lon"])
    out = out[(out.lon.between(W, E)) & (out.lat.between(S_, N))]
    out["sector"] = out["sector"].replace({"Government": "Public"})
    yr = re.findall(r"20\d\d", latest("profile"))
    out.attrs["year"] = yr[-1] if yr else ""
    return gpd.GeoDataFrame(out, geometry=gpd.points_from_xy(out.lon, out.lat), crs=4326)


def _read_acara(url):
    raw = pd.read_excel(download(url), sheet_name=None, header=None)
    sheet = max(raw.values(), key=len)
    hdr = next(i for i in range(30)
               if sheet.iloc[i].astype(str).str.contains("ACARA SML ID", case=False).any())
    df = sheet.iloc[hdr + 1:].copy()
    df.columns = [str(c).strip() for c in sheet.iloc[hdr]]
    return df


def _col(df, *needles, exclude=()):
    for c in df.columns:
        lc = str(c).lower()
        if all(n in lc for n in needles) and not any(x in lc for x in exclude):
            return c
    return None


# ---------------------------------------------------------------- hazards (SLIP WA)
def airport_noise():
    url = f"{C.SLIP}/Property_and_Planning/MapServer/77"
    g = arcgis_query(url, bbox=C.BBOX, max_offset=0.0001, page=500)
    fld = next((c for c in g.columns if "anef" in c.lower()), None)
    if fld is not None:
        lvl = g[fld].astype(str).str.extract(r"(\d+)")[0].astype(float)
        if lvl.notna().any():
            g = g[lvl >= 20]
    out = g[["geometry"]].copy()
    out.attrs["url"] = url
    return out


def _latest_layer(service, pattern, skip=None):
    info = get(f"{C.SLIP}/{service}/MapServer", params={"f": "json"}).json()
    best = None
    for lyr in info.get("layers", []):
        nm = lyr["name"]
        if skip and re.search(skip, nm, re.I):
            continue
        m = re.search(pattern, nm, re.I)
        if m:
            yr = int(m.group(1)) if m.groups() else 0
            if not best or yr > best[0]:
                best = (yr, lyr["id"], nm)
    if not best:
        print(f"  layers in {service}:", [l["name"] for l in info.get("layers", [])])
        raise RuntimeError(f"no layer matching {pattern} in {service}")
    print(f"  using {service} layer {best[1]}: {best[2]}")
    return f"{C.SLIP}/{service}/MapServer/{best[1]}", best[2]


def bushfire():
    url, nm = _latest_layer("Bush_Fire_Prone_Areas", r"bush ?fire prone areas?\b.*?OBRM-0*(\d+)",
                            skip="designated|planning")
    g = arcgis_query(url, bbox=C.BBOX, out_fields="objectid", max_offset=0.0001, page=1000)
    out = g[["geometry"]].copy()
    out.attrs.update(layer=nm, url=url)
    return out


def flood():
    """Find a 1-in-100 year floodplain layer anywhere in the SLIP public services."""
    svc = get(C.SLIP, params={"f": "json"}).json().get("services", [])
    found = []
    for s in svc:
        if s.get("type") != "MapServer":
            continue
        nm = s["name"].split("/")[-1]
        if nm.endswith(("_WFS", "_FS")):
            continue
        try:
            info = get(f"{C.SLIP}/{nm}/MapServer", params={"f": "json"}, tries=2, timeout=60).json()
        except Exception as e:  # noqa: BLE001
            print("  skip", nm, e)
            continue
        for lyr in info.get("layers", []):
            if re.search(r"flood", lyr["name"], re.I) and not lyr.get("subLayerIds"):
                found.append((nm, lyr["id"], lyr["name"]))
    print("  flood layers found:", found)

    def rank(f):
        n = f[2].lower()
        return (3 * ("floodway and flood fringe area" in n) + ("100" in n or "1%" in n)
                - 2 * ("development control" in n) - 2 * ("historic" in n)
                - 3 * bool(re.search(r"contour|height|line|point|level|historic", n)))
    found.sort(key=rank, reverse=True)
    for nm, lid, lname in found:
        if rank((nm, lid, lname)) <= 0:
            break
        g = arcgis_query(f"{C.SLIP}/{nm}/MapServer/{lid}", bbox=C.BBOX, out_fields="objectid",
                         max_offset=0.0001, page=1000)
        g = g[g.geometry.notna() & g.geometry.geom_type.isin(["Polygon", "MultiPolygon"])]
        if len(g):
            print(f"  using {nm} layer {lid}: {lname}")
            out = g[["geometry"]].copy()
            out.attrs.update(layer=lname, url=f"{C.SLIP}/{nm}/MapServer/{lid}")
            return out
    raise RuntimeError("floodplain layer not found")


# ---------------------------------------------------------------- driving times (OSRM)
def drive_times(points, dests, batch=80):
    """points: list of (lon, lat). dests: list of (lon, lat). Returns minutes array [n, len(dests)]."""
    out = np.full((len(points), len(dests)), np.nan)
    for i in range(0, len(points), batch):
        chunk = points[i:i + batch]
        coords = ";".join(f"{x:.5f},{y:.5f}" for x, y in list(chunk) + list(dests))
        src = ";".join(str(k) for k in range(len(chunk)))
        dst = ";".join(str(len(chunk) + k) for k in range(len(dests)))
        r = get(f"https://router.project-osrm.org/table/v1/driving/{coords}",
                params={"sources": src, "destinations": dst, "annotations": "duration"})
        d = np.array(r.json()["durations"], dtype=float) / 60.0
        out[i:i + len(chunk)] = d
        time.sleep(1.2)
    return out


# ---------------------------------------------------------------- peak drive times (TomTom, optional)
def peak_drive_times(points, dests):
    """Weekday 8am drive times from TomTom's traffic history. Needs env TOMTOM_API_KEY (free tier:
    20,000 routing requests a month; one run uses suburbs x workplaces requests).
    points, dests: lists of (lon, lat). Returns minutes array [n, len(dests)]."""
    import datetime as dt
    key = os.environ.get("TOMTOM_API_KEY", "").strip()
    if not key:
        raise RuntimeError("TOMTOM_API_KEY not set (free key from my.tomtom.com)")
    today = dt.date.today()
    tue = today + dt.timedelta(days=(1 - today.weekday()) % 7 or 7)  # next Tuesday
    depart = f"{tue.isoformat()}T08:00:00+08:00"
    out = np.full((len(points), len(dests)), np.nan)
    fails = 0
    for i, (x, y) in enumerate(points):
        for j, (dx, dy) in enumerate(dests):
            url = (f"https://api.tomtom.com/routing/1/calculateRoute/"
                   f"{y:.5f},{x:.5f}:{dy:.5f},{dx:.5f}/json")
            try:
                r = get(url, params={"key": key, "departAt": depart, "traffic": "true",
                                     "travelMode": "car", "routeType": "fastest"})
                out[i, j] = r.json()["routes"][0]["summary"]["travelTimeInSeconds"] / 60.0
            except Exception as e:
                fails += 1
                if fails > 20:
                    raise RuntimeError(f"TomTom failing repeatedly: {e}")
            time.sleep(0.25)  # stay under 5 requests a second
    return out


# ---------------------------------------------------------------- prices (Domain API, optional)
def domain_prices(subs):
    """subs: DataFrame with name, postcode. Needs env DOMAIN_API_KEY. Returns per-suburb medians."""
    from listings import auth_headers
    headers = auth_headers()
    if not headers:
        raise RuntimeError("DOMAIN_API_KEY not set (free key from developer.domain.com.au)")
    rows = []
    for _, s in subs.iterrows():
        if not s.get("postcode"):
            continue
        url = (f"https://api.domain.com.au/v2/suburbPerformanceStatistics/WA/"
               f"{s['name']}/{s['postcode']}")
        try:
            r = get(url, params={"propertyCategory": "house", "periodSize": "years",
                                 "startingPeriodRelativeToCurrent": 1, "totalPeriods": 11},
                    headers=headers, tries=2, timeout=60)
            series = r.json().get("series", {}).get("seriesInfo", [])
        except Exception as e:  # noqa: BLE001
            print("  domain", s["name"], e)
            continue
        vals = [(x.get("year"), x.get("values", {})) for x in series]
        vals = [(y, v) for y, v in vals if v and v.get("medianSoldPrice")]
        if not vals:
            continue
        vals.sort(key=lambda t: t[0])
        y1, v1 = vals[-1]
        row = {"sal_code": s["sal_code"], "median_house_price": v1.get("medianSoldPrice"),
               "house_sales_12m": v1.get("numberSold"),
               "price_p25": v1.get("25thPercentileSoldPrice"),
               "price_p75": v1.get("75thPercentileSoldPrice"),
               "price_year": y1}
        older = [(y, v) for y, v in vals if y <= y1 - 10] or vals[:1]
        y0, v0 = older[-1]
        if y1 - y0 >= 3:
            row["growth_10y_pa"] = (v1["medianSoldPrice"] / v0["medianSoldPrice"]) ** (1 / (y1 - y0)) - 1
        rows.append(row)
        time.sleep(0.3)
    if not rows:
        raise RuntimeError("Domain API returned no prices")
    return pd.DataFrame(rows)
