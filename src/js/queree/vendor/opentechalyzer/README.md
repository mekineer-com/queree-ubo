# OpenTechalyzer Components

`detect/engine.js` and `types.js` are compiled without modification from
[OpenTechalyzer](https://github.com/Houseofmvps/opentechalyzer) commit
`a3d30e479c91c06732ef88867d69b7feef8f3f35`, licensed MIT. The license is in
`LICENSE`.

`../commerce-fingerprints.js` is generated through that upstream project's
WebAppAnalyzer importer. It contains only Ecommerce-category fingerprints and
their required technology dependencies, with OpenTechalyzer built-ins taking
precedence as upstream specifies.

Imported WebAppAnalyzer DOM-object rules are omitted. OpenTechalyzer's importer
keeps only their selector keys and drops nested attribute/property/text conditions;
that can broaden a specific rule such as `link[href*=...]` into `link`. Native
OpenTechalyzer DOM rules remain eligible because they are already complete
selectors. Other imported signal types are preserved unchanged.

Fingerprint sources:

- OpenTechalyzer commit `a3d30e479c91c06732ef88867d69b7feef8f3f35` (MIT)
- WebAppAnalyzer commit `d91f7e510e93457041bea874e8a9ffb011e3e4fe`
  (GPL-3.0)

Regenerate from pinned sources rather than editing the generated module by hand.
