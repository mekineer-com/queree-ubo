# Building Quer.ee for Firefox

Quer.ee is a Firefox MV2 fork of uBlock Origin. The release source archive
contains every input needed for the Firefox XPI, including pinned uAssets under
`dist/build/uAssets/`. No Git checkout or moving download is required.

## Requirements

- Linux/POSIX environment
- Bash 5+
- Python 3.12+
- Info-ZIP 3.0+

Build the unsigned Firefox package from the archive root:

```sh
bash tools/make-firefox.sh all
```

The result is `dist/build/uBlock0.firefox.xpi`. ZIP timestamps are not normalized,
so compare unpacked file contents rather than expecting identical XPI hashes.
Mozilla signing adds signature files and also changes the distributed archive.

## Isolated Firefox Checks

`test/queree/run-firefox.mjs` accepts `QUEREE_TEST_XPI` for retained-package
comparisons and `QUEREE_TEST_STARTUP_SETTINGS` as a JSON object of stored settings
applied before startup in its disposable copy. `--startup-only` checks startup
and observes it for a minute; `--company-filter-only` checks company controls.
On RAM-capped hosts, URLhaus cold compilation can dominate the startup peak.
Omit it only from the test profile's `selectedFilterLists` when testing unrelated
features; retain `adguard-generic` for Quer.ee eligibility checks. These overrides
do not change the built XPI or the user's profile.

## Versioning and Updates

Quer.ee uses its own numeric release versions, beginning with `2.0.0`. The
exact uBlock Origin base is recorded separately in `SOURCE-MANIFEST.txt`; do not
reuse uBO's release number as Quer.ee's version.

Firefox checks `https://quer.ee/extension/updates.json` for versions newer than
the installed build. Publish immutable signed XPI and matching-source URLs
before replacing that update manifest. Existing private builds without this
update URL require one manual installation of the first signed release.

Release preparation requires an explicit policy baseline. Use
`QUEREE_PREVIOUS_RELEASE=FIRST_RELEASE` only for the first signed release; later
releases name the preceding tag, such as `queree-v2.0.0`. Verdict-relevant code
or filter changes fail the release unless `decisionPolicyRevision` changed.

## Commerce Fingerprint Provenance

The tracked `commerce-fingerprints.js` is already source input to the ordinary
XPI build. Its preferred upstream TypeScript and JSON sources are included under
`third_party_sources/` so the generated file can also be modified or verified.

```sh
cd third_party_sources/opentechalyzer
npm ci --ignore-scripts
npm run build
cd ../..
node tools/make-queree-commerce-fingerprints.mjs \
  third_party_sources/opentechalyzer \
  third_party_sources/webappanalyzer \
  /tmp/commerce-fingerprints.js
cmp /tmp/commerce-fingerprints.js \
  src/js/queree/vendor/commerce-fingerprints.js
```

The release was prepared with Node 24 and npm 11. Building OpenTechalyzer requires
Node 18.17 or newer. Its locked `package-lock.json` controls its build dependencies.

## Domain Index

The tracked domain-list modules are corresponding source for the compact
hostname index. Rebuild the binary and metadata after changing those modules or
their generators:

```sh
node tools/make-queree-domain-index.mjs
```

The build is deterministic. `THIRD_PARTY_NOTICES.txt` records each dataset's
source, license, attribution, and the transformations Quer.ee applies.

The IRS charity source merges the official 990-N ZIP with NCCS's prepared
990/990-EZ header tables. Keep the four current BMF files (`eo1.csv` through
`eo4.csv`) and all three recent `nccs-header-YYYY.csv` tables in one input
directory. For a 2026 snapshot, the required years are 2023, 2024 and 2025.
Download `F9-P00-T00-HEADER-YYYY.CSV` from the
[NCCS e-file v3.1 catalog](https://urbaninstitute.github.io/nccs/catalogs/catalog-efile-v3_1.html)
and save each as `nccs-header-YYYY.csv`:

```sh
node tools/make-queree-irs-domains.mjs /path/to/990n.zip /path/to/inputs 2026
node tools/make-queree-domain-index.mjs
```

The year argument is the snapshot year, not the minimum tax year. Missing
annual tables fail rather than silently reverting to older declarations.
Keep matching `eoN.headers` and `nccs-header-YYYY.headers` from
`curl --dump-header` to record source dates; input hashes are always recorded.
The latest tax period wins, then the UTC filing timestamp. A newer blank or
final return does not revive an older website. Other charity sources are
preserved. The importer requires Python's standard library,
not a browser or an additional runtime matcher. Regenerate the server taxonomy
from the committed extension source afterward, following the server README.

## Compact Company Source

The PDL source uses the unmodified Davies Bloom implementation and a fixed
0.001 per-key false-positive target. It is separate from the exact uBO trie;
current source/platform protections take precedence. Source data and bit hashes,
hash parameters and pinned domain-boundary rules are in `pdl-bloom-data.js`.
No original company names, addresses or officers are shipped.

Download the free PDL CSV from the URL recorded in the metadata. Its `.zip`
download is gzip-compressed CSV. In Bash, with disk-backed scratch space:

```bash
set -o pipefail
raw=/path/to/free_company_dataset.csv.zip
work=/path/to/pdl-work
mkdir -p "$work"
python3.12 tools/queree-pdl-websites.py "$raw" "$work/input-counts.json" |
  node tools/queree-pdl-domains.mjs "$work/screen-counts.json" |
  LC_ALL=C sort --parallel=1 -S 64M -T "$work" -u > "$work/domains.txt"
node tools/make-queree-pdl-filter.mjs "$work/domains.txt" "$raw" "$work/screen-counts.json"
```

Keep the cleaned file and counts to avoid repeatedly scanning the raw dataset.
The builder rejects a different exact-taxonomy revision and verifies every
domain after insertion. It never retains the full domain set in memory. The
pinned PSL parser has a small factory export; uBO's default singleton is unchanged.
The shared company-boundary helper makes wildcard bases explicit and strips
`www.` only outside the registrable/private tenant boundary. Both the cleaner
and runtime use it; the manifest pins this matching profile as well as the rules.
After committing the extension, regenerate the server taxonomy and its
`.pdl-bloom` sidecar together. Do not update either under running workers.

## Licensing

The extension is GPLv3; see `LICENSE.txt`. Dataset and derived-code attribution
is in `THIRD_PARTY_NOTICES.txt`. Third-party source snapshots retain their own
license and notice files. Do not distribute an XPI without providing equivalent
access to the exact corresponding source archive.

The release source also includes `QUEREE_PRIVACY.md`, which describes the
optional data transmission that must be declared during Mozilla submission.
