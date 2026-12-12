# Perth Home Finder

An interactive map that ranks every Perth metro suburb against **your** priorities: schools (public, Catholic, independent), commute to up to three workplaces, young-family amenities, liveability, quiet streets, community, climate resilience, block size and future growth. Dealbreakers (aircraft noise, freeway or rail noise, bushfire or flood, heavy infill, budget) remove suburbs entirely.

* **Live site:** GitHub Pages (Settings → Pages → Deploy from branch `main`, folder `/`).
* **Data:** rebuilt automatically on the 3rd of each month by `.github/workflows/refresh-data.yml`. Run it any time from the Actions tab → *Refresh data* → *Run workflow*.
* **Homes for sale:** refreshed every morning by `.github/workflows/refresh-listings.yml` from the Domain API (houses, 300 m²+ land, up to $3.5m across Perth metro). Each visitor then filters by their own budget, land size, bedrooms and dealbreakers. Each suburb page also links to the matching realestate.com.au, Domain and REIWA searches, which are always fully current.
* **Settings** are saved in each visitor's own browser. Nothing is sent to a server.

## Data sources

| Factor | Source | Updates |
|---|---|---|
| Suburb and block boundaries, parks, industry | ABS ASGS 2021 (suburbs, mesh blocks) | 5-yearly |
| Shops, GPs, childcare, playgrounds, pools, stations, beaches, roads, rail | OpenStreetMap | monthly |
| Schools, ICSEA, enrolments | ACARA School Profile and School Location | yearly |
| Population, ages, tenure, dwelling types | ABS Census 2021 | 5-yearly (2026 Census results due 2027) |
| Socio-economic advantage | ABS SEIFA 2021 (IRSAD) | 5-yearly |
| Aircraft noise, bushfire-prone areas, floodplains | Government of WA via SLIP | as published |
| Drive times | OSRM routing on OpenStreetMap roads (off-peak, scaled for peak) | monthly |
| New and planned stations | `pipeline/infrastructure.json` (edit to add projects) | manual |
| House prices and 10-year growth | Domain API, optional (add a free key as repository secret `DOMAIN_API_KEY`) | monthly |
| Homes for sale | Domain API listings search (same key) | daily |

## Run the data build yourself

```
pip install -r pipeline/requirements.txt
python pipeline/build.py --out data --cache .cache
```
