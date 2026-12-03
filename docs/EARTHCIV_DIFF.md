# What EarthCiv changes, and what the aggregator should keep

This lane ports the shared Canvas 2D engine, edition data, and build tools from
[EarthCiv at 88ede8d](https://github.com/earthciv/earthciv/tree/88ede8d019ce2779e970ce654991c5d2a676c0aa)
(MIT), based on [Andrej Karpathy's original usaciv](https://karpathy.ai/usaciv/).
This fork still opens the U.S. edition at the bare address. Use `?country=ca`
or `?country=my` for the other built-in editions, `?map=earth` for the hex
overview, and `?map=world` for the community catalog.

| Area | Original usaciv | EarthCiv |
| --- | --- | --- |
| Pipeline | Python sources fetch into `data/raw/`, normalize into `data/interim/`, then dependency-ordered builders write a single U.S. dataset under `web/data/`. | Retains the U.S. source and builder graph, relocating its published files to `web/data/us/` without regenerating the original JSON. Canada and Malaysia have separate Python entry points with their own sources, projections, and build dependencies. They publish to the same edition contract; there is **not** a generic country-aware `pipeline all` runner. The world outlines, rankings and Earth scenes are separate derived products. |
| Country plug-in | Implicit U.S. paths, vocabulary and context in the browser. | `web/data/editions.json` registers editions and a default. Each edition ships a versioned `edition.json` manifest, `text.json`, and required `world`, `cities` and `nation` JSON. The manifest declares optional files, terms, currency, view hints and a projection. The common browser engine uses the manifest, text and data shape, not a country-specific JS plug-in. See [the edition interface](EDITIONS.md) and [the data contracts](DATA_CONTRACTS.md). |
| Earth | A contiguous U.S. lattice in a local Albers projection. | [Earth](EARTH.md) keeps the active edition on its native hex grid, fits adjacent editions into its chart (U.S./Canada), and places charts on an equirectangular overview. Unbuilt countries are outlines nearby and coarse hexes at distance. `pipeline.earth` consumes published edition files plus Natural Earth outlines; it requires neither live sources nor build extras. This is not a single globally uniform hex lattice. At the overview, switching edition changes whose lenses and figures are active; it does not merge unlike data. |

The atlas catalog is distinct from the Earth hex scene: its 60+ listings are
community maps, not 60+ editions or datasets built by this pipeline. Only the
U.S., Canada and Malaysia use the shared edition engine in this snapshot.
Catalog links retain their authors and terms; World Bank figures are CC BY 4.0
and Natural Earth outlines are public domain. The MIT code license does not
replace source-data terms.

## Keep for app (A)

- Keep the staged build, cached raw inputs, ordered dependencies and atomic
  JSON outputs. Make replay reproducible with pinned source releases and
  content hashes, and keep publisher, license, vintage, units, quality flags
  and nulls with each output. Do not normalize missing values to zero.
- Keep edition manifests as the discovery and capability interface. Make the
  renderer-independent world contract explicit: version, stable feature IDs,
  grid and CRS definition, tiles, settlements, ways and optional overlays.
  Keep wording/UI hints in sidecars. Use declared projection metadata, not
  inferred coordinates or edition-specific branches in the renderer.
- Keep the existing adapters and validation as reference implementations;
  add a common adapter runner only when it can represent their real input,
  output, provenance and offline behavior. Use the existing byte-for-byte
  U.S. checks and validate every new adapter against the shared contract.
- Treat Earth charts as derived visualization artifacts. If another engine
  needs H3 or a global equal-area grid, emit a separately versioned product
  with explicit resampling, units and resolution. Do not silently mix
  independently dated or defined national metrics across seams.
- Leave the atlas, iframe catalog, ratings, share images and Canvas in the
  presentation layer. The aggregator needs no browser, game rules or ratings
  backend. Any non-public adapters and data should live outside this tree.

Checks: `uv run --with pytest python -m pytest -q`,
`uv run python -m pipeline check`, and `uv run python -m pipeline.earth --check`.
For browser receipts, serve the site with `uv run python -m pipeline serve`,
then run `uv run --group harness python -m harness.earthciv_receipts`
(pass `--chromium` to use an installed Chromium/Chrome).
