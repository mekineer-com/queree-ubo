#!/usr/bin/env python3
"""Create a Waterfox update bundle beside a frozen unsigned Quer.ee release."""

import argparse
from hashlib import file_digest
import json
from pathlib import Path
import re
from shutil import copyfileobj
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, BadZipFile, ZipFile, ZipInfo


BASE_URL = "https://quer.ee/extension/"
FEED_PATH = "waterfox/updates.json"
ADDON_ID = "queree@mekineer.com"


def sha256(path):
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def json_bytes(value):
    return (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode()


def make_xpi(original, target, version):
    with ZipFile(original) as source, ZipFile(target, "w") as output:
        names = source.namelist()
        if len(set(names)) != len(names) or any(n.lower().startswith("meta-inf/") for n in names):
            raise ValueError("Expected an unsigned XPI without duplicate entries")
        manifest = json.loads(source.read("manifest.json"))
        gecko = manifest["browser_specific_settings"]["gecko"]
        if manifest["version"] != version or gecko["id"] != ADDON_ID or "update_url" in gecko:
            raise ValueError("XPI manifest does not match the ordinary frozen release")
        manifest["version"] = version + ".1"
        gecko["update_url"] = BASE_URL + FEED_PATH
        for old in sorted(source.infolist(), key=lambda entry: entry.filename):
            # Fixed ZIP metadata makes the variant independent of input ZIP timestamps.
            entry = ZipInfo(old.filename)
            entry.external_attr = old.external_attr
            entry.create_system = old.create_system
            if old.is_dir():
                output.writestr(entry, b"")
                continue
            entry.compress_type = ZIP_DEFLATED
            with output.open(entry, "w") as stream:
                if old.filename == "manifest.json":
                    stream.write(json_bytes(manifest))
                else:
                    with source.open(old) as payload:
                        copyfileobj(payload, stream)


def include_source(destination, source, original):
    recipe = Path(__file__)
    (destination / source.name).hardlink_to(source)
    (destination / recipe.name).write_bytes(recipe.read_bytes())
    (destination / "BUILD-WATERFOX.txt").write_text(f"""The source ZIP is the unchanged Mozilla release source.
Verify it with sha256sum -c SHA256SUMS, extract it, and follow
QUEREE_BUILDING.md to build the ordinary unsigned XPI.

In an input directory, place the original {source.name}
and name the rebuilt XPI {original.name}. Then run:

    (cd inputs && sha256sum {original.name} {source.name} > SHA256SUMS)
    python3.12 {recipe.name} inputs

The variant changes only manifest.version (adds .1) and gecko.update_url.
Prepared unsigned for Waterfox; not an AMO submission.
"""
    )


def package(release):
    candidates = list(release.glob("quer-ee-*-unsigned.xpi"))
    if len(candidates) != 1:
        raise ValueError("Expected exactly one frozen Quer.ee unsigned XPI")
    original = candidates[0]
    match = re.fullmatch(r"quer-ee-(\d+\.\d+\.\d+)-unsigned\.xpi", original.name)
    if match is None:
        raise ValueError("Expected a three-part Mozilla release version")
    version = match[1]
    source = release / f"quer-ee-{version}-source.zip"
    checksums = (release / "SHA256SUMS").read_text().splitlines()
    source_hash = sha256(source)
    for path, digest in ((original, sha256(original)), (source, source_hash)):
        if f"{digest}  {path.name}" not in checksums:
            raise ValueError(f"Frozen checksum does not match: {path.name}")

    variant = version + ".1"
    destination = release.parent / f"quer-ee-waterfox-{variant}"
    if destination.exists():
        raise FileExistsError(f"Waterfox bundle already exists: {destination}")
    with TemporaryDirectory(prefix=".queree-waterfox-", dir=release.parent) as directory:
        staged = Path(directory) / "bundle"
        prefix = Path("releases") / variant
        (staged / prefix).mkdir(parents=True)
        xpi = prefix / f"quer-ee-{variant}-waterfox.xpi"
        make_xpi(original, staged / xpi, version)
        include_source(staged / prefix, source, original)
        digest = sha256(staged / xpi)
        (staged / prefix / "SHA256SUMS").write_text(
            f"{digest}  {xpi.name}\n{source_hash}  {source.name}\n"
        )
        feed = staged / FEED_PATH
        feed.parent.mkdir()
        feed.write_bytes(json_bytes({"addons": {ADDON_ID: {"updates": [{
            "version": variant,
            "update_link": BASE_URL + xpi.as_posix(),
            "update_hash": "sha256:" + digest,
        }]}}}))
        staged.rename(destination)
    return destination


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("release", type=Path, help="frozen Firefox release directory")
    args = parser.parse_args()
    try:
        print(package(args.release.resolve()))
    except (BadZipFile, KeyError, OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
