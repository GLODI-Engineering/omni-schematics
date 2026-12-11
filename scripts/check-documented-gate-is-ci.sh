#!/usr/bin/env bash
# The gate the documents name is the gate CI runs (gsim-core#170, rule 6; #481).
#
# CONTRIBUTING.md said "CI runs the same thing" over `pnpm install / build / test / typecheck`.
# README.md listed a different four, and AGENTS.md a third set. CI ran none of these lists as
# written. It ran a larger set, spread over separate jobs: invariants, biome, the keymap,
# keybinding and schema drift checks, cargo, and the examples. Nothing held the four spellings
# together. So there is one gate, scripts/gates.sh, and this checks three things:
#   - ci.yml runs it;
#   - AGENTS.md, README.md and CONTRIBUTING.md each name it;
#   - none of their code blocks spells a gate command of its own (`pnpm build`, `pnpm test`,
#     `pnpm typecheck`, `biome check`, `cargo fmt|clippy|test`, check-invariants.sh). A spelled
#     command is how the variants would come back. Commands that are not the gate stay allowed:
#     `pnpm install`, `pnpm e2e`, `pnpm test:extension:integration`, `pnpm package`, and a render.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

hint() { printf '  hint: %s\n' "$1"; }
fail=0

if grep -qE '^[[:space:]]*(-[[:space:]]+)?run:[[:space:]]*\./scripts/gates\.sh[[:space:]]*$' .github/workflows/ci.yml; then
  echo "✓ ci.yml runs scripts/gates.sh"
else
  echo "✗ .github/workflows/ci.yml has no step running ./scripts/gates.sh"
  fail=1
fi

for doc in AGENTS.md README.md CONTRIBUTING.md; do
  if grep -q 'scripts/gates.sh' "$doc"; then
    echo "✓ $doc names scripts/gates.sh"
  else
    echo "✗ $doc does not name scripts/gates.sh"
    fail=1
  fi
  while IFS= read -r line; do
    echo "✗ $doc spells a gate command of its own: $line"
    fail=1
  done < <(awk '/^[[:space:]]*```/ { inside = !inside; next }
                inside && (/(^|[[:space:]])pnpm[[:space:]]+(build|test|typecheck)([[:space:]]|$)/ ||
                           /biome[[:space:]]+check/ ||
                           /cargo[[:space:]]+(fmt|clippy|test)/ ||
                           /check-invariants\.sh/) { print }' "$doc")
done

if [ "$fail" -ne 0 ]; then
  hint "change scripts/gates.sh and point the documents at it, rather than listing commands"
  exit 1
fi
