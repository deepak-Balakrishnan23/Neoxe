# Contributing to NeoXe

NeoXe is an open-source, pure-Rust (egui) design app: interface design, auto layout, components and
variants, styles and variables, prototyping and inspection. It runs natively on macOS, Windows,
Linux and FreeBSD, and in the browser via WebAssembly.

## Layout

`crates/*` are ordered by layer, and the order is enforced by `cargo xtask layers`:

| Layer | Crates |
| --- | --- |
| L0 | `geom`, `color` |
| L1 | `doc` |
| L2 | `layout`, `text`, `pathops`, `plugin`, `collab` |
| L3 | `render`, `format` |
| L4 | `svg`, `pdf`, `vectordrawable` |
| L5 | `engine` |
| L6 | `ui-egui`, `mcp`, `collab-net` |
| apps | `apps/*` |

Nothing below L6 depends on egui, eframe, rfd or winit, so the UI crate is swappable.

Commands live in `crates/engine/src/cmd/*` (`spec!(id, label, params doc, undoable, run)`). Menus,
shortcuts, the Actions palette, the CLI, the control channel and MCP all dispatch the same ids. The
menu catalog is `crates/engine/src/catalog.rs`; `cargo xtask commands` checks that every catalog
item has an engine command behind it and that the headless marks in that file are current. An item
is `headless: yes` only when its id is in the engine registry (`find_command`), never through a
UI-layer id; anything else carries a `no`/`partial` mark with a `window`, `os` or `engine-gap`
reach in `HEADLESS`, or shows as `unknown`. Stale marks fail the check, so drop a mark when its
command lands.

Panels read engine state and act through `app.run(id, params)` or `app.set_props(ids, props)`.
Colours, sizes and fonts come from `theme::Tokens`, so every theme applies. Every feature should
also work without the GUI, through the automation interface.

Reference docs: [`docs/architecture.md`](docs/architecture.md),
[`docs/control-protocol.md`](docs/control-protocol.md), [`docs/mcp.md`](docs/mcp.md),
[`docs/cli.md`](docs/cli.md), [`docs/plugins.md`](docs/plugins.md),
[`docs/server.md`](docs/server.md), [`docs/releasing.md`](docs/releasing.md).

## Checks

For the crates you changed:

```
cargo fmt
cargo clippy -p <crate> --all-targets
cargo test -p <crate>
```

Repository-wide, where they apply: `cargo xtask layers`, `cargo xtask assets`, `cargo xtask wasm`,
`cargo xtask commands`. `cargo xtask ci` runs the set together.

CI does not start on push. When a branch is ready, start it: `gh workflow run ci.yml --ref
<branch>`, then wait with `gh run watch`.

Say in the pull request what you ran and what you did not. Never report a check that did not run as
passed.

## House rules

- **No `unsafe`.** `Cargo.toml` sets `unsafe_code = "forbid"` for the whole workspace. The plug-in
  SDK in `plugins/sdk` is outside the workspace and uses `unsafe` only for its WebAssembly host
  calls. `neoxe_engine::guard` catches a panic at every engine entry point.
- **Fix the code a lint reports.** Do not silence it with an `allow` attribute or a lint-config
  edit. Non-test code should not panic.
- **Clean room.** Do not copy another product's code, assets or wording. Behaviour may be matched
  from public documentation and from observation; the implementation must be ours. Feature names
  must not use another company's trademarked product or feature names — describe the feature in our
  own words ([`docs/feature-names.md`](docs/feature-names.md)).
- **Attribution.** Every asset and fixture must be our own work or licensed for use, and its
  provenance recorded in [`ATTRIBUTION.md`](ATTRIBUTION.md) in the same change. `cargo xtask
  assets` fails on an unlisted file under `assets/` or `docs/images/`.
- **Accessibility.** A UI change should work by keyboard with no trap, and keyboard navigation
  should move egui's focus (`request_focus`), not only paint a highlight. Each control and drawn
  surface exposes its role, a name that starts with its visible label, its state, and whether it is
  editable. Text needs 4.5:1 contrast and controls 3:1, and colour must never be the only signal.
- **Strings.** User-facing text goes through the translation system with English as the key; add
  English only ([`docs/translating.md`](docs/translating.md)).
- **Dates.** Calendar and UTC maths go through `chrono`.
- **Tests.** A test earns its place by guarding behaviour a plausible change could break and no
  other test catches. Assert relations ("inside", "wider than", "changed"), not exact values we
  chose or timings. A bug fix adds a test that fails without it. Never delete, weaken, `#[ignore]`
  or skip a test to make a check pass. Integration tests are one binary per crate,
  `tests/it/main.rs`.
- **Scope.** One pull request covers one issue and changes nothing the fix does not need. Moving
  code and changing behaviour are separate pull requests, so a move reviews as a move.
- **Secrets.** Keep credentials and personal details out of code, logs, fixtures and requests.
  Report a vulnerability through the repository's private security advisory, never in public.

## Paths and conventions

- UI icons: `crates/ui-egui/src/icons.rs`. Phosphor path data is vendored in
  `assets/icons/phosphor/`; the icons Phosphor has no equivalent for are drawn in code.
- App icon: `assets/app-icon/neoxe.svg`. `cargo xtask icon` renders the PNGs and `.ico`.
- Fonts are an optional build input (`CRAFT_FONTS_DIR`, wired in `.cargo/config.toml`, embedded by
  `crates/text/build.rs`). Without it, system fonts are scanned at runtime.
- Run with a control channel: `cargo run -p neoxe -- --control <port> [file]`, then drive it with
  JSON lines (`engine.execute`, `ui.screenshot`).
- Headless: `neoxe-cli` (`info`, `export`, `run`, `commands`, `mcp`). The agent server refuses to
  start without both `--automation-read-root` and `--automation-write-root`, and refuses file access
  outside them.
- Credits: [`docs/contributors.md`](docs/contributors.md). `plan/` is an optional gitignored
  notebook.

## Licence

By contributing you agree your work is licensed under MIT OR Apache-2.0, matching the project
([`LICENSE-MIT`](LICENSE-MIT), [`LICENSE-APACHE`](LICENSE-APACHE), [`NOTICE`](NOTICE)).
