"""Official SCSA 'highest performing students in Year 12 ATAR courses' tally, matched to ACARA schools.

SCSA stopped publishing median ATAR in 2022 (TISC no longer calculates it), so this is the most
recent official, all-sector measure of top-end ATAR results. The counts in scsa_top_courses.json
were tallied from the 2025 PDF (SCSA blocks automated downloads from GitHub's servers).
"""
import json, os, re

HERE = os.path.dirname(__file__)
ALIASES = {"cbc fremantle": "christian brothers college"}


def norm(s):
    s = (s or "").lower().replace("’", "'").replace("'", "").replace("&", "and")
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def load():
    return json.load(open(os.path.join(HERE, "scsa_top_courses.json")))


def match(records):
    """records: list of dicts with name/type. Returns {record index: count} for secondary/combined schools."""
    top = load()
    idx = {}
    for i, r in enumerate(records):
        if "primary" == (r.get("type") or "").lower():
            continue
        idx.setdefault(norm(r["name"]), []).append(i)
    out = {}
    for name, c in top["counts"].items():
        k = ALIASES.get(norm(name), norm(name))
        hits = idx.get(k) or [i for kk, v in idx.items() for i in v
                              if kk.startswith(k + " ") or k.startswith(kk + " ")]
        for i in hits[:1]:
            out[i] = c
    return out, top
