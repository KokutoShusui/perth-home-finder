"""One-off probes run in GitHub Actions."""
import json, requests
H = {"User-Agent": "perth-home-finder data pipeline (github.com/KokutoShusui/perth-home-finder)"}
r = requests.get("https://portal-mainroads.opendata.arcgis.com/data.json", headers=H, timeout=120)
print("data.json", r.status_code, len(r.content))
ds = r.json().get("dataset", [])
for d in ds:
    t = d.get("title", "")
    if "hierarch" in t.lower() or "road network" in t.lower():
        print("\n##", t, d.get("identifier"))
        for x in d.get("distribution", []):
            print("  ", x.get("format") or x.get("mediaType"), x.get("accessURL") or x.get("downloadURL"))
        for x in d.get("distribution", []):
            u = x.get("accessURL") or ""
            if "FeatureServer" in u or "MapServer" in u:
                base = u.split("?")[0].rstrip("/")
                try:
                    info = requests.get(base, params={"f": "json"}, headers=H, timeout=60).json()
                    print("   layer:", info.get("name"), "geom", info.get("geometryType"), "maxRec", info.get("maxRecordCount"))
                    print("   fields:", [f["name"] for f in info.get("fields", [])])
                    q = requests.get(base + "/query", params={"where": "1=1", "returnDistinctValues": "true", "outFields": "*", "returnGeometry": "false", "f": "json", "resultRecordCount": 2}, headers=H, timeout=60).json()
                    print("   sample:", json.dumps(q.get("features", [])[:2])[:800])
                    for fld in [f["name"] for f in info.get("fields", []) if "HIER" in f["name"].upper()]:
                        q = requests.get(base + "/query", params={"where": "1=1", "returnDistinctValues": "true", "outFields": fld, "returnGeometry": "false", "f": "json"}, headers=H, timeout=60).json()
                        print("   distinct", fld, [f["attributes"][fld] for f in q.get("features", [])])
                    q = requests.get(base + "/query", params={"where": "1=1", "geometry": "115.55,-32.60,116.45,-31.40", "geometryType": "esriGeometryEnvelope", "inSR": 4326, "spatialRel": "esriSpatialRelIntersects", "returnCountOnly": "true", "f": "json"}, headers=H, timeout=60).json()
                    print("   count in Perth bbox:", q)
                except Exception as e:
                    print("   ERR", e)
