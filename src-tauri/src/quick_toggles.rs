//! On/off switches the notch's Command Center can show next to Night light:
//! Windows dark mode, muting every microphone, and keeping the PC awake.

use std::sync::Mutex;
use windows::core::{w, PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HANDLE, LPARAM, WPARAM};
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::Audio::{
    eCapture, IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
};
use windows::Win32::System::Power::{
    PowerCreateRequest, PowerRequestDisplayRequired, PowerRequestSystemRequired, PowerSetRequest,
};
use windows::Win32::System::Registry::{
    RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_DWORD, RRF_RT_REG_DWORD,
};
use windows::Win32::System::SystemServices::POWER_REQUEST_CONTEXT_VERSION;
use windows::Win32::System::Threading::{
    POWER_REQUEST_CONTEXT_SIMPLE_STRING, REASON_CONTEXT, REASON_CONTEXT_0,
};
use windows::Win32::UI::WindowsAndMessaging::{
    SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
};

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

// ── Dark mode ────────────────────────────────────────────────────────────────

const PERSONALIZE: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize");
const APPS_USE_LIGHT: PCWSTR = w!("AppsUseLightTheme");
const SYSTEM_USES_LIGHT: PCWSTR = w!("SystemUsesLightTheme");

fn dark_mode() -> Option<bool> {
    let mut light = 0u32;
    let mut size = std::mem::size_of::<u32>() as u32;
    unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            PERSONALIZE,
            APPS_USE_LIGHT,
            RRF_RT_REG_DWORD,
            None,
            Some((&raw mut light).cast()),
            Some(&mut size),
        )
    }
    .is_ok()
    .then_some(light == 0)
}

fn set_dark_mode_sync(enabled: bool) -> Result<(), String> {
    let light = u32::from(!enabled);
    for value in [APPS_USE_LIGHT, SYSTEM_USES_LIGHT] {
        unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                PERSONALIZE,
                value,
                REG_DWORD.0,
                Some((&raw const light).cast()),
                std::mem::size_of::<u32>() as u32,
            )
        }
        .ok()
        .map_err(|e| e.to_string())?;
    }
    // Apps and the shell repaint when told the colour set changed.
    unsafe {
        SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            WPARAM(0),
            LPARAM(w!("ImmersiveColorSet").as_ptr() as isize),
            SMTO_ABORTIFHUNG,
            100,
            None,
        );
    }
    Ok(())
}

#[tauri::command]
pub async fn get_dark_mode() -> Result<Option<bool>, String> {
    blocking(|| Ok(dark_mode())).await
}

#[tauri::command]
pub async fn set_dark_mode(enabled: bool) -> Result<(), String> {
    blocking(move || set_dark_mode_sync(enabled)).await
}

// ── Microphone mute ──────────────────────────────────────────────────────────

/// Runs `visit` with every active microphone's volume control.
fn with_microphones<T>(
    visit: impl FnOnce(Vec<IAudioEndpointVolume>) -> windows::core::Result<T>,
) -> Result<T, String> {
    let com_initialized = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok();
    let result = (|| unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let devices = enumerator.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE)?;
        let mut microphones = Vec::new();
        for i in 0..devices.GetCount()? {
            microphones.push(devices.Item(i)?.Activate(CLSCTX_ALL, None)?);
        }
        visit(microphones)
    })();
    if com_initialized {
        unsafe { CoUninitialize() };
    }
    result.map_err(|e| e.to_string())
}

/// On while every microphone is muted; `None` without a microphone.
#[tauri::command]
pub async fn get_mic_mute() -> Result<Option<bool>, String> {
    blocking(|| {
        with_microphones(|microphones| {
            let mut all_muted = !microphones.is_empty();
            for microphone in &microphones {
                all_muted &= unsafe { microphone.GetMute() }?.as_bool();
            }
            Ok((!microphones.is_empty()).then_some(all_muted))
        })
    })
    .await
}

#[tauri::command]
pub async fn set_mic_mute(enabled: bool) -> Result<(), String> {
    blocking(move || {
        with_microphones(|microphones| {
            for microphone in &microphones {
                unsafe { microphone.SetMute(enabled, std::ptr::null()) }?;
            }
            Ok(())
        })
    })
    .await
}

// ── Keep awake ───────────────────────────────────────────────────────────────

struct PowerRequest(HANDLE);

// A power request handle isn't tied to the thread that made it.
unsafe impl Send for PowerRequest {}

impl Drop for PowerRequest {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

/// Held while the PC is kept awake. Windows drops it when Bloom exits.
static KEEP_AWAKE: Mutex<Option<PowerRequest>> = Mutex::new(None);

fn request_awake() -> windows::core::Result<PowerRequest> {
    let mut reason: Vec<u16> = "Bloom: Keep awake\0".encode_utf16().collect();
    let context = REASON_CONTEXT {
        Version: POWER_REQUEST_CONTEXT_VERSION,
        Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
        Reason: REASON_CONTEXT_0 {
            SimpleReasonString: PWSTR(reason.as_mut_ptr()),
        },
    };
    unsafe {
        let request = PowerRequest(PowerCreateRequest(&context)?);
        PowerSetRequest(request.0, PowerRequestSystemRequired)?;
        PowerSetRequest(request.0, PowerRequestDisplayRequired)?;
        Ok(request)
    }
}

#[tauri::command]
pub fn get_keep_awake() -> Option<bool> {
    Some(KEEP_AWAKE.lock().is_ok_and(|request| request.is_some()))
}

#[tauri::command]
pub fn set_keep_awake(enabled: bool) -> Result<(), String> {
    let mut request = KEEP_AWAKE.lock().map_err(|e| e.to_string())?;
    if !enabled {
        *request = None;
    } else if request.is_none() {
        *request = Some(request_awake().map_err(|e| e.to_string())?);
    }
    Ok(())
}
