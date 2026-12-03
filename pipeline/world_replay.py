"""Semantic validation and replay after validating schema/world.schema.json."""

from copy import deepcopy

COLLECTIONS = (
    "tiles", "cities", "districts", "buildings", "units", "routes", "resources",
    "wonders", "overlays", "quests",
)
REFERENCES = {
    "tile": "tiles", "fromTile": "tiles", "toTile": "tiles", "city": "cities",
    "district": "districts", "building": "buildings",
}
TILE_SEQUENCES = ("path", "footprint", "values")


def _check_sources(refs, sources):
    for ref in refs:
        if ref not in sources:
            raise ValueError(f"unknown source reference: {ref}")


def _check_record_sources(record, sources):
    for key, value in record.items():
        facts = value.values() if key in ("attributes", "yields") else (value,)
        for fact in facts:
            _check_sources(fact["sources"], sources)


def _record_references(record):
    for field, collection in REFERENCES.items():
        if field in record and (target := record[field]["value"]) is not None:
            yield collection, target
    for field in TILE_SEQUENCES:
        if field in record and (targets := record[field]["value"]) is not None:
            yield from (("tiles", target) for target in targets)


def _tile_coordinate(record):
    value = record["axial"]["value"]
    return value["q"], value["r"]


def replay(world):
    """Return a detached final snapshot. Neither the baseline nor the log is mutated."""
    sources = world["sources"]
    _check_sources(world["grid"]["sources"], sources)
    state = {collection: dict(world[collection]) for collection in COLLECTIONS}
    coordinates = {}
    backlinks = {}

    def add(collection, ident, record):
        address = (collection, ident)
        _check_record_sources(record, sources)
        for target_collection, target_id in set(_record_references(record)):
            if target_id not in state[target_collection]:
                raise ValueError(f"{collection}/{ident}: missing {target_collection}/{target_id}")
            backlinks.setdefault((target_collection, target_id), set()).add(address)
        if collection == "tiles":
            coord = _tile_coordinate(record)
            if coord in coordinates:
                raise ValueError(f"duplicate axial coordinate: {coord}")
            coordinates[coord] = ident

    def remove(collection, ident, record):
        for target in set(_record_references(record)):
            backlinks[target].remove((collection, ident))
            if not backlinks[target]:
                del backlinks[target]
        if collection == "tiles":
            del coordinates[_tile_coordinate(record)]

    for collection, items in state.items():
        for ident, record in items.items():
            add(collection, ident, record)

    for seq, event in enumerate(world["events"], 1):
        if event["seq"] != seq:
            raise ValueError(f"expected event seq {seq}, got {event['seq']}")
        _check_sources(event["sources"], sources)
        collection, ident = event["collection"], event["id"]
        items = state[collection]
        if event["op"] == "delete":
            if ident not in items:
                raise ValueError(f"cannot delete missing {collection}/{ident}")
            if (collection, ident) in backlinks:
                raise ValueError(f"cannot delete referenced {collection}/{ident}")
            remove(collection, ident, items.pop(ident))
        else:
            if ident in items:
                remove(collection, ident, items[ident])
            add(collection, ident, event["record"])
            items[ident] = event["record"]
    return deepcopy({"schemaVersion": world["schemaVersion"], "sources": sources, "grid": world["grid"],
                     **state, "events": []})
