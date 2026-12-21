//! A new user's dock starts with the apps pinned to their Windows taskbar, in
//! the taskbar's order, instead of a fixed list.
//!
//! Explorer keeps the pins, in order, in `HKCU\…\Explorer\Taskband\Favorites`:
//! a version byte, then for each pin a little-endian `u32` size, the pin's
//! absolute item ID list, and one byte (`0x00` between pins, `0xFF` after the
//! last). A pin is either a shortcut in `User Pinned\TaskBar` (classic
//! programs) or an item of the Apps folder (Store apps, web apps, programs
//! pinned from Start). The shell itself turns each item ID list into a path or
//! an AppUserModelID, the same identities the add-app list uses.
use crate::types::AppInfo;

/// Splits the `Favorites` value into each pin's item ID list, in taskbar
/// order. Stops at the first entry that doesn't fit, keeping the pins before
/// it, so a format change can't produce garbage pins.
pub(crate) fn favorites_item_lists(blob: &[u8]) -> Vec<&[u8]> {
    let mut lists = Vec::new();
    let mut offset = 1;
    while let Some(size) = blob
        .get(offset..offset + 4)
        .map(|bytes| u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize)
    {
        let Some(list) = blob.get(offset + 4..offset + 4 + size) else {
            break;
        };
        if !is_item_id_list(list) {
            break;
        }
        lists.push(list);
        offset += 4 + size;
        match blob.get(offset) {
            Some(0x00) => offset += 1,
            _ => break,
        }
    }
    lists
}

/// An item ID list is a run of items, each starting with its own `u16` size
/// (at least 2, for the size itself), ended by a zero size.
fn is_item_id_list(list: &[u8]) -> bool {
    let mut offset = 0;
    let mut items = 0;
    loop {
        let Some(size) = list
            .get(offset..offset + 2)
            .map(|bytes| u16::from_le_bytes([bytes[0], bytes[1]]) as usize)
        else {
            return false;
        };
        if size == 0 {
            return items > 0;
        }
        if size < 2 {
            return false;
        }
        offset += size;
        items += 1;
    }
}

/// A taskbar shortcut as the shell resolved it.
pub(crate) struct Shortcut {
    pub target: String,
    pub arguments: String,
    pub app_id: Option<String>,
}

/// What a pin needs from Windows, so the choice of identity can be tested
/// without it.
pub(crate) trait PinSystem {
    fn shortcut(&self, path: &str) -> Option<Shortcut>;
    fn is_file(&self, path: &str) -> bool;
    /// Whether the Apps folder has an item with this AppUserModelID.
    fn has_app(&self, app_id: &str) -> bool;
    /// A known-folder path (`{GUID}\App\app.exe`) as a file path.
    fn resolve_known_folder(&self, path: &str) -> Option<String>;
    /// The program a Squirrel `Update.exe --processStart <exe>` shortcut runs.
    fn squirrel_program(&self, update_exe: &str, program: &str) -> Option<String>;
    fn windows_folder(&self) -> String;
    /// A copy of a taskbar shortcut in Bloom's own folder, so the pin keeps
    /// working after the app is unpinned from the taskbar, which deletes the
    /// original.
    fn keep_shortcut(&self, path: &str) -> Option<String>;
}

fn file_name(path: &str) -> Option<String> {
    std::path::Path::new(path)
        .file_name()
        .and_then(|name| name.to_str())
        .map(str::to_string)
}

fn program(name: String, path: String) -> AppInfo {
    let executable = file_name(&path);
    AppInfo {
        name,
        path,
        icon: None,
        is_running: false,
        hwnd: None,
        executable,
        all_hwnds: None,
    }
}

/// AppUserModelIDs have no executable of their own; giving one the browser's
/// would make every browser window look like this web app (see the
/// installed-apps scan).
fn packaged(name: String, app_id: String) -> AppInfo {
    AppInfo {
        name,
        path: app_id,
        icon: None,
        is_running: false,
        hwnd: None,
        executable: None,
        all_hwnds: None,
    }
}

fn file_explorer(system: &dyn PinSystem, name: String) -> AppInfo {
    program(name, format!("{}\\explorer.exe", system.windows_folder()))
}

/// The program after `--processStart` in a Squirrel shortcut's arguments.
fn squirrel_start_target(arguments: &str) -> Option<&str> {
    let mut words = arguments.split_whitespace();
    while let Some(word) = words.next() {
        if word.eq_ignore_ascii_case("--processStart") {
            return words.next().map(|exe| exe.trim_matches('"'));
        }
    }
    None
}

/// The dock pin for one taskbar pin, given its shell parsing name and display
/// name, or None when it no longer leads anywhere.
pub(crate) fn pin_for(system: &dyn PinSystem, parsing_name: &str, name: &str) -> Option<AppInfo> {
    let name = name.trim().trim_end_matches(".lnk").trim().to_string();
    if name.is_empty() {
        return None;
    }
    let parsing_name = parsing_name.trim();
    if parsing_name.to_ascii_lowercase().ends_with(".lnk") {
        return shortcut_pin(system, parsing_name, name);
    }
    if parsing_name.eq_ignore_ascii_case("Microsoft.Windows.Explorer") {
        return Some(file_explorer(system, name));
    }
    if parsing_name.contains('\\') {
        // A classic program pinned from Start: its file path, maybe under a
        // known folder.
        let path = system.resolve_known_folder(parsing_name)?;
        return system.is_file(&path).then(|| program(name, path));
    }
    system
        .has_app(parsing_name)
        .then(|| packaged(name, parsing_name.to_string()))
}

/// A shortcut's arguments without the ones that only record how it was made:
/// Chrome adds `--source-shortcut-location=start-menu` to the shortcuts it
/// pins.
fn meaningful_arguments(arguments: &str) -> String {
    arguments
        .split_whitespace()
        .filter(|word| {
            !word
                .to_ascii_lowercase()
                .starts_with("--source-shortcut-location")
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn shortcut_pin(system: &dyn PinSystem, path: &str, name: String) -> Option<AppInfo> {
    let shortcut = system.shortcut(path)?;
    let target = shortcut.target.trim().trim_matches('"').to_string();
    let target_name = file_name(&target).unwrap_or_default();
    let arguments = meaningful_arguments(&shortcut.arguments);
    let arguments = arguments.as_str();
    let app_id = shortcut.app_id.map(|id| id.trim().to_string());

    // Windows 11's own File Explorer pin has no target file, only the app id.
    if app_id
        .as_deref()
        .is_some_and(|id| id.eq_ignore_ascii_case("Microsoft.Windows.Explorer"))
    {
        return Some(file_explorer(system, name));
    }
    let app_id = app_id.filter(|id| !id.is_empty() && system.has_app(id));

    if target_name.eq_ignore_ascii_case("explorer.exe") {
        // Store apps can be pinned as `explorer.exe shell:AppsFolder\<id>`.
        if let Some(id) = arguments
            .split_whitespace()
            .map(|word| word.trim_matches('"'))
            .find_map(|word| {
                word.to_ascii_lowercase()
                    .starts_with("shell:appsfolder\\")
                    .then(|| &word["shell:AppsFolder\\".len()..])
            })
            .filter(|id| system.has_app(id))
        {
            return Some(packaged(name, id.to_string()));
        }
        if arguments.is_empty() {
            return Some(file_explorer(system, name));
        }
    }
    if target_name.eq_ignore_ascii_case("Update.exe") {
        if let Some(program_path) =
            squirrel_start_target(arguments).and_then(|exe| system.squirrel_program(&target, exe))
        {
            return Some(program(name, program_path));
        }
    }
    if arguments.is_empty() && system.is_file(&target) {
        return Some(program(name, target));
    }
    // A web app or a program started with arguments: its id keeps the app
    // apart from its browser or host.
    if let Some(id) = app_id {
        return Some(packaged(name, id));
    }
    // Otherwise a copy of the shortcut keeps the arguments.
    if !system.is_file(&target) {
        return None;
    }
    let mut pin = program(name, system.keep_shortcut(path)?);
    // A shortcut that opens a folder in Explorer would otherwise claim every
    // Explorer window, as the add-app list's shortcuts would.
    pin.executable =
        Some(target_name).filter(|n| !n.is_empty() && !n.eq_ignore_ascii_case("explorer.exe"));
    Some(pin)
}

/// Leaves out Bloom itself and repeats, keeping the order.
fn without_bloom_or_repeats(pins: Vec<AppInfo>, bloom_exe: &str) -> Vec<AppInfo> {
    let mut kept: Vec<AppInfo> = Vec::new();
    for pin in pins {
        let is_bloom = pin.path.eq_ignore_ascii_case(bloom_exe)
            || pin
                .executable
                .as_deref()
                .is_some_and(|exe| exe.eq_ignore_ascii_case("bloom.exe"));
        if !is_bloom
            && !kept
                .iter()
                .any(|app| app.path.eq_ignore_ascii_case(&pin.path))
        {
            kept.push(pin);
        }
    }
    kept
}

/// Bloom itself, its settings entry and repeats don't become pins; the
/// settings entry is added after the taskbar's apps.
pub(crate) fn dock_pins(pins: Vec<AppInfo>, bloom_exe: &str) -> Vec<AppInfo> {
    let mut dock = without_bloom_or_repeats(as_store_apps(pins), bloom_exe);
    if dock.is_empty() {
        return dock;
    }
    dock.push(AppInfo {
        name: "Settings".into(),
        path: "bloom-settings".into(),
        icon: None,
        is_running: false,
        hwnd: None,
        executable: None,
        all_hwnds: None,
    });
    dock
}

mod system {
    use super::{PinSystem, Shortcut};
    use windows::core::{Interface, PCWSTR};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoTaskMemFree, IPersistFile, CLSCTX_INPROC_SERVER, STGM_READ,
    };
    use windows::Win32::UI::Shell::{
        IShellItem, IShellLinkW, SHCreateItemFromParsingName, ShellLink,
    };

    pub(super) struct Windows {
        pub shortcut_folder: std::path::PathBuf,
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    impl PinSystem for Windows {
        fn shortcut(&self, path: &str) -> Option<Shortcut> {
            use windows::Win32::Foundation::PROPERTYKEY;
            use windows::Win32::System::Com::StructuredStorage::{
                PropVariantClear, PropVariantToStringAlloc,
            };
            use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
            unsafe {
                let link: IShellLinkW =
                    CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
                let file: IPersistFile = link.cast().ok()?;
                let path = wide(path);
                file.Load(PCWSTR(path.as_ptr()), STGM_READ).ok()?;
                let mut target = [0u16; 32768];
                // 0 = the target as a full path, with variables expanded.
                link.GetPath(&mut target, std::ptr::null_mut(), 0).ok()?;
                let mut arguments = [0u16; 32768];
                let _ = link.GetArguments(&mut arguments);
                let text = |buffer: &[u16]| {
                    let end = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
                    String::from_utf16_lossy(&buffer[..end])
                };
                let app_id = link.cast::<IPropertyStore>().ok().and_then(|store| {
                    // PKEY_AppUserModel_ID
                    let key = PROPERTYKEY {
                        fmtid: windows::core::GUID::from_u128(
                            0x9F4C2855_9F79_4B39_A8D0_E1D42DE1D5F3,
                        ),
                        pid: 5,
                    };
                    let mut value = store.GetValue(&key).ok()?;
                    let id = PropVariantToStringAlloc(&value).ok().map(|id| {
                        let text = String::from_utf16_lossy(id.as_wide());
                        CoTaskMemFree(Some(id.0 as _));
                        text
                    });
                    let _ = PropVariantClear(&mut value);
                    id
                });
                Some(Shortcut {
                    target: text(&target),
                    arguments: text(&arguments),
                    app_id,
                })
            }
        }

        fn is_file(&self, path: &str) -> bool {
            std::path::Path::new(path).is_file()
        }

        fn has_app(&self, app_id: &str) -> bool {
            let name = wide(&format!("shell:AppsFolder\\{app_id}"));
            unsafe {
                SHCreateItemFromParsingName::<_, _, IShellItem>(PCWSTR(name.as_ptr()), None).is_ok()
            }
        }

        fn resolve_known_folder(&self, path: &str) -> Option<String> {
            unsafe { crate::tray::resolve_path(path) }
        }

        fn squirrel_program(&self, update_exe: &str, program: &str) -> Option<String> {
            let root = std::path::Path::new(update_exe).parent()?;
            // A version folder that can't exist, so the helper looks for the
            // newest real one.
            crate::utils::moved_squirrel_exe(
                &root.join("app-0.0.0").join(program).to_string_lossy(),
            )
        }

        fn windows_folder(&self) -> String {
            std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into())
        }

        fn keep_shortcut(&self, path: &str) -> Option<String> {
            let source = std::path::Path::new(path);
            let stem = source.file_stem()?.to_string_lossy().into_owned();
            std::fs::create_dir_all(&self.shortcut_folder).ok()?;
            let contents = std::fs::read(source).ok()?;
            // Two pins can share a name ("Tool" in two folders).
            for number in 1..100 {
                let file = if number == 1 {
                    format!("{stem}.lnk")
                } else {
                    format!("{stem} ({number}).lnk")
                };
                let copy = self.shortcut_folder.join(file);
                match std::fs::read(&copy) {
                    Ok(existing) if existing == contents => {}
                    Ok(_) => continue,
                    Err(_) => std::fs::write(&copy, &contents).ok()?,
                }
                return Some(copy.to_string_lossy().into_owned());
            }
            None
        }
    }

    /// Each `Favorites` pin's shell parsing name and display name.
    pub(super) fn favorites() -> Option<Vec<(String, String)>> {
        use windows::Win32::System::Registry::{
            RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_BINARY,
        };
        use windows::Win32::UI::Shell::Common::ITEMIDLIST;
        use windows::Win32::UI::Shell::{
            SHGetNameFromIDList, SIGDN, SIGDN_DESKTOPABSOLUTEPARSING, SIGDN_NORMALDISPLAY,
        };
        let key = wide("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Taskband");
        let value = wide("Favorites");
        let mut size = 0u32;
        unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                PCWSTR(key.as_ptr()),
                PCWSTR(value.as_ptr()),
                RRF_RT_REG_BINARY,
                None,
                None,
                Some(&mut size),
            )
            .ok()
            .ok()?;
        }
        let mut blob = vec![0u8; size as usize];
        unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                PCWSTR(key.as_ptr()),
                PCWSTR(value.as_ptr()),
                RRF_RT_REG_BINARY,
                None,
                Some(blob.as_mut_ptr() as _),
                Some(&mut size),
            )
            .ok()
            .ok()?;
        }
        blob.truncate(size as usize);

        let name = |list: *const ITEMIDLIST, kind: SIGDN| unsafe {
            let text = SHGetNameFromIDList(list, kind).ok()?;
            let value = text.to_string().ok();
            CoTaskMemFree(Some(text.0 as _));
            value
        };
        let pins = super::favorites_item_lists(&blob)
            .into_iter()
            .filter_map(|list| {
                // Item ID lists start on a 2-byte boundary.
                let mut aligned = vec![0u16; list.len().div_ceil(2)];
                unsafe {
                    std::ptr::copy_nonoverlapping(
                        list.as_ptr(),
                        aligned.as_mut_ptr() as *mut u8,
                        list.len(),
                    );
                }
                let list = aligned.as_ptr() as *const ITEMIDLIST;
                Some((
                    name(list, SIGDN_DESKTOPABSOLUTEPARSING)?,
                    name(list, SIGDN_NORMALDISPLAY)?,
                ))
            })
            .collect();
        Some(pins)
    }

    /// The shortcuts in `User Pinned\TaskBar`, by name, for when `Favorites`
    /// can't be read. Apps folder pins have no shortcut, so they're missed.
    pub(super) fn pinned_shortcuts() -> Vec<(String, String)> {
        let Ok(appdata) = std::env::var("APPDATA") else {
            return Vec::new();
        };
        let folder = std::path::Path::new(&appdata)
            .join("Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar");
        let mut shortcuts: Vec<(String, String)> = std::fs::read_dir(folder)
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| {
                path.extension()
                    .is_some_and(|extension| extension.eq_ignore_ascii_case("lnk"))
            })
            .filter_map(|path| {
                let name = path.file_stem()?.to_str()?.to_string();
                Some((path.to_string_lossy().into_owned(), name))
            })
            .collect();
        shortcuts.sort_by_key(|(_, name)| name.to_lowercase());
        shortcuts
    }
}

/// The pins for apps dropped on the dock (programs, shortcuts, apps dragged
/// from Start), in the order dropped. Files that aren't apps, and apps that no
/// longer lead anywhere, are left out. Needs COM on the calling thread.
pub(crate) fn pins_for_dropped(
    shortcut_folder: &std::path::Path,
    items: &[crate::dock_drop::DraggedItem],
) -> Vec<AppInfo> {
    let system = system::Windows {
        shortcut_folder: shortcut_folder.to_path_buf(),
    };
    let pins = items
        .iter()
        .filter(|item| crate::dock_drop::is_app_item(&item.path))
        .filter_map(|item| {
            let name = Some(item.name.trim())
                .filter(|name| !name.is_empty())
                .map(str::to_string)
                .or_else(|| {
                    std::path::Path::new(&item.path)
                        .file_stem()
                        .map(|stem| stem.to_string_lossy().into_owned())
                })?;
            pin_for(&system, &item.path, &name)
        })
        .collect();
    let bloom_exe = std::env::current_exe()
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_default();
    without_bloom_or_repeats(as_store_apps(pins), &bloom_exe)
}

/// Pins of Windows programs that only start a Store app become that app
/// (see `packaged_app_for_program`).
fn as_store_apps(mut pins: Vec<AppInfo>) -> Vec<AppInfo> {
    for pin in &mut pins {
        if let Some(id) = crate::utils::packaged_app_for_program(&pin.path) {
            pin.path = id;
            pin.executable = None;
        }
    }
    pins
}

/// The dock pins for the apps pinned to the taskbar, or an empty list when
/// none can be read. Needs COM on the calling thread.
pub(crate) fn read(shortcut_folder: &std::path::Path) -> Vec<AppInfo> {
    let system = system::Windows {
        shortcut_folder: shortcut_folder.to_path_buf(),
    };
    let entries = system::favorites()
        .filter(|entries| !entries.is_empty())
        .unwrap_or_else(system::pinned_shortcuts);
    let pins = entries
        .iter()
        .filter_map(|(parsing_name, name)| pin_for(&system, parsing_name, name))
        .collect();
    let bloom_exe = std::env::current_exe()
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_default();
    dock_pins(pins, &bloom_exe)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[derive(Default)]
    struct FakeSystem {
        shortcuts: HashMap<&'static str, (&'static str, &'static str, Option<&'static str>)>,
        files: Vec<&'static str>,
        apps: Vec<&'static str>,
        squirrel: Option<&'static str>,
    }

    impl PinSystem for FakeSystem {
        fn shortcut(&self, path: &str) -> Option<Shortcut> {
            self.shortcuts
                .get(path)
                .map(|(target, arguments, app_id)| Shortcut {
                    target: target.to_string(),
                    arguments: arguments.to_string(),
                    app_id: app_id.map(str::to_string),
                })
        }
        fn is_file(&self, path: &str) -> bool {
            self.files
                .iter()
                .any(|file| file.eq_ignore_ascii_case(path))
        }
        fn has_app(&self, app_id: &str) -> bool {
            self.apps.contains(&app_id)
        }
        fn resolve_known_folder(&self, path: &str) -> Option<String> {
            Some(path.replace(
                "{6D809377-6AF0-444B-8957-A3773F02200E}",
                "C:\\Program Files",
            ))
        }
        fn squirrel_program(&self, _update_exe: &str, _program: &str) -> Option<String> {
            self.squirrel.map(str::to_string)
        }
        fn windows_folder(&self) -> String {
            "C:\\Windows".into()
        }
        fn keep_shortcut(&self, path: &str) -> Option<String> {
            Some(path.replace("C:\\Pins\\", "C:\\Bloom\\pinned shortcuts\\"))
        }
    }

    fn entry(lists: &[&[u8]]) -> Vec<u8> {
        let mut blob = vec![0x00];
        for (index, list) in lists.iter().enumerate() {
            blob.extend((list.len() as u32).to_le_bytes());
            blob.extend(*list);
            blob.push(if index + 1 == lists.len() { 0xFF } else { 0x00 });
        }
        blob
    }

    #[test]
    fn favorites_splits_into_pins_in_taskbar_order() {
        let first: &[u8] = &[4, 0, 1, 2, 0, 0];
        let second: &[u8] = &[3, 0, 9, 5, 0, 7, 7, 7, 0, 0];
        let blob = entry(&[first, second]);
        assert_eq!(favorites_item_lists(&blob), vec![first, second]);
    }

    #[test]
    fn favorites_keeps_the_pins_before_a_damaged_entry() {
        let good: &[u8] = &[4, 0, 1, 2, 0, 0];
        let mut blob = entry(&[good, good]);
        // The second entry claims more bytes than there are.
        let second = 1 + 4 + good.len() + 1;
        blob[second..second + 4].copy_from_slice(&999u32.to_le_bytes());
        assert_eq!(favorites_item_lists(&blob), vec![good]);

        // An entry whose items overrun it isn't an item ID list.
        let overrun: &[u8] = &[9, 0, 1, 0];
        assert!(favorites_item_lists(&entry(&[good, overrun])).len() == 1);
        assert!(favorites_item_lists(&[]).is_empty());
        assert!(favorites_item_lists(&[0x00]).is_empty());
        // An empty list (just the terminator) is not a pin.
        assert!(favorites_item_lists(&entry(&[&[0, 0]])).is_empty());
    }

    #[test]
    fn shortcut_pins_use_the_program_they_open() {
        let mut system = FakeSystem::default();
        system.shortcuts.insert(
            "C:\\Pins\\Google Chrome.lnk",
            (
                "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
                "",
                Some("Chrome"),
            ),
        );
        system
            .files
            .push("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe");
        system.apps.push("Chrome");
        let pin = pin_for(&system, "C:\\Pins\\Google Chrome.lnk", "Google Chrome").unwrap();
        assert_eq!(pin.name, "Google Chrome");
        assert_eq!(
            pin.path,
            "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
        );
        assert_eq!(pin.executable.as_deref(), Some("chrome.exe"));
    }

    #[test]
    fn web_apps_and_store_apps_keep_their_app_id() {
        let mut system = FakeSystem::default();
        let chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome_proxy.exe";
        system.files.push(chrome);
        system.shortcuts.insert(
            "C:\\Pins\\YouTube.lnk",
            (
                chrome,
                "--profile-directory=Default --app-id=agimnkij",
                Some("Chrome._crx_agimnkij"),
            ),
        );
        system.shortcuts.insert(
            "C:\\Pins\\Calculator.lnk",
            (
                "C:\\Windows\\explorer.exe",
                "shell:AppsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App",
                None,
            ),
        );
        system.apps.extend([
            "Chrome._crx_agimnkij",
            "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App",
            "Microsoft.WindowsStore_8wekyb3d8bbwe!App",
        ]);

        let web_app = pin_for(&system, "C:\\Pins\\YouTube.lnk", "YouTube").unwrap();
        assert_eq!(web_app.path, "Chrome._crx_agimnkij");
        assert_eq!(web_app.executable, None);

        let calculator = pin_for(&system, "C:\\Pins\\Calculator.lnk", "Calculator.lnk").unwrap();
        assert_eq!(calculator.name, "Calculator");
        assert_eq!(
            calculator.path,
            "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"
        );

        let store = pin_for(
            &system,
            "Microsoft.WindowsStore_8wekyb3d8bbwe!App",
            "Microsoft Store",
        )
        .unwrap();
        assert_eq!(store.path, "Microsoft.WindowsStore_8wekyb3d8bbwe!App");
        assert_eq!(store.executable, None);
    }

    #[test]
    fn file_explorer_is_the_explorer_program_however_it_was_pinned() {
        let mut system = FakeSystem::default();
        system.shortcuts.insert(
            "C:\\Pins\\File Explorer.lnk",
            ("C:\\Windows\\explorer.exe", "", None),
        );
        system.shortcuts.insert(
            "C:\\Pins\\Windows 11 File Explorer.lnk",
            ("", "", Some("Microsoft.Windows.Explorer")),
        );
        for (parsing_name, name) in [
            ("C:\\Pins\\File Explorer.lnk", "File Explorer"),
            ("C:\\Pins\\Windows 11 File Explorer.lnk", "File Explorer"),
            ("Microsoft.Windows.Explorer", "File Explorer"),
        ] {
            let pin = pin_for(&system, parsing_name, name).unwrap();
            assert_eq!(pin.path, "C:\\Windows\\explorer.exe");
            assert_eq!(pin.executable.as_deref(), Some("explorer.exe"));
        }
    }

    #[test]
    fn programs_pinned_from_start_use_their_real_path() {
        let mut system = FakeSystem::default();
        system
            .files
            .push("C:\\Program Files\\VideoLAN\\VLC\\vlc.exe");
        let pin = pin_for(
            &system,
            "{6D809377-6AF0-444B-8957-A3773F02200E}\\VideoLAN\\VLC\\vlc.exe",
            "VLC media player",
        )
        .unwrap();
        assert_eq!(pin.path, "C:\\Program Files\\VideoLAN\\VLC\\vlc.exe");
    }

    #[test]
    fn squirrel_shortcuts_pin_the_app_not_its_updater() {
        let mut system = FakeSystem::default();
        let update = "C:\\Users\\x\\AppData\\Local\\Discord\\Update.exe";
        system.files.push(update);
        system.shortcuts.insert(
            "C:\\Pins\\Discord.lnk",
            (
                update,
                "--processStart Discord.exe",
                Some("com.squirrel.Discord.Discord"),
            ),
        );
        system.squirrel = Some("C:\\Users\\x\\AppData\\Local\\Discord\\app-1.0.9\\Discord.exe");
        let pin = pin_for(&system, "C:\\Pins\\Discord.lnk", "Discord").unwrap();
        assert_eq!(pin.path, system.squirrel.unwrap());
        assert_eq!(pin.executable.as_deref(), Some("Discord.exe"));
    }

    #[test]
    fn shortcuts_with_arguments_and_no_app_id_keep_the_shortcut() {
        let mut system = FakeSystem::default();
        let target = "C:\\Tools\\tool.exe";
        system.files.push(target);
        system.shortcuts.insert(
            "C:\\Pins\\Tool (work).lnk",
            (target, "--profile work", None),
        );
        let pin = pin_for(&system, "C:\\Pins\\Tool (work).lnk", "Tool (work)").unwrap();
        assert_eq!(pin.path, "C:\\Bloom\\pinned shortcuts\\Tool (work).lnk");
        assert_eq!(pin.executable.as_deref(), Some("tool.exe"));
    }

    #[test]
    fn a_folder_shortcut_does_not_claim_explorer_windows() {
        let mut system = FakeSystem::default();
        system.files.push("C:\\Windows\\explorer.exe");
        system.shortcuts.insert(
            "C:\\Pins\\Projects.lnk",
            ("C:\\Windows\\explorer.exe", "C:\\Projects", None),
        );
        let pin = pin_for(&system, "C:\\Pins\\Projects.lnk", "Projects").unwrap();
        assert_eq!(pin.path, "C:\\Bloom\\pinned shortcuts\\Projects.lnk");
        assert_eq!(pin.executable, None);
    }

    #[test]
    fn pins_that_lead_nowhere_are_left_out() {
        let mut system = FakeSystem::default();
        system
            .shortcuts
            .insert("C:\\Pins\\Gone.lnk", ("C:\\Gone\\gone.exe", "", None));
        assert!(pin_for(&system, "C:\\Pins\\Gone.lnk", "Gone").is_none());
        assert!(pin_for(&system, "C:\\Pins\\Broken.lnk", "Broken").is_none());
        assert!(pin_for(&system, "Uninstalled.App_8wekyb3d8bbwe!App", "Uninstalled").is_none());
        assert!(pin_for(&system, "C:\\Old\\old.exe", "Old").is_none());
        assert!(pin_for(&system, "Microsoft.Windows.Explorer", "  ").is_none());
    }

    #[test]
    fn the_dock_skips_bloom_and_repeats_and_ends_with_settings() {
        let app = |name: &str, path: &str| program(name.into(), path.into());
        let dock = dock_pins(
            vec![
                app("File Explorer", "C:\\Windows\\explorer.exe"),
                app("Bloom", "C:\\Program Files\\Bloom\\bloom.exe"),
                app("Explorer again", "c:\\windows\\EXPLORER.EXE"),
                packaged(
                    "Store".into(),
                    "Microsoft.WindowsStore_8wekyb3d8bbwe!App".into(),
                ),
            ],
            "C:\\Program Files\\Bloom\\bloom.exe",
        );
        let paths: Vec<&str> = dock.iter().map(|pin| pin.path.as_str()).collect();
        assert_eq!(
            paths,
            [
                "C:\\Windows\\explorer.exe",
                "Microsoft.WindowsStore_8wekyb3d8bbwe!App",
                "bloom-settings"
            ]
        );
        assert!(dock_pins(Vec::new(), "").is_empty());
    }

    /// Prints what this computer's taskbar would give a new dock:
    /// `cargo test print_this_taskbar -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn print_this_taskbar() {
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        }
        for (parsing_name, name) in system::favorites().unwrap_or_default() {
            println!("favorite: {name} = {parsing_name}");
        }
        let kept = std::env::temp_dir().join("bloom-pinned-shortcuts");
        for pin in read(&kept) {
            println!("pin: {} | {} | {:?}", pin.name, pin.path, pin.executable);
        }
    }

    /// Shows the pin each shortcut in `BLOOM_PIN_SAMPLES` (a folder, searched
    /// two levels deep) would become, for checking real shortcuts:
    /// `cargo test pins_for_sample_shortcuts -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn pins_for_sample_shortcuts() {
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        }
        let system = system::Windows {
            shortcut_folder: std::env::temp_dir().join("bloom-pinned-shortcuts"),
        };
        let folders = std::env::var("BLOOM_PIN_SAMPLES").unwrap_or_default();
        let mut shortcuts = Vec::new();
        for folder in folders.split(';').filter(|folder| !folder.is_empty()) {
            let mut pending = vec![(std::path::PathBuf::from(folder), 0)];
            while let Some((folder, depth)) = pending.pop() {
                for entry in std::fs::read_dir(&folder).into_iter().flatten().flatten() {
                    let path = entry.path();
                    if path.is_dir() && depth < 2 {
                        pending.push((path, depth + 1));
                    } else if path
                        .extension()
                        .is_some_and(|extension| extension.eq_ignore_ascii_case("lnk"))
                    {
                        shortcuts.push(path);
                    }
                }
            }
        }
        for path in shortcuts {
            let name = path.file_stem().unwrap().to_string_lossy().into_owned();
            let parsing_name = path.to_string_lossy();
            match pin_for(&system, &parsing_name, &name) {
                Some(pin) => println!("pin: {name} => {} | {:?}", pin.path, pin.executable),
                None => println!("skipped: {name}"),
            }
        }
        for id in std::env::var("BLOOM_PIN_APP_IDS")
            .unwrap_or_default()
            .split(';')
        {
            if !id.is_empty() {
                let pin = pin_for(&system, id, "app");
                println!("app id: {id} => {:?}", pin.map(|pin| pin.path));
            }
        }
    }
}
