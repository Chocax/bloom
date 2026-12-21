# Windows dock audit follow-up

Baseline commit `5307eff`. Native verification used the Windows ARM64 development VM.

- [x] **Hidden tray activation.** Resolve buttons actually on the taskbar before applying Explorer's overflow order. Windows Security opened from Bloom's overflow, and the native test resolved both the overflow icon and the Windows Update icon shown directly on the taskbar. See [issue #468](https://github.com/little-systems/bloom/issues/468).
- [x] **Pin refresh and reorder.** Serialize pin writes and retry a refresh against the current pins when its snapshot becomes stale. Regression tests cover an in-flight reorder and migration of an existing web-app pin. Dragging File Explorer after Notepad saved the new order across a restart. The original pin file was restored byte for byte after testing.
- [x] **Preview close.** Use the live window list to remove cards. In a two-window test, both cards remained after a window declined the close request. The card and its count disappeared when the other window accepted the request.
- [x] **Start context menu.** Start still opens Windows Start and its menu omits Unpin from Dock. A regular pin still offers the action.

The frontend build, localization checks, formatting, Rust check, and Clippy passed. The VM passed 263 script tests and 204 Rust tests, including three opt-in desktop tests. The 39 Node triage tests also passed.
