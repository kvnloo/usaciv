"""Pinned NOAA national event tape from the final NCEI archive."""

from .noaa_billion import FIRST_YEAR, LAST_YEAR, parse_events
from ..core.source import Source, SourceInfo

FILE = "events-US-1980-2024-Q4.csv"
ARCHIVE = "https://www.nodc.noaa.gov/archive/arc0153/0209268/21.21/data/0-data/"


class NoaaReplay(Source):
    info = SourceInfo(
        id="noaa_replay",
        title="Billion-Dollar Weather and Climate Disasters (NCEI archive v21.21)",
        publisher="NOAA National Centers for Environmental Information (NCEI)",
        homepage="https://doi.org/10.25921/stkw-7w73",
        license="Public domain (U.S. Government work); cite NOAA NCEI",
        description="The final national event CSV for the existing NOAA billion-dollar series, "
        "archived independently of the state summaries used by the Disasters advisor.",
        used_for=["Campaign historical disaster replay"],
    )

    def fetch(self, force=False):
        self.download(ARCHIVE + FILE, FILE, force=force)

    def process(self):
        return {
            "vintage": "NOAA NCEI Accession 0209268 v21.21",
            "years": [FIRST_YEAR, LAST_YEAR],
            "events": parse_events((self.raw_dir / FILE).read_text(encoding="utf-8")),
            "_files": [FILE],
        }
