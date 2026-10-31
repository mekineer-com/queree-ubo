# Quer.ee Extension Privacy

Quer.ee's ordinary content blocking and search-result filtering run locally in
the browser and do not require data transmission to Quer.ee.

## Search-Result Inspection

When filtering is enabled, Quer.ee loads each recognized Google or Bing result
in a normal hidden Firefox tab. These tabs use a dedicated persistent Quer.ee
container, so they do not receive cookies or logins from the user's ordinary
tabs. Sites can still receive the user's IP address, ordinary browser/network
metadata, and cookies previously created inside the Quer.ee container. Visits
may appear in Firefox history or recently closed tabs, and other installed
extensions may also run in the hidden tabs.

Quer.ee closes each inspection tab after a bounded check. It cancels advertising
requests recognized by its inspection filter and attachment responses, but it
cannot guarantee that a page will not create another side effect. The master
Quer.ee setting disables hidden inspection.

## Optional Shared-Index Contribution

Contribution is off by default. If a user enables it, Firefox asks permission to
transmit these data types:

- **Browsing activity:** eligible result URLs inspected by Quer.ee, including
  results the user does not click.
- **Authentication information:** the invitation capability key used to
  authorize contribution.
- **Technical and interaction data:** extension release, policy revision, and
  filter/profile digests needed to identify which policy produced a candidate.

Quer.ee does not intentionally transmit search terms, clicks, full page content,
cookies, or ordinary browsing history through this feature. Only bounded
original result URLs without queries, fragments, credentials, or semicolon path
parameters can enter the outbox. A URL path can itself contain identifying
information, so users should not enable contribution if they do not want
eligible result URLs shared.

The contribution endpoint stores normalized candidate URLs and the technical
producer tuple for independent admission. It stores only a hash of the invitation
key. The server necessarily receives the contributor's IP address and standard
request headers while handling the request; API access logging is disabled.
Candidate and admission records currently have no automatic deletion period and
may remain as shared-index and operator evidence until the operator removes them.

Disabling contribution stops transmission and clears unsent URLs. It cannot
recall URLs already received by the server. Revoking any Firefox data permission
also disables contribution and clears the outbox.
