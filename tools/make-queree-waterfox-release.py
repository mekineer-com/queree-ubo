#!/usr/bin/env python3
"""Add the Waterfox XPI and its update feed beside the validated unsigned XPI."""

from hashlib import file_digest
import json
from pathlib import Path
import sys
from zipfile import ZipFile

original = Path(sys.argv[1])
base = "https://quer.ee/extension/"
with ZipFile(original) as src:
    manifest = json.loads(src.read("manifest.json"))
    # uBO reads version_name first. A fourth number alone selects development assets.
    manifest["version_name"] = manifest["version"]
    version = manifest["version"] + ".1"
    manifest["version"] = version
    gecko = manifest["browser_specific_settings"]["gecko"]
    gecko["update_url"] = base + "waterfox/updates.json"
    manifest_bytes = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode()
    xpi = original.with_name(f"quer-ee-{version}-waterfox.xpi")
    with ZipFile(xpi, "x") as dst:
        for entry in src.infolist():
            data = manifest_bytes if entry.filename == "manifest.json" else src.read(entry)
            dst.writestr(entry, data)

with xpi.open("rb") as stream:
    update = {"version": version, "update_link": f"{base}releases/{version}/{xpi.name}",
              "update_hash": "sha256:" + file_digest(stream, "sha256").hexdigest()}
feed = {"addons": {gecko["id"]: {"updates": [update]}}}
original.with_name("updates.json").write_text(json.dumps(feed, indent=2) + "\n")
