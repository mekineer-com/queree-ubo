#!/usr/bin/env python3

import sys
import zipfile


if len(sys.argv) != 3:
    raise SystemExit("usage: verify-queree-signed-xpi.py UNSIGNED_XPI SIGNED_XPI")

with zipfile.ZipFile(sys.argv[1]) as unsigned, zipfile.ZipFile(sys.argv[2]) as signed:
    unsigned_names = {
        name for name in unsigned.namelist() if not name.upper().startswith("META-INF/")
    }
    signed_names = {
        name for name in signed.namelist() if not name.upper().startswith("META-INF/")
    }
    if unsigned_names != signed_names:
        raise SystemExit("signed XPI payload file list differs")
    for name in sorted(unsigned_names):
        if unsigned.read(name) != signed.read(name):
            raise SystemExit(f"signed XPI changed payload file: {name}")
    if not any(name.upper().startswith("META-INF/") for name in signed.namelist()):
        raise SystemExit("signed XPI contains no META-INF signature")

print("Signed XPI payload matches the unsigned release build")
