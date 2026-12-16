"""Address-level checks for one property (run in Actions)."""
import json, math, requests
H = {"User-Agent": "perth-home-finder (github.com/KokutoShusui/perth-home-finder)"}
ADDR = "8 Bantry Court, Kallaroo WA 6025"
E = "https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates"
c = requests.get(E, params={"singleLine": ADDR, "f": "json", "outSR": 4326, "maxLocations": 1, "outFields": "Addr_type"}, timeout=30).json()["candidates"][0]
lat, lon = c["location"]["y"], c["location"]["x"]
print("GEOCODE", c["address"], lat, lon, c["attributes"])
S = "https://public-services.slip.wa.gov.au/public/rest/services/SLIP_Public_Services"
def pt(url, geom=False, dist=0):
    p = {"geometry": f"{lon},{lat}", "geometryType": "esriGeometryPoint", "inSR": 4326, "spatialRel": "esriSpatialRelIntersects",
         "outFields": "*", "returnGeometry": "true" if geom else "false", "outSR": 4326, "f": "json"}
    if dist: p.update(distance=dist, units="esriSRUnit_Meter")
    try:
        j = requests.get(url + "/query", params=p, headers=H, timeout=60).json()
        return j.get("features", [])
    except Exception as e:
        return f"ERR {e}"
for name, url, d in [("BUSHFIRE at point", f"{S}/Bush_Fire_Prone_Areas/MapServer/23", 0), ("BUSHFIRE within 100m", f"{S}/Bush_Fire_Prone_Areas/MapServer/23", 100),
                     ("FLOOD", f"{S}/Water/MapServer/23", 0), ("AIRCRAFT NOISE", f"{S}/Property_and_Planning/MapServer/77", 0)]:
    f = pt(url, dist=d); print(name, "->", len(f) if isinstance(f, list) else f, (json.dumps(f[0]["attributes"])[:300] if isinstance(f, list) and f else ""))
z = pt(f"{S}/Property_and_Planning/MapServer/112"); print("ZONING ->", json.dumps([x["attributes"] for x in z])[:800] if isinstance(z, list) else z)
lot = pt(f"{S}/Property_and_Planning/MapServer/2", geom=True)
if isinstance(lot, list) and lot:
    ring = lot[0]["geometry"]["rings"][0]
    # area via equirectangular projection
    k = 111320 * math.cos(math.radians(lat))
    xy = [((x - lon) * k, (y - lat) * 110574) for x, y in ring]
    a = abs(sum(x1 * y2 - x2 * y1 for (x1, y1), (x2, y2) in zip(xy, xy[1:] + xy[:1]))) / 2
    edges = [math.dist(p, q) for p, q in zip(xy, xy[1:] + xy[:1])]
    print("LOT area m2", round(a), "edges m", [round(e, 1) for e in edges], "attrs", json.dumps(lot[0]["attributes"])[:300])
# Overpass: main roads, station, beach, parks, shops nearby
q = f"""[out:json][timeout:120];
(way["highway"~"^(motorway|trunk|primary|secondary|tertiary)$"](around:1500,{lat},{lon});
 node["railway"="station"](around:6000,{lat},{lon});
 way["natural"="beach"](around:3000,{lat},{lon});
 way["leisure"~"park|playground"](around:600,{lat},{lon});
 node["shop"~"supermarket"](around:3000,{lat},{lon});
 way["shop"="mall"](around:5000,{lat},{lon});
 way["landuse"="commercial"](around:400,{lat},{lon});
);out tags geom;"""
for ov in ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]:
    try:
        els = requests.post(ov, data={"data": q}, headers=H, timeout=180).json()["elements"]; break
    except Exception as e:
        print("overpass err", e); els = []
def dmin(el):
    pts = el.get("geometry") or [{"lat": el.get("lat"), "lon": el.get("lon")}]
    return min(math.dist(((p["lon"] - lon) * 111320 * math.cos(math.radians(lat)), (p["lat"] - lat) * 110574), (0, 0)) for p in pts if p.get("lat"))
rows = []
for el in els:
    t = el.get("tags", {})
    kind = t.get("highway") or ("station" if t.get("railway") else t.get("natural") or t.get("leisure") or t.get("shop") or t.get("landuse"))
    rows.append((kind, t.get("name", ""), round(dmin(el))))
best = {}
for k, n, d in rows:
    key = (k, n)
    if key not in best or d < best[key]: best[key] = d
for (k, n), d in sorted(best.items(), key=lambda x: x[1]):
    if d < 3000 or k in ("station", "mall"): print("NEAR", k, "|", n, "|", d, "m")
# drive times (OSRM, no traffic) to workplaces
for nm, (la, lo) in {"Perth CBD": (-31.9535, 115.8580), "West Perth": (-31.9480, 115.8300), "Nedlands QEII": (-31.9670, 115.8160), "Whitfords station": None}.items():
    if la is None: continue
    try:
        r = requests.get(f"https://router.project-osrm.org/route/v1/driving/{lon},{lat};{lo},{la}", params={"overview": "false"}, headers=H, timeout=30).json()["routes"][0]
        print("DRIVE", nm, round(r["duration"] / 60), "min offpeak,", round(r["distance"] / 1000, 1), "km")
    except Exception as e:
        print("DRIVE err", nm, e)
