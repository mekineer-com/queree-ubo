"""Stream only website/industry fields for offline PDL domain screening."""

import csv
import gzip
import json
from pathlib import Path
import resource
import sys


counts = {"rows": 0, "malformed_rows": 0, "empty_website": 0, "website_rows": 0}
with gzip.open(sys.argv[1], "rt", encoding="utf-8-sig", newline="") as stream:
    reader = csv.reader(stream)
    header = next(reader)
    website_index = header.index("website")
    industry_index = header.index("industry")
    for row in reader:
        counts["rows"] += 1
        if len(row) != len(header):
            counts["malformed_rows"] += 1
        elif not row[website_index].strip():
            counts["empty_website"] += 1
        else:
            counts["website_rows"] += 1
            print(json.dumps([row[website_index], row[industry_index]], separators=(",", ":")))
        if counts["rows"] % 2000000 == 0:
            print(f'Read {counts["rows"]:,} directory rows', file=sys.stderr, flush=True)
counts["peak_rss_kib"] = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
Path(sys.argv[2]).write_text(json.dumps(counts, indent=2) + "\n")
