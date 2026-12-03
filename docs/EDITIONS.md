# Editions

An edition is one country on the map: a folder of data under `web/data/<id>/`. The engine in `web/js` is the same for
every edition. This page is the format a new country has to follow; the data files themselves are specified in
[DATA_CONTRACTS.md](DATA_CONTRACTS.md).

```
web/data/
  editions.json          the list of editions and the default one
  us/  ca/  …            one folder per edition, named by its id
    edition.json         the manifest: names, terms, currency, display hints, which files exist
    text.json            the text pack: every sentence that differs between editions
    world.json …         the data files the manifest lists
```

## The one rule

The engine never asks which edition it is showing. No code compares the edition with an id (`if (id === "ca")`).
A difference between two editions comes from one of three places:

1. **The manifest**: the country's name in the forms sentences need, its terms for regions and divisions, its
   currency, display hints for its map.
2. **The text pack**: wording, from a button label to a page of the Almanac.
3. **The shape of the data**: a field that is there or not, or a rule the data declares (see the table below). Code
   that reads `cities[i].unemployment_census` works for any country whose cities have it.

`tests/test_editions.py` checks this, along with the manifests and text packs.

## Choosing the edition

The bare address opens the default edition, determined by `data-default-country`, then `default` in
`editions.json`, then the first edition listed. `?country=<id>` opens any edition. Legacy edition hashes
(such as `/#city=35620`) still open the default edition. The Earth overview is at `?map=earth`, and the world
catalog is at `?map=world`. Catalog-only hashes (such as `/#ports=all`) and non-edition ISO country codes
(such as `?country=fr`) continue to open the catalog.

## editions.json

```json
{
  "contract": 3,
  "default": "us",
  "editions": [
    {"id": "us", "name": "United States", "emblem": "★"},
    {"id": "ca", "name": "Canada", "emblem": "🇨🇦"}
  ]
}
```

The map menu at the top left lists the editions in this order, before the community maps. `id` is the folder name:
lower case, the country's ISO 3166-1 alpha-2 code where there is one. `name` and `emblem` repeat the manifest's, so
the menu can be built without loading every manifest.

`emblem` is drawn on the round badge of the edition's row on the world map and of its share images. Beside the
edition's name, in the menu and in lists, an emblem that is an emoji, such as a flag (🇨🇦, 🇲🇾), is the edition's
icon. One that is not, such as the U.S. star, would read as no icon there, so the country's flag takes its place
(`web/js/ui/mapPicker.js`).

On the world map every edition has the same plain row, under "EarthCiv editions": its emblem and name, and its
maker's picture and account. Nothing in this index dresses one edition's row differently from another's.

## edition.json

| Field | Required | What it is |
| --- | --- | --- |
| `contract` | yes | `3` |
| `id`, `name`, `emblem` | yes | As in `editions.json`. |
| `title` | yes | The page title: `"EarthCiv — Canada as a strategy game"`. Search engines list each edition as its own page, so it should differ from the world map's title and every other edition's. |
| `description` | no | The page's description for search results. Without it the edition shows the world map's. |
| `map_label` | yes | The map's accessible name: `"Hex map of Canada"`. |
| `files` | yes | The data files that exist, without `.json`. The app requests only these, so a missing optional file is not an error; a listed file that fails to load is. `world`, `cities` and `nation` are required. |
| `text` | yes | The text pack's file name, `"text.json"`. |
| `nation` | no | The country's name as sentences need it. Each form defaults to `name`. |
| `currency` | no | `code` (ISO 4217, `"CAD"`), `symbol` (`"CA$"`), `words` (`"Canadian dollars"`). Defaults to U.S. dollars. |
| `terms` | no | What the country calls its places; see below. |
| `label_years` | no | `true` when the edition's figures come from different years, so every figure is shown with its year. |
| `off_map` | no | Regions with data but no hexes (the U.S.: Alaska and Hawaii), listed in reports with a note. |
| `view` | no | Display hints for the map; see below. |
| `projection` | no | How the map's km relate to longitude and latitude; see [below](#projection). An edition without it is left off [Earth](EARTH.md), the world drawn around every edition's map, and has none around its own. |
| `sources.roles` | no | Which entry of `sources.json` stands for each kind of figure (`areas`, `population`, `growth`, `gdp`, `metro_gdp`, `land`, `cover`, `power`, `unemployment`, `citizens`), so a panel can cite the right source without knowing the country. |

`nation` forms, with the U.S. and Canadian values:

| Form | Used as | U.S. | Canada |
| --- | --- | --- | --- |
| `code` | tight labels ("×US") | `US` | `CA` |
| `short` | "U.S. 6.8%" | `U.S.` | `Canada` |
| `vs` | "▲ US 5.0%" | `US` | `Canada` |
| `the` | "of the U.S." | `the U.S.` | `Canada` |
| `in` | "in the U.S." | `in the U.S.` | `in Canada` |
| `poss` | "U.S. GDP" | `U.S.` | `Canada's` |
| `the_poss` | "the U.S. share" | `the U.S.` | `Canada's` |
| `adj` | "the U.S. mix" | `U.S.` | `Canadian` |

`terms` has three groups, each with singular and plural forms and a few labels:

- `region`: the first-level division (`State`, `Province or territory`): `one`, `many`, `short`, `column`
  (a table header), `short_many`, and `extra` for a region that is not one in name (the U.S.: DC).
- `division`: the second level (`county`, `census division`): `one`, `many`, `One`, `Many`, `short_many`.
- `area`: what a city is (`metro`, `city`): `one`, `many`, `areas`, `metro`, `micro`, `metro_long`, `micro_long`,
  `ranked`, `both`.

`view` hints, all optional:

| Hint | What it does |
| --- | --- |
| `home_dock_band` | Pixels of the home view kept clear above the lens dock (a tall country fits better). |
| `home_crop_north` | Share of the land's height, from its northern edge, that the home view may leave out when the land is taller than the window (0 to 0.5), so a country that lives in its south is not squeezed into a strip. Links' zoom levels stay relative to the whole land. |
| `banner_floor_scale` | Scales the population a city needs for its banner at each zoom (the edition's share of the U.S. population). |
| `resource_groups` | How the Energy advisor groups resource types (`id`, `label`, `types`). |
| `trade_arcs_one_side` | Draw every trade route bending the same way. |
| `emblem_color` | The emblem's colour on share images. |

## projection

Every edition's map is in map km from its top-left corner, y down, in a projection of the edition's choosing.
`projection` says which, so that a place on one edition's map can be found on another's
([Earth](EARTH.md) draws the other editions around each one's map this way):

```json
"projection": {"kind": "lcc", "ellipsoid": "GRS80", "lat_1": 49, "lat_2": 77, "lat_0": 49, "lon_0": -95,
               "west_km": -2741.285034289795, "north_km": 4232.77916253811}
```

| `kind` | Projection | Its own fields |
| --- | --- | --- |
| `albers` | Albers equal-area conic on a sphere of radius 6,371.0088 km (the U.S. edition) | `lat_1`, `lat_2`, `lat_0`, `lon_0` |
| `lcc` | Lambert conformal conic with two standard parallels (Canada: EPSG:3978) | `lat_1`, `lat_2`, `lat_0`, `lon_0`, `ellipsoid` |
| `laea` | Lambert azimuthal equal-area (Malaysia) | `lat_0`, `lon_0`, `ellipsoid` |

`ellipsoid` is `GRS80` or `WGS84`. `west_km` and `north_km` place the map: the projection's easting of the map's
left edge and its northing of the map's top edge, in km, so that `x = easting − west_km` and
`y = north_km − northing`. A build knows both: they are the corner it measures its hexes from, the western and
northern bounds of the country less and plus the map's margin (`pipeline/canada.py`, `MapProjection`).

`pipeline/core/projections.py` has the projections. `tests/test_projections.py` checks that, through the declared
projection, an edition's hexes lie on its country in the world's outlines, and that no map 60 km to either side
fits better. A new kind of projection needs its class there and its `kind` in `projection()`.

## text.json

A flat object from keys to wording. Keys are dotted and grouped by the part of the app that reads them: `load.`,
`search.`, `panel.`, `report.`, `cv.` (the City View), `citizens.`, `fields.`, `advisor.<id>.`, `layers.`, `almanac.`,
`share.`. A value is a string, or a list or object of strings where the code reads one (`citizens.phrases`).

- `{name}` placeholders are filled by the code: `"cv.workforce_compare": "its {adj} share"`.
- Code reads plain text with `txt(key)` and escapes it like any other data. It reads HTML with `rich(key)`, which keeps
  only a few tags (`a abbr b br code em h3 h4 i kbd li ol p small span strong sub sup table tbody td th thead tr ul`)
  and attributes (`class title href target colspan rowspan`). Links must be `https://`, `http://`, `#…` or relative;
  placeholder values are escaped. A pack is data and is never run as code.
- Most keys have neutral wording in the code (registered with `defaults({...})`), so a pack only needs the keys
  where its country differs. Write the country's own agencies, tables and spellings in its pack, not in the code.
- A key the code reads only behind `hasText(key)` is optional: without it, that sentence or note is left out.

## Data that replaces country checks

Where editions differ in what their data means, the data says so, and the code follows it:

| Data | Meaning | Read by |
| --- | --- | --- |
| `districts.json` `rule.counts: "workers"` | district figures count residents who work, not jobs | `ext/cityView/districts.js`, `ext/advisors/core/data.js` |
| `districts.json` `rule.military_encampments: false` | no Encampment district from military jobs | `ext/cityView/screen.js` |
| `districts.json` `national.avg_pay` | pay columns are shown only when present | `ext/cityView/districts.js` |
| `wonders.json` `rules[].measure`, `among` | what a wonder ranking measures, and among which sites | `ext/layers/tips.js` |
| `nation.json` `income_year` | the year incomes refer to, when it is not the survey year | `ui/infoPanel.js`, `ext/cityView/screen.js` |
| `cities.json`, `states.json` `census_population`, `gdp_population` | the population a figure divides by, from the figure's own year | `ui/yieldReport.js`, `ui/infoPanel.js` |
| `nation.json` `employed_year`, `employed_vintage`; rows' `employed_population` | the year and source of the employed counts when they are not the census's, and the population of that year | `app/years.js`, `ui/yieldReport.js`, `ui/infoPanel.js`, `ext/cityView/screen.js` |
| `nation.json` national row `unemployment_by_year` | the nation's unemployment rate in each year an area's rate is from | `app/years.js`, `ui/yieldReport.js`, `ui/infoPanel.js`, `ext/advisors/views/prosperity.js` |
| `cities.json`, `states.json` `unemployment_census` | unemployment from the census where the labour survey has none | `ui/cityPanel.js`, `ui/infoPanel.js` |
| `trade.json` `units` | the units of freight figures (tonnes or short tons) | `ext/advisors/views/commerce.js` |
| `infrastructure.json` ports' `domestic`, airports' `cargo_t` | ports split into domestic, imports and exports; air cargo in tonnes rather than pounds (`cargo_lbs`) | `ext/advisors/views/commerce.js`, `ext/layers/tips.js` |
| `military.json` `national.personnel` | personnel by base (U.S.); without it, census counts of the military (Canada) | `ext/advisors/index.js` |
| `disasters.json` `cdd` | a disaster database with its own shape (Canada's) | `ext/advisors/views/culture.js` |

## Adding an edition

1. Build the data files to [DATA_CONTRACTS.md](DATA_CONTRACTS.md) under `web/data/<id>/`, from a pipeline module
   (`pipeline/canada.py` is the worked example). Label every figure with its year.
2. Write `edition.json` and `text.json`. Canada's are the fuller example: start from them and change what differs.
3. Add the edition to `editions.json`.
4. Run the tests, then record the edition with the browser harness and look at every view
   ([HARNESS.md](HARNESS.md)):

```sh
uv run python -m unittest discover -s tests
uv run --group harness python -m harness record --edition <id>
```

5. Give the edition its entry in `web/data/ports.json`, with `"status": "merged"` and its `editionId`
   ([Add your map](../README.md#add-your-map) explains the fields). The world map takes the edition's pin from it,
   and the maker its row names: `author`, with the picture of `author_github` and the X handle in `author_twitter`.
   Without an entry the edition is still listed, with no pin and no maker.
6. Put the edition on [Earth](EARTH.md), the world around every edition's map: declare its `projection` in the
   manifest and run `uv run python -m pipeline.earth`. Run that again whenever the edition's `world.json`, `cities.json`,
   `nation.json` or manifest changes; `tests/test_earth.py` fails until it has been.
