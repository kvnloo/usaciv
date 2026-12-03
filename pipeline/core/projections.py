"""The editions' map projections, in plain Python.

Every edition's map is in "map km": a projection of the Earth, shifted so that the map's top-left corner is (0, 0)
and y points down. Its manifest says which projection (docs/EDITIONS.md, `projection`). `frame(spec)` turns that
declaration into a MapFrame, which converts between longitude/latitude and the edition's map km, so that one
edition's hexes can be found from another's (pipeline/earth.py joins the editions into one map this way).

The formulas are Snyder's ("Map Projections: A Working Manual", USGS 1987). tests/test_projections.py checks them
against pyproj where that is installed, and against each edition's own map everywhere.
"""

from __future__ import annotations

import math

from .geo import Albers, R_EARTH_KM

#: Semi-major axis (m) and inverse flattening.
ELLIPSOIDS = {"GRS80": (6378137.0, 298.257222101), "WGS84": (6378137.0, 298.257223563)}


def _wrap(dlam: float) -> float:
    """A longitude difference in radians, brought into [-pi, pi)."""
    return (dlam + math.pi) % (2 * math.pi) - math.pi


class AlbersSphere:
    """Albers equal-area conic on a sphere: the U.S. edition's projection (core.geo.Albers). Kilometres."""

    def __init__(self, lat_1: float, lat_2: float, lat_0: float, lon_0: float):
        self._albers = Albers(lat_1, lat_2, lat_0, lon_0)
        self.lon_0 = lon_0

    def forward(self, lon: float, lat: float) -> tuple[float, float]:
        return self._albers(self.lon_0 + math.degrees(_wrap(math.radians(lon - self.lon_0))), lat)

    def inverse(self, x: float, y: float) -> tuple[float, float]:
        return self._albers.inverse(x, y)


class CappedAlbers:
    """Albers equal-area conic up to `lat_cap`, and the same cone continued conformally north of it.

    Albers keeps areas true by squeezing the far north flat: at 70°N a shape is 1.9 times as wide as it is tall, and
    at 80°N 5 times. That suits a map of the lower 48 states and ruins one that reaches the Arctic. North of
    `lat_cap` this projection keeps the cone (the meridians stay the same straight lines, so the two parts meet
    without a seam) and spaces the parallels as Lambert's conformal conic does: shapes stay true and sizes grow
    slowly instead (by 9% at 60°N, 24% at 70°N, 59% at 80°N). South of `lat_cap` it is the Albers projection
    exactly, so a map drawn in that projection keeps every one of its hexes.
    """

    def __init__(self, lat_1: float, lat_2: float, lat_0: float, lon_0: float, lat_cap: float):
        self._albers = Albers(lat_1, lat_2, lat_0, lon_0)
        self.lon_0 = lon_0
        self.lat_cap = lat_cap
        self.n = self._albers.n
        self.rho0 = self._albers.rho0
        self.rho_cap = self._rho_albers(lat_cap)
        self.t_cap = math.tan(math.pi / 4 - math.radians(lat_cap) / 2)

    def _rho_albers(self, lat: float) -> float:
        a = self._albers
        return R_EARTH_KM * math.sqrt(a.c - 2 * a.n * math.sin(math.radians(lat))) / a.n

    def rho(self, lat: float) -> float:
        """Distance from the cone's apex of the parallel at `lat`, in km."""
        if lat <= self.lat_cap:
            return self._rho_albers(lat)
        t = math.tan(math.pi / 4 - math.radians(min(lat, 90.0)) / 2)
        return self.rho_cap * (t / self.t_cap) ** self.n

    def forward(self, lon: float, lat: float) -> tuple[float, float]:
        rho = self.rho(lat)
        theta = self.n * _wrap(math.radians(lon - self.lon_0))
        return rho * math.sin(theta), self.rho0 - rho * math.cos(theta)

    def inverse(self, x: float, y: float) -> tuple[float, float]:
        dy = self.rho0 - y
        rho = math.hypot(x, dy)
        if rho >= self.rho_cap:
            return self._albers.inverse(x, y)
        lon = self.lon_0 + math.degrees(math.atan2(x, dy) / self.n)
        t = self.t_cap * (rho / self.rho_cap) ** (1 / self.n)
        return lon, math.degrees(math.pi / 2 - 2 * math.atan(t))

    def scale(self, lat: float) -> float:
        """How many map km one true km along the parallel at `lat` takes (1 on Albers' standard parallels)."""
        return self.n * self.rho(lat) / (R_EARTH_KM * math.cos(math.radians(lat)))


class LambertConformalConic:
    """Lambert conformal conic with two standard parallels on an ellipsoid (Snyder 15-7 … 15-11). Kilometres."""

    def __init__(self, lat_1: float, lat_2: float, lat_0: float, lon_0: float, ellipsoid: str = "GRS80"):
        a, inv_f = ELLIPSOIDS[ellipsoid]
        f = 1 / inv_f
        self.a = a / 1000
        self.e = math.sqrt(f * (2 - f))
        self.lon_0 = lon_0
        p1, p2, p0 = (math.radians(v) for v in (lat_1, lat_2, lat_0))
        m1, m2 = self._m(p1), self._m(p2)
        t1, t2, t0 = self._t(p1), self._t(p2), self._t(p0)
        self.n = math.sin(p1) if lat_1 == lat_2 else (math.log(m1) - math.log(m2)) / (math.log(t1) - math.log(t2))
        self.f = m1 / (self.n * t1 ** self.n)
        self.rho0 = self.a * self.f * t0 ** self.n

    def _m(self, phi: float) -> float:
        s = math.sin(phi)
        return math.cos(phi) / math.sqrt(1 - (self.e * s) ** 2)

    def _t(self, phi: float) -> float:
        es = self.e * math.sin(phi)
        return math.tan(math.pi / 4 - phi / 2) / ((1 - es) / (1 + es)) ** (self.e / 2)

    def forward(self, lon: float, lat: float) -> tuple[float, float]:
        rho = self.a * self.f * self._t(math.radians(lat)) ** self.n
        theta = self.n * _wrap(math.radians(lon - self.lon_0))
        return rho * math.sin(theta), self.rho0 - rho * math.cos(theta)

    def inverse(self, x: float, y: float) -> tuple[float, float]:
        dy = self.rho0 - y
        rho = math.copysign(math.hypot(x, dy), self.n)
        theta = math.atan2(x, dy) if self.n > 0 else math.atan2(-x, -dy)
        t = (rho / (self.a * self.f)) ** (1 / self.n)
        phi = math.pi / 2 - 2 * math.atan(t)
        for _ in range(12):
            es = self.e * math.sin(phi)
            nxt = math.pi / 2 - 2 * math.atan(t * ((1 - es) / (1 + es)) ** (self.e / 2))
            if abs(nxt - phi) < 1e-13:
                phi = nxt
                break
            phi = nxt
        return self.lon_0 + math.degrees(theta / self.n), math.degrees(phi)


class LambertAzimuthalEqualArea:
    """Lambert azimuthal equal-area, oblique aspect, on an ellipsoid (Snyder 24-17 … 24-33). Kilometres."""

    def __init__(self, lat_0: float, lon_0: float, ellipsoid: str = "WGS84"):
        a, inv_f = ELLIPSOIDS[ellipsoid]
        f = 1 / inv_f
        self.a = a / 1000
        self.e2 = f * (2 - f)
        self.e = math.sqrt(self.e2)
        self.lon_0 = lon_0
        p0 = math.radians(lat_0)
        self.qp = self._q(math.pi / 2)
        self.rq = self.a * math.sqrt(self.qp / 2)
        beta0 = math.asin(self._q(p0) / self.qp)
        self.sin_b0, self.cos_b0 = math.sin(beta0), math.cos(beta0)
        m0 = math.cos(p0) / math.sqrt(1 - self.e2 * math.sin(p0) ** 2)
        self.d = self.a * m0 / (self.rq * self.cos_b0)

    def _q(self, phi: float) -> float:
        s = math.sin(phi)
        es = self.e * s
        return (1 - self.e2) * (s / (1 - es * es) - math.log((1 - es) / (1 + es)) / (2 * self.e))

    def forward(self, lon: float, lat: float) -> tuple[float, float]:
        beta = math.asin(max(-1.0, min(1.0, self._q(math.radians(lat)) / self.qp)))
        dlam = _wrap(math.radians(lon - self.lon_0))
        sb, cb = math.sin(beta), math.cos(beta)
        b = self.rq * math.sqrt(2 / max(1e-12, 1 + self.sin_b0 * sb + self.cos_b0 * cb * math.cos(dlam)))
        return b * self.d * cb * math.sin(dlam), (b / self.d) * (self.cos_b0 * sb - self.sin_b0 * cb * math.cos(dlam))

    def inverse(self, x: float, y: float) -> tuple[float, float]:
        rho = math.hypot(x / self.d, self.d * y)
        if rho < 1e-12:
            beta, lam = math.asin(self.sin_b0), 0.0
        else:
            ce = 2 * math.asin(min(1.0, rho / (2 * self.rq)))
            sc, cc = math.sin(ce), math.cos(ce)
            beta = math.asin(max(-1.0, min(1.0, cc * self.sin_b0 + self.d * y * sc * self.cos_b0 / rho)))
            lam = math.atan2(x * sc, self.d * rho * self.cos_b0 * cc - self.d ** 2 * y * self.sin_b0 * sc)
        e2 = self.e2
        phi = (beta
               + (e2 / 3 + 31 * e2 ** 2 / 180 + 517 * e2 ** 3 / 5040) * math.sin(2 * beta)
               + (23 * e2 ** 2 / 360 + 251 * e2 ** 3 / 3780) * math.sin(4 * beta)
               + (761 * e2 ** 3 / 45360) * math.sin(6 * beta))
        return self.lon_0 + math.degrees(lam), math.degrees(phi)


class Equirectangular:
    """Equidistant cylindrical on a sphere: straight meridians and parallels, true to scale along `lat_ts`."""

    def __init__(self, lat_ts: float, lon_0: float = 0.0):
        self.lon_0 = lon_0
        self.kx = R_EARTH_KM * math.cos(math.radians(lat_ts))

    def forward(self, lon: float, lat: float) -> tuple[float, float]:
        return self.kx * _wrap(math.radians(lon - self.lon_0)), R_EARTH_KM * math.radians(lat)

    def inverse(self, x: float, y: float) -> tuple[float, float]:
        return self.lon_0 + math.degrees(x / self.kx), math.degrees(y / R_EARTH_KM)


class MapFrame:
    """A projection placed as a map: longitude/latitude ↔ map km, origin at the top-left corner, y down."""

    def __init__(self, projection, west_km: float, north_km: float):
        self.projection = projection
        self.west_km = west_km
        self.north_km = north_km

    def to_map(self, lon: float, lat: float) -> tuple[float, float]:
        x, y = self.projection.forward(lon, lat)
        return x - self.west_km, self.north_km - y

    def to_lonlat(self, x: float, y: float) -> tuple[float, float]:
        return self.projection.inverse(x + self.west_km, self.north_km - y)

    def shifted(self, dx: float, dy: float) -> "MapFrame":
        """The same map with its origin moved `dx` km west and `dy` km north (a lattice grown on those sides)."""
        return MapFrame(self.projection, self.west_km - dx, self.north_km + dy)


def projection(spec: dict):
    """The projection a manifest's `projection` object names (without its placement on the map)."""
    kind = spec.get("kind")
    if kind == "albers":
        return AlbersSphere(spec["lat_1"], spec["lat_2"], spec["lat_0"], spec["lon_0"])
    if kind == "lcc":
        return LambertConformalConic(spec["lat_1"], spec["lat_2"], spec["lat_0"], spec["lon_0"], spec.get("ellipsoid", "GRS80"))
    if kind == "laea":
        return LambertAzimuthalEqualArea(spec["lat_0"], spec["lon_0"], spec.get("ellipsoid", "WGS84"))
    raise ValueError(f"unknown projection kind: {kind!r}")


def frame(spec: dict) -> MapFrame:
    """The map frame of an edition, from its manifest's `projection`: {kind, …, west_km, north_km}."""
    return MapFrame(projection(spec), float(spec["west_km"]), float(spec["north_km"]))
