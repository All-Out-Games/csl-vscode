# Changelog

All notable changes to CSL Language Tools are documented here.

## 1.0.2 — 2026-07-21

### Added

- Targeted workspace-symbol search for compiler-discovered fields and methods.
- Qualified member search such as `Player.score`, including inherited members projected back to
  their real source declarations.

### Fixed

- Cold-start workspace-symbol requests now wait for the first compiler snapshot instead of
  returning an empty result.
- Go to definition and hover now work when invoked directly on a declaration token whose compiler
  occurrence has no target.
- Qualified member searches require an exact container match and rank exact member names first.
- The standalone Claude eval checker now analyzes a game's `scripts` directory and derives
  navigation expectations from the current source snapshot.

## 1.0.1 — 2026-07-21

### Added

- macOS compiler analysis through the client bundled inside `AllOutEditor.app`.
- Automatic compiler discovery in `/Applications` and `~/Applications`.
- Windows and macOS CI coverage with one universal VSIX.

### Fixed

- Debug-server discovery now watches the engine's `ao_debug.lock` filename on both platforms.
- `core:` navigation now resolves resources inside a macOS client bundle.

## 1.0.0 — 2026-07-19

### Added

- Compiler-backed diagnostics, definitions, hover, references, rename, completion, signature
  help, symbols, and semantic tokens.
- Unsaved-buffer analysis through isolated temporary project mirrors.
- Last-known-good semantic snapshots while current edits contain compiler errors.
- Exact overload resolution, inheritance-aware member completion, and lexical-scope completion.
- Multi-project compiler concurrency and automatic All Out client discovery.
- Compiler selection, language-server restart, output commands, and analysis status indicator.
- Windows x64 production bundle, Marketplace metadata, release validation, and CI workflows.

### Changed

- Replaced the original static symbol index with the native CSL compiler frontend.
- Bundled all runtime JavaScript to reduce installation size, startup overhead, and dependency
  exposure.

### Security

- Disabled compiler execution in untrusted and virtual workspaces.
- Added project-boundary checks for rename operations.
- Updated the complete dependency tree to versions with no known npm audit findings.
