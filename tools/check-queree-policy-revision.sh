#!/bin/sh
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
previous=${QUEREE_PREVIOUS_RELEASE:-}
[ -n "$previous" ] || {
    echo "Set QUEREE_PREVIOUS_RELEASE to FIRST_RELEASE or the prior queree-v* tag" >&2
    exit 1
}

policy_revision() {
    git -C "$ROOT" show "$1:src/js/queree/policy.js" |
        sed -n "s/^export const decisionPolicyRevision = '\([^']*\)';$/\1/p"
}

current_revision=$(policy_revision HEAD)
[ -n "$current_revision" ] || {
    echo "Current decisionPolicyRevision is missing" >&2
    exit 1
}

if [ "$previous" = FIRST_RELEASE ]; then
    [ -z "$(git -C "$ROOT" tag -l 'queree-v*')" ] || {
        echo "FIRST_RELEASE is invalid after a Quer.ee release tag exists" >&2
        exit 1
    }
    echo "Policy baseline accepted for first Quer.ee release: $current_revision"
    exit 0
fi

case "$previous" in
    queree-v*) ;;
    *) echo "Previous release must be a queree-v* tag" >&2; exit 1 ;;
esac
previous_commit=$(git -C "$ROOT" rev-parse --verify --quiet \
    "refs/tags/$previous^{commit}") || {
    echo "Previous release tag does not exist: $previous" >&2
    exit 1
}
git -C "$ROOT" merge-base --is-ancestor "$previous_commit" HEAD || {
    echo "Previous release is not an ancestor of HEAD: $previous" >&2
    exit 1
}

previous_version=${previous#queree-v}
current_version=$(cat "$ROOT/dist/version")
python3 - "$previous_version" "$current_version" <<'PY'
import re
import sys

pattern = re.compile(r"^(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){0,3}$")
old, new = sys.argv[1:]
if not pattern.fullmatch(old) or not pattern.fullmatch(new):
    raise SystemExit(f"Invalid release version: {old!r} -> {new!r}")
old_parts = tuple(map(int, old.split(".")))
new_parts = tuple(map(int, new.split(".")))
width = max(len(old_parts), len(new_parts))
if new_parts + (0,) * (width - len(new_parts)) <= old_parts + (0,) * (width - len(old_parts)):
    raise SystemExit(f"Quer.ee version must increase: {old} -> {new}")
PY

changed=$(git -C "$ROOT" diff --name-only "$previous"..HEAD -- \
    assets \
    src/assets/queree \
    src/js \
    src/lib \
    src/web_accessible_resources \
    platform/common \
    platform/firefox \
    tools/queree-inspect.mjs \
    tools/queree-webdriver.mjs \
    tools/queree-release-sources.lock)
[ -n "$changed" ] || {
    echo "No verdict-relevant changes since $previous"
    exit 0
}

previous_revision=$(policy_revision "$previous")
[ -n "$previous_revision" ] || {
    echo "Previous decisionPolicyRevision is missing at $previous" >&2
    exit 1
}
[ "$current_revision" != "$previous_revision" ] || {
    echo "Verdict-relevant files changed without a decisionPolicyRevision bump:" >&2
    printf '%s\n' "$changed" >&2
    exit 1
}
echo "Policy revision changed: $previous_revision -> $current_revision"
