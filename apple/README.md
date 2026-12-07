# Taskoid for macOS and iOS

The native SwiftUI clients for macOS and iOS/iPadOS (PRD §11.1). This
directory is licensed under the Apache License 2.0 ([LICENSE](LICENSE)), like
the TypeScript packages under `packages/`. It talks to the server only over
HTTP and reads no AGPL source.
[ADR-0020](../docs/decisions/0020-native-clients.md) records the layout and the
gates.

## Layout

| Path | What it is |
|---|---|
| `TaskoidKit/` | One local SwiftPM package. It holds all the logic as five library targets: `TaskoidAPI`, `TaskoidStore`, `TaskoidSync`, `TaskoidFeatures`, `TaskoidSystem`. Target dependencies declare the layer rules; `gate.sh spm` enforces them with a layer-import lint and an explicit target-dependency import check in `swift build`. |
| `Apps/TaskoidMac`, `Apps/TaskoidIOS` | Thin app entry points. Both products are named `Taskoid` and share the bundle ID `pl.coderoad.taskoid`. |
| `AppTests/` | Hosted unit tests for each app. The `TaskoidMac` and `TaskoidIOS` schemes also run every `TaskoidKit` test target. |
| `project.yml` | The XcodeGen spec. `Taskoid.xcodeproj` is generated from it and gitignored. |
| `Config/` | xcconfig layers: `Base` (Swift 6, strict concurrency, warnings as errors, deployment targets 26.0); `Signing` (bundle and App Group IDs, then the optional `Local.xcconfig`); `Unsigned` (ad-hoc signing for the gates). |
| `Tools/` | A SwiftPM package that pins XcodeGen 2.49.0 with a committed `Package.resolved`. |
| `scripts/` | `bootstrap.sh`, `gate.sh` and `pick-sim.sh`. |

The module bodies are placeholders. They get real code from M4-02 onward
(API codegen, then the GRDB store, sync, features and system integrations).

## Toolchain

You need Xcode 26.6 or newer with the macOS 26 and iOS 26 SDKs. You also need
an iOS 26.x simulator runtime. The apps' deployment target is 26.0, so an older
runtime such as iOS 18 cannot run them. Install the runtime with:

```bash
xcodebuild -downloadPlatform iOS
```

The JS side of the repo needs Node 24 and pnpm (see the root README), because
`gate.sh spm` runs the Swift licence check through `pnpm`.

## Bootstrap and gates

```bash
apple/scripts/bootstrap.sh   # generates apple/Taskoid.xcodeproj
apple/scripts/gate.sh spm    # licence check, Swift grep lint, swift build -warnings-as-errors, swift test
apple/scripts/gate.sh mac    # xcodebuild test, scheme TaskoidMac, unsigned
apple/scripts/gate.sh ios    # xcodebuild test, scheme TaskoidIOS, on the simulator pick-sim.sh picks
apple/scripts/gate.sh all
```

How the gates run:

- `gate.sh mac` and `gate.sh ios` regenerate the project first, so a stale
  project cannot hide a spec error.
- Package versions come only from the committed `Package.resolved` files:
  `swift` runs with `--force-resolved-versions`, and `xcodebuild` runs with
  `-onlyUsePackageVersionsFromResolvedFile`.
- Build output goes to `apple/build/`, which is gitignored.
- `pick-sim.sh` honours `TASKOID_SIM_UDID`, and `TASKOID_SIM_MIN_IOS` (default
  `26.0`).

The Swift grep lint fails on:

- `@unchecked Sendable`, `nonisolated(unsafe)`, `try!`, `as!`, `fatalError(`
  and `@_exported` in the module and app sources;
- `import JavaScriptCore` anywhere in `apple/` outside the `apple/build/`
  output;
- `print(` in `TaskoidKit/Sources`;
- a `TaskoidKit` target importing a `Taskoid*` module outside its layer
  (`TaskoidSync`: API, Store; `TaskoidFeatures`: Sync, Store; `TaskoidSystem`:
  Store, Sync; the rest: none), reported with file and line.

The JS gate `pnpm run check` runs `pnpm run apple:license-check`
([scripts/apple-license-check.ts](../scripts/apple-license-check.ts)). It maps
every pin in both `Package.resolved` files to a licence and fails on:

- an unknown identity;
- a moved location;
- a branch pin;
- a licence outside the allow-list;
- a `Package.swift` dependency that `Package.resolved` does not pin, or pins
  from another URL;
- a path dependency, or a declaration not in the literal
  `.package(url: "…")` form, which the check cannot verify.

Declarations inside Swift comments are ignored. It needs no Xcode, so it also runs on Linux CI.

The macOS CI job is staged in
[.github/workflows-staged/apple.yml](../.github/workflows-staged/apple.yml).
It is never a required check.

## Signing

The gates build unsigned, using ad-hoc signatures from `Config/Unsigned.xcconfig`.
To sign on a device:

1. Copy `Config/Local.xcconfig.example` to `Config/Local.xcconfig`. It is gitignored.
2. Set `DEVELOPMENT_TEAM` in that file.

The team ID stays out of the repository.

## Hosts and the toolchain probe

| Host | Xcode | Swift | SDKs | iOS simulator runtimes | Gates |
|---|---|---|---|---|---|
| MacBook Pro (2026-12-07) | 26.6 (17F113) | 6.3.3 | macOS 26.5, iOS 26.5, iOS Simulator 26.5 | iOS 18.3.1 (22D8075), iOS 26.5 (23F77) | spm, mac, ios |
| mac-pro-m1 (2026-12-07) | 27.2 (27B52) | 6.4.2 | macOS 27.2, iOS 27.2, iOS Simulator 27.2 | iOS 26.4 (23E244), iOS 27.0 (24A434), iOS 27.2 (24B8117) | probe only; gates not run there yet |
| GitHub `macos-26` (arm64), runner image README | 26.6 (default) | as shipped with Xcode 26.6 | iOS Simulator 26.5 | as listed by the image | spm, mac; ios on `workflow_dispatch` |
