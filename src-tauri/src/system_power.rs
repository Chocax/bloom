//! System power actions for the notch's Power view.
//!
//! Lock and sleep use Win32 directly. Restart and shut down go through Windows'
//! own `shutdown.exe` so it handles the shutdown privilege and pending updates;
//! the notch asks for confirmation before invoking either.

use std::os::windows::process::CommandExt;
use std::process::Command;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PowerAction {
    Lock,
    Sleep,
    Restart,
    Shutdown,
}

fn parse_action(action: &str) -> Result<PowerAction, String> {
    match action {
        "lock" => Ok(PowerAction::Lock),
        "sleep" => Ok(PowerAction::Sleep),
        "restart" => Ok(PowerAction::Restart),
        "shutdown" => Ok(PowerAction::Shutdown),
        other => Err(format!("unknown power action: {other}")),
    }
}

fn run_command(program: &str, args: &[&str]) -> Result<(), String> {
    let status = Command::new(program)
        .args(args)
        .creation_flags(CREATE_NO_WINDOW)
        .status()
        .map_err(|e| e.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("{program} exited with {status}"))
    }
}

fn perform(action: PowerAction) -> Result<(), String> {
    match action {
        PowerAction::Lock => unsafe {
            windows::Win32::System::Shutdown::LockWorkStation().map_err(|e| e.to_string())
        },
        PowerAction::Sleep => {
            let ok = unsafe { windows::Win32::System::Power::SetSuspendState(false, false, false) };
            if ok {
                Ok(())
            } else {
                Err("Windows could not put the PC to sleep".into())
            }
        }
        PowerAction::Restart => run_command("shutdown.exe", &["/r", "/t", "0"]),
        PowerAction::Shutdown => run_command("shutdown.exe", &["/s", "/t", "0"]),
    }
}

#[tauri::command]
pub async fn system_power_action(action: String) -> Result<(), String> {
    let parsed = parse_action(&action)?;
    tauri::async_runtime::spawn_blocking(move || perform(parsed))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_known_actions() {
        assert_eq!(parse_action("lock"), Ok(PowerAction::Lock));
        assert_eq!(parse_action("sleep"), Ok(PowerAction::Sleep));
        assert_eq!(parse_action("restart"), Ok(PowerAction::Restart));
        assert_eq!(parse_action("shutdown"), Ok(PowerAction::Shutdown));
    }

    #[test]
    fn rejects_unknown_actions() {
        assert!(parse_action("format").is_err());
        assert!(parse_action("").is_err());
    }
}
