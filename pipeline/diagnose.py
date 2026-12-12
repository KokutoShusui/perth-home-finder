"""Prints what newer data sources expose, so the build can be wired to them accurately."""
import json
import re

import requests

S = requests.Session()
S.headers["User-Agent"] = "PerthHomeFinder/1.0 (diagnostics)"


def j(url, **p):
    r = S.get(url, params=p, timeout=120)
    r.raise_for_status()
    return r.json()


print("=== ABS geo services (SA2 2021) ===")
try:
    svc = j("https://geo.abs.gov.au/arcgis/rest/services/Hosted", f="json")["services"]
    names = [s["name"] for s in svc if re.search(r"SA2", s["name"]) and "2021" in s["name"]]
    print(names)
    for nm in names:
        if not re.search(r"Population_and_people|Economy_and_industry|Income|Family_and_community", nm):
            continue
        typ = next(s["type"] for s in svc if s["name"] == nm)
        lay = j(f"https://geo.abs.gov.au/arcgis/rest/services/{nm}/{typ}/0", f="json")
        al = [(f["name"], f.get("alias", "")) for f in lay.get("fields", [])]
        years = sorted({m for _, a in al for m in re.findall(r"Data year: (\d{4})", a)})
        print(f"\n--- {nm} ({len(al)} fields, data years {years})")
        for n, a in al:
            if re.search(r"Estimated resident population \(no|0-14|aged 0|dwelling|houses|Median age|income|Building", a, re.I):
                print("  ", n, "|", a)
except Exception as e:  # noqa: BLE001
    print("ABS geo error", e)

print("\n=== ATO taxation statistics on data.gov.au ===")
try:
    res = j("https://data.gov.au/data/api/3/action/package_search", q="taxation statistics individuals", rows=20)
    for p in res["result"]["results"]:
        if re.match(r"taxation-statistics-20\d\d-\d\d$", p["name"]):
            t8 = [(r["name"], r["url"]) for r in p["resources"] if re.search(r"table 8\b|Table 8$", r["name"], re.I)]
            print(p["name"], t8[:2])
except Exception as e:  # noqa: BLE001
    print("ATO error", e)

print("\n=== WA Police crime statistics app ===")
for url in ["https://www.police.wa.gov.au/crime/crimestatistics", "https://www.police.wa.gov.au/Crime/CrimeStatistics"]:
    try:
        r = S.get(url, timeout=60)
        print(url, r.status_code, len(r.text))
        scripts = re.findall(r'<script[^>]+src="([^"]+)"', r.text)
        print(" scripts:", scripts[:30])
        for m in sorted(set(re.findall(r'["\'](/?[A-Za-z0-9_/.-]*(?:api|Api|API|json|Json|crime|Crime)[A-Za-z0-9_/.?=&-]*)["\']', r.text)))[:60]:
            print("  hint:", m)
        for s in scripts:
            if not s.startswith("http"):
                s = "https://www.police.wa.gov.au" + (s if s.startswith("/") else "/" + s)
            if re.search(r"jquery|bootstrap|analytics|gtm|google", s, re.I):
                continue
            try:
                js = S.get(s, timeout=60).text
            except Exception:  # noqa: BLE001
                continue
            hits = sorted(set(re.findall(r'["\'](https?://[^"\']+|/[A-Za-z0-9_/.-]*(?:api|Api|API|Service|service|\.json|\.ashx|\.asmx|Locality|locality|Suburb|suburb)[A-Za-z0-9_/.?=&-]*)["\']', js)))
            if hits:
                print(" in", s, len(js))
                for h in hits[:80]:
                    print("    ", h)
    except Exception as e:  # noqa: BLE001
        print(url, "error", e)
