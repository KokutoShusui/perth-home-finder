"""Approved childcare services in WA from ACECQA's national register (updated daily, free).

The register has addresses but no coordinates, so each service is placed by:
  1. matching an OpenStreetMap childcare/kindy point with a similar name in the same suburb,
  2. otherwise geocoding the address with Nominatim (1 request a second, results cached in
     pipeline/geocode_cache.json so later runs only look up new services),
  3. otherwise the suburb's centre (flagged approximate).
"""
import csv
import io
import json
import os
import re
import time

import numpy as np
import requests

HERE = os.path.dirname(__file__)
URL = "https://www.acecqa.gov.au/sites/default/files/national-registers/services/Education-services-wa-export.csv"
CACHE = os.path.join(HERE, "geocode_cache.json")
UA = {"User-Agent": "perth-home-finder data pipeline (github.com/KokutoShusui/perth-home-finder)"}
GENERIC = {"the", "and", "of", "at", "early", "learning", "centre", "center", "childcare", "child", "care",
           "children", "childrens", "kindy", "kindergarten", "education", "family", "day", "oshc", "pty",
           "ltd", "service", "services", "school", "college", "primary", "elc", "s"}
RATING = {"Exceeding NQS": 3, "Meeting NQS": 2, "Working Towards NQS": 1, "Significant Improvement Required": 0}


def words(s):
    if not isinstance(s, str):
        return set()
    return {w for w in re.sub(r"[^a-z0-9 ]+", " ", (s or "").lower()).split() if w not in GENERIC and len(w) > 1}


def load():
    r = requests.get(URL, headers=UA, timeout=120)
    r.raise_for_status()
    rows = list(csv.DictReader(io.StringIO(r.content.decode("utf-8-sig", "replace"))))
    out = []
    for x in rows:
        if (x.get("Temporarily Closed") or "").strip().lower() == "yes":
            continue
        if x.get("ServiceType") != "Centre-Based Care":
            continue
        yes = lambda k: (x.get(k) or "").strip().lower() == "yes"  # noqa: E731
        ldc = yes("Long Day Care")
        kin = yes("Preschool/Kindergarten - Stand alone") or yes("Preschool/Kindergarten - Part of a School")
        osh = any(yes(k) for k in ("Outside school Hours Care - After School", "Outside school Hours Care - Before School"))
        if not (ldc or kin or osh):
            continue
        try:
            places = int(float(x.get("NumberOfApprovedPlaces") or 0))
        except ValueError:
            places = 0
        out.append({
            "id": x["ServiceApprovalNumber"], "name": x["ServiceName"].strip(),
            "address": (x.get("ServiceAddress") or "").strip(), "suburb": (x.get("Suburb") or "").strip().title(),
            "postcode": (x.get("Postcode") or "").strip(), "ldc": ldc, "kin": kin, "osh": osh, "places": places,
            "rating": (x.get("OverallRating") or "").strip(), "rated": (x.get("RatingsIssued") or "").strip(),
            "open": (x.get("Annual Monday Start Time") or "").strip(), "close": (x.get("Annual Monday End Time") or "").strip(),
        })
    return out


def _nominatim(q):
    r = requests.get("https://nominatim.openstreetmap.org/search",
                     params={"q": q, "format": "jsonv2", "limit": 1, "countrycodes": "au"}, headers=UA, timeout=30)
    time.sleep(1.1)
    if r.ok and r.json():
        j = r.json()[0]
        return float(j["lat"]), float(j["lon"])
    return None


def place(services, sal_points, osm_childcare, bbox, max_lookups=1800):
    """services: list from load(). sal_points: {SUBURB UPPER: (lat, lon)}.
    osm_childcare: list of (name, lat, lon). Returns services that fall in the metro area, with lat/lon/approx."""
    try:
        cache = json.load(open(CACHE))
    except Exception:
        cache = {}
    osm = [(words(n), la, lo) for n, la, lo in osm_childcare if isinstance(n, str) and n]
    lookups, placed = 0, []
    x0, y0, x1, y1 = bbox
    for s in services:
        rep = sal_points.get(s["suburb"].upper())
        if rep is None:
            continue  # outside the suburbs we cover
        key = f'{s["address"]}|{s["suburb"]}|{s["postcode"]}'.lower()
        hit = cache.get(key)
        if hit is None:
            # 1. OpenStreetMap point with a matching name within ~3 km of the suburb centre
            w = words(s["name"])
            best = None
            if w:
                for ow, la, lo in osm:
                    if not ow:
                        continue
                    sim = len(w & ow) / len(w | ow)
                    if sim >= 0.5 and abs(la - rep[0]) < 0.03 and abs(lo - rep[1]) < 0.035:
                        if best is None or sim > best[0]:
                            best = (sim, la, lo)
            if best:
                hit = [best[1], best[2], "osm"]
            elif lookups < max_lookups:
                parts = [p.strip() for p in s["address"].split(",") if p.strip()]
                tries = [s["address"]] + parts[:2]
                for t in tries:
                    lookups += 1
                    try:
                        g = _nominatim(f'{t}, {s["suburb"]} WA {s["postcode"]}')
                    except Exception:
                        g = None
                    if g and x0 <= g[1] <= x1 and y0 <= g[0] <= y1 and abs(g[0] - rep[0]) < 0.05 and abs(g[1] - rep[1]) < 0.06:
                        hit = [g[0], g[1], "address"]
                        break
            if hit:
                cache[key] = hit
        if hit:
            s.update(lat=round(hit[0], 5), lon=round(hit[1], 5), approx=False)
        else:
            s.update(lat=round(rep[0], 5), lon=round(rep[1], 5), approx=True)
        placed.append(s)
    json.dump(cache, open(CACHE, "w"), separators=(",", ":"), sort_keys=True)
    print(f"childcare: {len(placed)} metro services, {lookups} address lookups, "
          f"{sum(1 for s in placed if s['approx'])} placed at suburb centre")
    return placed


def slim(s):
    return {"id": s["id"], "n": s["name"], "lat": s["lat"], "lon": s["lon"], "ax": 1 if s["approx"] else 0,
            "t": "".join(c for c, f in (("L", s["ldc"]), ("K", s["kin"]), ("O", s["osh"])) if f),
            "pl": s["places"], "r": RATING.get(s["rating"]), "rd": s["rated"],
            "h": f'{s["open"]}-{s["close"]}' if s["open"] else "", "a": s["address"], "sb": s["suburb"]}


def rating_num(s):
    return RATING.get(s["rating"], np.nan)
