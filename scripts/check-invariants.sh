#!/usr/bin/env bash
# Architectural-invariant checks. Run by CI on every PR and locally via
# `./scripts/check-invariants.sh` or the `/check-architecture` skill.
#
# Each check is intentionally a coarse grep. The full rationale and the
# narrow form of each rule live in:
#     docs/agent-rules/architecture-invariants.md
#
# Adding a new invariant: add a section in that doc first, then add a
# `check` call here.

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

violations=0

# check NAME DESCRIPTION COMMAND...
#   COMMAND succeeds (exit 0) when it FINDS a violation.
#   We invert: success of the grep = failure of the invariant.
check() {
    local name="$1"; shift
    local description="$1"; shift

    if output=$("$@" 2>/dev/null); then
        printf "  ✗ %-32s %s\n" "$name" "$description"
        # Show the offending matches indented under the failure.
        echo "$output" | sed 's/^/      /'
        violations=$((violations + 1))
    else
        printf "  ✓ %-32s\n" "$name"
    fi
}

printf "Architectural invariants:\n\n"

# -----------------------------------------------------------------------------
# 1. Tpetra, not Epetra.
#    Epetra was removed from Trilinos end of 2025. Allow comments and docs
#    mentioning Epetra (e.g. migration notes) — only block include/import.
#    See: docs/agent-rules/architecture-invariants.md#tpetra
# -----------------------------------------------------------------------------
check "no-epetra" \
    "Epetra is retired; use Tpetra + Kokkos + Belos" \
    grep -rEn \
        --include='*.cpp' --include='*.hpp' --include='*.h' \
        --include='*.cc' --include='*.cxx' --include='*.py' \
        '(^#include[[:space:]]*[<"][Ee]petra|^[[:space:]]*from[[:space:]]+[Ee]petra|^[[:space:]]*import[[:space:]]+[Ee]petra)' \
        packages apps

# -----------------------------------------------------------------------------
# 2. Optimistic canvas — no synchronous awaits on solver/compiler.
#    See: docs/agent-rules/architecture-invariants.md#optimistic-canvas
# -----------------------------------------------------------------------------
check "canvas-non-blocking" \
    "Canvas must not synchronously await the solver or the compiler" \
    grep -rEn \
        --include='*.ts' --include='*.tsx' \
        '(await[[:space:]]+(compile|solverCall|runSimulation|runSim)|blockOnSolver|synchronousCompile)' \
        apps/frontend/src/canvas

# There was a third check here, `no-piecewise-templates`, grepping
# `packages/components/src/components/templates` for piecewise keywords. That
# package was deleted in #155: every `.py` in it was an empty `__init__.py` and
# nothing imported it. A grep over a directory that does not exist cannot fail,
# so the check was removed with the tree rather than left reporting a tick it
# had not earned. The rule it encoded belongs to the engine, which owns the
# component library; if equation templates ever come back to Python, the check
# comes back with them.

# -----------------------------------------------------------------------------
# 3. No hook bypass in scripts or CI.
#    See: docs/agent-rules/architecture-invariants.md#no-no-verify
# -----------------------------------------------------------------------------
check "no-hook-bypass" \
    "scripts/ and workflows/ must not bypass hooks" \
    grep -rEn \
        --include='*.sh' --include='*.yml' --include='*.yaml' \
        --exclude='check-invariants.sh' \
        '(--no-verify|--no-gpg-sign|SKIP=|HUSKY=0)' \
        scripts .github/workflows

# -----------------------------------------------------------------------------
# 4. The extension host never runs Python.
#    A Python block is the solver's to execute, in the solver's process, with
#    the interpreter the solver was linked against. The sidecar went in 0.9.0
#    and the editor needs no Python of its own -- #239's done-when ends with
#    that, and until now nothing enforced it.
#
#    Deliberately matches the *command* of a spawn, not the word "python":
#    `toolchain-probe.ts` asks the solver whether it can run Python and prints
#    build instructions when it cannot, which is the opposite of a violation.
#    `pythonPath` is named because the setting exists and looks exactly like an
#    interpreter to spawn -- it contributes module directories for the solver.
#    See: docs/agent-rules/architecture-invariants.md#host-no-python
# -----------------------------------------------------------------------------
check "host-no-python" \
    "the extension host must not spawn a Python interpreter" \
    grep -rEn \
        --include='*.ts' --include='*.tsx' --include='*.js' --include='*.mjs' \
        '(spawn|spawnSync|exec|execSync|execFile|execFileSync)\([[:space:]]*("|'"'"'|`)?(python3?|py)("|'"'"'|`)?[,)]|(spawn|spawnSync|exec|execSync|execFile|execFileSync)\([[:space:]]*pythonPath' \
        apps/vscode-extension/src packages

# -----------------------------------------------------------------------------

printf "\n"
if [ "$violations" -gt 0 ]; then
    printf "✗ %d invariant(s) violated. See docs/agent-rules/architecture-invariants.md\n" "$violations"
    exit 1
fi

printf "✓ All architectural invariants pass.\n"
