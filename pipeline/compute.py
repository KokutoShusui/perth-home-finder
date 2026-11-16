"""Turns raw layers into per-suburb metrics, measured from every residential mesh block
(so each suburb's score reflects where its homes actually are, not its centre point)."""
import geopandas as gpd
import numpy as np
import pandas as pd
from scipy.spatial import cKDTree

import config as C


def wmedian(values, weights):
    v, w = np.asarray(values, float), np.asarray(weights, float)
    ok = np.isfinite(v) & np.isfinite(w)
    if not ok.any():
        return np.nan
    v, w = v[ok], w[ok]
    o = np.argsort(v)
    cw = np.cumsum(w[o])
    return float(v[o][np.searchsorted(cw, cw[-1] / 2)])


def wmean(values, weights):
    v, w = np.asarray(values, float), np.asarray(weights, float)
    ok = np.isfinite(v)
    return float(np.average(v[ok], weights=w[ok])) if ok.any() else np.nan


def densify(gdf_m, step=20.0):
    """Points every `step` metres along lines/polygon edges (metric CRS)."""
    pts = []
    for g in gdf_m.geometry:
        if g is None or g.is_empty:
            continue
        geoms = getattr(g, "geoms", [g])
        for part in geoms:
            line = part.exterior if part.geom_type == "Polygon" else part
            n = max(2, int(line.length // step) + 1)
            d = np.linspace(0, line.length, n)
            pts.extend((p.x, p.y) for p in (line.interpolate(x) for x in d))
    return np.array(pts) if pts else np.empty((0, 2))


class Homes:
    """Residential mesh-block centroids, weighted by area, tagged with suburb."""

    def __init__(self, mb, sal):
        mbm = mb.to_crs(C.METRIC_CRS)
        mbm["area"] = mbm.area
        cent = mbm.copy()
        cent["geometry"] = mbm.representative_point()
        salm = sal.to_crs(C.METRIC_CRS)[["sal_code", "geometry"]]
        cent = gpd.sjoin(cent, salm, how="inner", predicate="within").drop(columns="index_right")
        self.all = cent
        res = cent[cent["category"].str.lower().str.startswith("resid")].reset_index(drop=True)
        self.res = res
        self.xy = np.c_[res.geometry.x, res.geometry.y]
        self.w = res["area"].to_numpy()
        self.sal = res["sal_code"].to_numpy()
        self.metrics = {}
        self.parks = mbm[mbm["category"].str.lower().str.startswith("park")]

    # -- per-home measures
    def nearest(self, key, pts_xy):
        if len(pts_xy) == 0:
            self.metrics[key] = np.full(len(self.xy), np.nan)
            return self.metrics[key]
        d, _ = cKDTree(pts_xy).query(self.xy, k=1)
        self.metrics[key] = d
        return d

    def nearest_idx(self, pts_xy):
        d, i = cKDTree(pts_xy).query(self.xy, k=1)
        return d, i

    def count_within(self, key, pts_xy, r):
        if len(pts_xy) == 0:
            self.metrics[key] = np.zeros(len(self.xy))
            return self.metrics[key]
        self.metrics[key] = cKDTree(pts_xy).query_ball_point(self.xy, r, return_length=True).astype(float)
        return self.metrics[key]

    def inside(self, key, polys):
        flag = np.zeros(len(self.xy))
        if polys is not None and len(polys):
            pm = polys.to_crs(C.METRIC_CRS)
            pm = pm[pm.geometry.notna() & ~pm.geometry.is_empty]
            pm["geometry"] = pm.geometry.buffer(0)
            hit = gpd.sjoin(self.res[["geometry"]], pm[["geometry"]], how="inner", predicate="within")
            flag[np.unique(hit.index.to_numpy())] = 1.0
        self.metrics[key] = flag
        return flag

    # -- aggregate to suburbs
    def aggregate(self, specs):
        """specs: {out_name: (metric_key, 'median'|'mean'|'share<X'|'share>X')}"""
        df = pd.DataFrame({"sal_code": self.sal, "w": self.w})
        for k, v in self.metrics.items():
            df[k] = v
        out = {}
        for sal_code, g in df.groupby("sal_code"):
            row = {}
            for name, (key, how) in specs.items():
                if key not in g:
                    continue
                v, w = g[key].to_numpy(), g["w"].to_numpy()
                if how == "median":
                    row[name] = wmedian(v, w)
                elif how == "mean":
                    row[name] = wmean(v, w)
                elif how.startswith("share<"):
                    row[name] = wmean((v < float(how[6:])).astype(float), w)
                elif how.startswith("share>"):
                    row[name] = wmean((v > float(how[6:])).astype(float), w)
            out[sal_code] = row
        return pd.DataFrame.from_dict(out, orient="index").rename_axis("sal_code").reset_index()


def to_xy(gdf):
    if gdf is None or len(gdf) == 0:
        return np.empty((0, 2))
    g = gdf.to_crs(C.METRIC_CRS)
    g = g[g.geometry.notna()]
    return np.c_[g.geometry.centroid.x, g.geometry.centroid.y]


def noise_index(m):
    """Combine distances (metres) into a 0-1.5 traffic/activity noise exposure score per home."""
    def band(d, steps):
        s = np.zeros_like(d)
        for dist, val in steps:
            s = np.where((d < dist) & (s < val), val, s)
        return s
    big = np.full(len(next(iter(m.values()))), 1e9)
    g = lambda k: np.nan_to_num(m.get(k, big), nan=1e9)  # noqa: E731
    idx = (band(g("d_road_major"), [(300, 0.3), (200, 0.6), (100, 1.0)])
           + band(g("d_road_primary"), [(200, 0.2), (100, 0.5), (50, 0.9)])
           + band(g("d_road_secondary"), [(80, 0.25), (40, 0.5)])
           + band(g("d_rail"), [(150, 0.35), (80, 0.7)])
           + band(g("d_mall"), [(150, 0.35)])
           + band(g("d_industrial"), [(200, 0.35)])
           + band(g("d_nightlife"), [(100, 0.25)])
           + band(g("d_school_any"), [(100, 0.15)]))
    return np.minimum(idx, 1.5)
