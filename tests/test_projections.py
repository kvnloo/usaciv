"""Tests for the editions' map projections (pipeline/core/projections.py) and for the `projection` each edition's
manifest declares (docs/EDITIONS.md).

The projections are checked three ways: against values pyproj 3.7.2 gave for the same definitions (kept here, so the
tests need only the standard library), against pyproj itself where the build group is installed, and against each
edition's own map: through its declared projection, its hexes must lie on its country in the world's outlines."""

import json
import math
import random
import unittest
from pathlib import Path

from pipeline.core.hexgrid import HexGrid
from pipeline.core.projections import (
    AlbersSphere, CappedAlbers, Equirectangular, LambertAzimuthalEqualArea, LambertConformalConic, MapFrame, frame,
    projection,
)

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "web" / "data"

# (lon, lat, x km, y km) from pyproj 3.7.2.
LCC_3978 = [  # EPSG:3978, NAD83 / Canada Atlas Lambert
    (-79.38, 43.65, 1277.7332, -443.8614), (-123.12, 49.28, -1977.9019, 475.5967), (-52.71, 47.56, 2970.5084, 864.9845),
    (-135.05, 60.72, -1985.6243, 1928.8717), (-62.35, 82.5, 476.8948, 3808.1962), (-95, 49, 0.0, 0.0),
]
LAEA_MY = [  # +proj=laea +lat_0=4 +lon_0=109.5 +datum=WGS84
    (101.69, 3.14, -867.4514, -91.2143), (116.07, 5.98, 727.1206, 222.1919), (110.33, 1.53, 92.3825, -273.0658),
    (100.33, 5.41, -1015.2575, 162.0549), (109.5, 4.0, 0.0, 0.0), (119.2, 7.3, 1070.2422, 372.4705),
]
AEA_US = [  # +proj=aea +lat_1=29.5 +lat_2=45.5 +lat_0=37.5 +lon_0=-96 +R=6371008.8
    (-73.94, 40.66, 1828.333, 567.8498), (-118.41, 34.02, -2030.8773, -149.8913), (-96, 37.5, 0.0, 0.0),
    (-80.21, 25.78, 1589.2138, -1174.5696), (-122.35, 47.62, -1963.1382, 1404.48), (-67.0, 44.8, 2248.689, 1163.4645),
]
CASES = [
    ("lcc", LambertConformalConic(49, 77, 49, -95, "GRS80"), LCC_3978, 3978, (-170, 20, -20, 89.5)),
    ("laea", LambertAzimuthalEqualArea(4, 109.5, "WGS84"), LAEA_MY, "+proj=laea +lat_0=4 +lon_0=109.5 +datum=WGS84 +units=m", (60, -40, 160, 50)),
    ("albers", AlbersSphere(29.5, 45.5, 37.5, -96), AEA_US, "+proj=aea +lat_1=29.5 +lat_2=45.5 +lat_0=37.5 +lon_0=-96 +R=6371008.8 +units=m", (-170, 0, -20, 89)),
]


def point_in_ring(x, y, ring):
    inside = False
    j = len(ring) - 2
    for i in range(0, len(ring), 2):
        xi, yi, xj, yj = ring[i], ring[i + 1], ring[j], ring[j + 1]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


class ProjectionTest(unittest.TestCase):
    def test_forward_matches_the_reference_values(self):
        for name, proj, values, _, _ in CASES:
            for lon, lat, x, y in values:
                with self.subTest(projection=name, lon=lon, lat=lat):
                    px, py = proj.forward(lon, lat)
                    self.assertAlmostEqual(px, x, places=3)  # the references are rounded to 0.1 m
                    self.assertAlmostEqual(py, y, places=3)

    def test_inverse_undoes_forward(self):
        rng = random.Random(11)
        for name, proj, _, _, (lon0, lat0, lon1, lat1) in CASES:
            for _ in range(500):
                lon, lat = rng.uniform(lon0, lon1), rng.uniform(lat0, lat1)
                back = proj.inverse(*proj.forward(lon, lat))
                self.assertAlmostEqual(back[0], lon, places=6, msg=name)
                self.assertAlmostEqual(back[1], lat, places=6, msg=name)

    def test_against_pyproj_where_it_is_installed(self):
        try:
            from pyproj import Transformer
        except ImportError:
            self.skipTest("pyproj is in the build group: uv run --group build python -m unittest tests.test_projections")
        rng = random.Random(5)
        for name, proj, _, crs, (lon0, lat0, lon1, lat1) in CASES:
            reference = Transformer.from_crs(4326, crs, always_xy=True)
            for _ in range(1000):
                lon, lat = rng.uniform(lon0, lon1), rng.uniform(lat0, lat1)
                x, y = proj.forward(lon, lat)
                rx, ry = reference.transform(lon, lat)
                self.assertAlmostEqual(x, rx / 1000, places=6, msg=name)  # a millimetre
                self.assertAlmostEqual(y, ry / 1000, places=6, msg=name)

    def test_equirectangular_is_true_to_scale_on_its_parallel(self):
        proj = Equirectangular(38.0)
        x0, y0 = proj.forward(0, 38)
        x1, _ = proj.forward(1, 38)
        self.assertAlmostEqual(x1 - x0, 6371.0088 * math.radians(1) * math.cos(math.radians(38)), places=6)
        _, y1 = proj.forward(0, 39)
        self.assertAlmostEqual(y1 - y0, 6371.0088 * math.radians(1), places=6)
        self.assertEqual([round(v, 9) for v in proj.inverse(*proj.forward(-141.5, -33.25))], [-141.5, -33.25])


class CappedAlbersTest(unittest.TestCase):
    """The U.S. edition's Albers projection continued north of 49.5°N, for the chart it shares with Canada."""

    def setUp(self):
        self.albers = AlbersSphere(29.5, 45.5, 37.5, -96)
        self.capped = CappedAlbers(29.5, 45.5, 37.5, -96, 49.5)

    def test_it_is_albers_south_of_the_cap(self):
        # So every hex of the U.S. edition keeps its place (to a thousandth of a millimetre: the two add up the same
        # terms in a different order).
        rng = random.Random(3)
        for _ in range(500):
            lon, lat = rng.uniform(-130, -60), rng.uniform(20, 49.5)
            for mine, theirs in zip(self.capped.forward(lon, lat), self.albers.forward(lon, lat)):
                self.assertAlmostEqual(mine, theirs, places=9)
            x, y = self.albers.forward(lon, lat)
            self.assertEqual(self.capped.inverse(x, y), self.albers.inverse(x, y))

    def test_the_two_parts_meet_at_the_cap(self):
        for lon in (-140, -96, -52):
            below = self.capped.forward(lon, 49.5)
            above = self.capped.forward(lon, 49.5 + 1e-9)
            self.assertAlmostEqual(below[0], above[0], places=4)
            self.assertAlmostEqual(below[1], above[1], places=4)

    def test_meridians_stay_the_same_straight_lines(self):
        # The cone does not change: a meridian's direction from the apex is the same on both sides of the cap.
        apex_y = self.capped.rho0
        for lon in (-141, -120, -75, -52.6):
            angles = []
            for lat in (30, 49, 55, 70, 83):
                x, y = self.capped.forward(lon, lat)
                angles.append(math.atan2(x, apex_y - y))
            for a in angles:
                self.assertAlmostEqual(a, angles[0], places=10)

    def test_north_of_the_cap_shapes_stay_true(self):
        # Conformal there: a small step north and a small step east of the same true length are as long on the map.
        for lat in (52, 60, 70, 80):
            x, y = self.capped.forward(-100, lat)
            xn, yn = self.capped.forward(-100, lat + 1e-4)
            xe, ye = self.capped.forward(-100 + 1e-4 / math.cos(math.radians(lat)), lat)
            north, east = math.hypot(xn - x, yn - y), math.hypot(xe - x, ye - y)
            self.assertAlmostEqual(north / east, 1, places=4)

    def test_the_arctic_grows_instead_of_flattening(self):
        # Albers would make a shape at 70°N 1.9 times as wide as tall; here it keeps its shape and is 24% larger.
        self.assertAlmostEqual(self.capped.scale(45.5), 1.0, places=6)
        self.assertAlmostEqual(self.capped.scale(60), 1.087, places=3)
        self.assertAlmostEqual(self.capped.scale(70), 1.235, places=3)
        self.assertLess(self.capped.scale(83), 1.85)

    def test_inverse_undoes_forward_on_both_sides(self):
        rng = random.Random(8)
        for _ in range(1000):
            lon, lat = rng.uniform(-179, 0), rng.uniform(5, 89.5)
            back = self.capped.inverse(*self.capped.forward(lon, lat))
            self.assertAlmostEqual(back[0], lon, places=8)
            self.assertAlmostEqual(back[1], lat, places=8)


class EditionProjectionTest(unittest.TestCase):
    """Each edition's manifest says how its map km relate to longitude and latitude."""

    @classmethod
    def setUpClass(cls):
        cls.outlines = {c["id"]: c for c in json.loads((DATA / "world-outlines.json").read_text(encoding="utf-8"))["countries"]}
        cls.editions = {}
        for entry in json.loads((DATA / "editions.json").read_text(encoding="utf-8"))["editions"]:
            folder = DATA / entry["id"]
            cls.editions[entry["id"]] = (
                json.loads((folder / "edition.json").read_text(encoding="utf-8")),
                json.loads((folder / "world.json").read_text(encoding="utf-8")),
            )

    def agreement(self, world, spec, country):
        """The share of the edition's own hexes whose centre is inside the country's outline."""
        grid = HexGrid(world["grid"]["radius"], world["grid"]["cols"], world["grid"]["rows"])
        fr = frame(spec)
        rings = self.outlines[country]["rings"]
        inside = total = 0
        for i, owner in enumerate(world["owner"]):
            if owner < 0 or i % 3:  # a third of the hexes is plenty
                continue
            lon, lat = fr.to_lonlat(*grid.center(*grid.col_row(i)))
            total += 1
            inside += any(point_in_ring(lon, lat, ring) for ring in rings)
        return inside / total

    def test_every_edition_declares_a_projection(self):
        for eid, (manifest, _) in self.editions.items():
            with self.subTest(edition=eid):
                spec = manifest.get("projection")
                self.assertIsInstance(spec, dict, f"{eid}: edition.json needs `projection` (docs/EDITIONS.md)")
                self.assertIn(spec.get("kind"), ("albers", "lcc", "laea"))
                self.assertIsInstance(spec.get("west_km"), (int, float))
                self.assertIsInstance(spec.get("north_km"), (int, float))
                projection(spec)  # builds

    def test_the_hexes_lie_on_the_country(self):
        # The outlines are simplified to about 24 km and a hex is 6 to 25 km, so the two never agree on every hex of
        # a coast; a map origin 60 km off loses 3 to 20 points of agreement, which is what this guards against.
        for eid, (manifest, world) in self.editions.items():
            with self.subTest(edition=eid):
                spec = manifest["projection"]
                here = self.agreement(world, spec, eid.upper())
                self.assertGreater(here, 0.9, f"{eid}: only {here:.1%} of its hexes are on its country")
                for key, shift in (("west_km", 60), ("west_km", -60), ("north_km", 60), ("north_km", -60)):
                    moved = self.agreement(world, {**spec, key: spec[key] + shift}, eid.upper())
                    self.assertGreater(here, moved, f"{eid}: {key} fits better {shift:+} km away")

    def test_the_map_corner_is_the_origin(self):
        # Map km start at the top-left corner and y runs down: a point further south or east has larger map km.
        for eid, (manifest, world) in self.editions.items():
            with self.subTest(edition=eid):
                fr = frame(manifest["projection"])
                lon, lat = fr.to_lonlat(world["width"] / 2, world["height"] / 2)
                x, y = fr.to_map(lon, lat)
                self.assertAlmostEqual(x, world["width"] / 2, places=4)  # to 10 cm: one inverse is a short series
                self.assertAlmostEqual(y, world["height"] / 2, places=4)
                self.assertGreater(fr.to_map(lon, lat - 1)[1], y)
                self.assertGreater(fr.to_map(lon + 1, lat)[0], x)

    def test_the_us_projection_is_the_one_the_terrain_art_uses(self):
        # web/js/render/art/terrain.js places its geography (mesas, section-line fields) with the same numbers.
        art = (ROOT / "web" / "js" / "render" / "art" / "terrain.js").read_text(encoding="utf-8")
        spec = self.editions["us"][0]["projection"]
        self.assertIn("min_x: -2350.109311515341, max_y: 1559.2228881834299, margin: 200", art)
        self.assertAlmostEqual(spec["west_km"], -2350.109311515341 - 200, places=9)
        self.assertAlmostEqual(spec["north_km"], 1559.2228881834299 + 200, places=9)
        self.assertEqual((spec["lat_1"], spec["lat_2"], spec["lat_0"], spec["lon_0"]), (29.5, 45.5, 37.5, -96))

    def test_a_frame_moved_with_its_lattice_keeps_every_point(self):
        fr = MapFrame(AlbersSphere(29.5, 45.5, 37.5, -96), -2550.0, 1759.0)
        moved = fr.shifted(433.0, 300.0)
        x, y = fr.to_map(-100, 40)
        mx, my = moved.to_map(-100, 40)
        self.assertAlmostEqual(mx, x + 433.0, places=9)
        self.assertAlmostEqual(my, y + 300.0, places=9)


if __name__ == "__main__":
    unittest.main()
