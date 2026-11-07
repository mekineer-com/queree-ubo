#!/bin/sh
set -eu

work=$(mktemp -d /tmp/queree-release-gate.XXXXXX)
cleanup() { find "$work" -depth -delete; }
trap cleanup EXIT HUP INT TERM

mkdir -p "$work/tools" "$work/src/js/queree" "$work/dist"
cp tools/check-queree-policy-revision.sh "$work/tools/"
cat >"$work/src/js/queree/policy.js" <<'EOF'
export const decisionPolicyRevision = 'policy-1';
EOF
printf '1.0.0\n' >"$work/dist/version"
git -C "$work" init -q
git -C "$work" config user.name test
git -C "$work" config user.email test@example.invalid
git -C "$work" add .
git -C "$work" commit -qm baseline

QUEREE_PREVIOUS_RELEASE=FIRST_RELEASE "$work/tools/check-queree-policy-revision.sh"
git -C "$work" tag queree-v1.0.0
printf '1.0.1\n' >"$work/dist/version"
printf 'documentation\n' >"$work/README.md"
git -C "$work" add .
git -C "$work" commit -qm documentation
QUEREE_PREVIOUS_RELEASE=queree-v1.0.0 "$work/tools/check-queree-policy-revision.sh"

printf 'settings UI\n' >"$work/src/queree.html"
git -C "$work" add .
git -C "$work" commit -qm ui
QUEREE_PREVIOUS_RELEASE=queree-v1.0.0 "$work/tools/check-queree-policy-revision.sh"

printf 'package transform\n' >"$work/tools/make-firefox.sh"
git -C "$work" add .
git -C "$work" commit -qm packaging
if output=$(QUEREE_PREVIOUS_RELEASE=queree-v1.0.0 \
    "$work/tools/check-queree-policy-revision.sh" 2>&1); then
    echo "Gate accepted packaging changes without a revision bump" >&2
    exit 1
fi
printf '%s\n' "$output" | grep -q 'without a decisionPolicyRevision bump'
rm "$work/tools/make-firefox.sh"
git -C "$work" add .
git -C "$work" commit -qm remove-packaging-fixture
QUEREE_PREVIOUS_RELEASE=queree-v1.0.0 "$work/tools/check-queree-policy-revision.sh"

printf 'verdict logic\n' >"$work/src/js/queree/controller.js"
git -C "$work" add .
git -C "$work" commit -qm logic
if output=$(QUEREE_PREVIOUS_RELEASE=queree-v1.0.0 \
    "$work/tools/check-queree-policy-revision.sh" 2>&1); then
    echo "Gate accepted policy changes without a revision bump" >&2
    exit 1
fi
printf '%s\n' "$output" | grep -q 'without a decisionPolicyRevision bump'

sed -i "s/policy-1/policy-2/" "$work/src/js/queree/policy.js"
git -C "$work" add .
git -C "$work" commit -qm revision
QUEREE_PREVIOUS_RELEASE=queree-v1.0.0 "$work/tools/check-queree-policy-revision.sh"
echo "Passed: release gate requires explicit baseline and policy revision"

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
