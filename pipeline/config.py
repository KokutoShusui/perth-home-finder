"""Settings for the Perth Home Finder data pipeline."""

# Perth metropolitan local government areas (the 30 metro councils).
METRO_LGAS = [
    "Armadale", "Bassendean", "Bayswater", "Belmont", "Cambridge", "Canning",
    "Claremont", "Cockburn", "Cottesloe", "East Fremantle", "Fremantle",
    "Gosnells", "Joondalup", "Kalamunda", "Kwinana", "Melville", "Mosman Park",
    "Mundaring", "Nedlands", "Peppermint Grove", "Perth", "Rockingham",
    "Serpentine-Jarrahdale", "South Perth", "Stirling", "Subiaco", "Swan",
    "Victoria Park", "Vincent", "Wanneroo",
]

# Rough bounding box of metro Perth (lon/lat): west, south, east, north.
BBOX = (115.55, -32.60, 116.45, -31.40)

# Projected CRS for distance work: GDA2020 / MGA zone 50 (metres).
METRIC_CRS = "EPSG:7850"

# Default workplaces (can be changed by each visitor in the app).
WORKPLACES = {
    "cbd": {"label": "Perth CBD", "lat": -31.9535, "lon": 115.8580},
    "west": {"label": "West Perth / Subiaco / Nedlands", "lat": -31.9480, "lon": 115.8300},
}

# Suburbs with less residential land than this (hectares) are skipped
# (airports, industrial estates, parks, Rottnest etc.).
MIN_RESIDENTIAL_HA = 8

ABS_GEO = "https://geo.abs.gov.au/arcgis/rest/services"
SLIP = "https://public-services.slip.wa.gov.au/public/rest/services/SLIP_Public_Services"

OVERPASS_URLS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
]

CENSUS_GCP_URL = ("https://www.abs.gov.au/census/find-census-data/datapacks/download/"
                  "2021_GCP_SAL_for_WA_short-header.zip")
SEIFA_SAL_URL = ("https://www.abs.gov.au/statistics/people/people-and-communities/"
                 "socio-economic-indexes-areas-seifa-australia/2021/"
                 "Suburbs%20and%20Localities%2C%20Indexes%2C%20SEIFA%202021.xlsx")
ACARA_PAGE = "https://acara.edu.au/contact-us/acara-data-access"

USER_AGENT = "PerthHomeFinder/1.0 (open-data suburb comparison; GitHub Actions)"

# Public schools entered only by academic selection (no local intake area)
SELECTIVE_SCHOOLS = ["Perth Modern School"]
