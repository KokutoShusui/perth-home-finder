"""Prints what newer data sources expose, so the build can be wired to them accurately."""
import io
import re

import pandas as pd
import requests

S = requests.Session()
S.headers["User-Agent"] = "PerthHomeFinder/1.0 (diagnostics)"

print("=== ABS Data API dataflows ===")
flows = []
for base in ["https://data.api.abs.gov.au/rest", "https://api.data.abs.gov.au"]:
    try:
        r = S.get(f"{base}/dataflow/ABS", params={"detail": "allstubs"},
                  headers={"Accept": "application/vnd.sdmx.structure+json"}, timeout=120)
        print(base, r.status_code, r.headers.get("content-type"))
        d = r.json()
        dfs = d.get("data", {}).get("dataflows", []) or d.get("references", {}).values()
        for f in dfs:
            nm = f.get("name") or (f.get("names") or {}).get("en", "")
            flows.append((f["id"], f.get("version"), nm))
        break
    except Exception as e:  # noqa: BLE001
        print(base, "error", e)
for fid, ver, nm in flows:
    if re.search(r"resident population|regional pop|building approv|ERP|dwelling", f"{fid} {nm}", re.I):
        print(" ", fid, ver, "|", nm)

print("\n=== Sample data from candidate flows ===")
for fid, ver, nm in flows:
    if not re.search(r"(ERP.*(ASGS2021|SA2))|(BA.*SA2)|(BUILDING.*SA2)", fid, re.I):
        continue
    for base in ["https://data.api.abs.gov.au/rest", "https://api.data.abs.gov.au"]:
        try:
            r = S.get(f"{base}/data/ABS,{fid},{ver}/all", params={"startPeriod": "2024", "endPeriod": "2025"},
                      headers={"Accept": "application/vnd.sdmx.data+csv;labels=both"}, timeout=300, stream=True)
            print(fid, base, r.status_code)
            if r.status_code != 200:
                print(r.text[:300])
                continue
            raw = r.raw.read(4_000_000, decode_content=True)
            df = pd.read_csv(io.BytesIO(raw), nrows=20000, on_bad_lines="skip")
            print(" columns:", list(df.columns))
            for c in df.columns:
                vals = df[c].astype(str).unique()
                print(f"   {c}: {len(vals)} e.g. {list(vals[:8])}")
            break
        except Exception as e:  # noqa: BLE001
            print(fid, base, "error", e)

print("\n=== WA Police crime time series workbook ===")
try:
    page = S.get("https://www.wa.gov.au/organisation/western-australia-police-force/crime-statistics", timeout=60).text
    links = sorted(set(re.findall(r'href="([^"]+\.(?:xlsx|csv|xls))"', page, re.I)) | set(re.findall(r'href="(/media/\d+/download[^"]*)"', page)))
    print(links)
    for l in links:
        url = l if l.startswith("http") else "https://www.wa.gov.au" + l
        r = S.get(url, timeout=300)
        print(url, r.status_code, r.headers.get("content-type"), len(r.content))
        if b"PK" == r.content[:2]:
            xl = pd.read_excel(io.BytesIO(r.content), sheet_name=None, header=None, nrows=12)
            for k, v in list(xl.items())[:12]:
                print(" sheet", k, v.shape)
                print(v.head(8).to_string()[:1500])
except Exception as e:  # noqa: BLE001
    print("police error", e)
