<img src="src-tauri/icons/128x128@2x.png" width="100" height="100" alt="Corpus logo, a pixel-art green book with a spreadsheet on the cover" align="right">

# Corpus

Corpus is a fast, offline macOS editor for CSV and TSV research datasets with an early-2000s desktop interface. Open, search, edit, and save large datasets, and read long English–Urdu translations in an inspector with adjustable text size and direction.

[Download for Apple Silicon](https://github.com/muhammadanas0716/corpus/releases/latest) · [Report a bug](https://github.com/muhammadanas0716/corpus/issues/new/choose) · [Email support](mailto:ma10016@nyu.edu)

## Install

Download the disk image from [GitHub Releases](https://github.com/muhammadanas0716/corpus/releases/latest), open it, and drag Corpus to Applications. The current build targets Apple Silicon Macs with macOS 14 or later. The disk image contains an ad-hoc-signed, unnotarized app. You can also build Corpus locally from the source below.

Corpus checks for updates at launch. Open **Help → Check for Updates** to install a signed update and restart. If you downloaded version 0.1.0, install an updater-enabled release from GitHub once.

## Screenshots

![Corpus in light mode with a silver toolbar, a bilingual dataset grid, and the record inspector](docs/screenshots/workspace-light.jpg)

<details>
<summary>Dark workspace</summary>

![Corpus in dark mode with the record inspector open](docs/screenshots/workspace-dark.jpg)

</details>

## Urdu support · اردو متن

<p lang="ur" dir="rtl">کارپس میں اردو متن دائیں سے بائیں پڑھیں اور اس میں ترمیم کریں۔ نستعلیق یا نسخ فونٹ منتخب کریں اور طویل تراجم کو آسانی سے پڑھنے کے لیے متن کا سائز بڑھائیں۔</p>

![Expanded right-to-left Urdu field editor at 200 percent zoom](docs/screenshots/urdu-field-zoom.jpg)

## Performance

Median of three runs on an Apple M1 Pro Mac with 16 GB of RAM, using synthetic six-column multilingual CSVs.

| Rows | Corpus import | Corpus search | Corpus sort | Excel open |
| ---: | ---: | ---: | ---: | ---: |
| 250,000 | 0.30 s | 0.10 s | 0.14 s | 5.20 s |
| 1,000,000 | 1.21 s | 0.41 s | 0.64 s | 18.98 s |
| 2,000,000 | 2.22 s | 0.82 s | 1.32 s | Over worksheet limit |
| 5,000,000 | 5.84 s | 2.06 s | 3.47 s | Over worksheet limit |

Corpus import timing includes fetching the first 64 rows in the release engine. Excel for Mac 16.115.2 was timed from opening the same CSV to a ready worksheet. A single Excel worksheet holds up to 1,048,576 rows. [Microsoft’s worksheet limits](https://support.microsoft.com/en-us/excel/excel-specifications-and-limits).

The five-million-row file was 925 MB. Corpus exported it in a median of 3.05 seconds, and every exported row matched the original. The engine peaked at 31 MiB of RAM and used 1.07 GB of temporary disk space after import.

## Run locally

Use macOS 14 or later with Apple Silicon, Xcode Command Line Tools, stable Rust, and Node.js 22.13 or later.

```sh
xcode-select --install  # On a fresh Mac
npm ci
npm run tauri dev
```

The Codex **Run** action builds and opens a standalone debug bundle through `./script/build_and_run.sh`. The development server serves the interface during development. The packaged app loads its interface and fonts from the bundle and runs offline.

## Editing datasets

- Open a file with **⌘O** or drag it into Corpus. Use the arrow next to **Open** for delimiter and header options. Corpus recognizes comma, tab, semicolon, and pipe delimiters.
- Double-click a cell or press **Return** to edit. **Return** applies an edit, **Shift–Return** inserts a line break, and **Esc** cancels. Use **Text size** or **⌘+** and **⌘−** to zoom up to 500% in the record inspector and expanded field editor. The direction menu applies to a column in the active tab.
- Open **Columns** to append a named column or preview and delete an existing one. Column changes support undo and redo.
- Enter a term in the search box and press **Return**. Use **Filter** for a column rule, and click a column heading to cycle through ascending, descending, and source order. After edits, **Refresh view** reapplies the active query.
- The native **Dataset** menu contains search, filters, column management, and view controls. **Help** lists keyboard shortcuts and provides the support address.
- Press **⌘G** to jump to a position in the current view. For datasets larger than 50,000 rows, the status bar also moves between scroll ranges.
- **⌘S** explicitly saves the dataset in source order. **⇧⌘S** creates a copy and switches the active tab to that path. **Export** writes the visible query result in view order. Corpus checks the destination before committing a write and prompts before exporting potential spreadsheet formulas.
- Use **New workspace folder** beside **Workspace**. Drag a row onto a folder or the workspace root to organize it. Drop Finder folders into the sidebar to browse their datasets. Workspace folders organize links, and the **Drag to Finder** handle copies saved files or folders out of Corpus.

UTF-8 and a leading UTF-8 BOM are supported. CSV and TSV values are kept as text, including leading zeros, empty fields, diacritics, and meaningful whitespace. Quotation and record terminators may be reserialized when writing a file.

## Architecture

- **Rust and Tauri IPC** handle operations that read or write files. Parsing, querying, and export use blocking workers with progress and cancellation. Writes use a temporary file beside the destination, synchronize it to disk, and then replace the destination atomically.
- **SQLite** stores each open dataset in a private temporary file with stable row IDs, an ordered query index, and a transactional edit history. Column changes update the active layout and leave the row store intact until data is saved. A separate local database stores settings and recent files.
- **React, TypeScript, Zustand, and shadcn/ui** provide the interface. TanStack Table manages columns and TanStack Virtual limits the rendered rows and columns. Requests send previews for the visible rectangle. The editor retrieves full values only for active records or cells.

## Verification

```sh
npm run typecheck
npm run lint
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml --release benchmark_ -- --ignored --nocapture --test-threads=1
```

The tests cover quoted multiline Urdu, UTF-8 BOM and CRLF, delimiters and headerless files, malformed input, column changes, undo and redo, sorted and filtered exports, cancellation, and source file protection. The [translation review fixture](src-tauri/fixtures/translation-review.csv) is available for desktop testing.

### Backend microbenchmarks

Release-mode backend timings on an Apple M1 Pro with 16 GB of memory. The million-row fixture contains five mixed English–Urdu columns and is 120 MB. Window timings are p95 across 200 offsets and include retrieval and JSON serialization. They exclude IPC and UI rendering.

| Dataset | Open | Window p95 | Search | Sort | Save |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1,000 rows, 5 columns | 4.5 ms | 0.08 ms | 1.6 ms | 1.1 ms | 11.9 ms |
| 100,000 rows, 5 columns | 101 ms | 0.05 ms | 34 ms | 47 ms | 51 ms |
| 1,000,000 rows, 5 columns | 1.06 s | 0.05 ms | 0.33 s | 0.49 s | 0.48 s |
| 20,000 rows, 320 columns | 0.43 s | 0.50 ms | — | — | — |

The benchmark searches for a case-insensitive literal across all columns, sorts by the ID column, and saves the full dataset. On the million-row fixture, adding and deleting a column took 0.51 ms and 0.27 ms in the backend. The wide fixture retrieves 12 columns at a time. Timings vary with the data, storage, and machine.

## Package for macOS

```sh
npm run tauri -- build --bundles app,dmg
```

Tauri writes the application to `src-tauri/target/release/bundle/macos/` and the disk image to `src-tauri/target/release/bundle/dmg/`. Local packages use ad-hoc signing. Developer ID signing and notarization are separate steps for distribution. [Tauri macOS signing guide](https://v2.tauri.app/distribute/sign/macos/).

The running and closed Dock tiles share the transparent pixel-art book. macOS loads the closed-state Dock plug-in in builds signed with an Apple-issued code-signing identity. Set `APPLE_SIGNING_IDENTITY` to use the same identity for the app and plug-in. The sidebar wordmark uses the bundled Pixelify Sans face.

### Publish a release

Bump the version in the Tauri config, Cargo manifest, and npm package, and commit the updated lockfiles. Push a matching tag, such as `v0.2.1`. GitHub Actions tests the release, builds the Apple Silicon DMG, and publishes it with the signed updater archive and manifest. Keep the updater signing key backed up so future builds can update existing installations.

## Support and contributing

Email [ma10016@nyu.edu](mailto:ma10016@nyu.edu) for support. Use [GitHub Issues](https://github.com/muhammadanas0716/corpus/issues) for bugs and feature requests, or read the [contributing guide](CONTRIBUTING.md) before opening a pull request.

## License

Corpus is available under the [MIT License](LICENSE). Bundled fonts use their respective [SIL Open Font Licenses](src-tauri/licenses).
