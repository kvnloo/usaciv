import json
from pathlib import Path

from pipeline.build.campaign import check
from pipeline.sources.noaa_billion import parse_events


DATA = Path(__file__).resolve().parents[1] / "web" / "data"


def test_campaign_snapshot_matches_map_and_uses_both_disaster_tapes():
    campaign = json.loads((DATA / "campaign.json").read_text())
    assert all(level == "PASS" for level, _ in check(DATA))
    assert set(map(int, campaign["history"])) == set(range(2000, 2025))
    assert any(e["name"].startswith("Hurricane Katrina") for e in campaign["history"]["2005"]["noaa"])
    assert any("Katrina" in e["title"] and e["state"] == "LA"
               for e in campaign["history"]["2005"]["fema"])
    assert campaign["states"]["CA"]["domestic"] < 0
    assert campaign["states"]["CA"]["international"] > 0
    assert "OR" in campaign["states"]["CA"]["neighbors"]
    assert campaign["states"]["CA"]["mw"]["solar"] > 0


def test_noaa_parser_uses_cpi_adjusted_values_and_event_dates():
    header = "Name,Disaster,Begin Date,End Date,CPI-Adjusted Cost,Unadjusted Cost,Deaths\n"
    row = "Storm,Severe Storm,20240101,20240102,1550.2,1200,2\n"
    event = parse_events("Weather and Climate Billion-Dollar Disasters\n" + header + row * 300)[0]
    assert event == {"name": "Storm", "type": "Severe Storm", "begin": "2024-01-01",
                     "cost_usd": 1550200000, "deaths": 2}
