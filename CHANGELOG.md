# Changelog

All notable changes to **dsh-plugin** are documented here. The format is
based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.5.0] - 2026-12-17

### Fixed
- The pre-install compatibility check now evaluates the whole DSH version
  range declared by a plugin: upper bounds (for example `<0.3.0`), exact
  version pins, and the implicit ceilings of `^` / `~` ranges (including
  prerelease `-0`) are honored. Installing on a host that falls outside the
  declared range is now reported as a version compatibility mismatch instead
  of a generic unclassified failure.
- The failure dialog now explains the direction of the mismatch: hosts older
  than the plugin requires still get the upgrade-DSH guidance, while hosts
  newer than the plugin supports (or not matching an exact pinned version)
  are told that upgrading DSH will not help and a plugin update is needed.

## [2.5.0] - 2026-12-17

### Fixed
- The pre-install compatibility check now also honors upper bounds and exact
  `engines.dsh` versions (including `^` / `~` ranges and prerelease `-0` ceilings),
  so plugins rejected because the host is too new (or does not match a pinned
  version) are reported as a compatibility issue instead of being treated as
  "version high enough".
- Failure dialogs now distinguish both directions: an older host is told to
  upgrade DSH, while a newer host or exact-version mismatch is told that
  upgrading DSH will not help and to wait for a plugin release that supports it.

## [2.4.5] - 2026-12-15

### Fixed
- On Windows, plugin installs/updates no longer fail with `Cannot find module …pnpm.mjs`
  when DeepSeek Harness is installed under a path with non-ASCII characters
  (for example `D:\新建文件夹`).

## [Unreleased]

### Added
- Unit tests for the install progress estimation helpers (`node --test`).
- CI workflow running typecheck, tests and build on push/PR.

### Fixed
- Progress parsing now reads pnpm `Progress:` lines correctly (label-first
  tokens), so the resolved phase estimates a real percentage instead of
  relying on the fallback timers alone.

## [0.1.1] - 2026-07

### Added
- Install plugins directly from the hub with live progress, in a
  terminal-style output panel.
- Uninstall flow for already-installed plugins, with progress and restart
  guidance.
- One-click restart of the harness from the install/uninstall result dialog.
- "View details" action always available, linking to the marketplace site.

### Changed
- Refactored the client into single-responsibility modules.
- Progress fallbacks keep the bar moving even when the CLI stays quiet.

## [0.1.0] - 2026-06

### Added
- Launch of DSH Plugin Hub: a community plugin marketplace for DeepSeek
  Harness, built to the official plugin spec.
- Browse and search 10000+ community plugins, sourced from live data.
- Copy-to-clipboard install command with a source-trust confirmation step.

[Unreleased]: https://github.com/dshplugin/dsh-plugin-hub/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/dshplugin/dsh-plugin-hub/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/dshplugin/dsh-plugin-hub/releases/tag/v0.1.0
