# Earth: the rest of the world around every edition

An edition is one country on a map of its own. Earth is everything around it: on every edition's page the map does
not end at the country's border. The other editions are there as hexes, Canada joined to the United States along
their border and Malaysia across the Pacific, and the rest of the world around them, drawn fainter because nobody
has made it an edition yet. You scroll from one country into the next, as on a strategy game's world map.

Earth is not a page of its own. The page is always an edition's, with that edition's lenses, panels, reports and
city view, and that edition is the map's current country. Click another edition's land and its page opens at the
same spot: the map stays, the current country changes.

`?map=earth` opens an edition's page flown out to the whole map. The map menu lists it on every page ("Earth: all
editions"), and so does the world map's list of editions.

## What a visitor sees

- **The edition's own map, exactly as it is alone**: the same hexes, the same home view, the same everything on
  them. A view that shows nothing but that map is drawn by the same code path as before there was anything around it.
- **The other editions as hexes**: terrain, rivers, coasts, region borders and names, city tiles, and the plates of
  their larger cities where the page's own leave room. The line between two editions is a national border. A lens
  colours the current edition only: while one is on, the other editions lose their colour and step back, so their
  terrain is not read as values.
- **The other lands**: countries near an edition as flat outlines, the rest of the world as dim coarse hexes. No
  map ends in a straight edge: each country's hexes fade out a short way off its land.
- **Another edition's land answers the pointer**: its region or city, and whose it is. A click opens that edition's
  page with that region or city selected and the place under the pointer still under it; a city then comes to the
  middle of the map beside its panel, as a click on one of the page's own cities brings it (and on a phone so does a
  region, which the bottom sheet would hide). From far out, where that edition is drawn smaller than its own page's
  home view by `FAR_OUT` (main.js), its page opens on the place instead, as a link to it would: the zoom of half the
  world is no use there. On a touch screen a tap shows a card with a button for all this, so no tap leaves the page
  by accident. One Back returns to the page the click came from.
- **A country without an edition** lights up under the pointer; a click shows a card that leads to its place on the
  world map, where its community maps are.
- **Far out**, where a country is small on screen, it carries its name and only its capital keeps a plate. A name
  stays readable however small its country (Malaysia on a phone is a few pixels wide), and it is what to point at:
  another edition's name opens that edition, the page's own flies back to its map. The minimap shows the whole
  world once the view has left the edition's own map. `E` flies out to every edition, on a phone too.
- **Search** finds the other editions' cities and regions too, after the page's own; picking one opens its edition.
- **No figures side by side.** The editions' numbers come from different statistical offices and years. Every
  figure on the page is the current edition's; of another edition's city the pointer shows its population with its
  year, and everything else is one click away, on that edition's own page.

## Why every edition has a chart of its own

An edition's data is tied to its hexes: its cities, counties, roads, resources and districts all name hexes of its
own lattice, in its own projection. So the current edition must be drawn on its own hexes, and the others fitted
around those. The United States seen from Canada's page is therefore not the United States of its own page: it is
looked up again on Canada's lattice. Switching the current country between two joined editions re-forms the map a
little: north turns a few degrees, and the hexes of the country you left are redrawn on the other's lattice.

## How it is built

`pipeline/earth.py` builds `web/data/earth/` from the editions' published files and the world's outlines. It needs
no raw inputs and no network, and takes a few seconds:

```sh
uv run python -m pipeline.earth            # rebuild web/data/earth/
uv run python -m pipeline.earth --check    # say whether it is up to date, and change nothing
```

Run it after anything it reads has changed: an edition's `world.json`, `cities.json`, `nation.json` or `edition.json`,
`editions.json`, or `world-outlines.json`. `earth.json` records the SHA-256 of each of those files, and
`tests/test_earth.py` fails while they differ from the files in the repository.

### Charts

A **chart** is a hex lattice with the land of one or more editions on it. Every edition has one, named after it.

- An edition that borders no other edition is a chart by itself: its own lattice and its own `world.json`, read as
  it is. Malaysia's 6 km hexes stay 6 km hexes.
- Editions that share a land border are on each other's charts, so that the border is one line of hexes and not two
  lattices meeting at an angle. `JOINED` in `pipeline/earth.py` lists them: the United States and Canada. Each one's
  chart is **its own lattice, grown** to hold the other:

1. Columns are added on the left and rows on top, an even number of rows, so every hex of the chart's own edition
   keeps its place and its neighbours (`offset` says where its own map begins on the chart). Each hex that edition
   owns is copied as it is: same terrain, same region.
2. Every other hex looks up the joined edition's map at its own centre (through the two projections, see below).
   Where that map has the joined edition's land, the hex takes that hex's terrain and region.
3. Along the border the two lattices never agree on every hex. A hex the chart's own edition calls a neighbour's
   land goes to the joined edition when it owns ground within 15 km of the hex's centre (six points around the
   centre are tried). Where its map has water there instead, a lake or an inlet the own edition's coarser view of
   its neighbours missed, the hex is water.
4. Elsewhere inside the own edition's map, its sea and its other neighbours stay as it has them. Outside it, the
   chart shows what the joined edition's map shows, and open sea where no map reaches.
5. Sea beside land is coast, whichever map each came from.

The own edition's cities keep their hexes. A joined edition's city takes the hex at its true position when that hex
is its own country's and free, else the nearest such hex (its own region's first), up to three hexes away: on the
U.S. chart 119 of Canada's 152 cities are on the hex at their position and none is more than two away; on Canada's,
484 of the 524 U.S. cities are, and one is three away. Each edition's rivers are drawn where the chart's hexes are
that edition's.

`tests/test_earth.py` checks all of this on both built charts: the own edition's hexes unchanged, every hex equal to
the hex it says it comes from, no land left unowned between two editions, every city on a hex of its own country.

### Scenes

A **scene** is what one edition's page draws: its own chart, and one chart for every other group of editions.
`earth.json` lists them: the U.S. page draws `us` (with Canada on it) and `my`; Canada's draws `ca` (with the
United States on it) and `my`; Malaysia's draws `my` and `us`, the first chart of North America.

### The projections away from home

A lattice's projection suits its own country. Away from it, shapes or sizes go wrong, and the build does what it can:

- **The U.S. chart** is in an Albers equal-area conic that suits the lower 48 states. Albers keeps areas true by
  squeezing the far north flat: at 70°N a shape is 1.9 times as wide as it is tall, and Canada reaches 83°N. So the
  chart uses that projection up to 49.5°N, north of every U.S. hex, and continues the same cone conformally beyond
  it (`CappedAlbers` in `pipeline/core/projections.py`, `LAT_CAP` in `pipeline/earth.py`). The meridians stay the
  same straight lines, so the two parts meet without a seam, and north of the cap shapes stay true while sizes grow.
- **Canada's chart** is in the Canada Atlas Lambert, conformal everywhere: shapes stay true to the Gulf of Mexico,
  and sizes grow slowly southward.

| Latitude | 25°N | 30°N | 40°N | 49°N | 60°N | 70°N | 80°N |
| --- | --- | --- | --- | --- | --- | --- | --- |
| U.S. chart, map km per true km | 1.00 | 1.00 | 1.00 | 1.00 | 1.09 | 1.24 | 1.59 |
| Canada's chart | 1.17 | 1.12 | 1.04 | 1.00 | 0.97 | 0.98 | 1.03 |

So Canada has about a quarter more hexes on the U.S. chart (7,196) than on its own map (5,665), and the United
States a ninth more on Canada's (5,345 against 4,807). A hex of a joined edition is not a hex of that edition's own
map: it shows the terrain of the edition's hex at its centre.

### Each edition's projection

To find one edition's hex from another's, the build needs to know where each map's km are on the globe. Every
edition's manifest declares it ([EDITIONS.md](EDITIONS.md#projection)): the projection and the place of the map's
top-left corner in it. `pipeline/core/projections.py` implements the three in use (spherical Albers, Lambert
conformal conic and Lambert azimuthal equal-area on an ellipsoid) in plain Python. `tests/test_projections.py`
checks them against values from pyproj, and checks each manifest against its edition's own map: through the declared
projection, the edition's hexes must lie on its country in the world's outlines, and better than with the map moved
60 km any way.

The browser has no projection code. A joined chart carries a grid (`to`, nodes 200 km apart) of where its points are
on each joined edition's own map; the page reads between the nodes, to about a km, to open another edition's page at
the same place.

### The plane

The charts sit on one plane in km: an equirectangular world, true to scale along 38°N, centred on Greenwich, from
60°S to 84°N. Each chart is placed so that the middle of its land is where the plane has it. Inside a chart
everything is in the chart's own projection, undistorted; between two charts, distances and bearings are those of
the plane. The two charts of North America lie over each other on it; no page draws both.

### The lands around

The rest of the world comes from `world-outlines.json`, the world map's outlines:

- **Near lands**: within 2,200 km of a chart's own land, countries are drawn as outlines in the chart's projection,
  so that Mexico continues from the hexes of northern Mexico that the U.S. edition already has.
- **Far lands**: everything else is 75 km hexes on the plane, each with a strength from 1 to 9. A far hex appears
  2,000 km from every edition's land and is at full strength 3,600 km away, and keeps clear of where the charts and
  their near lands are drawn. Between the two there is sea: a land 2,000 km from the nearest edition is in neither.

### The fog

The browser decides how much of each chart to show (`web/js/earth/fog.js`), from the distance of every point to the
editions' own land:

- A chart's hexes show at full strength on that land and on the water between its shores (Hudson Bay, the Great
  Lakes, the sea between Malaysia's two halves: along a line east–west, north–south or diagonal, water narrower
  than 960 km with the editions' land at both ends counts as inside), and fade out a short way beyond. How far
  depends on the chart: an edition's map ends 120 to 400 km off its coast, and the hexes are gone before the
  nearest such edge (at most 420 km out), so the edge of a map is never seen as a straight line.
- The near lands fade between 420 and 1,900 km.

The page's own map is drawn through the same fog as its chart. On land, and on the water between its shores, it is
the map it always was; on the open sea its hexes now fade out within 130 km (Malaysia) to 210 km (the United States,
Canada) of the coast, instead of running to the edge of a rectangle and into sea mist, and the lands beyond show
through.

## The files

```
web/data/earth/
  earth.json    the plane, the editions, the charts' places, the scenes, the far lands, what the files were built from
  us.json       a joined chart: its world (as an edition's world.json), its cities, its near lands, where hexes come from
  ca.json       the same, on Canada's lattice
  my.json       an edition's own chart: its near lands (its world is web/data/my/world.json)
```

`earth.json`:

```jsonc
{
  "version": 2,
  "built_from": {"version": 2, "editions.json": "<sha256>", "us/world.json": "<sha256>", "...": "..."},
  "plane": {"width": 31544.3, "height": 17699.0, "lat_ts": 38.0, "x0": -15772.1, "y0": -11027.3},
                               // km; (x + x0) / (R cos lat_ts) is a longitude, -(y + y0) / R a latitude, in radians
  "fog": {"near_km": 2200.0},  // how far from an edition's land the near lands are drawn
  "editions": [{
    "id": "ca", "name": "Canada", "emblem": "🇨🇦",
    "grid": {"radius": 25, "cols": 144, "rows": 144}, "width": 6150.6, "height": 5357.0,   // its own map
    "year": 2025,               // its nation.json's year: the year of its cities' populations
    "the": "Canada",            // its manifest's nation.the
    "terms": {"region": {"one": "Province or territory", "many": "Provinces & territories"}, "area": {"one": "city", "many": "cities"}}
                                // its manifest's words; a region's "extra" names the one that is not a region in name (DC)
  }],
  "charts": [{
    "id": "us",                 // the edition whose lattice it is
    "name": "North America", "group": "na", "file": "us.json",
    "x": 4585.2, "y": 500.0,    // its corner on the plane
    "width": 6356.9, "height": 7951.7, "grid": {"radius": 25.0, "cols": 148, "rows": 214},
    "offset": [346.4, 4650.0],  // where its own edition's map begins on it, km
    "editions": [{              // every edition on it, its own first
      "id": "ca",
      "regions": [49, 13],      // its regions' place in the chart's list of regions: first, count
      "hexes": 7196,
      "box": [x0, y0, x1, y1],  // its land's box, plane km
      "centre": [x, y]          // the middle of its hexes, where its name is drawn
    }],
    "world": "my/world.json"    // only on an edition's own chart: its world.json, relative to web/data/
  }],
  "scenes": {"us": ["us", "my"], "ca": ["ca", "my"], "my": ["my", "us"]},   // the charts each edition's page draws
  "countries": {"MX": "Mexico"},   // the name of every country among the near and far lands
  "far": {
    "grid": {"radius": 75.0, "cols": 244, "rows": 159},   // a hex lattice over the plane
    "countries": ["AF", "..."],
    "cells": [int], "strength": [1..9], "country": [index into countries]   // one entry per far hex
  }
}
```

A chart's file:

```jsonc
{
  "version": 2, "id": "us",
  "world": { /* world.json (DATA_CONTRACTS.md) without `county`; each of `states` has "nation": the edition's id;
                `projection`, on an Albers lattice only, is the lattice's as the terrain art reads it */ },
  "cities": [{"id": "ca-535", "ed": "ca", "name": "Toronto", "full": "Toronto · Census metropolitan area",
              "states": ["ON"], "metro": true, "capital": false, "x": 4220.1, "y": 5602.2, "cell": 22149,
              "population": 7108874}],   // every edition's, largest first; x, y in chart km
  "near": [{"id": "MX", "pts": [x0, y0, x1, y1, "..."]}],   // outlines, plane km
  "src": {"editions": ["us", "ca"], "edition": [int], "cell": [int]},
          // per hex: which edition it comes from (-1: none, open sea) and which of that edition's hexes
  "to": {"ca": {"step": 200.0, "cols": 33, "rows": 41, "pts": [x, y, "..."]}}
          // per joined edition: where the nodes of a square grid over the chart are on that edition's own map, km
}
```

`world`, `src` and `to` are a joined chart's. The hexes whose `src.edition` is 0 are the chart's own edition's map:
the page draws that map itself over them.

## The page

Every edition's page draws Earth: `web/js/main.js` loads `web/js/earth/around.js` once its own map is on screen, and
works as before where the files are missing (an edition whose manifest declares no projection, a copy of the site
without `web/data/earth/`).

| Module | What |
| --- | --- |
| `earth/scene.js` | The data as the page uses it: the scene's charts, editions and lands, which hexes are the page's own, what is at a point, and where a point is on another edition's own map |
| `earth/fog.js` | The distance fields and the two masks |
| `earth/render.js` | The painter of the static layers: sea and far lands, near lands, each chart through `render/map.js`, the page's own map over its chart's hexes, the editions' names |
| `earth/around.js` | What `main.js` asks: paint a view, is this view nothing but the page's own map, what is under the pointer, where does that edition's page open; and the marks, the other editions' plates and the minimap of the world |

What `main.js` does with it:

- **Drawing.** The cache its own map used to fill alone is painted by Earth, with `drawStatic` for the page's own
  world called in the middle, clipped to its map less the hexes its chart has from another edition, and cut by the
  chart's fog. A view inside that (`around.pure()`) skips all of it. The camera may go anywhere on the plane and out
  to every edition at once.
- **The pointer.** Far out, `around.nameAt()` says whose name is under the pointer. Where the page has no land of
  its own, `around.pick()` says what is there. Another edition's land opens
  `?country=<id>#state=…&at=x,y,0&px=<scale>` (or `#city=…`): `at` is the centre in that edition's own km, worked
  out from the chart's `to` grid so that the point clicked stays where it is, and `px` (css px per km) the zoom. That
  page reads `px` once, on arrival, and leaves it out of the address it writes next, in the same history entry: it is
  registered as a transient key (`app/api.js`). Its name opens `?country=<id>`, the edition's home view.
- **The app object** has `earth` (the object `around.js` returns, null until loaded and where there is none),
  `earthState` (`"loading"`, then `"ready"` or `"none"`), `showEarth()`, and the `"earth"` event.

`ext/ports` (the map menu, the Maps button, the world view) knows Earth only as a view of the edition underneath:
its menu entry and its row on the world map call `showEarth()`, and are a link to `?map=earth` where there is no
edition's page to fly out.

**Addresses.** `?map=earth` opens the default edition's page and flies out to every edition, at every screen size;
`?map=earth&country=ca` does it on Canada's. Its title and
canonical address are Earth's, and `sitemap.xml` lists it. Earth was a page of its own for a day (30 November
2026), with addresses such as `?map=earth#city=ca.ca-535`: those become the address of the edition they name, on
that place (`adoptEarthLink` in `web/js/app/urlstate.js`).

The browser harness records Earth with every edition ([HARNESS.md](HARNESS.md)): the whole map, each other edition,
the border close up, the pointer over a city across it, and a country without an edition picked.

## Putting a new edition on Earth

1. Declare the map's projection in its `edition.json` ([EDITIONS.md](EDITIONS.md#projection)).
2. Run `uv run python -m pipeline.earth`. The edition gets a chart of its own, at its place, with its near lands,
   and is on every other edition's page.
3. If it shares a land border with an edition already there, add it to that group in `JOINED`
   (`pipeline/earth.py`), or start a group, and run the build again. Read the counts it prints for each chart, and
   look at the border in the browser from both sides.

## Limits

- Alaska and Hawaii have no hexes: the U.S. edition's map leaves them out, so here they are outlines and far hexes.
- A joined edition's hexes are looked up, not rebuilt from its sources, so its coast can differ by a hex from its
  own edition's, and some of its cities sit a hex or two from their true position. Only the current edition is
  exact.
- Making another edition the current one is a page load, and between two joined editions it turns the map a few
  degrees (up to nine between the United States and Canada, on the Pacific coast).
- Away from its own country a chart enlarges what it shows: the Arctic on the U.S. chart by up to 1.6 times, the
  Gulf coast on Canada's by 1.17. `LAT_CAP` continues an Albers lattice conformally; another equal-area projection
  would need the same.
- A page loads its scene after its own map is on screen: for a joined edition a chart of about 1.4 MB (270 kB
  compressed), and the other charts' files with it.
- The outlines of the near lands are the world map's, simplified to about 24 km, and drawn rounded: they are
  context, not a map. An island under 120 km² is left out (the outlines keep such islets as two or three points).
- The plane does not wrap around: the map ends at the 180th meridian.
