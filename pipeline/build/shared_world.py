"""Export the renderer-independent world from the published USACiv data products."""

import hashlib
import json

from ..core.paths import WEB_DATA
from ..core.store import write_web

REQUIRES = [
    "terrain-grid.json", "sources.json", "cities.json", "districts.json", "infrastructure.json",
    "trade.json", "resources.json", "wonders.json", "lenses.json",
]
PRODUCES = ["world.json"]
# The catalog already runs last; its dependency edge puts this exporter after it.
RUN_LAST = True

MODEL = "usaciv-export"
TERRAIN = ("land", "ocean", "coast", "lake")
WORLD_SOURCES = ("census_boundaries", "natural_earth", "etopo")
CITY_LOCATION = ("census_gazetteer", "cbsa_delineation", *WORLD_SOURCES)
YIELD_UNITS = dict(food="workers", production="workers", gold="USD", science="workers", culture="workers")


def fact(value, *sources):
    return {"value": value, "sources": list(sources) or [MODEL]}


def quantity(amount, unit, *sources):
    return fact(None if amount is None else {"amount": amount, "unit": unit}, *sources)


def load_products(directory):
    return {name.removesuffix(".json"): json.loads((directory / name).read_text()) for name in REQUIRES}


def make_world(data):
    sources = {}
    for entry in data["sources"]:
        dates = [file["retrieved"][:10] for file in entry["files"] if file.get("retrieved")]
        sid = entry["id"]
        sources[sid] = {"sourceId": sid, "date": max(dates, default=None), "title": entry["title"],
                        "vintage": entry.get("vintage")}
    sources[MODEL] = {"sourceId": MODEL, "date": None, "title": "USACiv shared-world export",
                      "vintage": "world schema version 1"}
    result = {
        "schemaVersion": 1, "sources": sources,
        "grid": fact({"layout": "pointy-top-axial", "radiusKm": data["terrain-grid"]["grid"]["radius"]}),
        "tiles": {}, "cities": {}, "districts": {}, "buildings": {}, "units": {},
        "routes": {}, "resources": {}, "wonders": {}, "overlays": {}, "quests": {}, "events": [],
    }

    grid = data["terrain-grid"]
    cols, rows = grid["grid"]["cols"], grid["grid"]["rows"]
    tile_ids = []
    cover_keys = {row["id"]: row["key"] for row in grid["tables"]["cover"]}
    for index in range(cols * rows):
        r, col = divmod(index, cols)
        q = col - r // 2
        tid = f"hex:{q}:{r}"
        tile_ids.append(tid)
        elev, water = grid["elev"][index], grid["water"][index]
        # The imported legacy snapshot predates masks. Its ambiguous sentinel values are
        # conservatively unknown; with masks a measured zero or -4000 survives unchanged.
        elevation_mask = grid.get("elevation_sampled")
        sampled = elevation_mask[index] if elevation_mask is not None else elev != (0 if water == 0 else -4000)
        cover_mask = grid.get("cover_sampled")
        cover = grid["cover"][index]
        has_cover = cover_mask[index] if cover_mask is not None else cover != 0
        result["tiles"][tid] = {
            "axial": fact({"q": q, "r": r}),
            "terrain": fact(TERRAIN[water], *WORLD_SOURCES),
            "elevationM": fact(elev if sampled else None, "etopo"),
            "yields": {},  # No measured per-hex economic yields in these inputs.
            "attributes": {
                "landCover": fact(cover_keys[cover] if has_cover else None, "nlcd"),
                "landCoverPercent": fact(
                    {k: col[index] for k, col in grid["pct"].items()} if has_cover else None, "nlcd"
                ),
                "reliefClass": fact(grid["relief"][index] if sampled and water == 0 else None, "etopo"),
            },
        }

    def tile(index):
        if index is None or index == -1:
            return None
        if not 0 <= index < len(tile_ids):
            raise ValueError(f"cell index {index} outside terrain grid")
        return tile_ids[index]

    def located(row, *sids):
        return {"name": fact(row["name"], *sids),
                "tile": fact(tile(row["cell"]), *sids, *WORLD_SOURCES)}

    for city in data["cities"]:
        cid = city["id"]
        result["cities"][cid] = {
            "name": fact(city["name"], "census_gazetteer", MODEL),
            "tile": fact(tile(city["cell"]), *CITY_LOCATION, "acs_1yr"),
            "population": fact(city.get("population"), "acs_1yr"),
            "yields": {
                key: quantity(city["yields"].get(key), unit,
                              *("bea_gdp", "cbsa_delineation", "acs_5yr") if key == "gold" else ("acs_1yr",))
                for key, unit in YIELD_UNITS.items()
            },
        }

    district_data = data["districts"]
    district_names = {row["id"]: row["name"] for row in district_data["catalog"]}
    for cid, city in district_data["cities"].items():
        if cid not in result["cities"]:
            continue
        for district in city["districts"]:
            kind = district["id"]
            ds = ("bls_qcew", "ipeds", "cbsa_delineation", *WORLD_SOURCES)
            result["districts"][f"{cid}:{kind}"] = {
                "name": fact(district_names[kind]), "tile": fact(None, *ds),
                "city": fact(cid, *ds), "kind": fact(kind, *ds),
                "attributes": {k: fact(district.get(k), *ds) for k in ("emp", "lq", "lower_bound")},
            }

    for group, kind, sid in (("airports", "airport", "faa_airports"), ("ports", "port", "usace_ports")):
        for row in data["infrastructure"][group]:
            cid = row.get("cbsa")
            result["buildings"][f"{kind}:{row['id']}"] = {
                **located(row, sid), "kind": fact(kind, sid),
                "city": fact(cid if cid in result["cities"] else None, sid, "cbsa_delineation", *WORLD_SOURCES),
                "district": fact(None, sid),
            }

    trade = data["trade"]
    zones = {zone["id"]: zone for zone in trade["zones"]}
    for row in trade["routes"]:
        a, b = row["a"], row["b"]
        path = row["path"]
        result["routes"][f"freight:{a}:{b}"] = {
            "kind": fact("freight-flow", "faf5"),
            "fromTile": fact(tile(zones[a]["anchor"]["cell"]), "faf5", *CITY_LOCATION),
            "toTile": fact(tile(zones[b]["anchor"]["cell"]), "faf5", *CITY_LOCATION),
            "path": fact([tile(p) for p in path] if path else None, "faf5", MODEL, *CITY_LOCATION),
            "attributes": {"pathNote": fact(trade["path_note"]),
                           "valueMusd": fact(row["value_musd"], "faf5")},
        }

    resources = data["resources"]
    units = {row["id"]: row["unit"] for row in resources["types"]}
    for row in resources["items"]:
        kind = row["type"]
        sid = {"coal_mine": "eia_coal", "oil": "eia_shale_plays", "gas": "eia_shale_plays"}.get(
            kind, "eia_860m" if units[kind] == "MW" else "msha_mines"
        )
        identity = json.dumps([row["name"], row["x"], row["y"]], ensure_ascii=False)
        rid = f"{kind}:{hashlib.sha256(identity.encode()).hexdigest()[:16]}"
        if rid in result["resources"]:
            raise ValueError(f"duplicate resource identity: {identity}")
        result["resources"][rid] = {
            **located(row, sid), "kind": fact(kind, sid), "quantity": quantity(row["value"], units[kind], sid),
        }

    for row in data["wonders"]["wonders"]:
        sids = {"national_park": ("nps_boundaries", "nps_visits"), "park_unit": ("nps_boundaries",),
                "research_university": ("ipeds", "herd"), "landmark": ("nhl_landmarks",)}[row["rule"]]
        result["wonders"][row["id"]] = {
            **located(row, *sids), "kind": fact(row["kind"], *sids),
            "footprint": fact([tile(p) for p in row["cells"]] if row["cells"] else None, *sids, *WORLD_SOURCES),
            "attributes": {"metrics": fact(row["metrics"], *sids)},
        }

    for lens in data["lenses"]["lenses"]:
        sid = lens["source"]
        result["overlays"][lens["id"]] = {
            "name": fact(lens["name"]), "kind": fact("lens"),
            "unit": fact(lens.get("unit")),
            "values": fact(dict(zip(tile_ids, lens["values"], strict=True)), sid, *WORLD_SOURCES),
        }
    return result


def build():
    write_web("world.json", make_world(load_products(WEB_DATA)))
