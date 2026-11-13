# Quer.ee Extension Privacy

Quer.ee's ordinary content blocking and search-result filtering run locally in
the browser and do not require data transmission to Quer.ee.

Tracking rules are downloaded from Ghostery's published TrackerDB and cached
locally through uBO's asset updater. These downloads send ordinary connection
metadata, not search terms or inspected page addresses, to the download host.

The floating Search also links carry the current query to another search engine
when followed. Creating the links makes no network requests. Quer.ee search
links keep the query in the URL fragment used by its website.

## Search-Result Inspection

Quer.ee can load further Google/Bing search pages in an offscreen frame while
the search tab is visible, until enough results remain under the user's filters.
These requests use the search tab's normal session and send its search query to
that search engine. Stop loading stops further search-page requests, keeping
results already loaded. The next-page position and More/Stop choice are kept
in the search page for restoration when the extension is reloaded.

Filtering controls and result labels are part of the search page's document.
The search engine's page scripts can read those labels and personal category
names displayed there. Personal categories are not sent to Quer.ee.

On desktop, when filtering is enabled, Quer.ee loads each recognized Google or Bing result
in a normal hidden Firefox tab. Each tab uses a fresh disposable container, so
it does not receive cookies or logins from the user's ordinary tabs or another
inspection. After the tab closes, Quer.ee removes the owned container instead
of reusing its cookies and container-scoped site storage.
Sites can still receive the user's IP address and ordinary browser/network
metadata. Firefox normally removes closed inspection tabs from Recently Closed
when their containers are deleted. If a window closes during an inspection, its
saved tabs may include an inspection tab. Other installed extensions may also
run in the hidden tabs.
Quer.ee tags its inspection tabs using Firefox's sessions API and closes tagged
hidden tabs that are restored after the inspection has ended.

On Android, Quer.ee uses reusable private background tabs. A Q on the search
page blinks amber when setup is needed. Tapping it can activate an existing
private tab, prepare inspection tabs and return to the search; otherwise it
shows instructions. Firefox must allow Quer.ee to run in private browsing.
Setup can load Quer.ee's tiny static icon in an owned private tab to check its
background timer. This sends no search terms or result addresses.
These tabs remain visible in the private tab list and share cookies, logins and
site storage with other private tabs. They do not use normal browsing cookies.
Quer.ee returns idle inspection tabs to its blank inspection page and keeps them
for later searches. It does not clear shared private cookies or close the user's
private tabs. Private searches themselves are not inspected or contributed.
Optional contributions from normal searches can include content seen using the
shared private session, including personalized content if logged in there.

Desktop history cleanup is on by default and uses Firefox's `history` permission. Quer.ee checks
an exact URL before inspection and preserves it when prior visits exist. After
inspection it deletes the URL only when it recorded its own visit, observed no
ordinary visit, and exactly one new visit remains. Firefox deletion removes all
visits to that exact URL and the final check is not atomic: an indistinguishable
simultaneous or accidental visit can still be removed in the narrow interval
before deletion. With history cleanup off, inspection visits remain in history.
Firefox Sync may propagate an exact-URL history deletion to other devices;
Quer.ee cannot inspect unsynced visits on those devices before deleting.

Quer.ee ends each inspection after a bounded check, closing desktop tabs and
blanking reusable Android tabs. Optional debug mode instead leaves unresolved
pages open until the user closes them or turns debug off. It cancels advertising
requests recognized by its inspection filter and attachment responses, but it
cannot guarantee that a page will not create another side effect. Unconfirmed
tab closure preserves history. Cleanup failures are reported separately and do
not replace completed inspection verdicts; failed container removal retains the
owned ID for bounded retry.
Disabling Quer.ee cancels active inspections and prevents new result batches.
Completed observations already queued may still be contributed if contribution
remains enabled.

Quer.ee locally remembers page decisions using URL hashes so the same
page can reuse a passed or excluded decision without another hidden visit.
Each entry stores a URL hash, verdict, observation time and expiry day. It can
also store single-domain and shopping observations or
a short exclusion reason. Advertising signals
and Shopping signals are on by default; disabling them changes which results are hidden, not index admission
or the stored observations. Adult, fake-store/scam and malware findings exclude
pages from our index. Personal categories override search-result visibility,
not index admission or uBO's browsing protection. An unchecked personal category
skips inspection; pages on our internal Social list are not inspected or indexed.
Valid cached observations are reused directly, without starting inspection
engines or opening inspection tabs. Fresh inspections require local malware
checks; their malware exclusions are not cached or shared with Quer.ee.
It stores neither
the plaintext URL, rule details nor later access times. Someone able to read the
browser profile can still test guessed URLs against their hashes. Entries expire
automatically after 90 days for passed pages and 180 days for excluded pages;
incompatible policy or source-data changes are not reused. Category choices
are reapplied to saved observations.

## Optional Shared-Index Contribution

Contribution is off by default. If a user enables it, Firefox asks permission to
transmit these data types:

- **Browsing activity:** result addresses for shared observation lookup and
  inspection reports, including results the user does not click.
- **Authentication information:** the invitation capability key used to
  authorize contribution.
- **Technical and interaction data:** extension release, policy revision, and
  filter/profile digests needed to identify which policy produced a candidate.
- **Website content:** eligible pages' titles, bounded page text and indexing
  directives, available search-result titles/descriptions, single-domain and
  shopping observations, separate shopping software, product-offer and
  purchase evidence, and exclusion reasons including filter lists, matched
  rules and blocked request hosts.

Quer.ee sends page text for eligible results and address/reason records for
excluded results. It also asks the server about result addresses to reuse
compatible page observations and exclusions. Shopping observations are reusable
whether signals were present or absent; each user's setting controls hiding.
Other invited contributors can look up an address and see its shared observations,
inspection time and exclusion reasons, but not the contributing key or a list of
inspected addresses.
Addresses retain parameters needed to identify the page.
This feature does not intentionally send Google/Bing search terms, clicks,
HTML, cookies, or ordinary browsing history. Page addresses and text can contain
identifying information.

The contribution endpoint stores eligible page data and the technical producer
tuple for the shared index. It stores only a hash of the invitation key, with a
private association to contributed pages. The server receives the contributor's
IP address and standard request headers while handling the request; API access
logging is disabled. The web server's error log can record the client's address,
including when rate limits reject a request. Records currently have no automatic deletion
period. They can be overwritten, removed by an operator or evicted for capacity;
backups can retain earlier copies.

Disabling contribution stops transmission and clears unsent entries. It cannot
recall data already received by the server. Revoking any Firefox data permission
also disables contribution and clears the outbox.
