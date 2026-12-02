#!/usr/bin/env bash
# Collect the experiment on the software-rendering VM. Keep results out of the committed baseline.
set -uo pipefail
export PERF_NO_SANDBOX=1 PERF_COMPARE=1 PERF_ONLY=lobby,demo PERF_SIZES=30,100 PERF_FRAMES=12
export SHOTS_ONLY=lobby-day,demo SHOTS_CANVAS=1
out=test-results/webgpu-eval
mkdir -p "$out"
status=0
selection=${1:-}
for mode in baseline webgl2 webgpu; do
  query=
  unset PERF_SWIFTSHADER_DAWN
  if [ "$mode" != baseline ]; then query="gpu=$mode"; fi
  # Use Dawn's SwiftShader adapter without enabling Chromium's Vulkan compositor.
  if [ "$mode" = webgpu ]; then export PERF_SWIFTSHADER_DAWN=1; fi
  if [ "$selection" != --shots-only ] && { [ "$selection" != --native-retry ] || [ "$mode" = webgpu ]; }; then
    PERF_QUERY="$query" PERF_OUT="$out/$mode.json" npm run perf || status=1
  fi
  rm -f -- "$out/$mode/lobby-day.png" "$out/$mode/demo.png"
  SHOTS_QUERY="$query" node scripts/shots.mjs "$out/$mode" || status=1
done
for mode in webgl2 webgpu; do
  node scripts/shots.mjs --diff "$out/baseline" "$out/$mode" | tee "$out/diff-$mode.txt" || status=1
done
if [ "$selection" != --shots-only ]; then
  npx playwright test tests/webgpu.spec.mjs --output test-results/webgpu-playwright || status=1
fi
exit "$status"
