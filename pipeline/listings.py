"""Daily refresh of houses for sale in Perth metro from the Domain API.

Needs a free Domain developer key, saved as the repository secret DOMAIN_API_KEY
(or DOMAIN_CLIENT_ID + DOMAIN_CLIENT_SECRET for an OAuth client).
Writes data/listings.json. The site matches each listing to its suburb and your settings.

Run:  python pipeline/listings.py --out data
"""
import argparse
import datetime as dt
import json
import os
import re
import sys
import time

import requests

API = "https://api.domain.com.au/v1/listings/residential/_search"
TOKEN_URL = "https://auth.domain.com.au/v1/connect/token"

# What gets collected for everyone (each visitor then filters by their own budget and block size).
PROPERTY_TYPES = ["House"]
MIN_LAND_M2 = 300
# Price bands. Agents' hidden price ranges make "Contact agent" listings searchable by price,
# so each listing is tagged with the band it was found in.
BANDS = [(0, 1_000_000), (1_000_000, 1_500_000), (1_500_000, 1_750_000),
         (1_750_000, 2_000_000), (2_000_000, 2_500_000), (2_500_000, 3_500_000)]
SUBURBS_PER_SEARCH = 30
PAGE_SIZE = 100
MAX_CALLS = 400  # safety cap per run, inside Domain's free daily allowance


def auth_headers():
    key = os.environ.get("DOMAIN_API_KEY")
    if key:
        return {"X-Api-Key": key}
    cid, sec = os.environ.get("DOMAIN_CLIENT_ID"), os.environ.get("DOMAIN_CLIENT_SECRET")
    if cid and sec:
        r = requests.post(TOKEN_URL, data={"grant_type": "client_credentials",
                                           "scope": "api_listings_read api_suburbperformance_read"},
                          auth=(cid, sec), timeout=60)
        r.raise_for_status()
        return {"Authorization": f"Bearer {r.json()['access_token']}"}
    return None


MONEY = re.compile(r"\$\s*([\d,]+(?:\.\d+)?)\s*(k|m|mil|million)?", re.I)


def parse_price(text):
    """'Offers over $1,450,000' -> (1450000, None); '$1.2m - $1.3m' -> (1200000, 1300000)."""
    if not text:
        return None, None
    vals = []
    for num, unit in MONEY.findall(text):
        try:
            v = float(num.replace(",", ""))
        except ValueError:
            continue
        u = (unit or "").lower()
        if u == "k":
            v *= 1e3
        elif u in ("m", "mil", "million"):
            v *= 1e6
        elif v < 10_000:  # "$1.45" style without a unit is not a price
            continue
        if 100_000 <= v <= 50_000_000:
            vals.append(int(round(v)))
    if not vals:
        return None, None
    return min(vals), (max(vals) if len(vals) > 1 else None)


def slim(item, band):
    lst = item.get("listing") or {}
    pd_ = lst.get("propertyDetails") or {}
    price = (lst.get("priceDetails") or {}).get("displayPrice")
    pmin, pmax = parse_price(price)
    media = [m.get("url") for m in (lst.get("media") or []) if m.get("category", "Image") == "Image" and m.get("url")]
    insp = ((lst.get("inspectionSchedule") or {}).get("times") or [])
    nxt = next((t.get("openingTime") for t in insp if t.get("openingTime")), None)
    auction = (lst.get("auctionSchedule") or {}).get("time")
    slug = lst.get("listingSlug")
    return {
        "id": lst.get("id"),
        "url": f"https://www.domain.com.au/{slug}" if slug else f"https://www.domain.com.au/{lst.get('id')}",
        "addr": pd_.get("displayableAddress"),
        "suburb": (pd_.get("suburb") or "").title(),
        "pc": pd_.get("postcode"),
        "lat": pd_.get("latitude"), "lon": pd_.get("longitude"),
        "type": pd_.get("propertyType"),
        "beds": pd_.get("bedrooms"), "baths": pd_.get("bathrooms"), "cars": pd_.get("carspaces"),
        "land": pd_.get("landArea"),
        "price": price, "pmin": pmin, "pmax": pmax, "band": list(band),
        "head": lst.get("headline"),
        "img": media[0] if media else None,
        "insp": nxt, "auction": auction,
        "agency": (lst.get("advertiser") or {}).get("name"),
        "listed": lst.get("dateListed"),
    }


def search(headers, body, calls):
    """POST one search, paging until done. Falls back to a minimal body if optional filters are rejected."""
    out, page = [], 1
    while page <= 10 and calls[0] < MAX_CALLS:
        b = dict(body, pageNumber=page, pageSize=PAGE_SIZE)
        r = requests.post(API, json=b, headers=headers, timeout=90)
        calls[0] += 1
        if r.status_code == 400 and any(k in body for k in ("minLandArea", "pageSize")):
            print("  400 from Domain, retrying without optional filters:", r.text[:300])
            body = {k: v for k, v in body.items() if k not in ("minLandArea",)}
            b = dict(body, pageNumber=page)
            r = requests.post(API, json=b, headers=headers, timeout=90)
            calls[0] += 1
        if r.status_code == 429:
            print("  rate limited; stopping this run early")
            calls[0] = MAX_CALLS
            break
        r.raise_for_status()
        items = r.json()
        if isinstance(items, dict):  # some versions wrap results
            items = items.get("results") or items.get("listings") or []
        out.extend(i for i in items if i.get("type") == "PropertyListing")
        if len(items) < PAGE_SIZE:
            break
        page += 1
        time.sleep(0.4)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="data")
    args = ap.parse_args()
    headers = auth_headers()
    out_path = os.path.join(args.out, "listings.json")
    if not headers:
        print("No Domain credentials set (DOMAIN_API_KEY). Skipping listings.")
        return 0
    headers["Content-Type"] = "application/json"
    sub_path = os.path.join(args.out, "suburbs.geojson")
    if not os.path.exists(sub_path):
        print("data/suburbs.geojson missing; run the monthly build first.")
        return 0
    subs = [f["properties"] for f in json.load(open(sub_path))["features"]]
    subs = [s for s in subs if s.get("name") and s.get("postcode")]
    locs = [{"state": "WA", "suburb": s["name"], "postCode": str(s["postcode"]),
             "includeSurroundingSuburbs": False} for s in subs]
    calls, found, errors = [0], {}, []
    for lo, hi in BANDS:
        for i in range(0, len(locs), SUBURBS_PER_SEARCH):
            body = {"listingType": "Sale", "propertyTypes": PROPERTY_TYPES,
                    "minPrice": lo or None, "maxPrice": hi, "minLandArea": MIN_LAND_M2,
                    "locations": locs[i:i + SUBURBS_PER_SEARCH]}
            body = {k: v for k, v in body.items() if v is not None}
            try:
                for it in search(headers, body, calls):
                    s = slim(it, (lo, hi))
                    if s["id"] and s["id"] not in found and s["lat"]:
                        found[s["id"]] = s
            except Exception as e:  # noqa: BLE001
                errors.append(str(e)[:200])
                print("  search failed:", e)
            if calls[0] >= MAX_CALLS:
                break
        print(f"band {lo:,}-{hi:,}: {len(found)} listings so far, {calls[0]} calls")
    if not found:
        print("No listings retrieved; keeping the previous file.", errors[:3])
        return 1 if errors else 0
    payload = {"generated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="minutes"),
               "source": "Domain", "count": len(found), "calls": calls[0],
               "scope": {"types": PROPERTY_TYPES, "min_land_m2": MIN_LAND_M2, "max_price": BANDS[-1][1]},
               "listings": list(found.values())}
    with open(out_path, "w") as f:
        json.dump(payload, f, separators=(",", ":"))
    print(f"Wrote {len(found)} listings using {calls[0]} API calls")
    return 0


if __name__ == "__main__":
    sys.exit(main())
