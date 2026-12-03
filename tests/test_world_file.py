import json
from copy import deepcopy

import pytest
from jsonschema import Draft202012Validator, FormatChecker, ValidationError

from pipeline.build import shared_world
from pipeline.core.paths import ROOT, WEB_DATA
from pipeline.world_replay import COLLECTIONS, replay

SCHEMA = json.loads((ROOT / "schema/world.schema.json").read_text())
VALIDATOR = Draft202012Validator(SCHEMA, format_checker=FormatChecker())
FACT = shared_world.fact


def test_published_world_matches_pipeline_and_schema():
    Draft202012Validator.check_schema(SCHEMA)
    world = json.loads((WEB_DATA / "world.json").read_text())
    VALIDATOR.validate(world)
    assert world == shared_world.make_world(shared_world.load_products(WEB_DATA))
    assert replay(world) == world
    assert len(world["tiles"]) == 117 * 90
    assert world["tiles"]["hex:0:0"]["elevationM"]["value"] is None
    assert world["tiles"]["hex:-1:2"]["axial"]["value"] == {"q": -1, "r": 2}
    assert world["cities"]["35620"]["name"]["value"] == "New York"
    for layer in ("districts", "buildings", "routes", "resources", "wonders", "overlays"):
        assert world[layer]


def test_export_preserves_measured_zero_in_masked_grid():
    inputs = shared_world.load_products(WEB_DATA)
    grid = inputs["terrain-grid"]
    grid["elevation_sampled"] = [True] * len(grid["elev"])
    grid["cover_sampled"] = [False] * len(grid["elev"])
    grid["elev"][0] = 0
    grid["elevation_sampled"][1] = False
    result = shared_world.make_world(inputs)["tiles"]
    assert result["hex:0:0"]["elevationM"]["value"] == 0
    assert result["hex:1:0"]["elevationM"]["value"] is None
    assert result["hex:0:0"]["attributes"]["landCoverPercent"]["value"] is None


@pytest.fixture
def scenario():
    world = {k: {} for k in COLLECTIONS}
    world.update(schemaVersion=1, sources={
        shared_world.MODEL: {"sourceId": shared_world.MODEL, "date": "2026-12-03", "title": "Fixture"}
    }, grid=FACT({"layout": "pointy-top-axial", "radiusKm": 25}), events=[])
    world["tiles"]["a"] = dict(axial=FACT({"q": 0, "r": 0}), terrain=FACT("grass"),
                               elevationM=FACT(None), yields={}, h3=FACT("8928308280fffff"))
    city = dict(name=FACT("Fixture City"), tile=FACT("a"), population=FACT(None), yields={})
    world["events"] = [
        {"seq": 1, "op": "put", "collection": "cities", "id": "test", "sources": [shared_world.MODEL],
         "record": city},
        {"seq": 2, "op": "put", "collection": "cities", "id": "test", "sources": [shared_world.MODEL],
         "record": {**city, "population": FACT(0)}},
    ]
    return world


def test_replay_append_only_prefix_and_delete(scenario):
    VALIDATOR.validate(scenario)
    original = deepcopy(scenario)
    first = replay({**scenario, "events": scenario["events"][:1]})
    assert first["cities"]["test"]["population"]["value"] is None
    assert replay(scenario)["cities"]["test"]["population"]["value"] == 0
    assert scenario == original
    scenario["events"].append({"seq": 3, "op": "delete", "collection": "cities", "id": "test",
                               "sources": [shared_world.MODEL]})
    VALIDATOR.validate(scenario)
    assert replay(scenario)["cities"] == {}


@pytest.mark.parametrize("error", ["fact", "date", "record", "h3"])
def test_schema_rejects_malformed_world(scenario, error):
    if error == "fact":
        scenario["tiles"]["a"]["elevationM"] = 0
    elif error == "date":
        scenario["sources"][shared_world.MODEL]["date"] = "2026-02-31"
    elif error == "record":
        scenario["events"][0]["collection"] = "buildings"
    else:
        scenario["tiles"]["a"]["h3"]["value"] = "not-h3"
    with pytest.raises(ValidationError):
        VALIDATOR.validate(scenario)


@pytest.mark.parametrize("error,match", [
    ("sequence", "expected event seq"), ("dangling", "missing tiles"), ("source", "unknown source"),
    ("coordinate", "duplicate axial"), ("delete", "cannot delete referenced"),
])
def test_replay_rejects_semantic_errors(scenario, error, match):
    if error == "sequence":
        scenario["events"][1]["seq"] = 1
    elif error == "dangling":
        scenario["events"][1]["record"]["tile"] = FACT("missing")
    elif error == "source":
        scenario["tiles"]["a"]["terrain"]["sources"] = ["missing"]
    elif error == "coordinate":
        scenario["tiles"]["b"] = scenario["tiles"]["a"]
    else:
        scenario["events"].append({"seq": 3, "op": "delete", "collection": "tiles", "id": "a",
                                   "sources": [shared_world.MODEL]})
    with pytest.raises(ValueError, match=match):
        replay(scenario)
