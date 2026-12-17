#!/usr/bin/env bash
# Runs specgate check on one project of benchmark 0004 (protocol, Runs, step 1).
#
#   scripts/run.sh <project> <work-dir> <specgate-repo> [<out-dir>]
#
# <out-dir> defaults to data/; the re-run after PR #96 writes to data/rerun/.
set -uo pipefail
project="$1"; work="$2"; repo="$3"
here="$(cd "$(dirname "$0")" && pwd)"; bench="$(dirname "$here")"
out="${4:-$bench/data}"; data="$out/$project"; dir="$work/$project"
mkdir -p "$data"
cp "$here/config/$project/specgate.config.json" "$dir/specgate.config.json"
start=$(node -e "console.log(Date.now())")
(cd "$dir" && bun "$repo/src/cli.ts" check --no-provenance) > "$data/check.log" 2>&1
status=$?
end=$(node -e "console.log(Date.now())")
cp "$dir/.specgate-0004/report.json" "$data/report.json" || { echo "$project: no report (exit $status), see $data/check.log"; exit 1; }
node -e "require('fs').writeFileSync('$data/timings.json', JSON.stringify({ checkMs: $end - $start, exitCode: $status }, null, 2) + '\n')"
node -e "require('fs').writeFileSync('$data/versions.json', JSON.stringify({ node: process.version, specgateCommit: require('child_process').execSync('git -C $repo rev-parse HEAD').toString().trim(), projectCommit: require('child_process').execSync('git -C $dir rev-parse HEAD').toString().trim() }, null, 2) + '\n')"
echo "$project: exit $status, $(node -e "const r=require('$data/report.json'); console.log(r.units.length + ' units, ' + r.findings.length + ' findings')")"
