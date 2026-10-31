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

## Licensing

The extension is GPLv3; see `LICENSE.txt`. Third-party source snapshots retain
their own license and notice files. Do not distribute an XPI without providing
equivalent access to the exact corresponding source archive.

The release source also includes `QUEREE_PRIVACY.md`, which describes the
optional data transmission that must be declared during Mozilla submission.
