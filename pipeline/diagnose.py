"""One-off probe: school intake areas and achievement data for 8 Bantry Court, Kallaroo."""
import io
import json
import re

import requests

UA = {"User-Agent": "Mozilla/5.0 (perth-home-finder diagnostics)"}


def get(url, **kw):
    try:
        r = requests.get(url, headers=UA, timeout=60, **kw)
        print(f"\n=== {url} -> {r.status_code} {r.headers.get('content-type')} {len(r.content)} bytes")
        return r
    except Exception as e:  # noqa: BLE001
        print(f"\n=== {url} -> ERROR {e}")
        return None


def html_text(h):
    h = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", h)
    h = re.sub(r"(?s)<[^>]+>", " ", h)
    return re.sub(r"\s+", " ", h)


def pdf_text(content):
    import pdfplumber
    with pdfplumber.open(io.BytesIO(content)) as pdf:
        return "\n".join((p.extract_text() or "") for p in pdf.pages)


# A. Primary intake pages
for u in [
    "https://springfieldps.wa.edu.au/join-us/intake-area/",
    "http://springfieldps.wa.edu.au/join-us/intake-area/",
    "https://www.mullaloohps.wa.edu.au/",
]:
    r = get(u, allow_redirects=True)
    if r is not None and r.ok:
        t = html_text(r.text)
        i = t.find("following defines")
        print(t[max(0, i - 200): i + 2500] if i >= 0 else t[:1500])

# B. Gazette 2014 secondary LIAs
r = get("https://www.legislation.wa.gov.au/legislation/prod/gazettestore.nsf/FileURL/gg2014_008.pdf/$FILE/Gg2014_008.pdf")
if r is not None and r.ok:
    t = pdf_text(r.content)
    for name in ["BELRIDGE SECONDARY COLLEGE", "OCEAN REEF SENIOR HIGH SCHOOL", "DUNCRAIG SENIOR HIGH SCHOOL"]:
        i = t.find(name)
        print(f"\n----- {name} at {i}")
        if i >= 0:
            print(t[i: i + 3500])
    for m in re.finditer(r"Kallaroo|Mullaloo Drive|Merrifield", t):
        pass
    print("\nKallaroo mentions:", [t[max(0, m.start() - 150): m.start() + 150].replace("\n", " ") for m in re.finditer("Kallaroo", t)][:12])

# C. SCSA achievement-by-school page structure
r = get("https://senior-secondary.scsa.wa.edu.au/certification/student-achievement-data-by-school")
if r is not None and r.ok:
    h = r.text
    print("scripts:", re.findall(r'<script[^>]+src="([^"]+)"', h)[:30])
    print("options:", re.findall(r"<option[^>]*value=\"([^\"]*)\"[^>]*>([^<]{0,60})", h)[:20], "... total", len(re.findall("<option", h)))
    print("data-urls:", sorted(set(re.findall(r'["\'](https?://[^"\']+?\.(?:json|csv|xlsx|xls|pdf)[^"\']*)', h)))[:40])
    for kw in ["Ocean Reef", "Belridge", "Duncraig", "median", "Median", "api", "ajax", "fetch("]:
        i = h.find(kw)
        if i >= 0:
            print(f"[{kw}]", h[max(0, i - 300): i + 300].replace("\n", " "))

# D. Street geometry around the house
q = """[out:json][timeout:60];
way["name"~"^(Mullaloo Drive|Bantry Court|Merrifield Place|Aristride Avenue|Whitfords Avenue|Northshore Drive|Kallaroo Place)$"](-31.81,115.72,-31.77,115.77);
out geom;"""
try:
    r = requests.post("https://overpass-api.de/api/interpreter", data={"data": q}, headers=UA, timeout=90)
    els = r.json()["elements"]
    for e in els:
        g = e.get("geometry", [])
        lats = [p["lat"] for p in g]
        lons = [p["lon"] for p in g]
        print(e["tags"].get("name"), e["id"], f"lat {min(lats):.5f}..{max(lats):.5f} lon {min(lons):.5f}..{max(lons):.5f}",
              [(round(p['lat'], 5), round(p['lon'], 5)) for p in g][:: max(1, len(g) // 6)])
except Exception as e:  # noqa: BLE001
    print("overpass error", e)
