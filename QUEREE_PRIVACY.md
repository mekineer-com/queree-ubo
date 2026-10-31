# Quer.ee Extension Privacy

Quer.ee's ordinary content blocking and search-result filtering run locally in
the browser and do not require data transmission to Quer.ee.

## Optional Shared-Index Contribution

Contribution is off by default. If a user enables it, Firefox asks permission to
transmit these data types:

- **Browsing activity:** eligible result URLs inspected by Quer.ee, including
  results the user does not click.
- **Authentication information:** the invitation capability key used to
  authorize contribution.
- **Technical and interaction data:** extension release, policy revision, and
  filter/profile digests needed to identify which policy produced a candidate.

Quer.ee does not transmit search terms, clicks, identities, full page content,
cookies, or ordinary browsing history through this feature. Only bounded URLs
that pass local candidate filtering enter the outbox.

The contribution endpoint stores normalized candidate URLs and the technical
producer tuple for independent admission. It stores only a hash of the invitation
key. API access logging is disabled. Candidate and admission records may be
retained as shared-index and operator evidence.

Disabling contribution stops transmission and clears unsent URLs. It cannot
recall URLs already received by the server. Revoking any Firefox data permission
also disables contribution and clears the outbox.
