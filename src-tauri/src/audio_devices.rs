//! Sound output and input picker for the notch's Command Center.
//!
//! Lists the active playback and recording endpoints and makes one of them
//! the default. Windows has no public API for changing the default endpoint:
//! the Sound control panel, and every switcher built on it, uses the
//! undocumented `IPolicyConfig` interface, whose layout hasn't changed since
//! Windows 7. It's declared below.
//!
//! A switch sets the console, multimedia and communications roles together,
//! as the Sound settings page does, so calls follow the device too. The
//! system worker re-reads the default output every 2 s, so the volume slider
//! follows a switch without extra wiring.

use serde::Serialize;
use windows::core::{Interface, HSTRING, PCWSTR};
use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
use windows::Win32::Media::Audio::{
    eCapture, eCommunications, eConsole, eMultimedia, eRender, EDataFlow, IMMDevice,
    IMMDeviceEnumerator, IMMEndpoint, MMDeviceEnumerator, PKEY_AudioEndpoint_FormFactor,
    DEVICE_STATE_ACTIVE,
};
use windows::Win32::System::Com::StructuredStorage::{
    PropVariantToStringAlloc, PropVariantToUInt32,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
    COINIT_MULTITHREADED, STGM_READ,
};

// Endpoint form factors (EndpointFormFactor).
const SPEAKERS: u32 = 1;
const HEADPHONES: u32 = 3;
const MICROPHONE: u32 = 4;
const HEADSET: u32 = 5;
const HANDSET: u32 = 6;
const SPDIF: u32 = 8;
const DIGITAL_DISPLAY: u32 = 9;

/// An endpoint the picker can switch to.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct AudioDevice {
    /// The endpoint id Windows uses (`{0.0.0.00000000}.{guid}`).
    pub id: String,
    /// Its name in Windows' Sound settings, e.g. "Speakers (Realtek(R) Audio)".
    pub name: String,
    /// What it looks like, for the row's icon.
    pub kind: &'static str,
    /// Whether Windows uses it now.
    pub is_default: bool,
}

#[derive(Debug, Serialize)]
pub struct AudioDevices {
    pub outputs: Vec<AudioDevice>,
    pub inputs: Vec<AudioDevice>,
}

/// The icon kind for an endpoint's form factor.
pub fn kind_for(form_factor: u32, output: bool) -> &'static str {
    match form_factor {
        HEADPHONES => "headphones",
        HEADSET | HANDSET => "headset",
        DIGITAL_DISPLAY => "display",
        SPDIF => "digital",
        MICROPHONE => "microphone",
        SPEAKERS => "speakers",
        _ if output => "speakers",
        _ => "microphone",
    }
}

/// Alphabetical, so rows stay put when the default changes.
pub fn sort_devices(mut devices: Vec<AudioDevice>) -> Vec<AudioDevice> {
    devices.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.id.cmp(&b.id))
    });
    devices
}

mod policy_config {
    //! `IPolicyConfig`, as the Sound control panel uses it. Only
    //! `SetDefaultEndpoint` is called; the methods before it hold its place in
    //! the vtable, so their order must not change.
    #![allow(dead_code, non_snake_case, clippy::upper_case_acronyms)]

    use std::ffi::c_void;
    use windows::core::{interface, IUnknown, IUnknown_Vtbl, GUID, HRESULT, PCWSTR};
    use windows::Win32::Foundation::PROPERTYKEY;
    use windows::Win32::Media::Audio::ERole;

    pub const CLSID_POLICY_CONFIG: GUID = GUID::from_u128(0x870af99c_171d_4f9e_af0d_e63df40c2bc9);

    #[interface("f8679f50-850a-41cf-9c72-430f290290c8")]
    pub unsafe trait IPolicyConfig: IUnknown {
        fn GetMixFormat(&self, device: PCWSTR, format: *mut *mut c_void) -> HRESULT;
        fn GetDeviceFormat(
            &self,
            device: PCWSTR,
            default: i32,
            format: *mut *mut c_void,
        ) -> HRESULT;
        fn ResetDeviceFormat(&self, device: PCWSTR) -> HRESULT;
        fn SetDeviceFormat(
            &self,
            device: PCWSTR,
            endpoint: *mut c_void,
            mix: *mut c_void,
        ) -> HRESULT;
        fn GetProcessingPeriod(
            &self,
            device: PCWSTR,
            default: i32,
            default_period: *mut i64,
            min_period: *mut i64,
        ) -> HRESULT;
        fn SetProcessingPeriod(&self, device: PCWSTR, period: *mut i64) -> HRESULT;
        fn GetShareMode(&self, device: PCWSTR, mode: *mut c_void) -> HRESULT;
        fn SetShareMode(&self, device: PCWSTR, mode: *mut c_void) -> HRESULT;
        fn GetPropertyValue(
            &self,
            device: PCWSTR,
            store: i32,
            key: *const PROPERTYKEY,
            value: *mut c_void,
        ) -> HRESULT;
        fn SetPropertyValue(
            &self,
            device: PCWSTR,
            store: i32,
            key: *const PROPERTYKEY,
            value: *mut c_void,
        ) -> HRESULT;
        fn SetDefaultEndpoint(&self, device: PCWSTR, role: ERole) -> HRESULT;
        fn SetEndpointVisibility(&self, device: PCWSTR, visible: i32) -> HRESULT;
    }

    /// Makes `device` the default endpoint for `role`.
    pub unsafe fn set_default_endpoint(
        policy: &IPolicyConfig,
        device: PCWSTR,
        role: ERole,
    ) -> windows::core::Result<()> {
        policy.SetDefaultEndpoint(device, role).ok()
    }
}

/// Runs `f` on a blocking thread with COM initialized, and balances it.
async fn with_com<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || unsafe {
        let initialized = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
        let result = f();
        if initialized {
            CoUninitialize();
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

fn enumerator() -> Result<IMMDeviceEnumerator, String> {
    unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string()) }
}

fn device_id(device: &IMMDevice) -> Option<String> {
    unsafe {
        let id = device.GetId().ok()?;
        let result = id.to_string().ok();
        CoTaskMemFree(Some(id.0 as *const _));
        result
    }
}

fn friendly_name(device: &IMMDevice) -> Option<String> {
    unsafe {
        let value = device
            .OpenPropertyStore(STGM_READ)
            .ok()?
            .GetValue(&PKEY_Device_FriendlyName)
            .ok()?;
        let text = PropVariantToStringAlloc(&value).ok()?;
        let result = text.to_string().ok();
        CoTaskMemFree(Some(text.0 as *const _));
        result
    }
}

fn form_factor(device: &IMMDevice) -> u32 {
    unsafe {
        device
            .OpenPropertyStore(STGM_READ)
            .and_then(|store| store.GetValue(&PKEY_AudioEndpoint_FormFactor))
            .and_then(|value| PropVariantToUInt32(&value))
            .unwrap_or(0)
    }
}

fn list_flow(enumerator: &IMMDeviceEnumerator, flow: EDataFlow) -> Vec<AudioDevice> {
    unsafe {
        // Bloom's volume follows the console default, so that's the one shown.
        let default_id = enumerator
            .GetDefaultAudioEndpoint(flow, eConsole)
            .ok()
            .and_then(|d| device_id(&d));
        let Ok(collection) = enumerator.EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE) else {
            return Vec::new();
        };
        let mut devices = Vec::new();
        for i in 0..collection.GetCount().unwrap_or(0) {
            let Ok(device) = collection.Item(i) else {
                continue;
            };
            let Some(id) = device_id(&device) else {
                continue;
            };
            devices.push(AudioDevice {
                is_default: default_id.as_deref() == Some(id.as_str()),
                name: friendly_name(&device).unwrap_or_else(|| id.clone()),
                kind: kind_for(form_factor(&device), flow == eRender),
                id,
            });
        }
        sort_devices(devices)
    }
}

/// The active outputs and inputs, each marked with whether it's the default.
#[tauri::command]
pub async fn list_audio_devices() -> Result<AudioDevices, String> {
    with_com(|| {
        let enumerator = enumerator()?;
        Ok(AudioDevices {
            outputs: list_flow(&enumerator, eRender),
            inputs: list_flow(&enumerator, eCapture),
        })
    })
    .await
}

/// Makes the endpoint `id` the default output or input, for every role.
#[tauri::command]
pub async fn set_default_audio_device(id: String) -> Result<(), String> {
    with_com(move || unsafe {
        // Only an active endpoint Windows knows: the id comes from the webview.
        let device = enumerator()?
            .GetDevice(&HSTRING::from(id.as_str()))
            .map_err(|e| e.to_string())?;
        if device.GetState().map_err(|e| e.to_string())? != DEVICE_STATE_ACTIVE {
            return Err("inactive".into());
        }
        device
            .cast::<IMMEndpoint>()
            .and_then(|e| e.GetDataFlow())
            .map_err(|e| e.to_string())?;

        let policy: policy_config::IPolicyConfig =
            CoCreateInstance(&policy_config::CLSID_POLICY_CONFIG, None, CLSCTX_ALL)
                .map_err(|e| e.to_string())?;
        let wide = HSTRING::from(id.as_str());
        for role in [eConsole, eMultimedia, eCommunications] {
            policy_config::set_default_endpoint(&policy, PCWSTR(wide.as_ptr()), role)
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn device(id: &str, name: &str) -> AudioDevice {
        AudioDevice {
            id: id.into(),
            name: name.into(),
            kind: "speakers",
            is_default: false,
        }
    }

    #[test]
    fn kinds_follow_the_form_factor() {
        assert_eq!(kind_for(HEADPHONES, true), "headphones");
        assert_eq!(kind_for(HEADSET, false), "headset");
        assert_eq!(kind_for(HANDSET, true), "headset");
        assert_eq!(kind_for(DIGITAL_DISPLAY, true), "display");
        assert_eq!(kind_for(SPDIF, true), "digital");
        assert_eq!(kind_for(MICROPHONE, false), "microphone");
        assert_eq!(kind_for(SPEAKERS, true), "speakers");
    }

    #[test]
    fn unknown_form_factors_fall_back_by_direction() {
        assert_eq!(kind_for(0, true), "speakers");
        assert_eq!(kind_for(0, false), "microphone");
        assert_eq!(kind_for(2, true), "speakers");
    }

    #[test]
    fn devices_sort_by_name_ignoring_case_then_id() {
        let sorted = sort_devices(vec![
            device("c", "speakers"),
            device("b", "Headphones"),
            device("a", "Speakers"),
        ]);
        let ids: Vec<&str> = sorted.iter().map(|d| d.id.as_str()).collect();
        assert_eq!(ids, ["b", "a", "c"]);
    }
}
