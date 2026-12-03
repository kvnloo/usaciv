"""Compact public-data input for the 2026–2050 campaign (no forecasts in this file)."""

from __future__ import annotations

import hashlib
import json
from collections import defaultdict

from ..core.hexgrid import HexGrid
from ..core.paths import WEB_DATA
from ..core.store import load_interim_payload, write_web
from .disasters import _map_counties

REQUIRES = ["world.json", "counties.json", "states.json", "cities.json", "bea_gdp", "pep_population",
            "eia_860m", "fema_declarations", "noaa_replay"]
PRODUCES = ["campaign.json"]


def compile_campaign(world, counties, states, cities, bea, pep, eia, fema, noaa):
    # simgrammar: budget-treasury, taxation, immigration-attractiveness, power-grid.
    fields = ("geoid", "state", "population", "income", "cbsa", "cell")
    ix = [counties["columns"].index(key) for key in fields]
    groups = defaultdict(list)
    by_state = {s["abbr"]: s for s in states}
    metros = {c["id"]: c for c in cities if c["metro"]}
    for row in counties["rows"]:
        g, st, pop, income, metro, cell = (row[i] for i in ix)
        s = by_state[st]
        labor = metros.get(metro, s)
        if labor.get("employed") is None or not labor.get("population"):
            labor = s
        groups[st].append({
            "id": g, "cell": cell, "pop": pop, "income": income or s["median_income"],
            "jobs": labor["employed"] / labor["population"],
            "gdp": bea["counties"].get(g, {}).get("1"),
        })
    # BEA sometimes reports a city and adjacent county as a combined area (not separate FIPS).
    # Allocate reported state GDP not already assigned to counties over missing rows only.
    estimated = 0
    county_rows = []
    # Abstract transmission ties between state pools that touch on the land grid.
    grid = HexGrid(**world["grid"])
    neighbors = defaultdict(set)
    owner = world["owner"]
    postal = [s["abbr"] for s in world["states"]]
    for i, a in enumerate(owner):
        if a < 0 or world["water"][i]:
            continue
        for j in grid.neighbours(i):
            b = owner[j]
            if b >= 0 and a != b and not world["water"][j]:
                neighbors[postal[a]].add(postal[b])
    state_rows = {}
    years = len(pep["years"]) - 1
    for st, rows in sorted(groups.items()):
        s = by_state[st]
        fips = s["fips"]
        missing = [c for c in rows if c["gdp"] is None]
        if missing:
            total = bea["states"][fips]["1"]
            residual = max(0, total - sum(c["gdp"] or 0 for c in rows))
            weight = sum(c["pop"] * c["income"] for c in missing)
            for c in missing:
                c["gdp"] = round(residual * c["pop"] * c["income"] / weight) if weight else 0
            estimated += len(missing)
        mig = pep["migration"][fips]
        state_rows[st] = {
            "name": s["name"],
            "neighbors": sorted(neighbors[st].intersection(groups)),
            "mw": eia["grid_mw"].get(st, {}),
            "domestic": round(sum(mig["domestic"]) / years),
            "international": round(sum(mig["international"]) / years),
        }
        county_rows.extend([[c["id"], st, c["cell"], c["pop"], c["gdp"], c["income"], round(c["jobs"], 5)]
                            for c in rows])

    # simgrammar: random-disasters, crisis-countdown. Keep complete overlapping calendar years.
    first = max(int(fema["window_start"][:4]), noaa["years"][0])
    last = min(int(fema["as_of"][:4]) - 1, noaa["years"][1])
    history = {str(y): {"noaa": [], "fema": []} for y in range(first, last + 1)}
    for event in noaa["events"]:
        y = event["begin"][:4]
        if y in history:
            history[y]["noaa"].append({k: event[k] for k in ("name", "begin", "cost_usd")})
    on_map = {r[0] for r in county_rows}
    for num, d in sorted(fema["disasters"].items(), key=lambda item: int(item[0])):
        y = d["date"][:4]
        if y not in history or d["state"] not in groups:
            continue
        mapped = sorted(_map_counties(d["counties"], fema["ct_crosswalk"], on_map))
        history[y]["fema"].append({
            "id": int(num), "title": d["title"].title(), "date": d["date"], "state": d["state"],
            "counties": mapped, "statewide": d["statewide"],
        })
    result = {
        "version": 1,
        "vintage": {"counties": counties["vintage"], **{k: d["vintage"] for k, d in
                    [("bea", bea), ("pep", pep), ("eia", eia), ("fema", fema), ("noaa", noaa)]}},
        "estimated_gdp_counties": estimated,
        "county_columns": ["id", "state", "cell", "pop", "gdp", "income", "jobs"],
        "counties": county_rows, "states": state_rows, "history": history,
    }
    result["id"] = hashlib.sha256(json.dumps(result, sort_keys=True).encode()).hexdigest()[:16]
    return result


def build():
    def web(name):
        return json.loads((WEB_DATA / f"{name}.json").read_text())

    def interim(name):
        p = load_interim_payload(name)
        return {"vintage": p["vintage"], **p["data"]}

    write_web("campaign.json", compile_campaign(
        web("world"), web("counties"), web("states"), web("cities"), interim("bea_gdp"),
        interim("pep_population"), interim("eia_860m"), interim("fema_declarations"),
        interim("noaa_replay"),
    ))


def check(web_dir):
    path = web_dir / "campaign.json"
    if not path.exists():
        return [("NOTE", "campaign.json not built (optional; run: uv run python -m pipeline build campaign --deps)")]
    doc = json.loads(path.read_text())
    rows, history = doc["counties"], doc["history"]
    ids = {r[0] for r in rows}
    world = json.loads((web_dir / "world.json").read_text())
    if (doc["version"] != 1 or len(rows) != len(ids)
            or ids != {c["geoid"] for c in world["counties"]}
            or any(r[1] not in doc["states"] or not 0 <= r[2] < len(world["owner"])
                   or any(v < 0 for v in r[3:]) for r in rows)
            or len(history) < 24
            or any(e["state"] not in doc["states"] or not set(e["counties"]) <= ids
                   for year in history.values() for e in year["fema"])):
        return [("FAIL", "campaign.json: invalid counties or replay years")]
    return [("PASS", f"campaign.json: {len(rows)} county baselines, {len(history)} historical years")]
