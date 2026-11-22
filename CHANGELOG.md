# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Entries stay grouped by the **UTC date their pull request merged**. A dedicated
release-cut pull request to `main` inserts a `## vX.Y.Z — YYYY-MM-DD` marker
above the newest date section; everything between one marker and the next
shipped in that release.

## v0.1.0 — 2026-11-18

## 2026-11-18

### Added

- Taskoid forked from the agentproofarch foundation `demo/` at `19d31b1`
  ([FOUNDATION.md](FOUNDATION.md)): renamed to Taskoid, moved to the Taskoid dev
  ports, and given a native `db:up`/`db:down` path for hosts without Docker.
