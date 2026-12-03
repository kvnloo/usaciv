"""Tests for Earth, the rest of the world around every edition's map (pipeline/earth.py builds web/data/earth/,
web/js/earth/ draws it on each edition's page; docs/EARTH.md).

* The files in web/data/earth/ are built from the editions as they are now.
* Every edition has a chart of its own: its own lattice, kept hex for hex, with the editions it borders found again
  on it, and no land left unowned between two of them.
* Earth is no page of its own: its address opens an edition's page, which draws its own map itself and compares no
  figures across editions.
* The view's own rules (the fog, the scene) are tested in tests/js/earth*.test.mjs, which this file runs through Node.
"""

import json
import math
import os
import re
import shutil
import subprocess
import unittest
from collections import Counter
from pathlib import Path

from pipeline import earth
from pipeline.core.hexgrid import SQRT3, HexGrid
from pipeline.core.projections import CappedAlbers, LambertConformalConic, MapFrame, frame

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
DATA = WEB / "data"
PACK = DATA / "earth"
NODE_NEEDED = 20  # node:test with ES modules and top-level await


def load(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def read(*parts):
    return WEB.joinpath(*parts).read_text(encoding="utf-8")


def find_node():
    """A Node.js new enough for the JavaScript tests: `node` on PATH, else the newest one nvm installed."""
    candidates = [Path(p) for p in [shutil.which("node")] if p]
    nvm = Path(os.environ.get("NVM_DIR") or Path.home() / ".nvm") / "versions" / "node"
    if nvm.is_dir():
        numbered = lambda p: [int(n) for n in re.findall(r"\d+", p.parts[-3])]
        candidates += sorted(nvm.glob("v*/bin/node"), key=numbered, reverse=True)
    for node in candidates:
        try:
            out = subprocess.run([str(node), "--version"], capture_output=True, text=True, timeout=20).stdout
        except (OSError, subprocess.SubprocessError):
            continue
        m = re.match(r"v(\d+)\.", out.strip())
        if m and int(m.group(1)) >= NODE_NEEDED:
            return node
    return None


class Pack:
    """web/data/earth/ as it is in the repository, read once."""

    _loaded = None

    @classmethod
    def get(cls):
        if cls._loaded is None:
            doc = load(PACK / "earth.json")
            charts = {}
            for entry in doc["charts"]:
                body = load(PACK / entry["file"])
                world = body.get("world") or load(DATA / entry["world"])
                charts[entry["id"]] = {"entry": entry, "body": body, "world": world,
                                       "grid": HexGrid(world["grid"]["radius"], world["grid"]["cols"], world["grid"]["rows"])}
            editions = {e["id"]: load(DATA / e["id"] / "world.json") for e in doc["editions"]}
            cities = {e["id"]: load(DATA / e["id"] / "cities.json") for e in doc["editions"]}
            cls._loaded = (doc, charts, editions, cities)
        return cls._loaded


class EarthPackTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.doc, cls.charts, cls.worlds, cls.cities = Pack.get()

    def test_the_files_are_built_from_the_editions_as_they_are(self):
        # A change to an edition's map, cities or manifest, or to the world's outlines, needs the join run again.
        self.assertTrue(earth.up_to_date(), "web/data/earth/ is older than the editions it joins: "
                        "run  uv run python -m pipeline.earth  and commit web/data/earth/")
        self.assertEqual(sorted(p.name for p in PACK.glob("*.json")), sorted(["earth.json", *(c["file"] for c in self.doc["charts"])]))

    def test_every_edition_has_a_chart_of_its_own_in_the_menus_order(self):
        index = load(DATA / "editions.json")["editions"]
        self.assertEqual([e["id"] for e in self.doc["editions"]], [e["id"] for e in index])
        self.assertEqual([c["id"] for c in self.doc["charts"]], [e["id"] for e in index])
        for ed, listed in zip(self.doc["editions"], index):
            with self.subTest(edition=ed["id"]):
                self.assertEqual((ed["name"], ed["emblem"]), (listed["name"], listed["emblem"]))
                own = self.worlds[ed["id"]]
                # Its own map, for a page that shows it on another edition's chart.
                self.assertEqual((ed["grid"], ed["width"], ed["height"]), (own["grid"], own["width"], own["height"]))
                self.assertEqual(ed["year"], load(DATA / ed["id"] / "nation.json")["year"])
                self.assertTrue(ed["terms"]["region"]["one"] and ed["terms"]["region"]["many"])
                # Its chart is its own lattice: its regions come first, as on its own map, and its land is all there.
                chart = self.charts[ed["id"]]
                first = chart["entry"]["editions"][0]
                self.assertEqual((first["id"], first["regions"]), (ed["id"], [0, len(own["states"])]))
                self.assertEqual(first["hexes"], sum(o >= 0 for o in own["owner"]))

    def test_an_edition_is_where_each_chart_says(self):
        for cid, chart in self.charts.items():
            for place in chart["entry"]["editions"]:
                with self.subTest(chart=cid, edition=place["id"]):
                    # Its regions are its own edition's, in their order, at their place in the chart's list.
                    lo, count = place["regions"]
                    own = self.worlds[place["id"]]["states"]
                    self.assertEqual(count, len(own))
                    self.assertEqual([s["name"] for s in chart["world"]["states"][lo:lo + count]], [s["name"] for s in own])
                    self.assertEqual(place["hexes"], sum(lo <= o < lo + count for o in chart["world"]["owner"]))
                    e = chart["entry"]
                    x0, y0, x1, y1 = place["box"]
                    self.assertTrue(e["x"] <= x0 < x1 <= e["x"] + e["width"] and e["y"] <= y0 < y1 <= e["y"] + e["height"])
                    self.assertTrue(x0 < place["centre"][0] < x1 and y0 < place["centre"][1] < y1)

    def test_the_regions_of_a_chart_are_its_editions_one_after_another(self):
        for cid, chart in self.charts.items():
            with self.subTest(chart=cid):
                at = 0
                for place in chart["entry"]["editions"]:
                    lo, count = place["regions"]
                    self.assertEqual(lo, at)
                    at += count
                self.assertEqual(at, len(chart["world"]["states"]))
                owners = set(chart["world"]["owner"])
                self.assertLessEqual(owners, set(range(-2, at)))

    def test_a_page_draws_its_own_chart_and_one_for_every_other_group(self):
        ids = [e["id"] for e in self.doc["editions"]]
        self.assertEqual(sorted(self.doc["scenes"]), sorted(ids))
        group = {cid: c["entry"]["group"] for cid, c in self.charts.items()}
        for eid, scene in self.doc["scenes"].items():
            with self.subTest(edition=eid):
                self.assertEqual(scene[0], eid, "its own chart first")
                # Every edition is on exactly one of the scene's charts, and no group is drawn twice.
                shown = [p["id"] for cid in scene for p in self.charts[cid]["entry"]["editions"]]
                self.assertEqual(sorted(shown), sorted(ids))
                self.assertEqual(len({group[cid] for cid in scene}), len(scene))
                # A group the page is not in is drawn from its first edition's chart.
                for cid in scene[1:]:
                    cfg = next((g for g in earth.JOINED if g["id"] == group[cid]), None)
                    self.assertEqual(cid, cfg["editions"][0] if cfg else group[cid])
        # Joined editions are on each other's charts.
        for cfg in earth.JOINED:
            for eid in cfg["editions"]:
                self.assertEqual(sorted(p["id"] for p in self.charts[eid]["entry"]["editions"]), sorted(cfg["editions"]))
                self.assertEqual(self.charts[eid]["entry"]["group"], cfg["id"])

    def test_the_charts_of_a_page_lie_apart_on_the_plane(self):
        plane = self.doc["plane"]
        box = {}
        for cid, chart in self.charts.items():
            e = chart["entry"]
            self.assertGreaterEqual(e["x"], 0)
            self.assertGreaterEqual(e["y"], 0)
            self.assertLessEqual(e["x"] + e["width"], plane["width"])
            self.assertLessEqual(e["y"] + e["height"], plane["height"])
            box[cid] = (e["x"], e["y"], e["x"] + e["width"], e["y"] + e["height"])
        for eid, scene in self.doc["scenes"].items():
            for i, a in enumerate(scene):
                for b in scene[i + 1:]:
                    a_, b_ = box[a], box[b]
                    self.assertFalse(a_[0] < b_[2] and b_[0] < a_[2] and a_[1] < b_[3] and b_[1] < a_[3], f"{eid}: {a} and {b} overlap")

    def test_an_edition_alone_is_drawn_from_its_own_map(self):
        # Malaysia shares no border with another edition: its chart is its own world.json, not a copy of it.
        alone = [c for c in self.charts.values() if len(c["entry"]["editions"]) == 1]
        self.assertTrue(alone)
        for chart in alone:
            eid = chart["entry"]["editions"][0]["id"]
            self.assertEqual(chart["entry"]["world"], f"{eid}/world.json")
            self.assertNotIn("world", chart["body"])
            self.assertEqual(chart["entry"]["grid"], self.worlds[eid]["grid"])
            self.assertEqual(chart["entry"]["offset"], [0, 0])


class JoinedCharts:
    """One joined chart with what its checks need (JoinedChartTest runs them on every one)."""

    def __init__(self, doc, chart, worlds, cities):
        self.doc, self.chart, self.worlds, self.cities = doc, chart, worlds, cities
        self.world, self.grid, self.src = chart["world"], chart["grid"], chart["body"]["src"]
        self.ids = [p["id"] for p in chart["entry"]["editions"]]
        self.base = worlds[self.ids[0]]
        self.base_grid = HexGrid(self.base["grid"]["radius"], self.base["grid"]["cols"], self.base["grid"]["rows"])
        self.span = {p["id"]: tuple(p["regions"]) for p in chart["entry"]["editions"]}
        self.first = {eid: lo for eid, (lo, _) in self.span.items()}
        self.hexes = {p["id"]: p["hexes"] for p in chart["entry"]["editions"]}
        # Where the base edition's lattice sits in the chart's: the same for every hex.
        i = next(k for k, e in enumerate(self.src["edition"]) if e == 0)
        col, row = self.grid.col_row(i)
        bcol, brow = self.base_grid.col_row(self.src["cell"][i])
        self.shift = (col - bcol, row - brow)

    def edition_of(self, owner):
        return next((eid for eid, (lo, count) in self.span.items() if lo <= owner < lo + count), None)


class JoinedChartTest(unittest.TestCase):
    """The United States and Canada on each other's charts: each one's own lattice, grown to hold the other."""

    @classmethod
    def setUpClass(cls):
        doc, charts, worlds, cities = Pack.get()
        cls.joined = [JoinedCharts(doc, c, worlds, cities) for c in charts.values() if len(c["entry"]["editions"]) > 1]
        assert len(cls.joined) >= 2, "no editions are joined"

    def each(self):
        for j in self.joined:
            with self.subTest(chart=j.ids[0]):
                yield j

    def test_the_charts_own_edition_keeps_every_hex(self):
        for j in self.each():
            add_cols, add_rows = j.shift
            self.assertEqual(add_rows % 2, 0, "an odd number of rows on top would shift the base hexes by half a hex")
            self.assertEqual(j.grid.radius, j.base_grid.radius)
            kept = 0
            for k, owner in enumerate(j.base["owner"]):
                if owner < 0:
                    continue
                col, row = j.base_grid.col_row(k)
                i = j.grid.index(col + add_cols, row + add_rows)
                self.assertEqual((j.src["edition"][i], j.src["cell"][i]), (0, k))
                self.assertEqual(j.world["owner"][i], owner)  # its regions come first in the chart's list
                for key in ("elev", "elev_max", "water", "relief", "cover"):
                    self.assertEqual(j.world[key][i], j.base[key][k], key)
                for key, values in j.base["pct"].items():
                    self.assertEqual(j.world["pct"][key][i], values[k], key)
                kept += 1
            self.assertEqual(kept, sum(o >= 0 for o in j.base["owner"]))
            # Where its own map begins on the chart, as the page reads it to lay its map over the chart's hexes.
            step_x, step_y = SQRT3 * j.grid.radius, 1.5 * j.grid.radius
            offset = j.chart["entry"]["offset"]
            self.assertAlmostEqual(offset[0], add_cols * step_x, places=3)
            self.assertAlmostEqual(offset[1], add_rows * step_y, places=3)
            # The lattice's projection, as the terrain art reads it (it knows the U.S. Albers only), is the edition's
            # moved with the lattice; a chart in another projection declares none.
            spec = load(DATA / j.ids[0] / "edition.json")["projection"]
            if spec["kind"] == "albers":
                self.assertAlmostEqual(j.world["projection"]["min_x"], spec["west_km"] - add_cols * step_x, places=6)
                self.assertAlmostEqual(j.world["projection"]["max_y"], spec["north_km"] + add_rows * step_y, places=6)
                self.assertEqual(j.world["projection"]["margin"], 0)
            else:
                self.assertNotIn("projection", j.world)

    def test_every_hex_is_the_hex_it_says_it_comes_from(self):
        for j in self.each():
            for i, (k, cell) in enumerate(zip(j.src["edition"], j.src["cell"])):
                if k < 0:  # in no edition's map: open sea
                    self.assertEqual((j.world["owner"][i], j.world["water"][i] > 0), (-1, True))
                    continue
                source = j.worlds[j.ids[k]]
                owner = j.world["owner"][i]
                if owner >= 0:
                    self.assertEqual(j.edition_of(owner), j.ids[k])
                if source["owner"][cell] >= 0:
                    self.assertEqual(owner, j.first[j.ids[k]] + source["owner"][cell])
                for key in ("elev", "relief", "cover"):
                    self.assertEqual(j.world[key][i], source[key][cell], key)
                # Sea beside land is coast whichever map the two came from; nothing else about water changes.
                self.assertIn((source["water"][cell], j.world["water"][i]), {(0, 0), (1, 1), (1, 2), (2, 2), (3, 3)})

    def test_the_editions_meet_along_a_border(self):
        for j in self.each():
            pairs = Counter()
            orphans = 0
            for i, owner in enumerate(j.world["owner"]):
                around = [j.world["owner"][m] for m in j.grid.neighbours(i)]
                if owner >= 0:
                    for o in around:
                        if o >= 0 and j.edition_of(o) != j.edition_of(owner):
                            pairs[tuple(sorted((j.edition_of(owner), j.edition_of(o))))] += 1
                elif owner == -2 and not j.world["water"][i]:
                    # Land that no edition owns, with two editions' land beside it: a gap in their border.
                    if len({j.edition_of(o) for o in around if o >= 0}) > 1:
                        orphans += 1
            self.assertGreater(sum(pairs.values()), 200, "the editions do not touch")
            self.assertEqual(orphans, 0, "hexes of land left unowned between two editions: the border rules in "
                             "pipeline/earth.py joined_chart() need a case for them")

    def test_a_joined_edition_keeps_its_land(self):
        # Away from its own standard parallels a lattice's projection enlarges what it shows (the U.S. chart by 9% at
        # 60°N and 24% at 70°N, Canada's by 12% at 30°N), so a joined edition has somewhat more hexes here than on its
        # own map, never fewer, and not half as many again.
        for j in self.each():
            for eid in j.ids[1:]:
                own = sum(o >= 0 for o in j.worlds[eid]["owner"])
                here = j.hexes[eid]
                self.assertTrue(own <= here <= own * 1.5, f"{eid}: {own} hexes of its own, {here} on the chart")
                # Each of its regions is there (but one with no hex on its own map: the District of Columbia). A region
                # of a hex or two could fall between this lattice's hex centres; none does.
                lo, count = j.span[eid]
                on_its_own_map = {lo + o for o in j.worlds[eid]["owner"] if o >= 0}
                self.assertEqual({o for o in j.world["owner"] if lo <= o < lo + count}, on_its_own_map)

    def test_every_city_is_on_a_hex_of_its_own_country(self):
        for j in self.each():
            placed = Counter(c["ed"] for c in j.chart["body"]["cities"])
            for eid in j.ids:
                self.assertEqual(placed[eid], sum(c.get("cell") is not None for c in j.cities[eid]), eid)
            add_cols, add_rows = j.shift
            own_cell = {eid: {c["id"]: c["cell"] for c in j.cities[eid]} for eid in j.ids}
            reach = 3 * SQRT3 * j.grid.radius + j.grid.radius
            for city in j.chart["body"]["cities"]:
                self.assertEqual(j.edition_of(j.world["owner"][city["cell"]]), city["ed"], city["name"])
                cx, cy = j.grid.center(*j.grid.col_row(city["cell"]))
                if city["ed"] == j.ids[0]:
                    col, row = j.base_grid.col_row(own_cell[city["ed"]][city["id"]])
                    self.assertEqual(city["cell"], j.grid.index(col + add_cols, row + add_rows), city["name"])
                else:
                    self.assertLessEqual(math.hypot(cx - city["x"], cy - city["y"]), reach, city["name"])
            pops = [c["population"] for c in j.chart["body"]["cities"]]
            self.assertEqual(pops, sorted(pops, reverse=True), "the banners take the cities largest first")
            self.assertEqual(sorted(c["ed"] for c in j.chart["body"]["cities"] if c["capital"]), sorted(j.ids))

    def test_rivers_stay_on_the_chart_and_on_their_own_editions_hexes(self):
        for j in self.each():
            self.assertGreater(len(j.world["rivers"]), 100)
            for river in j.world["rivers"]:
                pts = river["pts"]
                self.assertGreaterEqual(len(pts), 4)
                for a in range(0, len(pts), 2):
                    self.assertGreaterEqual(j.grid.cell_at(pts[a], pts[a + 1]), 0, river["name"])

    def test_a_chart_says_where_its_points_are_on_a_joined_editions_own_map(self):
        # The page of one edition opens another's at the same place with it: read between the grid's nodes, a point of
        # the chart is where the two projections put it, to about a km.
        for j in self.each():
            spec = load(DATA / j.ids[0] / "edition.json")["projection"]
            cap = earth.LAT_CAP.get(j.ids[0])
            proj = CappedAlbers(spec["lat_1"], spec["lat_2"], spec["lat_0"], spec["lon_0"], cap) if cap else earth.edition_projection(spec)
            dx, dy = j.chart["entry"]["offset"]
            chart_frame = MapFrame(proj, spec["west_km"], spec["north_km"]).shifted(dx, dy)
            self.assertEqual(sorted(j.chart["body"]["to"]), sorted(j.ids[1:]))
            for eid, t in j.chart["body"]["to"].items():
                own = frame(load(DATA / eid / "edition.json")["projection"])
                step, cols, rows = t["step"], t["cols"], t["rows"]
                self.assertEqual(step, earth.LINK_STEP_KM)
                self.assertEqual(len(t["pts"]), 2 * cols * rows)
                self.assertGreaterEqual((cols - 1) * step, j.chart["entry"]["width"])
                self.assertGreaterEqual((rows - 1) * step, j.chart["entry"]["height"])

                def read(x, y):
                    c, r = min(cols - 2, int(x // step)), min(rows - 2, int(y // step))
                    u, v = x / step - c, y / step - r
                    at = lambda cc, rr, d: t["pts"][2 * (rr * cols + cc) + d]
                    return tuple((at(c, r, d) * (1 - u) + at(c + 1, r, d) * u) * (1 - v)
                                 + (at(c, r + 1, d) * (1 - u) + at(c + 1, r + 1, d) * u) * v for d in (0, 1))

                # On the joined edition's land: the middle of every tenth of its hexes on the chart.
                lo, count = j.span[eid]
                worst = 0.0
                theirs = [i for i, o in enumerate(j.world["owner"]) if lo <= o < lo + count]
                for i in theirs[::10]:
                    x, y = j.grid.center(*j.grid.col_row(i))
                    want = own.to_map(*chart_frame.to_lonlat(x, y))
                    got = read(x, y)
                    worst = max(worst, math.hypot(got[0] - want[0], got[1] - want[1]))
                self.assertLess(worst, 2.5, f"{j.ids[0]} → {eid}: {worst:.2f} km off between the nodes")


class LandsTest(unittest.TestCase):
    """The lands around the charts: outlines near an edition's land, coarse hexes for the rest of the world."""

    @classmethod
    def setUpClass(cls):
        cls.doc, cls.charts, _, _ = Pack.get()

    def test_far_hexes_keep_clear_of_the_charts(self):
        far = self.doc["far"]
        grid = HexGrid(far["grid"]["radius"], far["grid"]["cols"], far["grid"]["rows"])
        self.assertEqual(far["cells"], sorted(set(far["cells"])))
        self.assertEqual(len(far["cells"]), len(far["strength"]))
        self.assertEqual(len(far["cells"]), len(far["country"]))
        self.assertTrue(all(1 <= s <= 9 for s in far["strength"]))
        self.assertTrue(all(0 <= k < len(far["countries"]) for k in far["country"]))
        self.assertGreater(len(far["cells"]), 3000)  # most of the world has no edition yet
        for cell in far["cells"]:
            x, y = grid.center(*grid.col_row(cell))
            for chart in self.charts.values():
                e = chart["entry"]
                dx = max(e["x"] - x, 0, x - (e["x"] + e["width"]))
                dy = max(e["y"] - y, 0, y - (e["y"] + e["height"]))
                self.assertGreater(math.hypot(dx, dy), earth.FAR_CLEAR_KM)

    def test_every_land_has_a_name(self):
        names = self.doc["countries"]
        for iso in self.doc["far"]["countries"]:
            self.assertIn(iso, names)
        for chart in self.charts.values():
            self.assertTrue(chart["body"]["near"])
            for piece in chart["body"]["near"]:
                self.assertIn(piece["id"], names)
                self.assertEqual(len(piece["pts"]) % 2, 0)
                # A real shape, not one of the two-point islets the world's outlines carry: at least three different
                # points around some area.
                pts = list(zip(piece["pts"][0::2], piece["pts"][1::2]))
                self.assertGreaterEqual(len(set(pts)), 3)
                self.assertNotEqual(pts[0], pts[-1])
                self.assertGreaterEqual(earth.ring_area(pts), earth.NEAR_MIN_KM2)

    def test_the_neighbours_are_drawn_near_their_charts(self):
        near = {cid: {p["id"] for p in chart["body"]["near"]} for cid, chart in self.charts.items()}
        for cid in ("us", "ca"):  # each of the two charts of North America
            self.assertLessEqual({"MX", "GL", "CU"}, near[cid], cid)
        self.assertLessEqual({"ID", "TH", "SG", "BN", "PH"}, near["my"])
        self.assertNotIn("FR", near["us"] | near["ca"] | near["my"])  # far off: one of the far hexes
        self.assertIn("FR", self.doc["far"]["countries"])

    def test_the_fog_and_the_data_agree_on_how_far_outlines_are_drawn(self):
        # The browser fades the outlines out before the distance the data draws them to, so no cut edge shows.
        fog = read("js", "earth", "fog.js")
        m = re.search(r"export const NEAR_KM = \[(\d+), (\d+)\];", fog)
        self.assertIsNotNone(m, "NEAR_KM not found in web/js/earth/fog.js")
        self.assertLess(int(m.group(2)), earth.NEAR_KM)
        self.assertEqual(self.doc["fog"]["near_km"], earth.NEAR_KM)
        self.assertLess(earth.FAR_FROM_KM, earth.FAR_FULL_KM)
        self.assertGreater(earth.FAR_FROM_KM, int(m.group(2)), "a land would show both as an outline and as far hexes")


def tiny_edition(eid, spec, cols, rows, owner_of, radius=25):
    """An edition a few hexes across: every hex land at 100 m, owned as owner_of(col, row) says."""
    grid = HexGrid(radius, cols, rows)
    owner = [owner_of(*grid.col_row(i)) for i in range(grid.size)]
    n = grid.size
    world = {
        "version": 2, "grid": grid.to_dict(), "width": round((cols - 1) * SQRT3 * radius, 1), "height": round((rows - 1) * 1.5 * radius, 1),
        "owner": owner, "elev": [100 if o != -1 else -50 for o in owner], "elev_max": [120] * n,
        "water": [1 if o == -1 else 0 for o in owner], "relief": [0] * n, "cover": [5 if o >= 0 else 0 for o in owner],
        "pct": {k: [0] * n for k in earth.PCT_KEYS},
        "tables": {"water": [{"id": 0, "name": "Land"}], "relief": [{"id": 0, "name": "Flat"}], "cover": [{"id": 5, "name": "Grassland", "color": "#9fb35a"}]},
        "states": [{"abbr": eid.upper(), "name": eid.title()}], "rivers": [],
    }
    return earth.Edition(id=eid, name=eid.title(), emblem="", manifest={"projection": spec}, world=world, cities=[],
                         year=2025, grid=grid, frame=frame(spec))


class JoinTest(unittest.TestCase):
    """The join itself, on two editions of a few dozen hexes."""

    @classmethod
    def setUpClass(cls):
        albers = {"kind": "albers", "lat_1": 29.5, "lat_2": 45.5, "lat_0": 37.5, "lon_0": -96}
        x, y = earth.edition_projection(albers).forward(-100.0, 46.0)
        # The base: 8 × 6 hexes around 100°W 46°N. Its top row is land it does not own, its left column sea.
        cls.base = tiny_edition("aa", {**albers, "west_km": x - 150, "north_km": y + 95}, 8, 6,
                                lambda c, r: -1 if c == 0 else -2 if r == 0 else 0)
        # The other: 12 × 12 hexes of its own land to the north-west, in another projection, overlapping the base's top.
        lcc = {"kind": "lcc", "ellipsoid": "GRS80", "lat_1": 49, "lat_2": 77, "lat_0": 49, "lon_0": -95}
        x, y = LambertConformalConic(49, 77, 49, -95).forward(-101.0, 48.2)
        cls.other = tiny_edition("bb", {**lcc, "west_km": x - 240, "north_km": y + 200}, 12, 12, lambda c, r: 0)
        cls.cfg = {"id": "t", "name": "T", "editions": ["aa", "bb"]}
        cls.chart = earth.joined_chart(cls.cfg, [cls.base, cls.other], 49.5)

    def test_rows_are_added_in_pairs_and_the_base_hexes_keep_their_places(self):
        chart, base = self.chart, self.base
        src = chart.src
        i = next(k for k, e in enumerate(src["edition"]) if e == 0)
        col, row = chart.grid.col_row(i)
        bcol, brow = base.grid.col_row(src["cell"][i])
        add_cols, add_rows = col - bcol, row - brow
        self.assertGreater(add_cols, 0)  # the other edition reaches west of the base map
        self.assertGreater(add_rows, 0)  # ...and north of it
        self.assertEqual(add_rows % 2, 0)
        for j, owner in enumerate(base.world["owner"]):
            if owner < 0:
                continue
            c, r = base.grid.col_row(j)
            k = chart.grid.index(c + add_cols, r + add_rows)
            self.assertEqual((chart.owner[k], src["edition"][k], src["cell"][k]), (owner, 0, j))
            # The chart's frame puts the hex where the base edition's own frame does.
            lon, lat = base.frame.to_lonlat(*base.grid.center(c, r))
            x, y = chart.frame.to_map(lon, lat)
            cx, cy = chart.grid.center(c + add_cols, r + add_rows)
            self.assertAlmostEqual(x, cx, places=6)
            self.assertAlmostEqual(y, cy, places=6)

    def test_the_other_editions_land_is_found_on_the_lattice(self):
        chart = self.chart
        lo, count = chart.regions["bb"]
        self.assertEqual((chart.regions["aa"], (lo, count)), ((0, 1), (1, 1)))
        theirs = [i for i, o in enumerate(chart.owner) if o == lo]
        self.assertGreater(len(theirs), 60)
        for i in theirs:
            # Each such hex's centre is on a hex the other edition owns, the one the chart says it comes from.
            lon, lat = chart.frame.to_lonlat(*chart.centre(i))
            j = self.other.grid.cell_at(*self.other.frame.to_map(lon, lat))
            if chart.src["cell"][i] != j:  # a border hex claimed from the ring of points around its centre
                self.assertEqual(chart.src["edition"][i], 1)
                continue
            self.assertEqual(self.other.world["owner"][j], 0)
        self.assertEqual([s["nation"] for s in chart.states], ["aa", "bb"])

    def test_land_the_base_does_not_own_goes_to_the_edition_that_does(self):
        # The base map's top row is land it calls its neighbour's; the neighbour owns the ground there.
        chart = self.chart
        lo, _ = chart.regions["bb"]
        i = next(k for k, e in enumerate(chart.src["edition"]) if e == 0)
        col, row = chart.grid.col_row(i)
        bcol, brow = self.base.grid.col_row(chart.src["cell"][i])
        top = [chart.grid.index(c + col - bcol, row - brow) for c in range(1, self.base.grid.cols)]
        self.assertTrue(all(chart.owner[k] == lo for k in top), [chart.owner[k] for k in top])
        self.assertNotIn(-2, chart.owner)

    def test_outside_every_map_is_open_sea(self):
        chart = self.chart
        nowhere = [i for i, e in enumerate(chart.src["edition"]) if e < 0]
        self.assertTrue(nowhere)
        for i in nowhere:
            self.assertEqual(chart.owner[i], -1)
            self.assertIn(chart.world["water"][i], (earth.OCEAN, earth.COAST))

    def test_the_chart_is_its_first_editions(self):
        chart = self.chart
        self.assertEqual((chart.id, chart.group, chart.name), ("aa", "t", "T"))
        step_x, step_y = SQRT3 * self.base.grid.radius, 1.5 * self.base.grid.radius
        i = next(k for k, e in enumerate(chart.src["edition"]) if e == 0)
        col, row = chart.grid.col_row(i)
        bcol, brow = self.base.grid.col_row(chart.src["cell"][i])
        self.assertAlmostEqual(chart.offset[0], (col - bcol) * step_x, places=3)
        self.assertAlmostEqual(chart.offset[1], (row - brow) * step_y, places=3)
        self.assertIn("projection", chart.world)  # an Albers lattice: the terrain art can find its geography
        # Where its points are on the other edition's own map: exact at a node of the grid.
        t = chart.to["bb"]
        c, r = t["cols"] - 2, 1
        want = self.other.frame.to_map(*chart.frame.to_lonlat(c * t["step"], r * t["step"]))
        got = t["pts"][2 * (r * t["cols"] + c):2 * (r * t["cols"] + c) + 2]
        self.assertAlmostEqual(got[0], want[0], delta=0.06)
        self.assertAlmostEqual(got[1], want[1], delta=0.06)

    def test_either_edition_can_be_the_one_whose_lattice_it_is(self):
        # The other way round: the second edition's own lattice (a Lambert map, no cap), with the first joined to it.
        chart = earth.joined_chart(self.cfg, [self.other, self.base])
        self.assertEqual((chart.id, chart.group), ("bb", "t"))
        self.assertEqual(chart.regions, {"bb": (0, 1), "aa": (1, 1)})
        self.assertNotIn("projection", chart.world)
        self.assertEqual(sorted(chart.to), ["aa"])
        i = next(k for k, e in enumerate(chart.src["edition"]) if e == 0)
        col, row = chart.grid.col_row(i)
        bcol, brow = self.other.grid.col_row(chart.src["cell"][i])
        add_cols, add_rows = col - bcol, row - brow
        self.assertEqual(add_rows % 2, 0)
        for k, owner in enumerate(self.other.world["owner"]):
            c, r = self.other.grid.col_row(k)
            n = chart.grid.index(c + add_cols, r + add_rows)
            self.assertEqual((chart.owner[n], chart.src["edition"][n], chart.src["cell"][n]), (owner, 0, k))
        # The first edition's land is found on it: the part of its map that the second's does not own.
        lo, _ = chart.regions["aa"]
        theirs = [n for n, o in enumerate(chart.owner) if o == lo]
        self.assertGreater(len(theirs), 10)
        for n in theirs:
            self.assertEqual(chart.src["edition"][n], 1)
            self.assertEqual(self.base.world["owner"][chart.src["cell"][n]], 0)

    def test_the_scenes_of_a_set_of_charts(self):
        both = [earth.joined_chart(self.cfg, [self.base, self.other], 49.5), earth.joined_chart(self.cfg, [self.other, self.base])]
        alone = earth.own_chart(tiny_edition("cc", self.other.manifest["projection"], 3, 3, lambda c, r: 0))
        self.assertEqual((alone.id, alone.group, alone.offset), ("cc", "cc", (0.0, 0.0)))
        joined = earth.JOINED
        earth.JOINED = [self.cfg]
        try:
            self.assertEqual(earth.scenes([*both, alone]), {"aa": ["aa", "cc"], "bb": ["bb", "cc"], "cc": ["cc", "aa"]})
            # The menu's order may list a group's second edition first: the group's own first still stands for it.
            self.assertEqual(earth.scenes([both[1], alone, both[0]])["cc"], ["cc", "aa"])
        finally:
            earth.JOINED = joined


class HelpersTest(unittest.TestCase):
    def test_the_area_of_a_ring(self):
        self.assertEqual(earth.ring_area([(0, 0), (10, 0), (10, 5), (0, 5)]), 50)
        self.assertEqual(earth.ring_area([(0, 5), (10, 5), (10, 0), (0, 0)]), 50)  # either way round
        self.assertEqual(earth.ring_area([(0, 0), (4, 4), (0, 0)]), 0)  # a line there and back

    def test_runs_of_a_ring_carry_one_point_more_at_each_end(self):
        self.assertEqual(earth.runs([True] * 4), [[0, 1, 2, 3]])
        self.assertEqual(earth.runs([False, True, True, False, False]), [[0, 1, 2, 3]])
        self.assertEqual(earth.runs([True, False, False, True, True]), [[2, 3, 4, 0, 1]])  # a run across the ring's start
        self.assertEqual(earth.runs([False, True, False, True, False]), [[0, 1, 2], [2, 3, 4]])
        self.assertEqual(earth.runs([False] * 3), [])

    def test_long_outline_segments_get_points_in_between(self):
        ring = earth.densify([0, 0, 6, 0, 6, 1, 0, 1])
        self.assertEqual(ring[:5], [(0, 0), (1.5, 0.0), (3.0, 0.0), (4.5, 0.0), (6, 0)])
        self.assertTrue(all(max(abs(b[0] - a[0]), abs(b[1] - a[1])) <= earth.DENSIFY_DEG for a, b in zip(ring, ring[1:])))
        # A segment across the 180th meridian is left alone rather than run round the world.
        self.assertEqual(earth.densify([179, 0, -179, 0, -179, 1]), [(179, 0), (-179, 0), (-179, 1)])

    def test_a_city_takes_the_nearest_free_hex_of_its_country(self):
        grid = HexGrid(25, 6, 6)
        owner = [0 if c < 3 else 1 for c in (grid.col_row(i)[0] for i in range(grid.size))]
        mine = lambda o: o == 1
        x, y = grid.center(3, 2)
        self.assertEqual(earth.settle(grid, owner, x, y, mine, 1, set()), (grid.index(3, 2), 0))
        # Its own hex taken: a neighbouring hex of its country, one ring away.
        cell, rings = earth.settle(grid, owner, x, y, mine, 1, {grid.index(3, 2)})
        self.assertEqual(rings, 1)
        self.assertTrue(mine(owner[cell]))
        # On the other country's land: the nearest hex of its own.
        cell, rings = earth.settle(grid, owner, *grid.center(2, 2), mine, 1, set())
        self.assertEqual((owner[cell], rings), (1, 1))
        # Nowhere near its country.
        self.assertEqual(earth.settle(grid, [0] * grid.size, x, y, mine, 1, set()), (-1, -1))


class EarthPageTest(unittest.TestCase):
    def test_earths_address_opens_an_editions_page(self):
        # Earth is no page of its own: ?map=earth is an edition's page, flown out to the whole map.
        loader = read("js", "app", "edition.js")
        self.assertIn("export const EDITION_ID = ids.includes(requested) ? requested : adopted ? adopted.id : DEFAULT_EDITION;", loader)
        self.assertIn("export const ON_EARTH = OPENS_ON_EARTH && !adopted;", loader)
        self.assertIn('export const edition = await loadJSON(new URL("edition.json", EDITION_URL));', loader)
        home = read("js", "app", "home.js")
        self.assertIn('new URLSearchParams(location.search).get("map") === EARTH.id', home)
        boot = read("js", "boot.js")
        self.assertNotIn("earth/", boot)
        for gone in ("js/earth/main.js", "js/earth/details.js", "js/earth/minimap.js", "css/earth.css"):
            self.assertFalse((WEB / gone).exists(), f"web/{gone}: the page of its own that Earth was")
        main = read("js", "main.js")
        self.assertIn('const { loadAround } = await import("./earth/around.js");', main)
        self.assertIn("if (ON_EARTH && !userMoved) showEarth(", main)
        # Another edition's own page drops ?map=: it opens on that edition's home view, or where a click named.
        m = re.search(r"export function editionUrl\(.*?\n\}", home, re.S)
        self.assertIn('target.searchParams.delete("map");', m.group(0))

    def test_the_page_draws_its_own_map_and_earth_only_what_is_around_it(self):
        # The lenses, panels, reports and figures are the page's own, for its own edition. What draws the others
        # reads none of them, so no figure of one edition is ever set beside another's.
        for name in ("around.js", "render.js", "scene.js", "fog.js"):
            src = read("js", "earth", name)
            with self.subTest(file=name):
                for part in ("ext/advisors", "ui/yieldReport", "ui/lenses", "ui/infoPanel", "ui/cityPanel", "ui/statePanel", "app/edition"):
                    self.assertNotRegex(src, rf'from "[^"]*{part}', f"{name} reads {part}")
                self.assertNotRegex(src, r"\.(gdp|median_income|unemployment|yields|jobs|growth)\b")
        # A chart is drawn as terrain, whatever lens the page has on.
        render = read("js", "earth", "render.js")
        self.assertEqual(render.count("lens: null, showResources: false, edgeFog: false, labels,"), 2)
        self.assertNotIn("lens:", render.replace("lens: null", ""))
        # The page draws its own map as before where nothing else is in view, and hands it to Earth elsewhere.
        main = read("js", "main.js")
        self.assertIn("if (around && !around.pure(vp)) {", main)
        self.assertIn("} else drawStatic(cctx, vp, w, { ...own, edgeFog: !around });", main)
        # Another edition's land opens that edition's own page; it is never drawn with this page's figures.
        self.assertIn("location.assign(farUrl(hit, mx, my));", main)

    def test_crossing_to_another_edition_lands_on_the_place_and_takes_one_back(self):
        # The page that opens reads the view it was handed once, and drops it from its address in the same history
        # entry (tests/js/earthArrival.test.mjs); handed over from far out, it opens on the place, as a link to it does.
        main = read("js", "main.js")
        self.assertIn('url.register("px", { get: () => null, set() {}, transient: true });', main)
        self.assertIn("const at = handed != null && handed < fitScale() * FAR_OUT ? null : p.at;", main)
        # Far out, an edition's name is a mark to click; "Earth" frames every edition, on a phone too.
        self.assertIn("const named = around.nameAt(mx, my, cam, ownNameShown(cam.scale));", main)
        self.assertIn("const b = around.whole;", main)
        self.assertNotIn("earthBox", read("js", "earth", "around.js"))

    def test_the_border_between_two_editions_is_a_national_border(self):
        world = read("js", "world.js")
        self.assertIn("const nationOf = world.states.map((s) => s.nation ?? null);", world)
        self.assertIn("(nationOf[oj] === nationOf[o] ? stateLines : nationLines).push(...seg);", world)
        # An edition's own world.json names no nations, so its borders are drawn as before.
        for eid, w in Pack.get()[2].items():
            self.assertFalse(any("nation" in s for s in w["states"]), eid)

    def test_the_home_page_and_every_menu_lead_to_earth(self):
        ports = read("js", "ext", "ports", "index.js")
        self.assertIn("${editions.length > 1 ? earthTile(editions.length) : \"\"}${editions.map(tile).join(\"\")}", ports)
        # A link, so it opens in a new tab too; over an edition a plain click flies that edition out instead.
        self.assertIn('href="${esc(new URL(earthUrl(EDITION_ID)).search)}" data-act="earth"', ports)
        self.assertIn("if (value === EARTH_VALUE) return showEarth();", ports)
        self.assertIn("if (!app.showEarth()) location.assign(earthUrl(EDITION_ID));", ports)
        self.assertNotIn("app.earth", ports)  # no page of Earth's own to tell apart from an edition's

    def test_the_view_rules_in_javascript(self):
        node = find_node()
        if node is None:
            self.skipTest("needs Node.js %d or newer" % NODE_NEEDED)
        tests = sorted(str(p.relative_to(ROOT)) for p in (ROOT / "tests" / "js").glob("earth*.test.mjs"))
        self.assertTrue(tests)
        run = subprocess.run([str(node), "--test", *tests], cwd=ROOT, capture_output=True, text=True, timeout=300)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)


if __name__ == "__main__":
    unittest.main()
