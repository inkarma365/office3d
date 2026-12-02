#!/usr/bin/env bash
# Collect the experiment on the software-rendering VM. Keep results out of the committed baseline.
set -uo pipefail
export PERF_NO_SANDBOX=1 PERF_COMPARE=1 PERF_ONLY=lobby,demo PERF_SIZES=30,100 PERF_FRAMES=12
export SHOTS_ONLY=lobby-day,demo
out=test-results/webgpu-eval
mkdir -p "$out"
status=0
for mode in baseline webgl2 webgpu; do
  query=
  if [ "$mode" != baseline ]; then query="gpu=$mode"; fi
  PERF_QUERY="$query" PERF_OUT="$out/$mode.json" npm run perf || status=1
  SHOTS_QUERY="$query" node scripts/shots.mjs "$out/$mode" || status=1
done
for mode in webgl2 webgpu; do
  node scripts/shots.mjs --diff "$out/baseline" "$out/$mode" | tee "$out/diff-$mode.txt" || status=1
done
npx playwright test tests/webgpu.spec.mjs || status=1
exit "$status"
