#!/usr/bin/env bash
# Every cargo invocation in a gate names its scope (gsim-core#170, rule 5; #481).
#
# Adapted from gsim-core's check of the same name. There `cargo fmt --all` handed rustfmt crates
# from sibling repositories, reached through path dependencies. It rewrote their files, and in a
# checkout without them it exited 0 having checked a tenth of what it claimed. Here the only Rust
# is crates/, and there is no workspace, so the scope is each crate's `--manifest-path`.
#
# Read: scripts/gates.sh, every workflow and the pre-commit config, comment lines skipped.
# Refused: `cargo fmt|clippy|test|doc|build|check` without `--manifest-path`, `-p`/`--package` or
# `--workspace`. Also, the `cargo fmt --manifest-path` list in scripts/gates.sh must be exactly
# the crates under crates/, so a new crate cannot be left out of the gate silently.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

hint() { printf '  hint: %s\n' "$1"; }

files=(scripts/gates.sh .pre-commit-config.yaml)
while IFS= read -r f; do files+=("$f"); done < <(ls .github/workflows/*.yml .github/workflows/*.yaml 2>/dev/null || true)

fail=0
seen=0
for f in "${files[@]}"; do
  [ -f "$f" ] || continue
  while IFS= read -r hit; do
    lineno="${hit%%:*}"
    cmd="${hit#*:}"
    case "$cmd" in
      *name:*) continue ;; # a step's title, not a command
    esac
    seen=$((seen + 1))
    if ! printf '%s' "$cmd" | grep -qE '(^|[[:space:]])(-p|--package|--manifest-path|--workspace)([[:space:]]|=|$)'; then
      echo "✗ $f:$lineno: cargo without a named scope:$cmd"
      fail=1
    fi
  done < <(grep -nE '(^|[^#])cargo[[:space:]]+(fmt|clippy|test|doc|build|check)\b' "$f" | grep -vE '^[0-9]+:[[:space:]]*#' || true)
done

listed=$(grep -E '^[[:space:]]*cargo[[:space:]]+fmt' scripts/gates.sh \
  | grep -oE -- '--manifest-path[[:space:]=]+crates/[A-Za-z0-9_-]+/Cargo\.toml' \
  | sed -E 's#.*crates/([^/]+)/Cargo\.toml#\1#' | sort)
members=$(for d in crates/*/; do [ -f "$d/Cargo.toml" ] && basename "$d"; done | sort)
if [ -z "$members" ]; then
  echo "✗ crates/ holds no crate"
  fail=1
elif [ "$listed" != "$members" ]; then
  echo "✗ scripts/gates.sh formats [$(echo $listed)] and crates/ holds [$(echo $members)]"
  fail=1
fi

if [ "$seen" -eq 0 ]; then
  echo "✗ no cargo invocation found in ${files[*]}"
  hint "the gate files moved, or this script reads the wrong ones"
  exit 1
fi
if [ "$fail" -ne 0 ]; then
  hint "name the crate's manifest (--manifest-path crates/<name>/Cargo.toml) in every cargo invocation"
  exit 1
fi
echo "$seen cargo invocation(s), every one scoped; the fmt scope is every crate."
