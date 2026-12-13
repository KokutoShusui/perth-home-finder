"""Probe address geocoders for the browser search (checks results and CORS for the site's origin)."""
import json, requests
O = {"Origin": "https://kokutoshusui.github.io", "User-Agent": "Mozilla/5.0"}
def show(name, url, params):
    try:
        r = requests.get(url, params=params, headers=O, timeout=40)
        print(f"\n== {name}: {r.status_code} ACAO={r.headers.get('Access-Control-Allow-Origin')}")
        print(r.text[:900])
        return r.json()
    except Exception as e:
        print(f"\n== {name}: ERR {e}")
E = "https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer"
ext = json.dumps({"xmin": 115.55, "ymin": -32.6, "xmax": 116.45, "ymax": -31.4, "spatialReference": {"wkid": 4326}})
for q in ["12 Alexander Rd Dalkeith", "45 Kalinda Dr City Beach", "3/18 Thomas St Nedlands", "18 thom"]:
    j = show(f"esri suggest '{q}'", f"{E}/suggest", {"text": q, "f": "json", "countryCode": "AUS", "searchExtent": ext, "maxSuggestions": 5, "category": "Address,Postal,Populated Place"})
    if j and j.get("suggestions"):
        s = j["suggestions"][0]
        show("esri find magicKey", f"{E}/findAddressCandidates", {"singleLine": s["text"], "magicKey": s["magicKey"], "f": "json", "outFields": "Addr_type,Score", "maxLocations": 1, "outSR": 4326})
show("photon", "https://photon.komoot.io/api/", {"q": "12 Alexander Road Dalkeith", "limit": 3, "bbox": "115.55,-32.6,116.45,-31.4"})
show("nominatim", "https://nominatim.openstreetmap.org/search", {"q": "12 Alexander Road, Dalkeith WA", "format": "jsonv2", "limit": 2})
