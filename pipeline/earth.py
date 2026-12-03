"""Earth: the rest of the world around every edition (docs/EARTH.md).

    uv run python -m pipeline.earth            # rebuild web/data/earth/ from the editions' own files
    uv run python -m pipeline.earth --check    # say whether web/data/earth/ is up to date, and change nothing

Each edition is a map of its own, with its own projection and hex lattice, and its page draws that map exactly. This
step makes what the page draws around it:

* A **chart** is a hex lattice with the land of one or more editions on it, and every edition has one of its own.
  Editions that share a land border (JOINED) are on each other's charts: an edition's chart is its own lattice, grown
  to hold the others, whose hexes are looked up again at the centre of each hex of that lattice. The edition's own
  hexes are kept exactly as they are, so its page can draw its own map over them. An edition joined to no other is
  a chart by itself, drawn from its own world.json.
* The **plane** is one equirectangular world in km. Each chart sits on it where its land is.
* A **scene** is what one edition's page draws: its own chart, and one chart for every other group of editions.
* The **lands** around the charts come from the world's outlines: as outlines in a chart's own projection near its
  land (`near`), and as coarse hexes on the plane for the rest of the world (`far`).

Only the editions' published files are read (world.json, cities.json, nation.json, their manifests) and
world-outlines.json, so the step needs no raw inputs and no network. Standard library only; the output depends only
on those files.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path

from .core.geo import R_EARTH_KM
from .core.hexgrid import SQRT3, HexGrid
from .core.paths import WEB
from .core.projections import CappedAlbers, Equirectangular, MapFrame
from .core.projections import frame as edition_frame
from .core.projections import projection as edition_projection
from .core.store import atomic_write_text

DATA = WEB / "data"
OUT = DATA / "earth"
VERSION = 2

#: Editions that share a land border: each one's chart holds the others. The first is the one drawn in full on the
#: page of an edition outside the group (Malaysia's page shows North America from the U.S. chart).
JOINED = [
    {"id": "na", "name": "North America", "editions": ["us", "ca"]},
]
#: An edition whose Albers projection is continued conformally north of this latitude on its chart
#: (core.projections.CappedAlbers), so the Arctic of an edition joined to it keeps its shape.
LAT_CAP = {"us": 49.5}
#: Sea and neighbouring land kept around a joined edition's own land, km.
JOIN_MARGIN_KM = 300.0
#: A joined chart says where each of its points is on a joined edition's own map, at the nodes of a square grid this
#: far apart (km); the page reads between them. The projections bend by about a km over that distance.
LINK_STEP_KM = 200.0
#: The plane: equirectangular, true to scale along this parallel, centred on Greenwich, between these latitudes.
PLANE_LAT_TS = 38.0
PLANE_LAT_MIN, PLANE_LAT_MAX = -60.0, 84.0
PLANE_PAD_KM = 500.0
#: Lands near a chart are drawn as outlines in the chart's own projection, up to this far from an edition's land
#: (the browser fades them out before that: web/js/earth/fog.js).
NEAR_KM = 2200.0
#: The rest of the world is drawn as hexes of this radius on the plane. One appears at FAR_FROM_KM from every
#: edition's land (as the crow flies) and is at full strength at FAR_FULL_KM; it also keeps clear of where the charts
#: and their near lands are drawn on the plane.
FAR_RADIUS_KM = 75.0
FAR_FROM_KM, FAR_FULL_KM = 2000.0, 3600.0
FAR_CLEAR_KM, FAR_CLEAR_FULL_KM = 1800.0, 2800.0
#: An outline segment longer than this many degrees gets points in between, so it bends with the projection.
DENSIFY_DEG = 1.5
#: A near land smaller than this is left out: the world's outlines keep islets as two or three points, which would
#: draw as specks and stray lines beside hexes a few km across.
NEAR_MIN_KM2 = 120.0

PCT_KEYS = ("forest", "crop", "pasture", "grass", "shrub", "wetland", "developed")
CELL_KEYS = ("elev", "elev_max", "water", "relief", "cover")
WATER = -1  # a hex's owner where it is sea (-2: land no edition owns)
OCEAN, COAST = 1, 2
OCEAN_DEPTH_M = -4000  # as the editions write a sea hex with no depth samples


def smoothstep(a: float, b: float, x: float) -> float:
    t = max(0.0, min(1.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


# --- the editions -----------------------------------------------------------------------------------------------------


@dataclass
class Edition:
    id: str
    name: str
    emblem: str
    manifest: dict
    world: dict
    cities: list
    year: int | None
    grid: HexGrid
    frame: MapFrame

    def centre(self, cell: int) -> tuple[float, float]:
        return self.grid.center(*self.grid.col_row(cell))


def inputs(data: Path = DATA) -> list[Path]:
    """The files the output is built from, in a fixed order."""
    index = read_json(data / "editions.json")
    files = [data / "editions.json", data / "world-outlines.json"]
    for entry in index["editions"]:
        folder = data / entry["id"]
        files += [folder / "edition.json", folder / "world.json", folder / "cities.json", folder / "nation.json"]
    return files


def fingerprint(data: Path = DATA) -> dict:
    """{path relative to web/data: sha256} of every input, and of this step's own version."""
    return {"version": VERSION, **{p.relative_to(data).as_posix(): sha256(p) for p in inputs(data)}}


def load_editions(data: Path = DATA) -> list[Edition]:
    out = []
    for entry in read_json(data / "editions.json")["editions"]:
        folder = data / entry["id"]
        manifest = read_json(folder / "edition.json")
        spec = manifest.get("projection")
        if not spec:
            print(f"  ! {entry['id']}: its manifest declares no projection, so it is left off the map")
            continue
        world = read_json(folder / "world.json")
        nation = read_json(folder / "nation.json")
        out.append(Edition(
            id=entry["id"], name=entry["name"], emblem=entry.get("emblem", ""), manifest=manifest, world=world,
            cities=read_json(folder / "cities.json"), year=nation.get("year"),
            grid=HexGrid(world["grid"]["radius"], world["grid"]["cols"], world["grid"]["rows"]), frame=edition_frame(spec),
        ))
    return out


# --- charts -----------------------------------------------------------------------------------------------------------


@dataclass
class Chart:
    id: str  # its edition's id: the chart is that edition's own lattice
    name: str
    group: str  # the JOINED group it shows, or its edition's id
    editions: list[Edition]
    grid: HexGrid
    frame: MapFrame
    width: float
    height: float
    owner: list[int]
    states: list[dict]
    regions: dict  # edition id -> (first state, count)
    cities: list[dict]
    world: dict | None = None  # a joined chart's own world.json; None: the chart is its edition's world.json
    src: dict | None = None  # a joined chart: where each hex comes from
    to: dict | None = None  # a joined chart: its points on each joined edition's own map (links())
    offset: tuple[float, float] = (0.0, 0.0)  # where its edition's own map begins on the chart, km
    x: float = 0.0  # where the chart's top-left corner is on the plane
    y: float = 0.0
    notes: list[str] = field(default_factory=list)

    def centre(self, cell: int) -> tuple[float, float]:
        return self.grid.center(*self.grid.col_row(cell))


def slim_city(ed: Edition, city: dict, x: float, y: float, cell: int) -> dict:
    """What Earth shows of a city: where it is, whose it is, its names and how many people live there."""
    return {
        "id": city["id"], "ed": ed.id, "name": city["name"], "full": city.get("full") or city["name"],
        "states": city.get("states") or [], "metro": bool(city.get("metro")), "capital": bool(city.get("capital")),
        "x": round(x, 1), "y": round(y, 1), "cell": cell, "population": int(round(city["population"])),
    }


def own_chart(ed: Edition) -> Chart:
    """An edition as a chart by itself: its own lattice and its own world.json."""
    states = [{**s, "nation": ed.id} for s in ed.world["states"]]
    cities = [slim_city(ed, c, c["x"], c["y"], c["cell"]) for c in ed.cities if c.get("cell") is not None]
    return Chart(
        id=ed.id, name=ed.name, group=ed.id, editions=[ed], grid=ed.grid, frame=ed.frame, width=ed.world["width"],
        height=ed.world["height"], owner=ed.world["owner"], states=states, regions={ed.id: (0, len(states))},
        cities=cities,
    )


def joined_chart(cfg: dict, eds: list[Edition], lat_cap: float | None = None) -> Chart:
    """The first edition's chart: its own lattice with the others on it (see the module docstring)."""
    base, others = eds[0], eds[1:]
    spec = base.manifest["projection"]
    proj = edition_projection(spec)
    if lat_cap is not None:
        if spec["kind"] != "albers":
            raise SystemExit(f"{cfg['id']}: a latitude cap needs an Albers edition, {base.id} is {spec['kind']}")
        proj = CappedAlbers(spec["lat_1"], spec["lat_2"], spec["lat_0"], spec["lon_0"], lat_cap)
    base_frame = MapFrame(proj, float(spec["west_km"]), float(spec["north_km"]))
    radius = base.grid.radius
    step_x, step_y = SQRT3 * radius, 1.5 * radius

    # The extent: the base edition's whole map, and the land of each joined edition with a margin around it.
    x0, y0, x1, y1 = 0.0, 0.0, float(base.world["width"]), float(base.world["height"])
    for ed in others:
        if ed.grid.radius != radius:
            print(f"  ! {ed.id}: {ed.grid.radius:g} km hexes are redrawn as {base.id}'s {radius:g} km hexes")
        for i, o in enumerate(ed.world["owner"]):
            if o < 0:
                continue
            x, y = base_frame.to_map(*ed.frame.to_lonlat(*ed.centre(i)))
            x0, y0 = min(x0, x - JOIN_MARGIN_KM), min(y0, y - JOIN_MARGIN_KM)
            x1, y1 = max(x1, x + JOIN_MARGIN_KM), max(y1, y + JOIN_MARGIN_KM)
    add_cols = math.ceil(-x0 / step_x)
    add_rows = math.ceil(-y0 / step_y)
    add_rows += add_rows % 2  # an even number of new rows on top keeps odd rows odd, so the base hexes stay put
    dx, dy = add_cols * step_x, add_rows * step_y
    width, height = round(dx + x1, 1), round(dy + y1, 1)
    grid = HexGrid(radius, max(add_cols + base.grid.cols, math.ceil(width / step_x) + 1),
                   max(add_rows + base.grid.rows, math.ceil(height / step_y) + 1))
    frame = base_frame.shifted(dx, dy)

    # The regions of every edition in one list; a hex's owner is an index into it.
    states, regions, first = [], {}, {}
    for ed in eds:
        first[ed.id] = len(states)
        regions[ed.id] = (len(states), len(ed.world["states"]))
        states += [{**s, "nation": ed.id} for s in ed.world["states"]]

    n = grid.size
    owner = [WATER] * n
    cells = {k: [0] * n for k in CELL_KEYS}
    pct = {k: [0] * n for k in PCT_KEYS}
    src_ed = [-1] * n
    src_cell = [-1] * n

    def take(i: int, k: int, j: int) -> None:
        ed = eds[k]
        o = ed.world["owner"][j]
        owner[i] = first[ed.id] + o if o >= 0 else o
        for key in CELL_KEYS:
            values = ed.world.get(key)
            cells[key][i] = values[j] if values else 0
        for key in PCT_KEYS:
            values = (ed.world.get("pct") or {}).get(key)
            pct[key][i] = values[j] if values else 0
        src_ed[i], src_cell[i] = k, j

    def sample(ed: Edition, lon: float, lat: float) -> int:
        return ed.grid.cell_at(*ed.frame.to_map(lon, lat))

    bearings = [math.radians(60 * k - 30) for k in range(6)]
    ring = [(math.cos(b) * radius * 0.6, math.sin(b) * radius * 0.6) for b in bearings]
    base_owner, base_water = base.world["owner"], base.world["water"]
    counts = Counter()
    for i in range(n):
        col, row = grid.col_row(i)
        bc, br = col - add_cols, row - add_rows
        j = base.grid.index(bc, br) if 0 <= bc < base.grid.cols and 0 <= br < base.grid.rows else -1
        if j >= 0 and base_owner[j] >= 0:  # the base edition's own land, hex for hex
            take(i, 0, j)
            counts["base land"] += 1
            continue
        cx, cy = grid.center(col, row)
        lon, lat = frame.to_lonlat(cx, cy)
        # What each joined edition's map has at this hex's centre: (edition, its hex), the first that covers it.
        there = next(((k, c) for k, c in ((k, sample(ed, lon, lat)) for k, ed in enumerate(others, 1)) if c >= 0), None)
        if there and eds[there[0]].world["owner"][there[1]] >= 0:  # a joined edition's own land
            take(i, *there)
            counts["joined land"] += 1
            continue
        if j < 0:  # outside the base map: the joined edition's sea and neighbours, or open sea where no map reaches
            if there:
                take(i, *there)
                counts["joined sea and neighbours"] += 1
            else:
                cells["elev"][i], cells["water"][i] = OCEAN_DEPTH_M, OCEAN
                counts["open sea"] += 1
            continue
        if not base_water[j]:
            # Land the base edition does not own. Two lattices never agree on every hex of a shared border: this hex
            # is the neighbour's when the neighbour owns the ground near its centre.
            claims = []
            for ox, oy in ring:
                plon, plat = frame.to_lonlat(cx + ox, cy + oy)
                for k, ed in enumerate(others, 1):
                    c = sample(ed, plon, plat)
                    if c >= 0 and ed.world["owner"][c] >= 0:
                        claims.append((k, ed.world["owner"][c], c))
            if claims:
                (k, o), _ = Counter((k, o) for k, o, _ in claims).most_common(1)[0]
                take(i, k, next(c for kk, oo, c in claims if (kk, oo) == (k, o)))
                counts["border hexes given to a joined edition"] += 1
                continue
            # No ground of the neighbour's near it, and the neighbour's map has water here (a lake or an inlet of its
            # own that the base edition's coarser view of its neighbours missed): water.
            if there and eds[there[0]].world["water"][there[1]]:
                take(i, *there)
                counts["joined water inside the base map"] += 1
                continue
        take(i, 0, j)
        counts["base sea and neighbours"] += 1

    # Sea beside land is coast, whichever map each of the two came from.
    water = cells["water"]
    for i in range(n):
        if water[i] == OCEAN and any(not water[m] for m in grid.neighbours(i)):
            water[i] = COAST

    def to_chart(k: int, x: float, y: float) -> tuple[float, float]:
        if k == 0:
            return x + dx, y + dy
        return frame.to_map(*eds[k].frame.to_lonlat(x, y))

    # Rivers: each edition's, where the chart's hexes are that edition's (two editions draw a shared river twice).
    rivers = []
    for k, ed in enumerate(eds):
        for river in ed.world.get("rivers") or []:
            run: list[float] = []
            pts = river["pts"]
            for a in range(0, len(pts), 2):
                x, y = to_chart(k, pts[a], pts[a + 1])
                c = grid.cell_at(x, y)
                if c >= 0 and src_ed[c] == k:
                    run += [round(x, 1), round(y, 1)]
                    continue
                if len(run) >= 4:
                    rivers.append({"name": river["name"], "rank": river["rank"], "pts": run})
                run = []
            if len(run) >= 4:
                rivers.append({"name": river["name"], "rank": river["rank"], "pts": run})

    # Cities. The base edition's keep their hexes. A joined edition's city takes the hex at its true position when
    # that hex is its own country's and free, else the nearest such hex (its own region's first), up to three hexes away.
    cities, taken = [], set()
    for c in base.cities:
        if c.get("cell") is None:
            continue
        col, row = base.grid.col_row(c["cell"])
        cell = grid.index(col + add_cols, row + add_rows)
        taken.add(cell)
        cities.append(slim_city(base, c, c["x"] + dx, c["y"] + dy, cell))
    moved = Counter()
    for k, ed in enumerate(others, 1):
        lo, count = regions[ed.id]
        for c in ed.cities:  # largest first: the bigger city keeps the hex two share
            if c.get("cell") is None:
                continue
            x, y = to_chart(k, c["x"], c["y"])
            region = lo + ed.world["owner"][c["cell"]]
            cell, rings = settle(grid, owner, x, y, lambda o: lo <= o < lo + count, region, taken)
            if cell < 0:
                print(f"  ! {ed.id}: no hex for {c['name']}; it is left off the map")
                continue
            moved[rings] += 1
            taken.add(cell)
            cities.append(slim_city(ed, c, x, y, cell))
    cities.sort(key=lambda c: (-c["population"], c["ed"], c["id"]))

    tables = {key: [{f: t[f] for f in ("id", "key", "name", "color") if f in t} for t in base.world["tables"][key]]
              for key in ("water", "relief", "cover")}
    to = {ed.id: links(frame, ed.frame, width, height) for ed in others}
    world = {
        "version": 2, "grid": grid.to_dict(), "width": width, "height": height, "margin": 0,
        "owner": owner, **cells, "pct": pct, "tables": tables,
        "states": states, "rivers": rivers,
    }
    if spec["kind"] == "albers":
        # The lattice's projection as web/js/render/art/terrain.js reads it, which knows only the U.S. Albers: the art
        # that follows geography (mesas, section-line fields) then lands where it does on that edition's own map.
        world["projection"] = {"min_x": frame.west_km, "max_y": frame.north_km, "margin": 0}
    notes = [f"{v} {k}" for k, v in sorted(counts.items())]
    notes.append("cities of joined editions by hexes moved: " + ", ".join(f"{k}: {v}" for k, v in sorted(moved.items())))
    return Chart(
        id=base.id, name=cfg["name"], group=cfg["id"], editions=eds, grid=grid, frame=frame, width=width, height=height,
        owner=owner, states=states, regions=regions, cities=cities, world=world,
        src={"editions": [ed.id for ed in eds], "edition": src_ed, "cell": src_cell}, to=to,
        offset=(round(dx, 4), round(dy, 4)), notes=notes,
    )


def links(chart: MapFrame, own: MapFrame, width: float, height: float, step: float = LINK_STEP_KM) -> dict:
    """Where the nodes of a square grid over a chart are on an edition's own map: {step, cols, rows, pts: [x, y, …]},
    row by row from the chart's top-left corner, in the edition's own km. The page of one edition opens another's at
    the same place with it (web/js/earth/around.js arrival())."""
    cols, rows = math.ceil(width / step) + 1, math.ceil(height / step) + 1
    pts: list[float] = []
    for r in range(rows):
        for c in range(cols):
            x, y = own.to_map(*chart.to_lonlat(c * step, r * step))
            pts += [round(x, 1), round(y, 1)]
    return {"step": step, "cols": cols, "rows": rows, "pts": pts}


def settle(grid: HexGrid, owner: list[int], x: float, y: float, mine, region: int, taken: set, rings: int = 3):
    """(cell, rings away) for a city at (x, y): see joined_chart(). (-1, -1) when no hex of its country is near."""
    start = grid.cell_at(x, y)
    if start < 0:
        return -1, -1
    seen, frontier = {start}, [start]
    best_shared = (-1, -1)
    for d in range(rings + 1):
        own = [c for c in frontier if mine(owner[c])]
        if own and best_shared[0] < 0:
            best_shared = (min(own, key=lambda c: _dist2(grid, c, x, y)), d)
        free = [c for c in own if c not in taken]
        if free:
            return min(free, key=lambda c: (owner[c] != region, _dist2(grid, c, x, y))), d
        nxt = []
        for c in frontier:
            for m in grid.neighbours(c):
                if m not in seen:
                    seen.add(m)
                    nxt.append(m)
        frontier = nxt
    return best_shared  # every hex near it is taken: it shares the nearest one


def _dist2(grid: HexGrid, cell: int, x: float, y: float) -> float:
    cx, cy = grid.center(*grid.col_row(cell))
    return (cx - x) ** 2 + (cy - y) ** 2


def build_charts(editions: list[Edition]) -> list[Chart]:
    """Every edition's chart, in the editions' order."""
    by_id = {ed.id: ed for ed in editions}
    charts: dict[str, Chart] = {}
    for cfg in JOINED:
        eds = [by_id[i] for i in cfg["editions"] if i in by_id]
        if len(eds) < 2:
            continue
        for base in eds:
            around = [ed for ed in eds if ed is not base]
            print(f"  {base.id}: joining {', '.join(ed.id for ed in around)} to its map ({cfg['id']})…", flush=True)
            charts[base.id] = joined_chart(cfg, [base, *around], LAT_CAP.get(base.id))
    return [charts.get(ed.id) or own_chart(ed) for ed in editions]


def scenes(charts: list[Chart]) -> dict[str, list[str]]:
    """{edition: the charts its page draws}: its own, then the first chart of every other group."""
    first: dict[str, str] = {}
    for chart in charts:
        first.setdefault(chart.group, chart.id)
    for cfg in JOINED:  # a group's first chart is its first listed edition's, whatever the menu's order
        lead = next((i for i in cfg["editions"] if any(c.id == i for c in charts)), None)
        if lead and cfg["id"] in first:
            first[cfg["id"]] = lead
    return {chart.id: [chart.id] + [c for g, c in first.items() if g != chart.group] for chart in charts}


# --- the plane ----------------------------------------------------------------------------------------------------------


def unit(lon: float, lat: float) -> tuple[float, float, float]:
    lam, phi = math.radians(lon), math.radians(lat)
    c = math.cos(phi)
    return c * math.cos(lam), c * math.sin(lam), math.sin(phi)


def arc_km(a: tuple[float, float, float], b: tuple[float, float, float]) -> float:
    return R_EARTH_KM * math.acos(max(-1.0, min(1.0, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])))


def land_box(chart: Chart) -> tuple[float, float, float, float]:
    """The box of the chart's owned hexes, in chart km."""
    x0 = y0 = math.inf
    x1 = y1 = -math.inf
    for i, o in enumerate(chart.owner):
        if o < 0:
            continue
        x, y = chart.centre(i)
        x0, y0, x1, y1 = min(x0, x), min(y0, y), max(x1, x), max(y1, y)
    r = chart.grid.radius
    return x0 - r, y0 - r, x1 + r, y1 + r


def border_cells(chart: Chart) -> list[int]:
    """The owned hexes with a neighbour that is not owned: the edge of the editions' land."""
    out = []
    for i, o in enumerate(chart.owner):
        if o >= 0:
            around = chart.grid.neighbours(i)
            if len(around) < 6 or any(chart.owner[m] < 0 for m in around):
                out.append(i)
    return out


def place(charts: list[Chart]) -> dict:
    """Put every chart on the plane where its land is, and return the plane: {width, height, x0, y0, base}."""
    base = Equirectangular(PLANE_LAT_TS, 0.0)
    west, _ = base.forward(-180, 0)
    east, _ = base.forward(179.999999, 0)
    _, south = base.forward(0, PLANE_LAT_MIN)
    _, north = base.forward(0, PLANE_LAT_MAX)
    x0, x1, y0, y1 = west, east, -north, -south  # y down
    spots = []
    for chart in charts:
        bx0, by0, bx1, by1 = land_box(chart)
        ax, ay = (bx0 + bx1) / 2, (by0 + by1) / 2
        px, py = base.forward(*chart.frame.to_lonlat(ax, ay))
        cx, cy = px - ax, -py - ay  # the chart's top-left corner, in the base projection's km (y down)
        spots.append((cx, cy))
        x0, y0 = min(x0, cx - PLANE_PAD_KM), min(y0, cy - PLANE_PAD_KM)
        x1, y1 = max(x1, cx + chart.width + PLANE_PAD_KM), max(y1, cy + chart.height + PLANE_PAD_KM)
    for chart, (cx, cy) in zip(charts, spots):
        chart.x, chart.y = round(cx - x0, 1), round(cy - y0, 1)
    return {"width": round(x1 - x0, 1), "height": round(y1 - y0, 1), "x0": x0, "y0": y0, "base": base}


# --- lands --------------------------------------------------------------------------------------------------------------


def densify(ring: list[float]) -> list[tuple[float, float]]:
    """The ring's points, with points added along segments longer than DENSIFY_DEG."""
    pts = [(ring[i], ring[i + 1]) for i in range(0, len(ring), 2)]
    out = []
    for k, (lon, lat) in enumerate(pts):
        nlon, nlat = pts[(k + 1) % len(pts)]
        out.append((lon, lat))
        if abs(nlon - lon) > 180:  # a segment across the 180th meridian is left as it is
            continue
        steps = math.ceil(max(abs(nlon - lon), abs(nlat - lat)) / DENSIFY_DEG)
        for s in range(1, steps):
            out.append((lon + (nlon - lon) * s / steps, lat + (nlat - lat) * s / steps))
    return out


class Territory:
    """How far a point is from a chart's owned land, on the chart (km on the lattice) and over the globe."""

    def __init__(self, chart: Chart):
        self.chart = chart
        edge = border_cells(chart)
        self.xy = [chart.centre(i) for i in edge]
        step = max(1, len(edge) // 500)
        self.units = [unit(*chart.frame.to_lonlat(*chart.centre(i))) for i in edge[::step]]
        bx0, by0, bx1, by1 = land_box(chart)
        self.centre = unit(*chart.frame.to_lonlat((bx0 + bx1) / 2, (by0 + by1) / 2))
        self.reach = max(arc_km(self.centre, u) for u in self.units)
        # Buckets of the edge hexes, for the nearest one to a point on the chart.
        self.bucket = 400.0
        self.buckets: dict[tuple[int, int], list[tuple[float, float]]] = {}
        for x, y in self.xy:
            self.buckets.setdefault((int(x // self.bucket), int(y // self.bucket)), []).append((x, y))

    def chart_km(self, x: float, y: float, limit: float) -> float:
        """Distance on the chart from (x, y) to the land's edge, or `limit` when it is further than that."""
        best = limit * limit
        reach = int(limit // self.bucket) + 1
        gx, gy = int(x // self.bucket), int(y // self.bucket)
        for ix in range(gx - reach, gx + reach + 1):
            for iy in range(gy - reach, gy + reach + 1):
                for px, py in self.buckets.get((ix, iy), ()):
                    d = (px - x) ** 2 + (py - y) ** 2
                    if d < best:
                        best = d
        return math.sqrt(best)

    def globe_km(self, u: tuple[float, float, float]) -> float:
        """Distance over the globe from the unit vector `u` to the land's edge (0 inside the land is not needed)."""
        best = -1.0
        for v in self.units:
            d = u[0] * v[0] + u[1] * v[1] + u[2] * v[2]
            if d > best:
                best = d
        return R_EARTH_KM * math.acos(max(-1.0, min(1.0, best)))


def near_lands(chart: Chart, territory: Territory, outlines: dict) -> list[dict]:
    """The outlines of the lands within NEAR_KM of the chart's own land, in the chart's projection, on the plane."""
    out = []
    limit = NEAR_KM
    for country in outlines["countries"]:
        for ring in country["rings"]:
            pts = densify(ring)
            near, xy = [], []
            for lon, lat in pts:
                # Past the land's reach the chart's projection means little (the far side of a cone): never near.
                if arc_km(territory.centre, unit(lon, lat)) > territory.reach + 2 * limit:
                    near.append(False)
                    xy.append(None)
                    continue
                x, y = chart.frame.to_map(lon, lat)
                xy.append((x, y))
                near.append(territory.chart_km(x, y, limit * 1.01) <= limit)
            if not any(near):
                continue
            for run in runs(near):
                # One point beyond each end, so the closing edge lies past where the land has faded out.
                piece = []
                for k in run:
                    p = xy[k % len(xy)]
                    if p is None:
                        continue
                    p = (round(p[0] + chart.x), round(p[1] + chart.y))
                    if not piece or p != piece[-1]:
                        piece.append(p)
                if len(piece) > 1 and piece[0] == piece[-1]:  # a ring that closes by repeating its first point
                    piece.pop()
                if len(piece) < 3 or ring_area(piece) < NEAR_MIN_KM2:
                    continue
                out.append({"id": country["id"], "pts": [v for p in piece for v in p]})
    return out


def ring_area(pts: list[tuple[float, float]]) -> float:
    """The area a closed ring of points encloses."""
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(pts, pts[1:] + pts[:1]))) / 2


def runs(flags: list[bool]) -> list[list[int]]:
    """Index runs of the True entries of a ring (cyclic), each with one entry more at both ends."""
    n = len(flags)
    if all(flags):
        return [list(range(n))]
    start = next(k for k in range(n) if not flags[k])  # begin on a False entry, so no run wraps around
    out, run = [], []
    for step in range(1, n + 1):
        k = (start + step) % n
        if flags[k]:
            if not run:
                run.append((k - 1) % n)
            run.append(k)
        elif run:
            run.append(k)
            out.append(run)
            run = []
    return out


def point_in_ring(x: float, y: float, ring: list[float]) -> bool:
    inside = False
    j = len(ring) - 2
    for i in range(0, len(ring), 2):
        xi, yi, xj, yj = ring[i], ring[i + 1], ring[j], ring[j + 1]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def far_lands(charts: list[Chart], territories: list[Territory], plane: dict, outlines: dict) -> dict:
    """The world's land as coarse hexes on the plane, each with how strongly it shows (1…9)."""
    grid = HexGrid.covering(plane["width"], plane["height"], FAR_RADIUS_KM)
    base: Equirectangular = plane["base"]
    rings = []  # (lon0, lat0, lon1, lat1, country index, ring)
    ids = []
    for country in outlines["countries"]:
        for ring in country["rings"]:
            lons, lats = ring[0::2], ring[1::2]
            rings.append((min(lons), min(lats), max(lons), max(lats), len(ids), ring))
        ids.append(country["id"])
    buckets: dict[tuple[int, int], list] = {}
    for r in rings:
        for gx in range(int(r[0] // 10), int(r[2] // 10) + 1):
            for gy in range(int(r[1] // 10), int(r[3] // 10) + 1):
                buckets.setdefault((gx, gy), []).append(r)
    cells, strength, country = [], [], []
    for i in range(grid.size):
        x, y = grid.center(*grid.col_row(i))
        lon, lat = base.inverse(x + plane["x0"], -(y + plane["y0"]))
        if not (-180 <= lon < 180 and PLANE_LAT_MIN <= lat <= PLANE_LAT_MAX):
            continue
        hit = -1
        for lon0, lat0, lon1, lat1, k, ring in buckets.get((int(lon // 10), int(lat // 10)), ()):
            if lon0 <= lon <= lon1 and lat0 <= lat <= lat1 and point_in_ring(lon, lat, ring):
                hit = k
                break
        if hit < 0:
            continue
        u = unit(lon, lat)
        a = 1.0
        for chart, territory in zip(charts, territories):
            a = min(a, smoothstep(FAR_FROM_KM, FAR_FULL_KM, territory.globe_km(u)))
            # ...and clear of where the chart and the lands near it are drawn.
            ddx = max(chart.x - x, 0.0, x - (chart.x + chart.width))
            ddy = max(chart.y - y, 0.0, y - (chart.y + chart.height))
            a = min(a, smoothstep(FAR_CLEAR_KM, FAR_CLEAR_FULL_KM, math.hypot(ddx, ddy)))
        level = round(a * 9)
        if level < 1:
            continue
        cells.append(i)
        strength.append(level)
        country.append(hit)
    used = sorted(set(country))
    remap = {k: n for n, k in enumerate(used)}
    return {
        "grid": grid.to_dict(), "countries": [ids[k] for k in used], "cells": cells, "strength": strength,
        "country": [remap[k] for k in country],
    }


# --- output -------------------------------------------------------------------------------------------------------------


def placement(chart: Chart, ed: Edition) -> dict:
    """Where an edition is on a chart: its regions in the chart's list, and its land on the plane."""
    lo, count = chart.regions[ed.id]
    x0 = y0 = math.inf
    x1 = y1 = -math.inf
    sx = sy = cells = 0
    for i, o in enumerate(chart.owner):
        if not lo <= o < lo + count:
            continue
        x, y = chart.centre(i)
        x0, y0, x1, y1 = min(x0, x), min(y0, y), max(x1, x), max(y1, y)
        sx, sy, cells = sx + x, sy + y, cells + 1
    r = chart.grid.radius
    return {
        "id": ed.id, "regions": [lo, count], "hexes": cells,
        # In plane km: the box of the edition's land, and the middle of its hexes (where its name is drawn).
        "box": [round(chart.x + x0 - r, 1), round(chart.y + y0 - r, 1), round(chart.x + x1 + r, 1), round(chart.y + y1 + r, 1)],
        "centre": [round(chart.x + sx / cells, 1), round(chart.y + sy / cells, 1)],
    }


def edition_entry(ed: Edition) -> dict:
    """What every page needs of an edition, whichever chart shows it."""
    entry = {
        "id": ed.id, "name": ed.name, "emblem": ed.emblem,
        # Its own map: the lattice, and the size in km. A page that shows the edition on another's chart finds the
        # place on the edition's own map from them (a chart's `src` names the edition's own hex under each of its).
        "grid": ed.grid.to_dict(), "width": ed.world["width"], "height": ed.world["height"],
        # The country's name after "of" ("the U.S."), and what the edition calls a region and a city, as its manifest
        # does: {"one": "Province or territory", "many": …}; `extra` names the region that is not one in name (DC).
        "the": (ed.manifest.get("nation") or {}).get("the", ed.name),
        "terms": {k: terms_of(ed, k) for k in ("region", "area")},
    }
    if ed.year is not None:
        entry["year"] = ed.year
    return entry


def terms_of(ed: Edition, kind: str) -> dict:
    terms = (ed.manifest.get("terms") or {}).get(kind) or {}
    out = {f: terms[f] for f in ("one", "many") if f in terms}
    if isinstance(terms.get("extra"), dict) and terms["extra"].get("name"):
        out["extra"] = terms["extra"]["name"]
    return out


def dump(data) -> str:
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def build(data: Path = DATA) -> dict[str, str]:
    """{file name: text} of web/data/earth/, built from the editions under `data`."""
    editions = load_editions(data)
    charts = build_charts(editions)
    plane = place(charts)
    outlines = read_json(data / "world-outlines.json")
    territories = [Territory(c) for c in charts]
    files: dict[str, str] = {}
    chart_entries = []
    for chart, territory in zip(charts, territories):
        print(f"  {chart.id}: {chart.grid.cols}×{chart.grid.rows} hexes of {chart.grid.radius:g} km at "
              f"({chart.x:.0f}, {chart.y:.0f}) on the plane", flush=True)
        for note in chart.notes:
            print(f"      {note}")
        name = f"{chart.id}.json"
        body = {"version": VERSION, "id": chart.id, "cities": chart.cities, "near": near_lands(chart, territory, outlines)}
        if chart.world is not None:
            body["world"] = chart.world
            body["src"] = chart.src
            body["to"] = chart.to
        files[name] = dump(body)
        entry = {
            "id": chart.id, "name": chart.name, "group": chart.group, "file": name, "x": chart.x, "y": chart.y,
            "width": chart.width, "height": chart.height, "grid": chart.grid.to_dict(), "offset": list(chart.offset),
            "editions": [placement(chart, ed) for ed in chart.editions],
        }
        if chart.world is None:  # the edition's own world.json, relative to web/data/
            entry["world"] = f"{chart.editions[0].id}/world.json"
        chart_entries.append(entry)
    names = {c["id"]: c["name"] for c in outlines["countries"]}
    far = far_lands(charts, territories, plane, outlines)
    print(f"  the rest of the world: {len(far['cells'])} hexes of {FAR_RADIUS_KM:g} km", flush=True)
    seen = set(far["countries"]) | {p["id"] for name in files for p in json.loads(files[name])["near"]}
    files["earth.json"] = dump({
        "version": VERSION,
        "built_from": fingerprint(data),
        "plane": {"width": plane["width"], "height": plane["height"], "lat_ts": PLANE_LAT_TS,
                  "x0": round(plane["x0"], 1), "y0": round(plane["y0"], 1)},
        "fog": {"near_km": NEAR_KM},
        "editions": [edition_entry(ed) for ed in editions],
        "charts": chart_entries,
        "scenes": scenes(charts),
        "countries": {k: names[k] for k in sorted(seen)},
        "far": far,
    })
    return files


def up_to_date(data: Path = DATA, out: Path | None = None) -> bool:
    out = out or data / "earth"
    try:
        return read_json(out / "earth.json").get("built_from") == fingerprint(data)
    except (OSError, ValueError):
        return False


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--check", action="store_true", help="report whether web/data/earth/ is up to date; write nothing")
    args = parser.parse_args(argv)
    if args.check:
        if up_to_date():
            print("web/data/earth/ is up to date")
            return
        sys.exit("web/data/earth/ is older than the editions it joins: run  uv run python -m pipeline.earth")
    print("[earth] joining the editions…", flush=True)
    files = build()
    for stale in OUT.glob("*.json") if OUT.exists() else []:
        if stale.name not in files:
            stale.unlink()
    for name, text in files.items():
        atomic_write_text(OUT / name, text)
        print(f"    → web/data/earth/{name} ({len(text) / 1e3:.0f} kB)")


if __name__ == "__main__":
    main()
