"""Newer-than-Census sources, by SA2 or postcode:
- ABS estimated resident population by age (yearly, latest June)
- ABS building approvals by SA2 (monthly since July 2021)
- ATO median taxable income by postcode (yearly time series)
Values are rates, so they can be averaged onto suburbs by where their homes are."""
import io
import re

import numpy as np
import pandas as pd

from fetch import download, get

SDMX = "https://data.api.abs.gov.au/rest/data"
CSV_IDS = {"Accept": "application/vnd.sdmx.data+csv"}
CSV_LABELS = {"Accept": "application/vnd.sdmx.data+csv;labels=both"}


def sdmx(flow, key, start, labels=False, timeout=600):
    r = get(f"{SDMX}/ABS,{flow}/{key}", params={"startPeriod": start},
            headers=CSV_LABELS if labels else CSV_IDS, timeout=timeout, tries=3)
    return pd.read_csv(io.BytesIO(r.content), dtype=str)


def _code(s):
    return s.str.split(":").str[0].str.strip()


def erp_sa2():
    """Population by SA2: 2021 and latest year, plus share aged 0-14 in the latest year."""
    df = sdmx("ERP_ASGS2021,1.0.0", "ERP.3..SA2..A", "2021", labels=True)
    df = df.rename(columns=lambda c: c.split(":")[0].strip())
    df["region"] = _code(df["ASGS_2021"])
    df = df[df["region"].str.startswith("5")]
    # keep only single 5-year age groups ("0-4" ... "85 and over"), never totals
    lo = df["AGE"].str.extract(r":\s*(\d+)\s*(?:-|–|and over|\+)")[0].astype(float)
    hi = df["AGE"].str.extract(r":\s*\d+\s*[-–]\s*(\d+)")[0].astype(float)
    df = df[lo.notna() & ~df["AGE"].str.contains("total|all ages", case=False)]
    lo, hi = lo[df.index], hi[df.index]
    print("  age groups:", sorted(df["AGE"].unique())[:25])
    df["v"] = pd.to_numeric(df["OBS_VALUE"], errors="coerce")
    df["year"] = df["TIME_PERIOD"].astype(int)
    latest = df["year"].max()
    tot = df.groupby(["region", "year"])["v"].sum().unstack()
    kids = df[(hi <= 14) & (df["year"] == latest)].groupby("region")["v"].sum()
    out = pd.DataFrame({
        "sa2": tot.index,
        "erp_2021": tot.get(2021),
        "erp_latest": tot[latest],
    })
    out["pop_growth_pa"] = (out["erp_latest"] / out["erp_2021"]) ** (1 / max(1, latest - 2021)) - 1
    out["kids_share_now"] = out["sa2"].map(kids) / out["erp_latest"]
    out.attrs["year"] = int(latest)
    print(f"  ERP: {len(out)} WA SA2s, 2021 → {latest}")
    return out.reset_index(drop=True)


def approvals_sa2():
    """Dwelling units approved per SA2 since July 2021: houses and all residential."""
    probe = sdmx("BA_SA2,2.0.0", "1.9.TOT..STE.5.M", "2025-01", labels=True)
    probe.columns = [c.split(":")[0].strip() for c in probe.columns]
    types = probe["BUILDING_TYPE"].dropna().unique().tolist()
    print("  building types:", types[:40])
    house = next(t for t in types if re.match(r"\s*\d+:\s*Houses\b", t, re.I))
    total = next(t for t in types if re.search(r"Total Residential", t, re.I))
    hc, tc = house.split(":")[0].strip(), total.split(":")[0].strip()
    df = sdmx("BA_SA2,2.0.0", f"1.9.TOT.{hc}+{tc}.SA2..M", "2021-07")
    df = df.rename(columns=lambda c: c.split(":")[0].strip())
    df = df[df["REGION"].str.startswith("5")]
    df["v"] = pd.to_numeric(df["OBS_VALUE"], errors="coerce").fillna(0)
    piv = df.groupby(["REGION", "BUILDING_TYPE"])["v"].sum().unstack(fill_value=0)
    out = pd.DataFrame({"sa2": piv.index,
                        "appr_houses": piv.get(hc, 0), "appr_total": piv.get(tc, 0)}).reset_index(drop=True)
    out["appr_other"] = (out["appr_total"] - out["appr_houses"]).clip(lower=0)
    months = sorted(df["TIME_PERIOD"].unique())
    out.attrs["period"] = f"{months[0]} to {months[-1]}"
    print(f"  approvals: {len(out)} WA SA2s, {out.attrs['period']}")
    return out


def ato_income():
    """Median taxable income by postcode, latest year and 5-year growth (ATO Taxation Statistics)."""
    res = get("https://data.gov.au/data/api/3/action/package_search",
              params={"q": "taxation statistics individuals", "rows": 40}).json()["result"]["results"]
    pk = [p for p in res if re.match(r"taxation-statistics-20\d\d-\d\d$", p["name"])]
    pk.sort(key=lambda p: p["name"])
    for p in reversed(pk):
        t8 = [r for r in p["resources"] if re.match(r"Individuals - Table 8$", r["name"].strip(), re.I)
              and r["url"].lower().endswith(".xlsx")]
        if t8:
            url, label = t8[0]["url"], p["name"]
            break
    else:
        raise RuntimeError("ATO Table 8 not found")
    print("  ATO:", label, url)
    sheets = pd.read_excel(download(url), sheet_name=None, header=None)
    sh = max(sheets.values(), key=len)
    # header rows: find the row holding "Postcode", years sit in the row above or the same row
    hr = next(i for i in range(25)
              if any(re.fullmatch(r"\s*postcode\d?\s*", str(v), re.I) for v in sh.iloc[i].tolist()))
    block = sh.iloc[max(0, hr - 2):hr + 1]
    cols = [" ".join(str(v) for v in block.iloc[:, j] if pd.notna(v)) for j in range(block.shape[1])]
    print("  ATO header sample:", [c for c in cols if c][:8])
    body = sh.iloc[hr + 1:]
    pc_col = next(j for j, v in enumerate(sh.iloc[hr].tolist()) if re.fullmatch(r"\s*postcode\d?\s*", str(v), re.I))
    med = {}
    for j, c in enumerate(cols):
        m = re.search(r"(20\d\d)[–-](\d\d)", c)
        if m and re.search(r"median", c, re.I):
            med[int(m.group(1)) + 1] = j
    if not med:
        # year label may be in a merged cell to the left: carry it forward
        year = None
        for j, c in enumerate(cols):
            m = re.search(r"(20\d\d)[–-](\d\d)", c)
            if m:
                year = int(m.group(1)) + 1
            if year and re.search(r"median", c, re.I):
                med[year] = j
    if not med:
        raise RuntimeError(f"no median income columns in {cols[:20]}")
    latest = max(med)
    base = max([y for y in med if y <= latest - 5] or [min(med)])
    out = pd.DataFrame({"postcode": body.iloc[:, pc_col].astype(str).str.extract(r"(\d{4})")[0],
                        "median_taxable_income": pd.to_numeric(body.iloc[:, med[latest]], errors="coerce"),
                        "_base": pd.to_numeric(body.iloc[:, med[base]], errors="coerce")}).dropna(subset=["postcode"])
    out = out[out["postcode"].str.startswith("6")]
    out["income_growth_pa"] = (out["median_taxable_income"] / out["_base"]) ** (1 / max(1, latest - base)) - 1
    out.attrs["year"] = f"{latest - 1}–{str(latest)[2:]}"
    print(f"  ATO: {len(out)} WA postcodes, median income {out.attrs['year']}, growth since {base - 1}–{str(base)[2:]}")
    return out.drop(columns="_base").drop_duplicates("postcode")
