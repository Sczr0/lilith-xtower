#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

export NODE_ENV=test
export UNIFIED_API_LOCAL_PROBE=0

node \
  --disable-warning=MODULE_TYPELESS_PACKAGE_JSON \
  --import ./bench/register-hooks.mjs \
  ./bench/autoresearch-bench.ts
