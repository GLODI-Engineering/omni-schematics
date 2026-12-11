# Contributing

Thanks for considering a contribution to Omni Schematics — schematic capture and simulation inside VS Code.

This repository is part of the `general-simulator` toolchain. The same
workflow applies across all of them, so that a change can be traced from the
problem that prompted it to the commit that closed it.

## The workflow

**1. A milestone, when the work is bigger than one change.**

Anything that will take more than a single pull request gets a milestone —
a release, a feature with several parts, a migration. The milestone is what
answers "is this finished?", and it is the only thing that can.

Small, self-contained fixes do not need one.

**2. An issue, always.**

Every change starts from an issue, including your own. Write what is wrong
or missing and how you would know it was fixed — not the solution you have
in mind. An issue that only says what to do cannot be checked against
reality later.

Attach it to its milestone if it has one.

**3. A branch off `main`.**

Name it for the work: `fix/wire-endpoint-validation`, not `patch-2`.

**4. Commits that say why.**

Conventional Commits, enforced where a `commit-msg` hook is installed:
`feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`,
`revert`, with `!` for a breaking change.

The body is for the reasoning: what was actually wrong, what you ruled out,
what you decided not to do. The diff already says what changed. Reference
the issue — `Refs #12` while work is in progress, `Closes #12` on the commit
that finishes it, so the issue closes with the commit that closed it rather
than by hand afterwards.

**5. A pull request, with CI green.**

CI runs the same gate you ran locally. **A red build is not reviewable** —
fix it or say why it is unrelated. Never merge around it.

**6. Close with the commit, not after it.**

`Closes #12` in the merge means the issue carries a permanent link to the
change that resolved it. Closing an issue by hand loses that, and six months
later nobody can tell which commit it was.

A milestone closes when its issues do. If an issue in it turns out not to be
needed, close it saying so — do not let it sit so the milestone never ends.

## Copyright and the contributor licence

The copyright in this project is held by GLODI-Engineering, which is what allows the project to be
licensed as a whole.

If you are contributing from outside GLODI-Engineering, you must agree to the
[Contributor License Agreement](CLA.md) before your pull request can be merged. It is a **licence
grant, not an assignment** — you keep the copyright in what you write, and you grant
GLODI-Engineering permission to license it, including under terms other than the one this
repository currently carries.

Agreeing takes one comment on your pull request; `CLA.md` says what to write. One agreement covers
your later contributions too.

## The gate

Run this before opening a pull request. CI's `gates` job runs the same file.

```sh
pnpm install
./scripts/gates.sh
```

`scripts/gates.sh` runs the build, the typecheck, both workspaces' unit tests, biome, the
architectural invariants, the generated-file and example checks, the L4 fixture copy, the Rust
crate, and the repository's own checks. Its header lists what it leaves to other CI jobs and why.
Those are the checks against other repositories' default branches, the ones that need a gsim_py
build, the real-VS-Code integration suite and Playwright. Change that file, not this page, when
the gate changes; `scripts/check-documented-gate-is-ci.sh` fails if a command list comes back
here.

Two invariants in `AGENTS.md` decide most review questions:

- **VS Code is the only host.** No second deployable, and nothing that
  rebuilds what VS Code already is — no in-webview explorer, output console
  or settings dialog.
- **`general-simulator` is the contract.** The engine's compile registry is
  the authority on what a block is; when the catalog and the registry
  disagree, the registry wins.

And one that is easy to forget: **rendering quality is a correctness
property.** No assertion notices that two labels overlap or that a lead
overshoots its symbol, so a change that affects how a schematic looks is not
finished until you have rendered one and looked at it:

```sh
node scripts/render-schematic.mjs --doc examples/buck_converter.gsim_sch
```

## Reporting a bug

Include what you ran, what happened and what you expected. For anything
involving a circuit, attach the smallest netlist or schematic that shows it —
a reproduction that takes a minute to run is worth more than a paragraph of
description.

If the simulator produced a number you believe is wrong, say what you
expected and why, with the analytic expression if there is one. "The output
is wrong" cannot be acted on; "V_out should be V_in·D = 14.4 V and I measure
9.8 V" can.
