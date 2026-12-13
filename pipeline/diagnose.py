"""One-off probes run in GitHub Actions (the workspace can't reach these hosts)."""
import csv, io, sys
import requests
H = {"User-Agent": "perth-home-finder data pipeline (github.com/KokutoShusui/perth-home-finder)"}

def probe(url, n=1500):
    try:
        r = requests.get(url, headers=H, timeout=90)
        print(f"\n=== {url}\nstatus {r.status_code} type {r.headers.get('content-type')} bytes {len(r.content)}")
        return r
    except Exception as e:
        print(f"\n=== {url}\nERROR {e}"); return None

r = probe("https://www.acecqa.gov.au/sites/default/files/national-registers/services/Education-services-wa-export.csv")
if r is not None and r.ok:
    txt = r.content.decode("utf-8-sig", "replace")
    rows = list(csv.reader(io.StringIO(txt)))
    print("columns:", rows[0]); print("rows:", len(rows) - 1)
    for row in rows[1:4]: print(row)
    hdr = rows[0]
    for col in hdr:
        if "type" in col.lower() or "rating" in col.lower():
            vals = {}
            for row in rows[1:]:
                if len(row) == len(hdr): vals[row[hdr.index(col)]] = vals.get(row[hdr.index(col)], 0) + 1
            print(col, sorted(vals.items(), key=lambda x: -x[1])[:12])

r = probe("https://compareprivateschools.com.au/llms-full.txt")
if r is not None and r.ok:
    t = r.text
    print(t[:2500])
    i = t.find("Christ Church Grammar")
    print("--- CCGS context:\n", t[max(0, i - 300): i + 1200])
    i = t.find("Iona Presentation")
    print("--- Iona context:\n", t[max(0, i - 300): i + 800])
    print("count WA mentions:", t.count(", WA") + t.count("| WA"))
