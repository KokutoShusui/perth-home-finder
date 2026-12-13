"""Diagnostics for address-level features: CORS on live services, and layer discovery."""
import re

import requests

S = requests.Session()
S.headers["User-Agent"] = "PerthHomeFinder/1.0 (diagnostics)"
ORIGIN = "https://kokutoshusui.github.io"
SLIP = "https://public-services.slip.wa.gov.au/public/rest/services/SLIP_Public_Services"


def cors(url, **params):
    try:
        r = S.get(url, params=params, headers={"Origin": ORIGIN}, timeout=60)
        print(f"{r.status_code} ACAO={r.headers.get('Access-Control-Allow-Origin')} len={len(r.content)} {url[:110]}")
        return r
    except Exception as e:  # noqa: BLE001
        print("ERR", url[:110], e)


print("=== CORS checks ===")
cors(f"{SLIP}/Property_and_Planning/MapServer/77/query", geometry="115.86,-31.95", geometryType="esriGeometryPoint",
     inSR=4326, spatialRel="esriSpatialRelIntersects", outFields="*", f="json")
cors("https://overpass-api.de/api/interpreter", data='[out:json];node(around:200,-31.95,115.86)["amenity"];out 3;')
cors("https://nominatim.openstreetmap.org/search", q="Floreat WA", format="jsonv2", limit=1)
cors("https://router.project-osrm.org/route/v1/driving/115.80,-31.94;115.86,-31.95", overview="false")

print("\n=== SLIP layers matching cadastre / intake / school / traffic / zoning ===")
svc = S.get(SLIP, params={"f": "json"}, timeout=60).json().get("services", [])
hits = []
for s in svc:
    if s.get("type") != "MapServer":
        continue
    nm = s["name"].split("/")[-1]
    try:
        info = S.get(f"{SLIP}/{nm}/MapServer", params={"f": "json"}, timeout=60).json()
    except Exception:  # noqa: BLE001
        continue
    for l in info.get("layers", []):
        if re.search(r"cadastr|intake|school|traffic|zon(e|ing)|r-?code|lot\b|parcel", l["name"], re.I) and not l.get("subLayerIds"):
            hits.append((nm, l["id"], l["name"]))
for h in hits:
    print(" ", h)

# test identify on the most promising cadastre layer at a Floreat point
for nm, lid, lname in hits:
    if re.search(r"cadastre.*polygon|cadastre \(polygon|land parcel|cadastre$", lname, re.I):
        print("\ncadastre test:", nm, lid, lname)
        r = cors(f"{SLIP}/{nm}/MapServer/{lid}/query", geometry="115.7795,-31.9402", geometryType="esriGeometryPoint",
                 inSR=4326, spatialRel="esriSpatialRelIntersects", outFields="*", returnGeometry="false", f="json")
        if r is not None:
            print(r.text[:700])
        break
for nm, lid, lname in hits:
    if re.search(r"intake", lname, re.I):
        print("\nintake test:", nm, lid, lname)
        r = cors(f"{SLIP}/{nm}/MapServer/{lid}/query", geometry="115.7795,-31.9402", geometryType="esriGeometryPoint",
                 inSR=4326, spatialRel="esriSpatialRelIntersects", outFields="*", returnGeometry="false", f="json")
        if r is not None:
            print(r.text[:700])

print("\n=== Main Roads WA open data (traffic) ===")
for u in ["https://gisservices.mainroads.wa.gov.au/arcgis/rest/services?f=json",
          "https://gisservices.mainroads.wa.gov.au/arcgis/rest/services/OpenData?f=json"]:
    r = cors(u.split("?")[0], f="json")
    if r is not None and r.ok:
        try:
            d = r.json()
            print("  folders", d.get("folders"), "services", [x["name"] for x in d.get("services", [])][:40])
        except Exception:  # noqa: BLE001
            print(r.text[:300])
