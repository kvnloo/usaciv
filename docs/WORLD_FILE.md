# World file v1

The [JSON Schema 2020-12 contract](../schema/world.schema.json) is shared by aggregators,
renderers, and rule layers. The exported snapshot is `web/data/world.json`. The current
USACiv canvas still reads the unchanged v2 rendering payload from `web/data/terrain-grid.json`;
its layout is documented in [DATA_CONTRACTS.md](DATA_CONTRACTS.md). New consumers only need
the shared world file.

## Snapshot and provenance

The top-level `schemaVersion` is 1. `grid` defines a pointy-top axial grid with a 25 km
circumradius; tile records have signed integer `q, r` coordinates in their `axial` fact.
The tile at `(0,0)` is centered at the local origin; east/right is
`x = sqrt(3) * radiusKm * (q + r/2)` and south/down is `y = 1.5 * radiusKm * r`.
For a legacy odd-r tile this is `r = row, q = col - floor(row/2)`. H3 is optional
per tile, where a producer has a defensible geographic location; it is not the primary grid key.
Its index is a lowercase hexadecimal string, never a JS number.

Entity collections are maps keyed by stable, collection-local IDs. References use the
target map's keys (not array offsets or names). `units` includes agents; `overlays` includes
lenses, with scalar values keyed by tile ID; `quests` can link cities and buildings.
`routes` link endpoint tiles and may provide a visualization path.
`attributes` is the extension point for domain-specific facts; consumers can ignore
unknown attributes. Use namespaced attribute keys when sharing extensions.

Facts use `{"value": ..., "sources": ["source-key"]}`. Source keys resolve in the
top-level `sources` map to `sourceId`, ISO calendar `date` (`YYYY-MM-DD`), title,
and optionally vintage. A compound value (e.g. coordinates, a path, or overlay map)
shares its provenance across all members. Split values with different provenance into
separate facts. When appending evidence from a new vintage, add a new source key rather
than overwriting a source entry already cited. Structural headers, map keys, and replay
control fields are not measurements. Event control fields share the event's `sources`.

Unknown values (and genuinely unavailable dates) are **null**. A measured zero is
**0**, not null. A null number-with-unit is `{"value":null,"sources":[...]}`, not an
amount of zero. An empty map means no entries were supplied; an absent optional field
(e.g. H3) means it was not supplied at all, not that its value is zero. Consumers may
not treat an unlisted yield or overlay tile as zero. Editions of the source catalog
used by USACiv report the latest retrieval date across the files cited for each source;
`vintage` retains the observation period if available. The exporter source is versioned
but has no observation date.

## Rule replay

The entity maps hold a baseline **before** the ordered `events` array. Read events in
array order with consecutive `seq` numbers starting at 1. A `put` inserts or replaces the
entire record at `collection` / `id`; a `delete` removes an existing, unreferenced
record and has no `record` field. Every resulting reference must point at an existing
entity. Insert parents first; remove children/references first. Axial coordinates must
be unique; the grid design itself cannot be changed by an event. Do not edit the
baseline or change, reorder, or delete committed events in the same log. Append-only
history is a writer/storage requirement: a schema cannot prove that a later document
preserves the previous event prefix. A new baseline is a new log.

Validate structure with a 2020-12 validator with date format checks enabled, then
validate references, provenance, coordinates, and event order during replay.
`pipeline/world_replay.py` is the reference implementation: it returns a detached
materialized snapshot with an empty log, without mutating the input. Renderers don't
need rule-specific code to materialize the world.

## USACiv export

Rebuild from the checked-in data products with `uv run python -m pipeline build shared_world`.
Full `build` also emits the shared world, after the source catalog. Use `--deps` only if
the pipeline's raw/interim inputs are available. The export includes Census cities,
inferred employment districts, airport/port buildings, FAF freight flows (paths are
drawing aids, not observed itineraries), mapped resources and wonders, and lenses.
There are no observed agents, quests, events, or per-tile economic yields in the shipped
snapshot. On older terrain payloads that lack masks, ambiguous land elevation 0, water
elevation -4000, and cover code 0 are treated as unknown; new terrain builds record
sample availability explicitly. Sources and calibration stay with the data, not game rules.

Run `uv run --with pytest python -m pytest -q` to validate the schema, export, and replay.
