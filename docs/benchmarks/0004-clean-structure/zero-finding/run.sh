#!/usr/bin/env bash
# Runs every specgate check of the zero-finding project and writes findings.tsv next to this file.
# Usage: run.sh [out-dir]   out-dir must not exist yet (default: a new temporary directory). Needs bun and jq.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../../.." && pwd)"
if [ $# -ge 1 ]; then
  [ -e "$1" ] && { echo "$1 exists; pass a new directory" >&2; exit 1; }
  mkdir -p "$1"; out="$(cd "$1" && pwd)"
else
  out="$(mktemp -d)"
fi
check() { # name config [extra args]
  local name="$1" config="$2"; shift 2
  bun "$repo/src/cli.ts" check --cwd "$here" --config "$config" --out "$out/$name" --no-provenance "$@" >/dev/null || true
}
# The mutation and test-results reports point at source lines: write them from the current sources.
(cd "$here" && node gen-reports.mjs)
check before variants/before.config.json
check main specgate.config.json --baseline "$out/before/report.json"
check unreadable variants/unreadable.config.json
check surface-typo variants/surface-typo.config.json
# baseline-stale reads the default baseline, <output.dir>/report.json; --out does not move it, so
# these runs set output.dir in a copy of the main config instead of passing --out.
jq --arg dir "$out/default" '. + {output: {dir: $dir}}' "$here/specgate.config.json" >"$out/default.config.json"
default() { bun "$repo/src/cli.ts" check --cwd "$here" --config "$out/default.config.json" --no-provenance >/dev/null || true; }
# Positive: the default baseline was written under another config.
mkdir -p "$out/default" && cp "$out/before/report.json" "$out/default/report.json"
default && cp -R "$out/default" "$out/stale"
# Near miss: the default baseline was written by the run above, under the same config and revision.
default && cp -R "$out/default" "$out/fresh"
{
  printf 'run\trule\tseverity\twhere\tmessage\n'
  for run in main unreadable surface-typo stale fresh; do
    jq -r --arg run "$run" '.findings[] | [$run, .rule, .severity, "\(.file // ""):\(.line // "")", .message] | @tsv' "$out/$run/report.json"
  done
} | sed "s#$out#<out>#g" >"$here/findings.tsv"
echo "reports in $out; findings in $here/findings.tsv"
