"""Stream current IRS charity website declarations; emit no personal fields."""

import csv
import io
import json
from pathlib import Path
import re
import sys
import zipfile


postcards, directory, minimum_year = sys.argv[1:]
minimum_year = int(minimum_year)
active = set()
counts = {"bmf_rows": 0, "postcard_rows": 0, "not_current_charity": 0,
          "stale": 0, "terminated": 0, "missing_website": 0}
for region in range(1, 5):
    with (Path(directory) / f"eo{region}.csv").open(
        encoding="utf-8-sig", newline=""
    ) as source:
        rows = csv.DictReader(source)
        if not {"EIN", "SUBSECTION", "STATUS"}.issubset(rows.fieldnames or []):
            raise ValueError(f"BMF region {region} lacks required columns")
        for row in rows:
            counts["bmf_rows"] += 1
            if row["SUBSECTION"] == "03" and row["STATUS"] == "01":
                active.add(row["EIN"])
counts["current_charities"] = len(active)
if not active:
    raise ValueError("No current charities in BMF inputs")

# IRS publishes the most recent e-Postcard per EIN. Refuse changed input shape
# rather than silently resurrect an older website or a terminated organization.
seen = set()
with zipfile.ZipFile(postcards) as archive:
    with archive.open("data-download-epostcard.txt") as raw:
        rows = csv.reader(io.TextIOWrapper(raw, encoding="utf-8-sig"),
                          delimiter="|", quoting=csv.QUOTE_NONE)
        for row in rows:
            if not row:
                continue
            if (len(row) < 8 or re.fullmatch(r"[0-9]{9}", row[0]) is None
                    or re.fullmatch(r"[0-9]{4}", row[1]) is None):
                raise ValueError("Malformed 990-N record")
            ein, year = row[:2]
            if ein in seen:
                raise ValueError("990-N input contains duplicate EINs")
            seen.add(ein)
            counts["postcard_rows"] += 1
            if ein not in active:
                counts["not_current_charity"] += 1
            elif int(year) < minimum_year:
                counts["stale"] += 1
            elif row[4] != "F":
                counts["terminated"] += 1
            elif not row[7].strip():
                counts["missing_website"] += 1
            else:
                print(json.dumps([ein, row[7]]))
print(json.dumps(counts))
