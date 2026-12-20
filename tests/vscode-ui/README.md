# The editor, driven in a real VS Code window

These tests answer the question a person asks after a release — *"if I click the
things, do the right things happen?"* — by driving **the real VS Code** with the
extension loaded, not a browser standing in for it.

That distinction is the point. The rest of the suite tests the webview in a plain
browser, which is wide, uses its own fonts and has none of VS Code's injected CSS
variables. Everything that is wrong about the editor *as a VS Code extension* is
invisible there.

## Running them

```bash
pnpm build && pnpm bundle:webviews        # the extension is loaded from source
Xvfb :99 -screen 0 1600x1000x24 &         # any virtual display will do
S=/tmp/gsim-ui REPO="$PWD" node tests/vscode-ui/sweep.mjs
S=/tmp/gsim-ui REPO="$PWD" node tests/vscode-ui/journey.mjs
S=/tmp/gsim-ui REPO="$PWD" node tests/vscode-ui/theme.mjs
```

`REPO` must point at a **built** checkout: VS Code loads the extension from
`$REPO/apps/vscode-extension`, so `out/extension.js` and `media/frontend/` have to
exist. Against a source-only tree every test fails with "the canvas never rendered",
which says nothing about the editor.

Both exit non-zero on failure, write a JSON report to `$OUT` (default `$S/<name>`),
and screenshot anything that fails. `journey.mjs` also records video of the whole run.

Requires `playwright-core` and a VS Code at `/usr/share/code/code` — note that
`/usr/bin/code` is a shell wrapper and will not do.

## What each one covers

**`sweep.mjs`** clicks **every entry in the Block Library** — all 68 — into an empty
schematic and checks the canvas actually gained a block that rendered, with no console
error. It is the broad net: one catalogue entry whose symbol throws, or whose insert
silently does nothing, fails the run and names itself.

**`path-param.mjs`** is #107: a parameter the catalogue types `path` is a text box with a
**Browse...** button, and the button has to work through the extension host, since a webview
cannot open a dialog of any kind. It drives the whole chain — click, host call, chosen file,
reply, document — and also checks the two things #107 says must stay true: the text box still
accepts a path typed by hand, and the field says that a relative one is resolved from the
directory the **simulation** runs in rather than the sheet's. It sets `files.simpleDialog.enable`
so VS Code draws its own picker in the window: a container has no native file chooser, and VS
Code's own Ctrl+O produces nothing there either — measured with the shipped command before the
setting was added — so waiting for an operating-system window would report on the container
rather than on the editor. The host call is the same one either way.

**`capture-window.mjs`** is #108: a file source whose capture ends at 1.5 ms of a 3 ms run must
be drawn as a measurement up to 1.5 ms and not after it, while the gain it drives, which was
simulated, runs to 3 ms. It reads the chart's own series out of the Waveforms webview, so it
checks what uPlot was given rather than what the store holds. It needs a `SOLVER` at
`general-simulator` 0.18.0 or later, the first to write `sources` in the footer. Against the code
before #108 it fails two of its five steps: the capture is not labelled measured and is drawn to
3 ms. The capture has two columns since #469, so it also checks #466: the second output,
`scope_vb`, is named after neither the block nor the footer's entry and is found only through
the compile's map, which carries every output from gsim-core#240 on.

**`pid-visible-when.mjs`** is #464 against the real catalogue: `control.pid` declares
`visible_when` on its gains (gsim-core#239). An ideal-form PD must offer `td` and `n` and none of
`ki`, `ti` or `kd`. Setting its structure to PID in the inspector must bring `ti` back, still
holding the 0.25 the sheet stored while it was hidden. The parallel form must swap in `ki` and
`kd`. It also measures each label's contrast against the inspector rail in VS Code's default dark theme, which must reach 4.5:1 (#471). Before #471 the lowest was 1.23:1, because the rail was a fixed white behind the theme's light text. No `SOLVER` is needed.

**`measured-feedback.mjs`** is the editor half of gsim-core#143, which is a gesture rather than a
number and so cannot be made by a unit test. `converter.phys2sig` had no input port: the node it
measured was a net name typed into a parameter, while the compiler is the thing that *invents*
net names. The scenario opens a sheet whose probe is wired to a real node and checks that the
component draws an `in` terminal at all, then that the compiled card reads `node=<that net>` —
matched by finding the net on `V1` and `R1` rather than by spelling it, since the name is the
compiler's to choose. It also refuses `node=0`: the first version of the fixture wired the probe
to a node that *is* the reference rail, so the card correctly said `0` and the assertion proved
nothing.

**`bottom-panel.mjs`** opens the bottom panel, which until #170 could not be opened at all.
`activeBottomTabId` defaulted to `core.waveform`, an **editor** tab's id that had leaked into the
bottom-panel union where nothing ever registered a component for it; `BottomPanel` rendered
`null`, taking the tab strip with it. So from a fresh editor neither `F7` nor the panel's own
palette command did anything, and Output and Problems were reachable only *after* a Run, because
a run is what happened to focus an id that exists. The scenario opens the panel from the palette
and from `F7`, and asserts the tab strip and a tab's content, not just that something appeared.
Measured both ways: **1/6 on the shipped code, 6/6 on the fix**.

**`wired-commands.mjs`** drives the two command ids #326 wired, from the palette, in a real
window — because "reachable" has to mean a person can reach it, which a unit test asserting an
id appears in `keyBindings` does not show. It checks that the palette offers **Activate Label
tool** and that choosing it really flips `data-canvas-tool` to `label`, and that it offers
**Import SPICE netlist…** and that choosing it really opens a file chooser, which the editor
then reports by file name. It deliberately stops at reachability: the Label tool and the
importer are both older than #326 and reachable by other means, so their own behaviour is not
re-litigated here. #340 came out of this run.

**`param-table.mjs`** is the one scenario that exists because the panel it drives had **no
way in** (#333). The drawer hosting the whole `.PARAM` editor was mounted and listening for an
event nothing dispatched, so a sheet's parameters could only be written by hand-editing the
JSON — and #330's fix to that same panel could not be driven in a real window at all. It opens
the drawer from the command palette and then checks the numbers rather than the chrome: a sheet
declaring `Rload = 1000`, `Rhalf = {Rload / 2}` and a deliberately broken `Rbad` must show
`Rhalf` as **500**, must keep showing `Rload` and `Rhalf` even though `Rbad` cannot resolve
(gsim-core#106's tolerant readout, which a compile cannot do — the same run asks the compiler
for the deck and gets a refusal naming `Rbad`), and once `Rbad` is repaired **in the drawer**
the deck must stamp `R1` at 500. It also opens the Keyboard Shortcuts dialog, the other door
#333 added.

**`operating-point.mjs`** asks for an operating point on a 10 V source across two
1 kΩ resistors and asserts the **numbers** — 5 V at the midpoint, 5 mA through the
source — not that a container appeared. A structural check would have passed against
a transient run of the same sheet, which is exactly what this is here to tell apart.

**`journey.mjs`** is one person's path through the editor, with each step asserting the
document really changed rather than that a click was dispatched:

| step | what is actually checked |
|---|---|
| an empty schematic opens | zero blocks, matching the file |
| the Block Library opens | every group expanded, all catalogue entries present |
| clicking a component inserts it | the canvas gains exactly one block |
| a second lands beside the first | the two bounding boxes **do not overlap** |
| a block can be dragged | it moved more than 40 px from where it started |
| two ports can be wired | the edge count rises by one |
| the sheet survives a save | the **file on disk** holds both blocks and the wire |

**`code-block-journey.mjs`** is #239's own closing condition: a C block whose source is
edited between two Runs, and a **result that reflects the edit**. Every piece of that epic is
unit-tested and `code-build-real.test.ts` even builds a real shared library with a real
compiler, but none of that answers the question the epic asks — whether pressing Run gives you
a number computed by the code you just wrote rather than by the library still on disk, which is
the silent wrong answer #235 was filed for.

| step | what is actually checked |
|---|---|
| the sheet opens | the cscript block and the passives render |
| the first Run builds | an artifact exists where none did |
| the first result | the number is `SRC * K_GAIN`, so the sheet's parameter reached the compiler as a `-D` |
| the source is edited | the `.c` on disk now computes twice as much |
| the second Run rebuilds | the artifact is newer than the edit |
| the second result | the number doubled, so the **edited** source ran |

The numbers are read by running the solver on the netlist the editor itself wrote, in the
directory the editor itself built into — so `lib=./gain` resolves to the editor's own artifact,
and the scenario stays independent of the samples container's binary format while still
measuring the editor's product.

**`code-block-languages.mjs`** does for Octave and Python what the two above do for C: #239's
done-when asks that "introducing an error in each of the three puts a clickable Problems entry
on the right file and line", and until this scenario only C was ever driven. The other two had
unit tests written against strings composed by hand, which is exactly how #311 survived — the
parser handled the shape `octave-cli` produces when a function *runs* and not the one it
produces when the file does not *parse*, which is the commonest mistake anyone makes writing
Octave. The parser had a test; the test had the wrong string.

| step | what is actually checked |
|---|---|
| the sheet opens | the `octfunc` / `pyfunc` block and the passives render |
| Run reaches the solver | the run really happened |
| the Problems panel | the **file group** names `dbl2.m` / `ctrl.py` — the diagnostic's URI, not a path quoted inside a message |
| clicking the entry | VS Code's status bar reads `Ln 3, Col 10` for Octave and `Ln 3` for Python |
| the block is marked | the badge is on the code block and on no other |

Both of the discriminating assertions were wrong first, and both wrongly **passed**. Searching
the marker row for the line number matched the engine's own prose (`near line 3, column 10`,
`File "./ctrl.py", line 3`) and so passed with the diagnostic attached to line 1; grouping was
read from any row mentioning the file, and the message quotes the path. Hence the caret and the
file-group row. Checked by neutralising #311's fix and watching both Octave steps fail, which
they do — grouping the entry under `code-block-octave.gsim_sch` and leaving no caret at all.

It needs a solver whose `--capabilities` reports **`python=yes`**. The downloadable release
reports `python=no`, and a sheet with a Python block is then refused *before* the run by the
toolchain probe (#238) — correct behaviour, and a different test. Build one with
`cargo build --release -p general-simulator-cli --features python`. Octave needs `octave-cli`
on the `PATH`.

**`code-block-refusal.mjs`** is #239's last bullet: "on a machine missing the compiler, the
Python-capable engine or Octave, the run is refused with a sentence naming what to install".
`toolchain-probe.ts` implements it and its unit tests assert the findings, but a refusal that
never fires looks exactly like one that does until somebody installs nothing.

The case is not contrived — **the published release cannot run a Python block.** It is built
without the optional `python` feature on purpose, because linking one specific libpython into
the download would make it worse for everyone who never writes a Python block. So `SOLVER` here
is that same published binary, and the scenario refuses to run against anything whose
`--capabilities` does not say `python=no`.

| step | what is actually checked |
|---|---|
| the engine is the one that cannot | `--capabilities` really reports `python=no` |
| the sheet opens | the `pyfunc` block and the passives render |
| Run is refused, in words | the text names the `--features python` build command |
| the solver produced nothing | no `result.gsim_sim_result`, no `run.gsim_samples` |

Two things this scenario got wrong first, both worth keeping written down. It asserted that **no
run directory appeared**, and failed against a refusal that was working perfectly: a refused run
still creates the directory and writes `netlist.cir`, because the preflight cannot know which
languages a sheet uses until the sheet is compiled. And it briefly asserted that
`PythonSupportNotCompiledIn` was absent from the window, which was **inert** — the canvas
frame's `innerText` never carries it, so the check could not fail and only looked like
protection. The discriminating step is the one about the words: downgrade the python shortfall
to `blocking: false` and it fails, while "the solver produced nothing" still passes, because a
run that starts and fails writes no result either.

**`compile-refusal-diagnostic.mjs`** drives the *other* failure path: the refusal that produces
**no run at all**. `compile()` returns `Err` inside the webview, nothing is posted to a solver,
and until #356 the canvas worked out which block to outline by running `/define '([^']+)'/` over
the compiler's English sentence. The engine now throws an L4 diagnostic record (gsim-core#155,
\#156) and the editor reads `where.blocks`.

The sheet is `examples/buck_converter.gsim_sch` with the one wire reaching `vin.p` deleted,
generated at run time so there is one copy of the circuit and the single edit that makes it
refuse is visible. A **floating port** rather than an unknown block type, although both refuse
with a record naming `vin`: an unknown type draws as the canvas's "unknown block" placeholder,
which has no symbol and no fault badge, so that case would check the placeholder instead of the
mark this is about.

| step | what is actually checked |
|---|---|
| the sheet opens | the blocks render, nothing is marked yet |
| Run is refused | the toast names the refusal; no run starts |
| the right block is marked | the badge is on `vin` — `where.blocks` — and on no other |
| the webview's Problems tab | reads the record: `Affects block vin (port p).` |
| VS Code's Problems panel | the sheet, the sentence, and the entry's **code** `floating-port` |
| nothing reached a solver | no result file was written |

**No `SOLVER` is needed**, deliberately: the compile is in the editor (#158), ahead of
everything the host does, so this is a path a machine with no engine installed still takes.

**`problems-agree.mjs`** checks that the webview's Problems tab and VS Code's Problems panel list
the same findings, and that `omniSchematics.problems.showEditorTab` hides the tab live (#409).

The sheet is a 10 V source across two 1 kΩ resistors, with three faults built in:
- r1 carries a 1 V rating, so the run fires a rule;
- two series capacitors leave a node with no DC path, so the compiler adds a reference and
  says so;
- a wire lands on the ground's port `p`, which the ground does not have.

The engine refuses that last wire, so the scenario checks it first and then deletes it on the
canvas before the run. The setting is changed by rewriting the profile's `settings.json`, which is
how a user's edit reaches a running VS Code. It needs `SOLVER`.

| step | what is actually checked |
|---|---|
| the broken wire is in both views | the port check's entry is in the webview tab and in VS Code's panel |
| deleting it clears both | neither view lists it any more |
| a run's note and rule event are in both | every entry of the webview tab is in VS Code's panel |
| the setting hides the tab live | no Problems tab, no panel, and the canvas is taller |
| the shortcut cannot reopen it | tab 2 is not Problems, and VS Code still lists the findings |
| the setting restores it live | the tab is back, and the canvas is its old height again |

**`solve-record-mark.mjs`** is the run-time half of the same mark (#399). A solve record names
the netlist card, `where.element`, never the drawn block: the engine never saw the sheet. The
host lifts it to `where.blocks` through the compile's identity map (#70) and marks it the way a
compile record is marked. The sheet is an RC circuit plus a constant of 4 read by a table whose
last point is x = 3.5, so the run completes and the engine reports `table-input-out-of-range`,
a **warning**, about `lut`. It needs `SOLVER`.

| step | what is actually checked |
|---|---|
| the sheet opens | the table renders, nothing is marked yet |
| the block is marked | the badge is on `lut`, at **warning** severity, and on no other block |
| VS Code's Problems panel | the entry's code `table-input-out-of-range` |

Measured both ways: **3/5 on `main`**, where nothing is marked, and **5/5 on the fix**.

**`run-analysis.mjs`** drives the split Run button (#393) with the pointer. The sheet is
`code-block-journey`'s, a C block built by the sheet's own plan, given two transients that differ
only in length: `tran` (50 µs, the default) and `tran_long` (1 ms). It needs `SOLVER` and a C
compiler.

| step | what is actually checked |
|---|---|
| the sheet opens | the cscript block renders, no library exists yet |
| the arrow is beside Run | the next control after Run, on its row, pinned against the overflow |
| it lists the analyses | both, in order, named by id and window; the default marked; the list is a body portal hanging below Run |
| choosing `tran_long` runs it | that run builds the library, and its toast reports ~100 samples |
| Run's face still runs the default | a new run whose sample container is under a third the size of `tran_long`'s |

The last step reads its run from disk, not from the window. Under Xvfb the VS Code window stops
painting once a second run re-lays out the Waveforms pane, as `code-block-journey`'s second run
shows too, and a webview that does not paint cannot be asked for its toast.

**`theme.mjs`** is the only test that can see #221 at all. It runs VS Code with
`workbench.colorTheme: "Default Dark Modern"` and reads **both** answers out of the live
webview — the `vscode-dark` class VS Code put on the body, and the `data-theme` the app wrote
on `<html>` — then insists they agree. In a browser there is no such class, so
`followVsCodeTheme` says nothing and the old `light` default is indistinguishable from a
correct answer; the defect was precisely the disagreement, `bodyClass: "vscode-dark"` with
`dataTheme: "light"`.

It asserts the attribute and deliberately **not** the pixels: `app.css` still carries hundreds
of hardcoded colours, so a dark workbench still draws a mostly light sheet whatever
`data-theme` says. That conversion is #210's work, and asserting on colour here would fail for
a reason this test is not about.

Its first two steps exist to stop the third passing for the wrong reason — that the workbench
really is dark, and that nothing has stored a theme choice. Checked by neutralising the fix:
with the pre-#221 boot restored it reports **1/5** — only "VS Code says it is dark" survives —
and names `data-theme is "light" while the workbench is dark`. Four of the five steps are
sensitive to that one line, including the toggle: once boot has written `light`, toggling a
*dark* workbench's canvas produces `dark`, so even the override step fails.

The last two cover the other half of the rule — that a choice which *was* made outranks the
workbench. The fourth opens the command palette with `Ctrl+.`, types "Toggle canvas theme" and
presses Enter, then checks both that `data-theme` flipped **and** that the choice was recorded;
the fifth relaunches and checks it survived. Until #322 that step had to write
`gensim.ui.theme.v1` itself, because `view.toggle-theme` was handled by `App.tsx` and listed
nowhere, so nothing could reach it — which meant the override half of the rule had never once
been exercised by a user action.

**`code-block-reports.mjs`** is the one that proves a block can **report** at all (#304).
`gsim_watch` and `gsim_event` are reachable only through `gsim_cscript.h`, which ships beside
the solver binary — a sheet cannot name it, because a step's `includes` are relative to the
schematic and the schema refuses an absolute path. So until the editor put the engine's own
advertised `cscript_include` on the compile line, a feature the engine ships and announces in
`--capabilities` could not be used by any block this editor builds.

The fixture calls **both** functions, so both halves of the header must compile and link. The
watch is then measured the way a user would use one — by bounding it with a real `kind=rule`
card, a bound of 3 failing and a bound of 5 passing, which brackets it at `SRC(2) * K_GAIN(2)`
without the test caring how the number is printed. A published watch is deliberately **not** a
CSV column: the header is settled from the netlist's blocks before the run, and a watched name
only exists once the block has published it.

## Three traps, written down because they cost hours

**This machine runs Wayland.** `WAYLAND_DISPLAY` is set, so Electron ignores `DISPLAY`
and maps no window at all — VS Code starts, logs happily and shows nothing. You must
unset `WAYLAND_DISPLAY` *and* pass `--ozone-platform=x11`. `vscode.mjs` does both.

**A fresh webview bundle is not a fresh extension host.** `launchVSCode` rebuilt
`media/frontend` and nothing else, while `--extensionDevelopmentPath` loads
`apps/vscode-extension/out`, which only `tsc` writes. So a scenario could drive a window whose
webviews were current and whose **host was yesterday's** — which is how the #239 acceptance
scenario came to report that pressing Run never built a C block, hours after the build was
wired. A day-old host is harder to spot than a day-old bundle, because the canvas looks right.
`vscode.mjs` now builds both, and refuses to launch at all when another VS Code still holds the
profile, since attaching to someone else's window is the same failure wearing a different coat.

**Coordinates from inside the webview are not window coordinates.** The editor renders
in a nested iframe, so `getBoundingClientRect()` inside it is relative to that frame.
A drag built from those numbers lands somewhere else entirely — which looked exactly
like "wiring is broken" until the numbers were compared. Use Playwright locators'
`boundingBox()`, which accounts for the frame offset. Both are the same lesson: when
the UI does nothing, suspect the harness before the product.

## Not yet in CI

These need a VS Code binary and a virtual display. The `vscode-extension` job already
runs the integration suite under `xvfb-run`, so the ingredients are there; wiring these
in is tracked separately.
