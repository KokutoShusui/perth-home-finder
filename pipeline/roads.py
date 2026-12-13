"""Main road network for the map: Main Roads WA's official road hierarchy (CC BY 4.0), falling back to
OpenStreetMap road types if Main Roads can't be reached.

Classes written to data/roads.geojson:
  hwy  - Primary Distributor (freeways, highways and other state roads)
  art  - Regional Distributor and District Distributor A (main arterial roads)
  art2 - District Distributor B (secondary arterials)
  loc  - Local Distributor (busier local streets that collect traffic)
"""
import io
import json
import re

import geopandas as gpd
import pandas as pd
from shapely.geometry import LineString, MultiLineString, mapping
from shapely.ops import linemerge, unary_union

import config as C
from fetch import arcgis_query, get, overpass

HUB = ("https://portal-mainroads.opendata.arcgis.com/api/download/v1/items/"
       "4716b62ac7f94eb898567fa0b2cad557/geojson?layers=16")
LABELS = {"hwy": "Freeway or highway", "art": "Main arterial road", "art2": "Secondary arterial road",
          "loc": "Busy local street (local distributor)"}


def classify(h):
    h = (h or "").lower()
    if "primary distributor" in h:
        return "hwy"
    if "regional distributor" in h or re.search(r"district distributor\s*a\b", h):
        return "art"
    if re.search(r"district distributor\s*b\b", h):
        return "art2"
    if "local distributor" in h:
        return "loc"
    return None


def _pick(cols, *pats):
    for p in pats:
        for c in cols:
            if re.search(p, c, re.I):
                return c
    return None


def _from_frame(g, src):
    hc = _pick(g.columns, r"hierarch", r"^road_?type")
    nc = _pick(g.columns, r"^road_?name$", r"road_?name", r"^name$")
    if hc is None:
        raise RuntimeError(f"no hierarchy field in {list(g.columns)}")
    g = g.cx[C.BBOX[0]:C.BBOX[2], C.BBOX[1]:C.BBOX[3]].copy()
    g["c"] = g[hc].map(classify)
    g["n"] = g[nc].fillna("").astype(str).str.title() if nc else ""
    g = g[g["c"].notna()][["c", "n", "geometry"]]
    g.attrs["src"] = src
    return g


def mrwa_hub():
    r = get(HUB, timeout=900, tries=2)
    g = gpd.read_file(io.BytesIO(r.content))
    if g.crs is None:
        g.set_crs(4326, inplace=True)
    return _from_frame(g.to_crs(4326), "Main Roads WA road hierarchy")


def mrwa_slip():
    svc = get(C.SLIP, params={"f": "json"}).json().get("services", [])
    for s in svc:
        if s.get("type") != "MapServer":
            continue
        nm = s["name"].split("/")[-1]
        if nm.endswith(("_WFS", "_FS")):
            continue
        try:
            info = get(f"{C.SLIP}/{nm}/MapServer", params={"f": "json"}, tries=1, timeout=45).json()
        except Exception:  # noqa: BLE001
            continue
        for lyr in info.get("layers", []):
            if re.search(r"road hierarchy|hierarchy.*mrwa|mrwa.*hierarchy", lyr["name"], re.I) and not lyr.get("subLayerIds"):
                url = f"{C.SLIP}/{nm}/MapServer/{lyr['id']}"
                g = arcgis_query(url, bbox=C.BBOX, max_offset=0.00005, page=2000)
                return _from_frame(g, f"Main Roads WA road hierarchy (via SLIP: {lyr['name']})")
    raise RuntimeError("no road hierarchy layer in SLIP public services")


def osm_roads():
    b = f"{C.BBOX[1]},{C.BBOX[0]},{C.BBOX[3]},{C.BBOX[2]}"
    q = f"""[out:json][timeout:600];
way["highway"~"^(motorway|trunk|primary|secondary|tertiary)$"]({b});
out geom;"""
    rows = []
    cls = {"motorway": "hwy", "trunk": "hwy", "primary": "art", "secondary": "art2", "tertiary": "loc"}
    for el in overpass(q)["elements"]:
        t = el.get("tags", {})
        pts = [(p["lon"], p["lat"]) for p in el.get("geometry", [])]
        if len(pts) > 1:
            rows.append({"c": cls[t["highway"]], "n": t.get("name", ""), "geometry": LineString(pts)})
    g = gpd.GeoDataFrame(rows, crs=4326)
    g.attrs["src"] = "OpenStreetMap road types"
    return g


def load():
    errs = []
    for fn in (mrwa_hub, mrwa_slip, osm_roads):
        try:
            g = fn()
            if len(g):
                print(f"roads: {len(g)} segments from {g.attrs.get('src')}")
                return g
        except Exception as e:  # noqa: BLE001
            print(f"roads: {fn.__name__} failed: {e}")
            errs.append(f"{fn.__name__}: {e}")
    raise RuntimeError("; ".join(errs))


def write(g, path):
    """Merge segments of the same road and class, simplify, and write compact GeoJSON."""
    src = g.attrs.get("src", "")
    m = g.to_crs(C.METRIC_CRS)
    feats = []
    order = {"hwy": 0, "art": 1, "art2": 2, "loc": 3}
    for (c, n), grp in m.groupby(["c", "n"]):
        geom = unary_union(list(grp.geometry))
        if geom.geom_type == "MultiLineString":
            geom = linemerge(geom)
        geom = geom.simplify(6)
        geom = gpd.GeoSeries([geom], crs=C.METRIC_CRS).to_crs(4326).iloc[0]
        gj = mapping(geom)

        def rnd(x):
            return [rnd(v) for v in x] if isinstance(x[0], (list, tuple)) else [round(x[0], 5), round(x[1], 5)]
        gj = {"type": gj["type"], "coordinates": rnd(gj["coordinates"])}
        feats.append({"type": "Feature", "properties": {"c": c, "n": n}, "geometry": gj})
    feats.sort(key=lambda f: -order[f["properties"]["c"]])  # draw highways last (on top)
    json.dump({"type": "FeatureCollection", "source": src, "labels": LABELS, "features": feats},
              open(path, "w"), separators=(",", ":"))
    return src, len(feats)
