//! Windows Night light for the notch's Command Center.
//!
//! Windows has no public Night light API. Quick Settings keeps the switch in a
//! CloudStore registry value and Windows applies a change to it live. The value
//! is a Bond Compact Binary document, so it is parsed and edited field by
//! field: everything Bloom doesn't own, including fields newer Windows builds
//! add, is written back byte for byte. Fixed byte offsets would not do, because
//! Windows leaves out fields that hold their default.

use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use windows::core::{w, PCWSTR};
use windows::Win32::System::Registry::{
    RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_BINARY, RRF_RT_REG_BINARY,
};

const STATE_KEY: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\CloudStore\\Store\\DefaultAccount\\Current\\default$windows.data.bluelightreduction.bluelightreductionstate\\windows.data.bluelightreduction.bluelightreductionstate");
const DATA_VALUE: PCWSTR = w!("Data");

/// Serializes the read-modify-write cycles of overlapping commands.
static WRITE_LOCK: Mutex<()> = Mutex::new(());

// ── Bond Compact Binary (v1) ─────────────────────────────────────────────────

/// "CB" followed by version 1, little-endian.
const BOND_HEADER: [u8; 4] = [0x43, 0x42, 0x01, 0x00];

const STOP: u8 = 0;
const STOP_BASE: u8 = 1;
const BOOL: u8 = 2;
const UINT8: u8 = 3;
const UINT16: u8 = 4;
const UINT64: u8 = 6;
const FLOAT: u8 = 7;
const DOUBLE: u8 = 8;
const STRING: u8 = 9;
const STRUCT: u8 = 10;
const LIST: u8 = 11;
const SET: u8 = 12;
const MAP: u8 = 13;
const INT8: u8 = 14;
const INT16: u8 = 15;
const INT32: u8 = 16;
const INT64: u8 = 17;
const WSTRING: u8 = 18;

/// Deeper nesting than any Night light document; stops a corrupt value from
/// recursing without end.
const MAX_DEPTH: u8 = 16;

struct Reader<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, pos: 0 }
    }

    fn take(&mut self, len: usize) -> Option<&'a [u8]> {
        let end = self.pos.checked_add(len)?;
        let taken = self.bytes.get(self.pos..end)?;
        self.pos = end;
        Some(taken)
    }

    fn byte(&mut self) -> Option<u8> {
        self.take(1).map(|b| b[0])
    }

    fn varint(&mut self) -> Option<u64> {
        let mut value = 0u64;
        for shift in (0..64).step_by(7) {
            let byte = self.byte()?;
            value |= u64::from(byte & 0x7f) << shift;
            if byte & 0x80 == 0 {
                return Some(value);
            }
        }
        None
    }

    fn length(&mut self) -> Option<usize> {
        usize::try_from(self.varint()?).ok()
    }

    /// The type and id of the next field; the id is 0 for the stop markers.
    fn field_header(&mut self) -> Option<(u8, u16)> {
        let byte = self.byte()?;
        let id = match byte >> 5 {
            6 => u16::from(self.byte()?),
            7 => u16::from_le_bytes(self.take(2)?.try_into().ok()?),
            id => u16::from(id),
        };
        Some((byte & 0x1f, id))
    }

    fn skip(&mut self, kind: u8, depth: u8) -> Option<()> {
        if depth > MAX_DEPTH {
            return None;
        }
        match kind {
            BOOL | UINT8 | INT8 => {
                self.take(1)?;
            }
            UINT16..=UINT64 | INT16..=INT64 => {
                self.varint()?;
            }
            FLOAT => {
                self.take(4)?;
            }
            DOUBLE => {
                self.take(8)?;
            }
            STRING => {
                let len = self.length()?;
                self.take(len)?;
            }
            WSTRING => {
                let len = self.length()?.checked_mul(2)?;
                self.take(len)?;
            }
            STRUCT => loop {
                match self.field_header()? {
                    (STOP, _) => break,
                    (STOP_BASE, _) => {}
                    (kind, _) => self.skip(kind, depth + 1)?,
                }
            },
            LIST | SET => {
                let item = self.byte()?;
                for _ in 0..self.length()? {
                    self.skip(item, depth + 1)?;
                }
            }
            MAP => {
                let (key, value) = (self.byte()?, self.byte()?);
                for _ in 0..self.length()? {
                    self.skip(key, depth + 1)?;
                    self.skip(value, depth + 1)?;
                }
            }
            _ => return None,
        }
        Some(())
    }
}

fn push_varint(out: &mut Vec<u8>, mut value: u64) {
    while value >= 0x80 {
        out.push(value as u8 | 0x80);
        value >>= 7;
    }
    out.push(value as u8);
}

fn varint(value: u64) -> Vec<u8> {
    let mut out = Vec::new();
    push_varint(&mut out, value);
    out
}

fn zigzag(value: i64) -> Vec<u8> {
    varint(((value << 1) ^ (value >> 63)) as u64)
}

#[derive(Clone, Debug)]
struct Field {
    id: u16,
    kind: u8,
    raw: Vec<u8>,
}

/// One struct's fields in id order, with their values still encoded.
#[derive(Clone, Debug)]
struct Fields(Vec<Field>);

impl Fields {
    fn read(reader: &mut Reader) -> Option<Self> {
        let mut fields = Vec::new();
        loop {
            let (kind, id) = reader.field_header()?;
            match kind {
                STOP => return Some(Self(fields)),
                // Inherited structs, which Night light doesn't use.
                STOP_BASE => return None,
                _ => {}
            }
            let start = reader.pos;
            reader.skip(kind, 0)?;
            let raw = reader.bytes[start..reader.pos].to_vec();
            fields.push(Field { id, kind, raw });
        }
    }

    fn parse(bytes: &[u8]) -> Option<Self> {
        Self::read(&mut Reader::new(bytes))
    }

    fn parse_document(bytes: &[u8]) -> Option<Self> {
        Self::parse(bytes.strip_prefix(&BOND_HEADER)?)
    }

    fn encode(&self) -> Vec<u8> {
        let mut out = Vec::new();
        for Field { id, kind, raw } in &self.0 {
            match *id {
                id @ 0..=5 => out.push(kind | (id as u8) << 5),
                id @ 6..=0xff => out.extend([kind | 6 << 5, id as u8]),
                id => {
                    out.push(kind | 7 << 5);
                    out.extend(id.to_le_bytes());
                }
            }
            out.extend_from_slice(raw);
        }
        out.push(STOP);
        out
    }

    fn encode_document(&self) -> Vec<u8> {
        [&BOND_HEADER[..], &self.encode()].concat()
    }

    fn get(&self, id: u16, kind: u8) -> Option<&[u8]> {
        self.0
            .iter()
            .find(|field| field.id == id && field.kind == kind)
            .map(|field| field.raw.as_slice())
    }

    fn unsigned(&self, id: u16, kind: u8) -> Option<u64> {
        Reader::new(self.get(id, kind)?).varint()
    }

    fn set(&mut self, id: u16, kind: u8, raw: Vec<u8>) {
        self.remove(id);
        let at = self.0.partition_point(|field| field.id < id);
        self.0.insert(at, Field { id, kind, raw });
    }

    fn remove(&mut self, id: u16) {
        self.0.retain(|field| field.id != id);
    }
}

// ── CloudStore documents ─────────────────────────────────────────────────────

/// The wrapper CloudStore keeps around each document: its write time and the
/// document itself as a byte list.
struct Envelope {
    root: Fields,
    entry: Fields,
    content: Fields,
    payload: Fields,
}

impl Envelope {
    const ENTRY: u16 = 1;
    const TIMESTAMP: u16 = 0;
    const CONTENT: u16 = 1;
    const DATA: u16 = 1;

    fn parse(bytes: &[u8]) -> Option<Self> {
        let root = Fields::parse_document(bytes)?;
        let entry = Fields::parse(root.get(Self::ENTRY, STRUCT)?)?;
        let content = Fields::parse(entry.get(Self::CONTENT, STRUCT)?)?;
        let mut data = Reader::new(content.get(Self::DATA, LIST)?);
        if data.byte()? != INT8 {
            return None;
        }
        let len = data.length()?;
        let payload = Fields::parse_document(data.take(len)?)?;
        Some(Self {
            root,
            entry,
            content,
            payload,
        })
    }

    /// Windows ignores a document that isn't newer than the one it has, so the
    /// timestamp always moves forward, even for two writes in one second.
    fn encode(mut self, now_secs: u64) -> Option<Vec<u8>> {
        let written = self.entry.unsigned(Self::TIMESTAMP, UINT64)?;
        let timestamp = now_secs.max(written.checked_add(1)?);

        let payload = self.payload.encode_document();
        let mut data = vec![INT8];
        push_varint(&mut data, payload.len() as u64);
        data.extend(payload);

        self.content.set(Self::DATA, LIST, data);
        self.entry.set(Self::CONTENT, STRUCT, self.content.encode());
        self.entry.set(Self::TIMESTAMP, UINT64, varint(timestamp));
        self.root.set(Self::ENTRY, STRUCT, self.entry.encode());
        Some(self.root.encode_document())
    }
}

/// Present (and 0) while Night light is on, absent while it is off.
const STATE_ON: u16 = 0;
/// 1 when the user made the change, absent when the schedule did.
const STATE_BY_USER: u16 = 10;
/// FILETIME of the last change.
const STATE_CHANGED_AT: u16 = 20;
fn is_enabled(state: &Envelope) -> bool {
    state.payload.get(STATE_ON, INT32).is_some()
}

fn with_enabled(mut state: Envelope, enabled: bool, now_secs: u64) -> Option<Vec<u8>> {
    if enabled {
        state.payload.set(STATE_ON, INT32, zigzag(0));
    } else {
        state.payload.remove(STATE_ON);
    }
    state.payload.set(STATE_BY_USER, INT32, zigzag(1));
    let filetime = (now_secs + 11_644_473_600) * 10_000_000;
    state
        .payload
        .set(STATE_CHANGED_AT, UINT64, varint(filetime));
    state.encode(now_secs)
}

// ── Registry ─────────────────────────────────────────────────────────────────

fn read_envelope(key: PCWSTR) -> Option<Envelope> {
    let mut buffer = [0u8; 4096];
    let mut size = buffer.len() as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key,
            DATA_VALUE,
            RRF_RT_REG_BINARY,
            None,
            Some(buffer.as_mut_ptr().cast()),
            Some(&mut size),
        )
    };
    if status.is_err() {
        return None;
    }
    Envelope::parse(buffer.get(..size as usize)?)
}

fn write_data(key: PCWSTR, data: &[u8]) -> Result<(), String> {
    unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            key,
            DATA_VALUE,
            REG_BINARY.0,
            Some(data.as_ptr().cast()),
            data.len() as u32,
        )
    }
    .ok()
    .map_err(|e| e.to_string())
}

fn read_sync() -> Option<bool> {
    read_envelope(STATE_KEY).as_ref().map(is_enabled)
}

fn set_sync(enabled: bool) -> Result<(), String> {
    const UNAVAILABLE: &str = "Night light is not available";
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let state = read_envelope(STATE_KEY).ok_or(UNAVAILABLE)?;
    if is_enabled(&state) == enabled {
        return Ok(());
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_secs();
    let data = with_enabled(state, enabled, now).ok_or(UNAVAILABLE)?;
    write_data(STATE_KEY, &data)
}

/// `None` when Windows has no Night light state to control, such as before it
/// has ever been used on this account.
#[tauri::command]
pub async fn get_night_light() -> Result<Option<bool>, String> {
    tauri::async_runtime::spawn_blocking(read_sync)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_night_light(enabled: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || set_sync(enabled))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    // Captured on Windows 11 23H2 (22631): switched off by the schedule, and
    // the settings document, whose nested structs exercise the parser.
    const STATE_OFF: &str =
        "434201000a0201002a06b48fbcd8062a2b0e1043420100c614caccc9e6bbb7e0ee0100000000";
    const SETTINGS: &str = "434201000a0201002a06b38fbcd8062a2b0e23434201000201ca140e1500ca1e0e0700cf28a823ca320e142e0800ca3c0e062e060000000000";
    // 2026-12-01 18:00:00 UTC, after both captures.
    const NOW: u64 = 1_796_148_000;

    fn bytes(hex: &str) -> Vec<u8> {
        (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
            .collect()
    }

    fn envelope(hex: &str) -> Envelope {
        Envelope::parse(&bytes(hex)).unwrap()
    }

    #[test]
    fn reads_captured_state() {
        assert!(!is_enabled(&envelope(STATE_OFF)));
    }

    #[test]
    fn turning_on_and_off_matches_what_windows_writes() {
        let on = with_enabled(envelope(STATE_OFF), true, NOW).unwrap();
        let parsed = Envelope::parse(&on).unwrap();
        assert!(is_enabled(&parsed));
        // On, changed by the user, then the change time.
        let payload = parsed.payload.encode_document();
        assert!(payload.starts_with(&[0x43, 0x42, 0x01, 0x00, 0x10, 0x00, 0xd0, 0x0a, 0x02, 0xc6]));

        let off = with_enabled(parsed, false, NOW).unwrap();
        let parsed = Envelope::parse(&off).unwrap();
        assert!(!is_enabled(&parsed));
        let payload = parsed.payload.encode_document();
        assert!(payload.starts_with(&[0x43, 0x42, 0x01, 0x00, 0xd0, 0x0a, 0x02, 0xc6, 0x14]));
    }

    #[test]
    fn only_the_timestamp_changes_when_nothing_else_does() {
        for hex in [STATE_OFF, SETTINGS] {
            let before = bytes(hex);
            let after = Envelope::parse(&before).unwrap().encode(NOW).unwrap();
            assert_eq!(after[..10], before[..10]);
            assert_eq!(after[15..], before[15..]);
        }
    }

    #[test]
    fn timestamps_always_move_forward() {
        let first = with_enabled(envelope(STATE_OFF), true, NOW).unwrap();
        let second = with_enabled(Envelope::parse(&first).unwrap(), false, NOW).unwrap();
        let timestamp = |data: &[u8]| {
            let envelope = Envelope::parse(data).unwrap();
            envelope.entry.unsigned(Envelope::TIMESTAMP, UINT64)
        };
        assert_eq!(timestamp(&first), Some(NOW));
        assert_eq!(timestamp(&second), Some(NOW + 1));
    }

    #[test]
    fn field_ids_of_every_width_round_trip() {
        let mut fields = Fields(Vec::new());
        for id in [0, 5, 6, 255, 256, u16::MAX] {
            fields.set(id, UINT64, varint(u64::from(id) << 20));
        }
        let parsed = Fields::parse(&fields.encode()).unwrap();
        for id in [0, 5, 6, 255, 256, u16::MAX] {
            assert_eq!(parsed.unsigned(id, UINT64), Some(u64::from(id) << 20));
        }
    }

    #[test]
    fn truncated_or_foreign_data_is_rejected() {
        let state = bytes(STATE_OFF);
        for len in 0..state.len() {
            assert!(Envelope::parse(&state[..len]).is_none());
        }
        assert!(Envelope::parse(&[0; 32]).is_none());
        // Deeply nested structs must not overflow the stack.
        let nested = [&BOND_HEADER[..], &[STRUCT; 3000]].concat();
        assert!(Envelope::parse(&nested).is_none());
    }
}
