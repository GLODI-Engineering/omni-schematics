#!/usr/bin/env bash
# The gate. AGENTS.md and CONTRIBUTING.md tell you to run this before pushing, and CI's `gates`
# job runs it. It is one file, so the documented gate and the green check cannot be two things
# with one name (gsim-core#170, rule 6; #481).
#
# It needs what the documents set up first: `pnpm install`, and a Rust toolchain with rustfmt and
# clippy for `crates/waveform-store`. Every step either passes or stops the script. None of them
# skips when its tool is missing, because a gate that skips without saying so is a gate that
# passes vacuously.
#
# Every invocation names its scope (rule 5; `check-gate-scope.sh` holds the cargo ones). Each
# cargo command names `crates/waveform-store`'s manifest, because that crate is the repository's
# only Rust. Biome checks `.`, the whole
# repository, on purpose; `biome.json` says what it ignores. pnpm runs the root scripts, which
# filter to the two workspaces by name.
#
# The L4 fixture check reads the pinned upstream commits over the network. Set GH_TOKEN, as CI
# does, if you hit the GitHub API's unauthenticated rate limit.
#
# What does not run here, and why. Each of these runs in CI as its own job:
#   - check-skill-copies.sh (`shared-files-match-gsim-core`): it compares with gsim-core's
#     default branch, so it goes red when gsim-core moves, not when this repository changes;
#   - the `--against-upstream` and `--against-engine` arms of the L4 fixture and WebAssembly
#     checks, and `check-cscript-abi.mjs`: for the same reason, they compare with other
#     repositories' default branches;
#   - engine-catalogue-drift, and the examples' generator arm: both need a gsim_py built from
#     gsim-core;
#   - the integration suite (`vscode-extension`): it needs a real VS Code, a display and a
#     solver binary;
#   - Playwright (`e2e`): it needs a browser and takes about twenty minutes. Run `pnpm e2e`
#     yourself when you change the canvas.
set -euo pipefail

cd "$(dirname "$0")/.."

step() { printf '\n== %s\n' "$*"; }

step "architectural invariants"
./scripts/check-invariants.sh

step "biome"
pnpm exec biome check .

step "build and package: webviews, extension and the .vsix"
# `pnpm package` is `pnpm build` plus bundling and `vsce package`, and it ends by checking that
# the .vsix carries the licence (scripts/check-vsix-licence.mjs, #482).
pnpm package

step "typecheck"
pnpm typecheck

step "unit tests: both workspaces"
pnpm test

step "generated files are current"
# package.json's keybindings and docs/keyboard-conflicts.md are generated from the schematic's
# keymap; a chord added without regenerating would leave VS Code quietly winning it.
node scripts/gen-keybindings.mjs --check
# Every chord docs/specs/keyboard-map.md declares is registered in the keymap (FE-07).
node scripts/check-keymap.mjs
# The generated schema types match the codegen template. The second check catches the template
# itself falling behind the schema, which is what happened three times in one week: the loader
# accepted a field the editor's types said could not exist.
pnpm -F @gensim/schemas codegen:check
pnpm -F @gensim/schemas check:types-cover-schema
node scripts/check-gsim-wasm-fresh.mjs --check
node scripts/check-waveform-wasm-fresh.mjs --check

step "examples open and compile with the committed engine"
node scripts/check-examples.mjs --check

step "the L4 fixture copy is the pinned upstream"
node scripts/check-l4-fixtures.mjs

step "rust: crates/waveform-store"
cargo fmt --manifest-path crates/waveform-store/Cargo.toml --check
cargo clippy --manifest-path crates/waveform-store/Cargo.toml -- -D warnings
cargo test --manifest-path crates/waveform-store/Cargo.toml

step "repository checks"
./scripts/check-anchored-statements.sh
./scripts/check-advertised-gates-tracked.sh
./scripts/check-gate-scope.sh
./scripts/check-documented-gate-is-ci.sh

printf '\nAll gates passed.\n'
