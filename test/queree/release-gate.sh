#!/bin/sh
set -eu

work=$(mktemp -d /tmp/queree-release-gate.XXXXXX)
cleanup() { chmod -R u+w "$work"; find "$work" -depth -delete; }
trap cleanup EXIT HUP INT TERM

mkdir -p "$work/tools" "$work/src/js/queree" "$work/dist"
cp tools/check-queree-policy-revision.sh "$work/tools/"
cat >"$work/src/js/queree/policy.js" <<'EOF'
export const decisionPolicyRevision = 'policy-1';
EOF
printf '2.2.8\n' >"$work/dist/version"
git -C "$work" init -q
git -C "$work" config user.name test
git -C "$work" config user.email test@example.invalid
git -C "$work" add .
git -C "$work" commit -qm baseline

expect_failure() {
    expected=$1
    if output=$("$work/tools/check-queree-policy-revision.sh" 2>&1); then
        echo "Gate accepted: $expected" >&2
        exit 1
    fi
    printf '%s\n' "$output" | grep -q "$expected"
}

# An old environment setting must not bypass the actual release baseline.
export QUEREE_PREVIOUS_RELEASE=FIRST_RELEASE
expect_failure 'Missing completed release baseline'
git -C "$work" tag queree-v2.2.8
expect_failure 'version must increase'
printf '2.2.9\n' >"$work/dist/version"
printf 'documentation\n' >"$work/README.md"
git -C "$work" add .
git -C "$work" commit -qm documentation
"$work/tools/check-queree-policy-revision.sh"

printf 'settings UI\n' >"$work/src/queree.html"
git -C "$work" add .
git -C "$work" commit -qm ui
"$work/tools/check-queree-policy-revision.sh"

# Exercise every watched path independently, including the omitted catalog and
# runtime dependencies. Removing each fixture keeps later checks independent.
for path in \
    assets/assets.json \
    assets/queree/adult-lists/domains.txt \
    assets/queree/website-lists/urls.txt \
    src/js/queree/controller.js \
    src/js/assets.js \
    src/js/background.js \
    src/js/biditrie.js \
    src/js/cachestorage.js \
    src/js/filtering-context.js \
    src/js/hntrie.js \
    src/js/regex-analyzer.js \
    src/js/static-filtering-io.js \
    src/js/static-filtering-parser.js \
    src/js/static-net-filtering.js \
    src/js/strict-blocking.js \
    src/js/start.js \
    src/js/storage.js \
    src/js/tasks.js \
    src/js/text-utils.js \
    src/js/traffic.js \
    src/js/uri-utils.js \
    src/js/urlskip.js \
    src/lib/publicsuffixlist/publicsuffixlist.js \
    src/lib/punycode.js \
    src/lib/regexanalyzer/regex.js \
    src/background.html \
    src/queree-engine.html \
    platform/firefox/manifest.json \
    platform/common/vapi-common.js \
    platform/firefox/vapi-background.js \
    tools/copy-common-files.sh \
    tools/make-assets.sh \
    tools/make-firefox-meta.py \
    tools/make-firefox.sh \
    tools/queree-inspect.mjs \
    tools/queree-webdriver.mjs \
    tools/queree-release-sources.lock
do
    mkdir -p "$work/$(dirname "$path")"
    printf 'verdict input\n' >"$work/$path"
    git -C "$work" add .
    git -C "$work" commit -qm "change $path"
    expect_failure 'without a decisionPolicyRevision bump'
    printf '%s\n' "$output" | grep -Fq "$path"
    rm "$work/$path"
    git -C "$work" add .
    git -C "$work" commit -qm "remove $path fixture"
done

for snapshot in adguard-ads.txt popupads.txt easylist-spanish.txt; do
    printf 'refreshed ad snapshot\n' >"$work/assets/queree/$snapshot"
done
git -C "$work" add .
git -C "$work" commit -qm snapshots
"$work/tools/check-queree-policy-revision.sh"

printf 'verdict logic\n' >"$work/src/js/queree/controller.js"
git -C "$work" add .
git -C "$work" commit -qm logic
expect_failure 'without a decisionPolicyRevision bump'

sed -i "s/policy-1/policy-2/" "$work/src/js/queree/policy.js"
git -C "$work" add .
git -C "$work" commit -qm revision
"$work/tools/check-queree-policy-revision.sh"
git -C "$work" tag queree-v2.2.9
printf '2.2.10\n' >"$work/dist/version"
printf 'new verdict logic\n' >>"$work/src/js/queree/controller.js"
git -C "$work" add .
git -C "$work" commit -qm next-release
expect_failure 'without a decisionPolicyRevision bump'
sed -i 's/policy-2/policy-3/' "$work/src/js/queree/policy.js"
git -C "$work" add .
git -C "$work" commit -qm next-revision
"$work/tools/check-queree-policy-revision.sh"
echo "Passed: release gate uses completed baselines, watches verdict inputs and exempts ad snapshots"

# Run the release lifecycle in the disposable repo with simulated test/build
# output, not the extension build or its dependency checkouts.
cp tools/make-queree-private-release.sh "$work/tools/"
deps="$work/dist/build"
mkdir -p "$deps/uAssets/main/src/technologies" "$work/bin" \
    "$work/src/js/queree/vendor" "$work/test/queree/fixtures"
for path in LICENSE README.md schema.json src/categories.json src/technologies/a.json; do
    printf '{}\n' >"$deps/uAssets/main/$path"
done
git -C "$deps/uAssets/main" init -q
git -C "$deps/uAssets/main" config user.name test
git -C "$deps/uAssets/main" config user.email test@example.invalid
git -C "$deps/uAssets/main" add .
git -C "$deps/uAssets/main" commit -qm dependency-fixture
dependency_commit=$(git -C "$deps/uAssets/main" rev-parse HEAD)
mkdir -p "$deps/queree-release-sources"
cp -R "$deps/uAssets/main" "$deps/uAssets/prod"
cp -R "$deps/uAssets/main" "$deps/queree-release-sources/opentechalyzer"
cp -R "$deps/uAssets/main" "$deps/queree-release-sources/webappanalyzer"
cat >"$work/tools/queree-release-sources.lock" <<EOF
UASSETS_MAIN_COMMIT=$dependency_commit
UASSETS_PROD_COMMIT=$dependency_commit
OPENTECHALYZER_COMMIT=$dependency_commit
WEBAPPANALYZER_COMMIT=$dependency_commit
EOF
printf 'dist/build/\ndist/releases/\nbin/\n' >"$work/.gitignore"
printf '{"type":"module"}\n' >"$work/package.json"
printf 'export default { categories: {} };\n' \
    >"$work/src/js/queree/vendor/domain-index-data.js"
printf 'export const promotionSources = [];\n' \
    >"$work/src/js/queree/vendor/website-lists.js"
mkdir -p "$work/src/js/queree/vendor/ublacklist"
printf '// matcher fixture\n' >"$work/src/js/queree/vendor/ublacklist/match-pattern.js"
for path in LICENSE.txt THIRD_PARTY_NOTICES.txt QUEREE_BUILDING.md \
    QUEREE_PRIVACY.md assets/queree/easylist-spanish.txt; do
    printf 'fixture\n' >"$work/$path"
done
cat >"$work/bin/npm" <<'EOF'
#!/bin/sh
exit "${TEST_RELEASE_FAILURE:-0}"
EOF
chmod +x "$work/bin/npm"
cat >"$work/tools/make-firefox.sh" <<'EOF'
#!/bin/sh
python3 - <<'PY'
import json
from pathlib import Path
from zipfile import ZipFile

build = Path('dist/build')
build.mkdir(parents=True, exist_ok=True)
(build / 'uBlock0.firefox').mkdir()
with ZipFile(build / 'uBlock0.firefox.xpi', 'w') as archive:
    archive.writestr('manifest.json', json.dumps({
        'name': 'uBlock Origin + Quer.ee',
        'version': Path('dist/version').read_text().strip(),
        'browser_specific_settings': {'gecko': {'id': 'queree@mekineer.com'}},
    }))
    for name in ('LICENSE.txt', 'THIRD_PARTY_NOTICES.txt'):
        archive.write(name)
PY
EOF
sed -i 's/policy-3/policy-4/' "$work/src/js/queree/policy.js"
git -C "$work" add .
git -C "$work" commit -qm release-fixture
git -C "$work" branch upstream/master
if output=$(PATH="$work/bin:$PATH" TEST_RELEASE_FAILURE=1 \
    bash "$work/tools/make-queree-private-release.sh" 2>&1); then
    echo "Release ignored failing tests" >&2
    exit 1
fi
[ -z "$(git -C "$work" tag -l queree-v2.2.10)" ]
PATH="$work/bin:$PATH" bash "$work/tools/make-queree-private-release.sh"
[ "$(git -C "$work" rev-parse queree-v2.2.10)" = \
    "$(git -C "$work" rev-parse HEAD)" ]
release=$(find "$work/dist/releases" -name SHA256SUMS)
(cd "$(dirname "$release")" && sha256sum -c SHA256SUMS)
printf '2.2.11\n' >"$work/dist/version"
printf 'later verdict logic\n' >>"$work/src/js/queree/controller.js"
git -C "$work" add .
git -C "$work" commit -qm after-release
expect_failure 'without a decisionPolicyRevision bump'
echo "Passed: only completed private releases establish the next baseline"

meta="$work/firefox-meta"
mkdir -p "$meta/tools" "$meta/dist" "$meta/build/_locales"
cp tools/make-firefox-meta.py "$meta/tools/"
printf '1.2.3\n' >"$meta/dist/version"
printf '{"sidebar_action": {}, "name": "uBlock Origin + Quer.ee"}\n' \
    >"$meta/build/manifest.json"
for locale in en es nb; do
    cp -R "src/_locales/$locale" "$meta/build/_locales/"
done
cp -R "$meta/build/_locales/nb" "$meta/build/_locales/no"
cp -R "$meta/build/_locales" "$meta/original-locales"
python3 "$meta/tools/make-firefox-meta.py" "$meta/build"
python3 - "$meta" <<'PY'
import json
import sys
from pathlib import Path

meta = Path(sys.argv[1])
identity_keys = ('extName', 'extShortDesc', 'dashboardName')
english = json.loads((meta / 'original-locales/en/messages.json').read_text())
for original in (meta / 'original-locales').glob('*/messages.json'):
    expected = json.loads(original.read_text())
    for key in identity_keys:
        expected[key]['message'] = english[key]['message']
    output = meta / 'build/_locales' / original.parent.name / 'messages.json'
    assert json.loads(output.read_text()) == expected, original.parent.name

manifest = json.loads((meta / 'build/manifest.json').read_text())
assert manifest == {'name': 'uBlock Origin + Quer.ee', 'version': '1.2.3'}
PY
echo "Passed: Firefox locale identity preserves other upstream translations"

# Execute only the taxonomy sorter and digest with tiny rows, not vendored data.
node --input-type=module - <<'JS'
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import process from 'node:process';

const generator = readFileSync('tools/make-queree-source-taxonomy.mjs', 'utf8');
const code = generator.slice(
    generator.indexOf('rows.sort('), generator.indexOf('\nmkdirSync(dirname(output)')
);
const expected = [
    [ 'adult_domain', 'aa.dk' ],
    [ 'adult_domain', 'bc.dk' ],
    [ 'public_interest_organization', 'a-b.dk' ],
    [ 'public_interest_organization', 'a.dk' ],
    [ 'public_interest_organization', 'aa.dk' ],
    [ 'public_interest_organization', 'bc.dk' ],
];
const script = `
    import { createHash } from 'node:crypto';
    import { runInNewContext } from 'node:vm';
    const result = runInNewContext(${JSON.stringify(code)} + ';({ rows, revision })', {
        rows: ${JSON.stringify(expected.toReversed())},
        exactHosts: new Set(), nonExclusiveHostSuffixes: [],
        precedence: [], sources: {}, createHash,
    });
    console.log(JSON.stringify({ ...result,
        control: [ 'bc.dk', 'aa.dk' ].sort((a, b) => a.localeCompare(b)),
    }));
`;
const results = [ 'en_US.UTF-8', 'da_DK.UTF-8' ].map(locale => JSON.parse(
    execFileSync(process.execPath, [ '--input-type=module', '-e', script ], {
        encoding: 'utf8', env: { ...process.env, LANG: locale, LC_ALL: locale },
    })
));
assert.notDeepEqual(results[0].control, results[1].control,
    'The fixture must expose the English/Danish locale ordering difference');
for ( const result of results ) {
    assert.deepEqual(result.rows, expected);
}
assert.equal(results[0].revision, results[1].revision,
    'Identical taxonomy rows must produce the same revision across locales');
console.log('Passed: taxonomy row order and revision are locale-independent');
JS

# Run the real packager with stubbed preparation and disposable tiny ZIPs.
package="$work/firefox-package"
mkdir -p "$package/tools" "$package/platform/firefox" \
    "$package/src/assets/queree" "$package/input/js/queree/vendor" \
    "$package/input/_locales/nb" "$package/input/img" \
    "$package/input/assets/queree/adult-lists"
cp tools/make-firefox.sh "$package/tools/"
cat >"$package/tools/copy-common-files.sh" <<'EOF'
#!/bin/sh
set -eu
cp -R input/. "$1/"
EOF
printf '# Metadata preparation is not under test.\n' >"$package/tools/make-firefox-meta.py"
printf '{}\n' >"$package/platform/firefox/manifest.json"
printf '// platform fixture\n' >"$package/platform/firefox/platform.js"
printf 'tiny index\n' >"$package/src/assets/queree/domain-index.bin"
printf '{}\n' >"$package/input/_locales/nb/messages.json"
printf 'icon\n' >"$package/input/img/icon_128.png"
printf 'runtime\n' >"$package/input/js/queree/runtime.js"
printf 'packaged input\n' >"$package/input/assets/queree/adult-lists/domains.txt"
for source in adult commercial corporate institutional public-interest; do
    printf 'generator input\n' >"$package/input/js/queree/vendor/$source-domains.js"
done
for branch in all 1.2.3; do
    # Seed exactly the stale archive an earlier all build could leave behind.
    python3 - "$package" <<'PY'
import sys
from pathlib import Path
from zipfile import ZipFile

build = Path(sys.argv[1]) / 'dist/build'
build.mkdir(parents=True, exist_ok=True)
with ZipFile(build / 'uBlock0.firefox.xpi', 'w') as archive:
    archive.writestr('removed-file.txt', 'obsolete')
    for source in ('adult', 'commercial', 'corporate', 'institutional', 'public-interest'):
        archive.writestr(f'js/queree/vendor/{source}-domains.js', 'obsolete')
PY
    (cd "$package" && bash tools/make-firefox.sh "$branch")
    if [ "$branch" = all ]; then
        xpi="$package/dist/build/uBlock0.firefox.xpi"
    else
        xpi="$package/dist/build/uBlock0_$branch.firefox.xpi"
        [ ! -e "$package/dist/build/uBlock0.firefox.xpi" ]
    fi
    python3 - "$xpi" <<'PY'
import sys
from zipfile import ZipFile

with ZipFile(sys.argv[1]) as archive:
    names = set(archive.namelist())
    assert 'removed-file.txt' not in names, sys.argv[1]
    for source in ('adult', 'commercial', 'corporate', 'institutional', 'public-interest'):
        assert f'js/queree/vendor/{source}-domains.js' not in names, sys.argv[1]
    assert archive.read('js/queree/runtime.js') == b'runtime\n'
    assert archive.read('assets/queree/domain-index.bin') == b'tiny index\n'
    assert archive.read('assets/queree/adult-lists/domains.txt') == b'packaged input\n'
    assert archive.read('manifest.json') == b'{}\n'
    assert '_locales/no/messages.json' in names
PY
done
echo "Passed: both Firefox packaging branches discard stale ZIP entries and retain current inputs"
