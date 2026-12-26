//! Drag and drop onto the dock, as on the Windows taskbar:
//! - a file dragged over a running app's icon brings its window forward, so
//!   the file can be dropped into it;
//! - a file dropped on an app's icon opens with that app;
//! - an app dragged in from Start (or a program or shortcut file) is pinned
//!   where it's dropped.
//!
//! The dock registers its own OLE drop target, as the notch shelf does (see
//! shelf.rs for why wry's can't be relied on), and reports the drag to the
//! dock webview as `dock-drag` events. The webview hit-tests its icons and
//! calls back into the commands here.
use std::cell::{Cell, RefCell};
use std::sync::atomic::Ordering;
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager};
use windows::core::{implement, Ref, BOOL, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, POINT, POINTL};
use windows::Win32::Graphics::Gdi::ScreenToClient;
use windows::Win32::System::Com::{
    CoInitializeEx, CoTaskMemFree, IDataObject, COINIT_APARTMENTTHREADED, DVASPECT_CONTENT,
    FORMATETC, TYMED_HGLOBAL,
};
use windows::Win32::System::DataExchange::RegisterClipboardFormatW;
use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
use windows::Win32::System::Ole::{
    IDropTarget, IDropTarget_Impl, RegisterDragDrop, ReleaseStgMedium, RevokeDragDrop, CF_HDROP,
    DROPEFFECT, DROPEFFECT_COPY, DROPEFFECT_LINK, DROPEFFECT_NONE,
};
use windows::Win32::System::SystemServices::MODIFIERKEYS_FLAGS;
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{
    DragQueryFileW, ILCombine, ILFree, SHGetNameFromIDList, HDROP, SIGDN,
    SIGDN_DESKTOPABSOLUTEPARSING, SIGDN_NORMALDISPLAY,
};
use windows::Win32::UI::WindowsAndMessaging::EnumChildWindows;

use crate::types::AppInfo;

/// Keeps every registered target alive for as long as OLE holds it.
struct TargetStore(#[allow(dead_code)] Vec<IDropTarget>);
unsafe impl Send for TargetStore {}

static DOCK_DROP_TARGETS: Mutex<Option<TargetStore>> = Mutex::new(None);

/// One dragged item: its shell parsing name (a file path, or an app's
/// AppUserModelID for an app dragged from Start) and display name.
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct DraggedItem {
    pub path: String,
    pub name: String,
}

/// Whether a dragged item is an app to pin rather than a file to open: a
/// program, a shortcut, or an Apps folder item (which has no file path).
pub(crate) fn is_app_item(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".exe")
        || lower.ends_with(".lnk")
        || (!path.contains('\\') && !path.contains('/') && !path.trim().is_empty())
}

/// The drop effect a drag gets: pinning links to the app, opening copies the
/// file's path into it, and a drag with nothing usable is refused.
fn effect_for(items: &[DraggedItem]) -> DROPEFFECT {
    if items.is_empty() {
        DROPEFFECT_NONE
    } else if items.iter().all(|item| is_app_item(&item.path)) {
        DROPEFFECT_LINK
    } else {
        DROPEFFECT_COPY
    }
}

unsafe fn shell_names(list: *const ITEMIDLIST) -> Option<DraggedItem> {
    let name = |kind: SIGDN| -> Option<String> {
        let text = SHGetNameFromIDList(list, kind).ok()?;
        let value = text.to_string().ok();
        CoTaskMemFree(Some(text.0 as _));
        value
    };
    Some(DraggedItem {
        path: name(SIGDN_DESKTOPABSOLUTEPARSING)?,
        name: name(SIGDN_NORMALDISPLAY).unwrap_or_default(),
    })
}

/// The items of a "Shell IDList Array": what Start and Explorer offer, and the
/// only form an app from Start's list has.
unsafe fn shell_id_list_items(data: &IDataObject) -> Option<Vec<DraggedItem>> {
    let format_name: Vec<u16> = "Shell IDList Array\0".encode_utf16().collect();
    let format = FORMATETC {
        cfFormat: RegisterClipboardFormatW(PCWSTR(format_name.as_ptr())) as u16,
        ptd: std::ptr::null_mut(),
        dwAspect: DVASPECT_CONTENT.0,
        lindex: -1,
        tymed: TYMED_HGLOBAL.0 as u32,
    };
    let mut medium = data.GetData(&format).ok()?;
    let base = GlobalLock(medium.u.hGlobal) as *const u8;
    let size = GlobalSize(medium.u.hGlobal);
    let items = (!base.is_null())
        .then(|| cida_items(std::slice::from_raw_parts(base, size)))
        .flatten();
    let _ = GlobalUnlock(medium.u.hGlobal);
    ReleaseStgMedium(&mut medium);
    items
}

/// A CIDA: the item count, then count + 1 offsets (the parent folder's list,
/// then each item's list relative to it), each list within the block.
unsafe fn cida_items(block: &[u8]) -> Option<Vec<DraggedItem>> {
    let read_u32 = |at: usize| -> Option<usize> {
        let bytes = block.get(at..at + 4)?;
        Some(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize)
    };
    let count = read_u32(0)?;
    if count == 0 || count > 4096 {
        return None;
    }
    // Copies a list into 2-byte-aligned memory, checking it ends inside the
    // block.
    let list_at = |offset: usize| -> Option<Vec<u16>> {
        let mut end = offset;
        loop {
            let bytes = block.get(end..end + 2)?;
            let size = u16::from_le_bytes([bytes[0], bytes[1]]) as usize;
            if size == 0 {
                break;
            }
            end += size;
        }
        let bytes = block.get(offset..end + 2)?;
        let mut aligned = vec![0u16; bytes.len().div_ceil(2)];
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), aligned.as_mut_ptr() as *mut u8, bytes.len());
        Some(aligned)
    };
    let parent = list_at(read_u32(4)?)?;
    let mut items = Vec::new();
    for index in 0..count {
        let child = list_at(read_u32(8 + index * 4)?)?;
        let absolute = ILCombine(
            Some(parent.as_ptr() as *const ITEMIDLIST),
            Some(child.as_ptr() as *const ITEMIDLIST),
        );
        if absolute.is_null() {
            continue;
        }
        if let Some(item) = shell_names(absolute) {
            items.push(item);
        }
        ILFree(Some(absolute as *const _));
    }
    Some(items)
}

/// Plain dropped files, for sources that offer only CF_HDROP.
unsafe fn file_items(data: &IDataObject) -> Option<Vec<DraggedItem>> {
    let format = FORMATETC {
        cfFormat: CF_HDROP.0,
        ptd: std::ptr::null_mut(),
        dwAspect: DVASPECT_CONTENT.0,
        lindex: -1,
        tymed: TYMED_HGLOBAL.0 as u32,
    };
    let mut medium = data.GetData(&format).ok()?;
    let hdrop = HDROP(medium.u.hGlobal.0 as _);
    let count = DragQueryFileW(hdrop, 0xFFFFFFFF, None);
    let mut items = Vec::with_capacity(count as usize);
    for index in 0..count {
        let length = DragQueryFileW(hdrop, index, None) as usize;
        let mut buffer = vec![0u16; length + 1];
        DragQueryFileW(hdrop, index, Some(&mut buffer));
        let path = String::from_utf16_lossy(&buffer[..length]);
        let name = std::path::Path::new(&path)
            .file_stem()
            .map(|stem| stem.to_string_lossy().into_owned())
            .unwrap_or_default();
        items.push(DraggedItem { path, name });
    }
    ReleaseStgMedium(&mut medium);
    Some(items).filter(|items| !items.is_empty())
}

unsafe fn dragged_items(data: &IDataObject) -> Vec<DraggedItem> {
    shell_id_list_items(data)
        .filter(|items| !items.is_empty())
        .or_else(|| file_items(data))
        .unwrap_or_default()
}

#[implement(IDropTarget)]
struct DockDropTarget {
    app: AppHandle,
    hwnd: HWND,
    effect: Cell<DROPEFFECT>,
    last_point: Cell<(i32, i32)>,
    items: RefCell<Vec<DraggedItem>>,
}

impl DockDropTarget {
    fn client_point(&self, point: &POINTL) -> (i32, i32) {
        let mut point = POINT {
            x: point.x,
            y: point.y,
        };
        unsafe {
            let _ = ScreenToClient(self.hwnd, &mut point);
        }
        (point.x, point.y)
    }

    fn emit(&self, kind: &str, point: Option<(i32, i32)>, items: Option<&[DraggedItem]>) {
        let mut event = serde_json::json!({ "kind": kind });
        if let Some((x, y)) = point {
            event["x"] = x.into();
            event["y"] = y.into();
        }
        if let Some(items) = items {
            event["items"] = serde_json::to_value(items).unwrap_or_default();
        }
        let _ = self.app.emit_to("dock", "dock-drag", event);
    }

    /// The webview sees no pointer events during a system drag, so the dock
    /// counts as hovered while a drag is over it: it stays open and keeps
    /// taking the drag.
    fn set_hovered(&self, hovered: bool) {
        crate::state::DOCK_IS_HOVERED.store(hovered, Ordering::Relaxed);
    }
}

#[allow(non_snake_case)]
impl IDropTarget_Impl for DockDropTarget_Impl {
    fn DragEnter(
        &self,
        data: Ref<'_, IDataObject>,
        _keys: MODIFIERKEYS_FLAGS,
        point: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> windows::core::Result<()> {
        let items = data
            .as_ref()
            .map(|data| unsafe { dragged_items(data) })
            .unwrap_or_default();
        let chosen = effect_for(&items);
        self.effect.set(chosen);
        unsafe { *effect = chosen };
        if chosen != DROPEFFECT_NONE {
            let client = self.client_point(point);
            self.last_point.set(client);
            self.set_hovered(true);
            self.emit("enter", Some(client), Some(&items));
        }
        *self.items.borrow_mut() = items;
        Ok(())
    }

    fn DragOver(
        &self,
        _keys: MODIFIERKEYS_FLAGS,
        point: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> windows::core::Result<()> {
        let chosen = self.effect.get();
        unsafe { *effect = chosen };
        if chosen != DROPEFFECT_NONE {
            let client = self.client_point(point);
            if client != self.last_point.get() {
                self.last_point.set(client);
                self.emit("over", Some(client), None);
            }
        }
        Ok(())
    }

    fn DragLeave(&self) -> windows::core::Result<()> {
        if self.effect.replace(DROPEFFECT_NONE) != DROPEFFECT_NONE {
            self.set_hovered(false);
            self.emit("leave", None, None);
        }
        self.items.borrow_mut().clear();
        Ok(())
    }

    fn Drop(
        &self,
        _data: Ref<'_, IDataObject>,
        _keys: MODIFIERKEYS_FLAGS,
        point: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> windows::core::Result<()> {
        let chosen = self.effect.replace(DROPEFFECT_NONE);
        unsafe { *effect = chosen };
        if chosen != DROPEFFECT_NONE {
            self.set_hovered(false);
            let items = std::mem::take(&mut *self.items.borrow_mut());
            self.emit("drop", Some(self.client_point(point)), Some(&items));
        }
        Ok(())
    }
}

/// (Re)registers the dock's drop target on its window and every current
/// descendant. Safe to call again; it replaces earlier registrations.
pub fn setup(app: &AppHandle) {
    let Some(hwnd) = app
        .get_webview_window("dock")
        .and_then(|window| window.hwnd().ok())
    else {
        return;
    };

    struct Context {
        app: AppHandle,
        top: HWND,
        targets: Vec<IDropTarget>,
    }

    unsafe fn register(hwnd: HWND, context: &mut Context) {
        let target: IDropTarget = DockDropTarget {
            app: context.app.clone(),
            hwnd: context.top,
            effect: Cell::new(DROPEFFECT_NONE),
            last_point: Cell::new((i32::MIN, i32::MIN)),
            items: RefCell::new(Vec::new()),
        }
        .into();
        let _ = RevokeDragDrop(hwnd);
        if RegisterDragDrop(hwnd, &target).is_ok() {
            context.targets.push(target);
        }
    }

    unsafe extern "system" fn child(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let context = &mut *(lparam.0 as *mut Context);
        register(hwnd, context);
        BOOL(1)
    }

    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let mut context = Context {
            app: app.clone(),
            top: hwnd,
            targets: Vec::new(),
        };
        register(hwnd, &mut context);
        let _ = EnumChildWindows(
            Some(hwnd),
            Some(child),
            LPARAM(&mut context as *mut Context as isize),
        );
        if let Ok(mut store) = DOCK_DROP_TARGETS.lock() {
            *store = Some(TargetStore(context.targets));
        }
    }
}

#[tauri::command]
pub fn setup_dock_drop(app: AppHandle) {
    let first = app.clone();
    let _ = app.run_on_main_thread(move || setup(&first));
    // WebView2 can recreate its render child after first paint.
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(tokio::time::Duration::from_millis(1500)).await;
        let late = app.clone();
        let _ = app.run_on_main_thread(move || setup(&late));
    });
}

/// The pins for apps dropped on the dock, in the order dropped. Items that
/// aren't apps, or no longer lead anywhere, are left out.
#[tauri::command]
pub async fn dock_pins_for_dropped(
    app: AppHandle,
    items: Vec<DraggedItem>,
) -> Result<Vec<AppInfo>, String> {
    let shortcut_folder = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?
        .join("pinned shortcuts");
    tauri::async_runtime::spawn_blocking(move || unsafe {
        let initialized = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let pins = crate::taskbar_pins::pins_for_dropped(&shortcut_folder, &items);
        if initialized {
            windows::Win32::System::Com::CoUninitialize();
        }
        pins
    })
    .await
    .map_err(|error| error.to_string())
}

/// Brings a window above the others for a drag hovering its app's icon, as
/// the taskbar does, without minimizing it when it's already in front.
#[tauri::command]
pub async fn raise_window_for_drag(app: AppHandle, hwnd: isize) {
    let bars: Vec<isize> = ["dock", "main"]
        .iter()
        .filter_map(|label| app.get_webview_window(label)?.hwnd().ok())
        .map(|bar| bar.0 as isize)
        .collect();
    let _ = tauri::async_runtime::spawn_blocking(move || unsafe {
        use windows::Win32::UI::WindowsAndMessaging::{
            IsIconic, IsWindow, SetForegroundWindow, SetWindowPos, ShowWindow, HWND_NOTOPMOST,
            HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SW_SHOWNOACTIVATE,
        };
        let hwnd = HWND(hwnd as *mut _);
        if !IsWindow(Some(hwnd)).as_bool() {
            return;
        }
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        }
        // The app doing the drag owns the foreground, so Windows usually
        // refuses to hand it over. Raising the window is what the drop needs:
        // a moment as topmost puts it above every other window.
        if !SetForegroundWindow(hwnd).as_bool() {
            let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
            let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, flags);
            let _ = SetWindowPos(hwnd, Some(HWND_NOTOPMOST), 0, 0, 0, 0, flags);
        }
        // Bloom's own bars stay above it.
        for bar in bars {
            crate::utils::re_assert_topmost(HWND(bar as *mut _));
        }
    })
    .await;
}

/// Opens dropped files with the app of a dock icon: a program gets them as
/// arguments, a shortcut after its own arguments, and a Store app through
/// Windows' file activation.
#[tauri::command]
pub async fn open_files_with_app(app_path: String, files: Vec<String>) -> Result<(), String> {
    if files.is_empty() {
        return Ok(());
    }
    tauri::async_runtime::spawn_blocking(move || unsafe {
        let initialized = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let result = open_files(&app_path, &files);
        if initialized {
            windows::Win32::System::Com::CoUninitialize();
        }
        result
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Quotes each file for a program's command line.
pub(crate) fn file_arguments(files: &[String]) -> String {
    files
        .iter()
        .map(|file| format!("\"{}\"", file.trim_matches('"')))
        .collect::<Vec<_>>()
        .join(" ")
}

unsafe fn open_files(app_path: &str, files: &[String]) -> Result<(), String> {
    let path = app_path.trim().trim_matches('"');
    if path == "bloom-settings" || path == "start" || path.is_empty() {
        return Err("This dock item doesn't open files".into());
    }
    if crate::commands::is_aumid_path(path) {
        let id = path.trim_start_matches("shell:AppsFolder\\");
        if activate_for_files(id, files).is_ok() {
            return Ok(());
        }
        // A classic program's Start entry has an id too; run its program.
        let program = apps_folder_program(id).ok_or("This app doesn't open files")?;
        return run(&program, &file_arguments(files));
    }
    if path.to_ascii_lowercase().ends_with(".lnk") {
        let (target, arguments) =
            crate::utils::resolve_shortcut(path).ok_or("The shortcut can't be read")?;
        let arguments = [arguments.trim().to_string(), file_arguments(files)]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join(" ");
        return run(&target, &arguments);
    }
    let mut program = if path.starts_with('{') {
        crate::tray::resolve_path(path).unwrap_or_else(|| path.to_string())
    } else {
        path.to_string()
    };
    if let Some(moved) = crate::utils::moved_squirrel_exe(&program) {
        program = moved;
    }
    run(&program, &file_arguments(files))
}

unsafe fn run(program: &str, arguments: &str) -> Result<(), String> {
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let wide = |text: &str| -> Vec<u16> { text.encode_utf16().chain(std::iter::once(0)).collect() };
    let (verb, program, arguments) = (wide("open"), wide(program), wide(arguments));
    let result = ShellExecuteW(
        None,
        PCWSTR(verb.as_ptr()),
        PCWSTR(program.as_ptr()),
        PCWSTR(arguments.as_ptr()),
        None,
        SW_SHOWNORMAL,
    );
    if result.0 as usize > 32 {
        Ok(())
    } else {
        Err(format!(
            "Windows couldn't open the files (error {})",
            result.0 as usize
        ))
    }
}

/// Opens files with a packaged app, the way Explorer's "Open with" does.
unsafe fn activate_for_files(app_id: &str, files: &[String]) -> windows::core::Result<()> {
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_LOCAL_SERVER};
    use windows::Win32::UI::Shell::{
        ApplicationActivationManager, IApplicationActivationManager,
        SHCreateShellItemArrayFromIDLists, SHParseDisplayName,
    };
    let mut lists: Vec<*mut ITEMIDLIST> = Vec::new();
    for file in files {
        let wide: Vec<u16> = file.encode_utf16().chain(std::iter::once(0)).collect();
        let mut list = std::ptr::null_mut();
        if SHParseDisplayName(PCWSTR(wide.as_ptr()), None, &mut list, 0, None).is_ok() {
            lists.push(list);
        }
    }
    let result = (|| {
        let pointers: Vec<*const ITEMIDLIST> = lists.iter().map(|list| *list as *const _).collect();
        let items = SHCreateShellItemArrayFromIDLists(&pointers)?;
        let manager: IApplicationActivationManager =
            CoCreateInstance(&ApplicationActivationManager, None, CLSCTX_LOCAL_SERVER)?;
        let id: Vec<u16> = app_id.encode_utf16().chain(std::iter::once(0)).collect();
        let verb: Vec<u16> = "open\0".encode_utf16().collect();
        manager.ActivateForFile(PCWSTR(id.as_ptr()), &items, PCWSTR(verb.as_ptr()))?;
        Ok(())
    })();
    for list in lists {
        CoTaskMemFree(Some(list as *const _));
    }
    result
}

/// The program behind a classic app's Start entry (`Chrome`, a Squirrel
/// app), from the target its Apps folder item names.
unsafe fn apps_folder_program(app_id: &str) -> Option<String> {
    use windows::Win32::Foundation::PROPERTYKEY;
    use windows::Win32::UI::Shell::{IShellItem2, SHCreateItemFromParsingName};
    let name: Vec<u16> = format!("shell:AppsFolder\\{app_id}")
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let item: IShellItem2 = SHCreateItemFromParsingName(PCWSTR(name.as_ptr()), None).ok()?;
    // PKEY_Link_TargetParsingPath
    let key = PROPERTYKEY {
        fmtid: windows::core::GUID::from_u128(0xB9B4B3FC_2B51_4A42_B5D8_324146AFCF25),
        pid: 2,
    };
    let target = item.GetString(&key).ok()?;
    let path = target.to_string().ok();
    CoTaskMemFree(Some(target.0 as _));
    path.filter(|path| std::path::Path::new(path).is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(path: &str) -> DraggedItem {
        DraggedItem {
            path: path.into(),
            name: String::new(),
        }
    }

    #[test]
    fn apps_are_pinned_and_files_are_opened() {
        for app in [
            "C:\\Tools\\tool.EXE",
            "C:\\Start Menu\\Tool.lnk",
            "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App",
            "MSEdge",
        ] {
            assert!(is_app_item(app), "{app}");
        }
        for file in [
            "C:\\Notes\\todo.txt",
            "C:\\Pictures",
            "\\\\server\\share\\a.pdf",
            " ",
        ] {
            assert!(!is_app_item(file), "{file}");
        }
        assert_eq!(effect_for(&[]), DROPEFFECT_NONE);
        assert_eq!(
            effect_for(&[item("C:\\a.exe"), item("MSEdge")]),
            DROPEFFECT_LINK
        );
        // A mix opens with the app under the cursor.
        assert_eq!(
            effect_for(&[item("C:\\a.exe"), item("C:\\b.txt")]),
            DROPEFFECT_COPY
        );
    }

    #[test]
    fn dropped_files_are_quoted_for_the_command_line() {
        assert_eq!(
            file_arguments(&["C:\\My Files\\a b.txt".into(), "\"C:\\c.txt\"".into()]),
            "\"C:\\My Files\\a b.txt\" \"C:\\c.txt\""
        );
    }
}
