"""HTTP helpers: retries, ArcGIS REST paging, Overpass."""
import io
import json
import time

import geopandas as gpd
import requests

from config import USER_AGENT, OVERPASS_URLS

S = requests.Session()
S.headers["User-Agent"] = USER_AGENT


def get(url, params=None, tries=4, timeout=180, **kw):
    last = None
    for i in range(tries):
        try:
            r = S.get(url, params=params, timeout=timeout, **kw)
            r.raise_for_status()
            return r
        except Exception as e:  # noqa: BLE001
            last = e
            print(f"  retry {i + 1}/{tries} {url}: {e}")
            time.sleep(5 * (i + 1))
    raise last


def post(url, data, tries=3, timeout=400):
    last = None
    for i in range(tries):
        try:
            r = S.post(url, data=data, timeout=timeout)
            r.raise_for_status()
            return r
        except Exception as e:  # noqa: BLE001
            last = e
            print(f"  retry {i + 1}/{tries} {url}: {e}")
            time.sleep(15 * (i + 1))
    raise last


def arcgis_layer_info(layer_url):
    return get(layer_url, params={"f": "json"}).json()


def arcgis_query(layer_url, where="1=1", out_fields="*", bbox=None,
                 max_offset=None, page=1000, extra=None):
    """Query an ArcGIS MapServer/FeatureServer layer and return a GeoDataFrame (EPSG:4326)."""
    frames, offset = [], 0
    while True:
        p = {
            "where": where, "outFields": out_fields, "returnGeometry": "true",
            "outSR": 4326, "f": "geojson", "resultOffset": offset,
            "resultRecordCount": page,
        }
        if bbox:
            p.update({
                "geometry": ",".join(str(v) for v in bbox),
                "geometryType": "esriGeometryEnvelope", "inSR": 4326,
                "spatialRel": "esriSpatialRelIntersects",
            })
        if max_offset:
            p["maxAllowableOffset"] = max_offset
            p["geometryPrecision"] = 6
        if extra:
            p.update(extra)
        r = get(layer_url.rstrip("/") + "/query", params=p)
        data = r.json()
        if "error" in data:
            raise RuntimeError(f"ArcGIS error {data['error']}")
        feats = data.get("features", [])
        if feats:
            frames.append(gpd.GeoDataFrame.from_features(feats, crs=4326))
        exceeded = data.get("exceededTransferLimit") or data.get("properties", {}).get("exceededTransferLimit")
        if len(feats) < page and not exceeded:
            break
        if not feats:
            break
        offset += len(feats)
    if not frames:
        return gpd.GeoDataFrame(geometry=[], crs=4326)
    import pandas as pd
    return gpd.GeoDataFrame(pd.concat(frames, ignore_index=True), crs=4326)


def overpass(query):
    last = None
    for url in OVERPASS_URLS:
        try:
            print(f"  overpass via {url}")
            r = post(url, {"data": query}, tries=2)
            return r.json()
        except Exception as e:  # noqa: BLE001
            last = e
    raise last


def download(url, tries=4, timeout=600):
    return io.BytesIO(get(url, tries=tries, timeout=timeout).content)


def save_json(path, obj):
    with open(path, "w") as f:
        json.dump(obj, f, separators=(",", ":"))
