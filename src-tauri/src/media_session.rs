//! Which media session Bloom displays, controls and opens.
//!
//! The Windows transport-controls manager lists sessions in no meaningful
//! order, exposes no session id and no "playing since" time. All it offers per
//! session is the source AppUserModelID and its playback status, so selection
//! is built on those: a session is keyed by its AUMID (plus an ordinal when one
//! app owns several), and [`SessionSelector`] follows what Windows' own current
//! session does: a session that starts playing takes over, and the choice
//! otherwise stays put.

use std::collections::HashMap;

/// One session that could be displayed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessionCandidate {
    /// Identity from [`session_keys`].
    pub key: String,
    pub playing: bool,
    /// Windows' own "current session" (`GetCurrentSession`), preferred when
    /// several sessions are candidates at once.
    pub system_current: bool,
}

/// Identity for each session, in the order given. Windows offers no session id,
/// so a session is its source AUMID; the n-th session of an app that owns
/// several gets `#n` appended. Only apps that own several sessions depend on
/// the order Windows returned them in.
pub fn session_keys(aumids: &[String]) -> Vec<String> {
    let mut seen: HashMap<&str, usize> = HashMap::new();
    aumids
        .iter()
        .map(|aumid| {
            let count = seen.entry(aumid.as_str()).or_insert(0);
            let key = if *count == 0 {
                aumid.clone()
            } else {
                format!("{aumid}#{count}")
            };
            *count += 1;
            key
        })
        .collect()
}

/// Chooses the session to display, following Windows' own current session.
///
/// Call [`update`](Self::update) once per poll with every session that could be
/// shown. Order in the list never matters, and "most recently started" is a
/// poll count, not a clock.
///
/// 1. A session that newly started playing since the last poll (or appeared
///    already playing) takes over. If several did in the same poll, Windows'
///    current session wins, then the lowest key.
/// 2. If none did, the selection is kept, so a reshuffled session list or a
///    second player that keeps playing never causes switching.
/// 3. If the selected session paused or stopped and others are playing, a
///    playing one is chosen: Windows' current session, then the one that
///    started most recently, then the lowest key.
/// 4. With nothing playing, the paused selection is kept while it still exists.
/// 5. With no selection, or one that vanished, a playing session is chosen
///    (Windows' current session first, then the lowest key), then Windows'
///    current session, then the lowest key.
#[derive(Debug, Default)]
pub struct SessionSelector {
    selected: Option<String>,
    /// The poll at which each session now playing started playing.
    playing_since: HashMap<String, u64>,
    polls: u64,
}

impl SessionSelector {
    pub fn update(&mut self, candidates: &[SessionCandidate]) -> Option<String> {
        self.polls += 1;
        let mut since = HashMap::new();
        let mut started: Vec<&SessionCandidate> = Vec::new();
        for c in candidates.iter().filter(|c| c.playing) {
            match self.playing_since.get(&c.key) {
                Some(&at) => {
                    since.insert(c.key.clone(), at);
                }
                None => {
                    since.insert(c.key.clone(), self.polls);
                    started.push(c);
                }
            }
        }
        self.playing_since = since;

        let kept = self
            .selected
            .as_deref()
            .and_then(|key| candidates.iter().find(|c| c.key == key));
        let next = if let Some(c) = started
            .into_iter()
            .min_by_key(|c| (!c.system_current, c.key.clone()))
        {
            Some(c.key.clone())
        } else if let Some(kept) = kept {
            if kept.playing {
                Some(kept.key.clone())
            } else {
                candidates
                    .iter()
                    .filter(|c| c.playing)
                    .min_by_key(|c| {
                        (
                            !c.system_current,
                            std::cmp::Reverse(self.playing_since[&c.key]),
                            c.key.clone(),
                        )
                    })
                    .map(|c| c.key.clone())
                    .or_else(|| Some(kept.key.clone()))
            }
        } else {
            candidates
                .iter()
                .filter(|c| c.playing)
                .min_by_key(|c| (!c.system_current, c.key.clone()))
                .or_else(|| {
                    candidates
                        .iter()
                        .filter(|c| c.system_current)
                        .min_by_key(|c| c.key.clone())
                })
                .or_else(|| candidates.iter().min_by_key(|c| c.key.clone()))
                .map(|c| c.key.clone())
        };
        self.selected = next.clone();
        next
    }
}

/// Whether two AppUserModelIDs name the same app. AUMIDs are case-insensitive.
pub fn aumid_matches(a: &str, b: &str) -> bool {
    let (a, b) = (a.trim(), b.trim());
    !a.is_empty() && a.eq_ignore_ascii_case(b)
}

/// Whether artwork cached from the last emitted media belongs to this session
/// and track. Two apps playing the same title and artist must not share art.
pub fn artwork_cache_matches(
    last_key: Option<&str>,
    last_title: &str,
    last_artist: &str,
    key: &str,
    title: &str,
    artist: &str,
) -> bool {
    last_key == Some(key) && last_title == title && last_artist == artist
}

/// A path as Windows compares it: no quotes or `\\?\\` prefix, backslashes,
/// lowercase.
fn normalize_exe_path(path: &str) -> String {
    let path = path.trim().trim_matches('"').replace('/', "\\");
    let path = path.strip_prefix("\\\\?\\").unwrap_or(&path);
    path.to_lowercase()
}

/// File name of an executable path without `.exe`, lowercase.
fn exe_stem(path: &str) -> Option<String> {
    let name = normalize_exe_path(path)
        .rsplit('\\')
        .next()
        .unwrap_or("")
        .to_string();
    let stem = name.strip_suffix(".exe").unwrap_or(&name).to_string();
    Some(stem).filter(|s| !s.is_empty())
}

/// Whether an executable belongs to the app behind a media session. Used for
/// both window lookup and notification-icon lookup.
///
/// `exe_path` is the process's executable; `process_aumid` its package
/// AppUserModelID, which only packaged processes have.
///
/// - A packaged session (`Family!App`) matches only by that AUMID, never by an
///   executable name guessed from the package.
/// - A session identified by a full path matches that exact executable.
/// - A bare name (`Spotify.exe`, `Chrome`) matches an executable with exactly
///   that name, so `spotify` never matches `SpotifyHelper.exe`.
pub fn source_matches_executable(
    session_aumid: &str,
    exe_path: &str,
    process_aumid: Option<&str>,
) -> bool {
    let id = session_aumid.trim();
    if id.is_empty() {
        return false;
    }
    if process_aumid.is_some_and(|owner| aumid_matches(id, owner)) {
        return true;
    }
    if id.contains('!') {
        return false;
    }
    if id.contains('\\') || id.contains('/') {
        return normalize_exe_path(id) == normalize_exe_path(exe_path);
    }
    let want = id.to_lowercase();
    let want = want.strip_suffix(".exe").unwrap_or(&want);
    !want.is_empty() && exe_stem(exe_path).as_deref() == Some(want)
}

/// The icon to invoke, given the icon keys of every tray app that matched:
/// only when exactly one app matched and it has exactly one icon. Anything
/// ambiguous is refused rather than risk invoking the wrong icon.
pub fn choose_tray_icon<'a>(matches: impl IntoIterator<Item = &'a [String]>) -> Option<String> {
    let mut matches = matches.into_iter();
    let only = matches.next()?;
    if matches.next().is_some() {
        return None;
    }
    match only {
        [key] => Some(key.clone()),
        _ => None,
    }
}

/// How often, and how long, to look for the player's window after invoking its
/// tray icon: 20 checks 100 ms apart, two seconds in all.
pub const TRAY_RESTORE_POLLS: u32 = 20;
pub const TRAY_RESTORE_POLL_INTERVAL: std::time::Duration = std::time::Duration::from_millis(100);

/// The Windows operations [`activate_source`] needs, separated so the order can
/// be tested without a desktop.
pub trait SourceActivator {
    type Window: Copy;
    /// A visible, titled, unowned window of the player.
    fn visible_window(&mut self) -> Option<Self::Window>;
    /// Restores and brings the window to the front; whether that succeeded.
    fn activate(&mut self, window: Self::Window) -> bool;
    /// The player's one live notification icon, if it unambiguously has one.
    fn tray_icon(&mut self) -> Option<String>;
    /// Invokes the icon's default action, as a click on it would.
    fn invoke_tray_icon(&mut self, key: &str) -> bool;
    fn wait(&mut self);
}

/// Brings the player to the front without ever starting it:
///
/// 1. A visible window is activated, and that result is final.
/// 2. Otherwise, for a player hidden in the notification area, its tray icon is
///    invoked so the app restores itself, and its window is awaited for up to
///    `polls` checks. Success means that window appeared and was activated.
pub fn activate_source<A: SourceActivator>(activator: &mut A, polls: u32) -> bool {
    if let Some(window) = activator.visible_window() {
        return activator.activate(window);
    }
    let Some(key) = activator.tray_icon() else {
        return false;
    };
    if !activator.invoke_tray_icon(&key) {
        return false;
    }
    for _ in 0..polls {
        activator.wait();
        if let Some(window) = activator.visible_window() {
            return activator.activate(window);
        }
    }
    false
}

#[cfg(windows)]
pub use win::{read_media_info, session_for_controls};

#[cfg(windows)]
mod win {
    use super::session_keys;
    use crate::types::MediaInfo;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession,
        GlobalSystemMediaTransportControlsSessionManager,
        GlobalSystemMediaTransportControlsSessionMediaProperties,
    };

    /// The session with `key`, resolved afresh so a session that has since
    /// disappeared is never used. Falls back to Windows' current session only
    /// when nothing is selected or the selection is gone.
    pub fn session_for_controls(
        manager: &GlobalSystemMediaTransportControlsSessionManager,
        key: Option<&str>,
    ) -> Option<GlobalSystemMediaTransportControlsSession> {
        if let (Some(key), Ok(sessions)) = (key, manager.GetSessions()) {
            let mut list = Vec::new();
            let mut aumids = Vec::new();
            for i in 0..sessions.Size().unwrap_or(0) {
                if let Ok(session) = sessions.GetAt(i) {
                    aumids.push(
                        session
                            .SourceAppUserModelId()
                            .map(|id| id.to_string())
                            .unwrap_or_default(),
                    );
                    list.push(session);
                }
            }
            let index = session_keys(&aumids).iter().position(|k| k == key);
            if let Some(session) = index.and_then(|i| list.into_iter().nth(i)) {
                return Some(session);
            }
        }
        manager.GetCurrentSession().ok()
    }

    /// Title, artwork and timeline of one session. `cached_art` is the artwork
    /// already read for the same track, which avoids re-reading the thumbnail.
    pub fn read_media_info(
        session: &GlobalSystemMediaTransportControlsSession,
        props: &GlobalSystemMediaTransportControlsSessionMediaProperties,
        title: String,
        is_playing: bool,
        cached_art: Option<Option<String>>,
    ) -> MediaInfo {
        use base64::{engine::general_purpose, Engine as _};
        use windows::Storage::Streams::DataReader;

        let artist = props.Artist().unwrap_or_default().to_string();
        let artwork = match cached_art {
            Some(art) => art.map(|art| vec![art]),
            None => (|| -> Option<Vec<String>> {
                let stream = props.Thumbnail().ok()?.OpenReadAsync().ok()?.join().ok()?;
                let content_type = stream
                    .ContentType()
                    .ok()?
                    .to_string()
                    .split(',')
                    .next()
                    .unwrap_or("image/jpeg")
                    .trim()
                    .to_string();
                let reader = DataReader::CreateDataReader(&stream).ok()?;
                let mut all_bytes = Vec::new();
                let chunk_size = 65536u32;
                loop {
                    let loaded = reader.LoadAsync(chunk_size).ok()?.join().ok()?;
                    if loaded == 0 {
                        break;
                    }
                    let mut chunk = vec![0u8; loaded as usize];
                    reader.ReadBytes(&mut chunk).ok()?;
                    all_bytes.extend_from_slice(&chunk);
                }
                if all_bytes.is_empty() {
                    return None;
                }
                Some(vec![format!(
                    "data:{};base64,{}",
                    content_type,
                    general_purpose::STANDARD.encode(all_bytes)
                )])
            })(),
        };

        let (position_ms, duration_ms, seek_enabled) = {
            let defaults = (0i64, 0i64, false);
            match session.GetTimelineProperties() {
                Ok(timeline) => {
                    let start = timeline
                        .StartTime()
                        .map(|t| t.Duration / 10_000)
                        .unwrap_or(0);
                    let end = timeline.EndTime().map(|t| t.Duration / 10_000).unwrap_or(0);
                    let pos = timeline
                        .Position()
                        .map(|t| t.Duration / 10_000)
                        .unwrap_or(0);
                    let dur = (end - start).max(0);
                    // If duration is 0 but position > 0, some players don't report start/end
                    // but still track position — use position as fallback duration indicator
                    let effective_dur = if dur > 0 { dur } else { 0 };
                    // Check if seeking is supported
                    let seek = session
                        .GetPlaybackInfo()
                        .ok()
                        .and_then(|pi| pi.Controls().ok())
                        .map(|c| c.IsPlaybackPositionEnabled().unwrap_or(false))
                        .unwrap_or(false);
                    (pos, effective_dur, seek)
                }
                Err(_) => defaults,
            }
        };

        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        MediaInfo {
            title,
            artist,
            is_playing,
            has_media: true,
            artwork,
            position_ms,
            duration_ms,
            seek_enabled,
            position_updated_at: now_ms,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(key: &str, playing: bool) -> SessionCandidate {
        SessionCandidate {
            key: key.into(),
            playing,
            system_current: false,
        }
    }

    /// A candidate that Windows reports as its current session.
    fn cur(key: &str, playing: bool) -> SessionCandidate {
        SessionCandidate {
            system_current: true,
            ..s(key, playing)
        }
    }

    fn poll(sel: &mut SessionSelector, c: &[SessionCandidate]) -> Option<String> {
        sel.update(c)
    }

    fn is(got: Option<String>, want: &str) {
        assert_eq!(got.as_deref(), Some(want));
    }

    #[test]
    fn a_single_playing_session_is_selected_and_kept() {
        let mut sel = SessionSelector::default();
        let c = [s("Spotify.exe", true)];
        is(poll(&mut sel, &c), "Spotify.exe");
        is(poll(&mut sel, &c), "Spotify.exe");
    }

    #[test]
    fn a_session_that_starts_playing_takes_over() {
        let mut sel = SessionSelector::default();
        is(
            poll(&mut sel, &[s("Spotify.exe", true), s("Chrome", false)]),
            "Spotify.exe",
        );
        let both = [s("Spotify.exe", true), s("Chrome", true)];
        is(poll(&mut sel, &both), "Chrome");
        // Still playing at the next polls: that is not a new start.
        is(poll(&mut sel, &both), "Chrome");
        is(poll(&mut sel, &both), "Chrome");
    }

    #[test]
    fn pausing_the_new_session_returns_to_the_one_still_playing() {
        let mut sel = SessionSelector::default();
        poll(&mut sel, &[s("Spotify.exe", true), s("Chrome", false)]);
        poll(&mut sel, &[s("Spotify.exe", true), s("Chrome", true)]);
        is(
            poll(&mut sel, &[s("Spotify.exe", true), s("Chrome", false)]),
            "Spotify.exe",
        );
        // And Spotify keeps it from then on.
        is(
            poll(&mut sel, &[s("Spotify.exe", true), s("Chrome", false)]),
            "Spotify.exe",
        );
    }

    #[test]
    fn nothing_new_never_switches_whatever_the_list_order() {
        let mut sel = SessionSelector::default();
        poll(&mut sel, &[s("Spotify.exe", true), s("Chrome", false)]);
        is(
            poll(&mut sel, &[s("Spotify.exe", true), s("Chrome", true)]),
            "Chrome",
        );
        let orders = [
            [s("Spotify.exe", true), s("Chrome", true)],
            [s("Chrome", true), s("Spotify.exe", true)],
        ];
        for n in 0..10 {
            is(poll(&mut sel, &orders[n % 2]), "Chrome");
        }
    }

    #[test]
    fn paused_newcomers_never_take_over() {
        let mut sel = SessionSelector::default();
        let mut c = vec![s("Spotify.exe", true)];
        is(poll(&mut sel, &c), "Spotify.exe");
        for n in 0..5 {
            c.insert(0, s(&format!("App{n}"), false));
            is(poll(&mut sel, &c), "Spotify.exe");
        }
    }

    #[test]
    fn sessions_starting_together_prefer_windows_current_then_the_lowest_key() {
        // Several at the very first poll.
        let mut sel = SessionSelector::default();
        is(
            poll(
                &mut sel,
                &[s("VLC", true), cur("Spotify.exe", true), s("Chrome", true)],
            ),
            "Spotify.exe",
        );
        // Several in one poll while another is selected.
        let mut sel = SessionSelector::default();
        poll(&mut sel, &[s("Spotify.exe", true)]);
        is(
            poll(
                &mut sel,
                &[s("Spotify.exe", true), s("Chrome", true), cur("VLC", true)],
            ),
            "VLC",
        );
        // Without Windows' choice, the lowest key, the same in any order.
        let mut a = SessionSelector::default();
        let mut b = SessionSelector::default();
        let one = [s("VLC", true), s("Chrome", true), s("Spotify.exe", true)];
        let two = [s("Spotify.exe", true), s("VLC", true), s("Chrome", true)];
        is(poll(&mut a, &one), "Chrome");
        is(poll(&mut b, &two), "Chrome");
    }

    #[test]
    fn a_pausing_selection_yields_to_windows_current_then_the_latest_start() {
        let setup = || {
            let mut sel = SessionSelector::default();
            poll(
                &mut sel,
                &[s("Spotify.exe", true), s("Chrome", false), s("VLC", false)],
            );
            poll(
                &mut sel,
                &[s("Spotify.exe", true), s("Chrome", true), s("VLC", false)],
            );
            is(
                poll(
                    &mut sel,
                    &[s("Spotify.exe", true), s("Chrome", true), s("VLC", true)],
                ),
                "VLC",
            );
            sel
        };
        // VLC pauses: of the two still playing, Chrome started more recently.
        let mut sel = setup();
        is(
            poll(
                &mut sel,
                &[s("Spotify.exe", true), s("Chrome", true), s("VLC", false)],
            ),
            "Chrome",
        );
        // Windows' current session outranks recency.
        let mut sel = setup();
        is(
            poll(
                &mut sel,
                &[cur("Spotify.exe", true), s("Chrome", true), s("VLC", false)],
            ),
            "Spotify.exe",
        );
    }

    #[test]
    fn with_everything_paused_the_paused_selection_stays() {
        let mut sel = SessionSelector::default();
        poll(&mut sel, &[s("Spotify.exe", true), s("Chrome", false)]);
        is(
            poll(&mut sel, &[s("Spotify.exe", false), s("Chrome", false)]),
            "Spotify.exe",
        );
        // Neither reordering nor new paused sessions move it.
        is(
            poll(
                &mut sel,
                &[s("VLC", false), s("Chrome", false), s("Spotify.exe", false)],
            ),
            "Spotify.exe",
        );
        // Even when Windows calls another session current.
        is(
            poll(&mut sel, &[cur("Chrome", false), s("Spotify.exe", false)]),
            "Spotify.exe",
        );
    }

    #[test]
    fn a_resuming_session_takes_over() {
        let mut sel = SessionSelector::default();
        poll(&mut sel, &[s("Spotify.exe", true), s("Chrome", false)]);
        is(
            poll(&mut sel, &[s("Spotify.exe", false), s("Chrome", false)]),
            "Spotify.exe",
        );
        is(
            poll(&mut sel, &[s("Spotify.exe", false), s("Chrome", true)]),
            "Chrome",
        );
        // Spotify resumes while Chrome still plays: the resumed one takes over.
        let both = [s("Spotify.exe", true), s("Chrome", true)];
        is(poll(&mut sel, &both), "Spotify.exe");
        is(poll(&mut sel, &both), "Spotify.exe");
    }

    #[test]
    fn a_vanished_selection_falls_back_to_a_playing_session_then_windows_current() {
        // A playing session beats a paused Windows current session.
        let mut sel = SessionSelector::default();
        is(
            poll(
                &mut sel,
                &[cur("Spotify.exe", true), s("Chrome", true), s("VLC", false)],
            ),
            "Spotify.exe",
        );
        is(
            poll(&mut sel, &[cur("VLC", false), s("Chrome", true)]),
            "Chrome",
        );
        // Among playing sessions, Windows' current session wins.
        let mut sel = SessionSelector::default();
        poll(&mut sel, &[s("Spotify.exe", true), s("VLC", false)]);
        is(
            poll(
                &mut sel,
                &[s("Spotify.exe", true), s("Chrome", true), s("VLC", true)],
            ),
            "Chrome",
        );
        is(
            poll(&mut sel, &[s("Spotify.exe", true), cur("VLC", true)]),
            "VLC",
        );
        // With nothing playing, Windows' current session wins.
        let mut sel = SessionSelector::default();
        poll(&mut sel, &[s("Spotify.exe", true), s("VLC", false)]);
        is(
            poll(&mut sel, &[cur("VLC", false), s("Chrome", false)]),
            "VLC",
        );
        // Otherwise any session, by key.
        let mut sel = SessionSelector::default();
        poll(&mut sel, &[s("Spotify.exe", true)]);
        is(
            poll(&mut sel, &[s("VLC", false), s("Chrome", false)]),
            "Chrome",
        );
    }

    #[test]
    fn a_vanished_selection_prefers_a_playing_session_over_a_paused_current() {
        let mut sel = SessionSelector::default();
        is(
            poll(
                &mut sel,
                &[cur("Spotify.exe", true), s("Chrome", true), s("VLC", false)],
            ),
            "Spotify.exe",
        );
        // Spotify vanishes; Chrome is still playing while Windows calls paused VLC current.
        is(
            poll(&mut sel, &[cur("VLC", false), s("Chrome", true)]),
            "Chrome",
        );
    }

    #[test]
    fn no_sessions_is_an_empty_state_that_recovers() {
        let mut sel = SessionSelector::default();
        assert_eq!(poll(&mut sel, &[]), None);
        is(poll(&mut sel, &[s("Spotify.exe", true)]), "Spotify.exe");
        assert_eq!(poll(&mut sel, &[]), None);
        // A session that comes back playing is a fresh start.
        is(
            poll(&mut sel, &[s("Spotify.exe", true), s("Chrome", true)]),
            "Chrome",
        );
    }

    #[test]
    fn two_sessions_of_one_app_keep_distinct_identities() {
        let ids = ["Spotify.exe", "Chrome", "Spotify.exe"].map(String::from);
        let keys = session_keys(&ids);
        assert_eq!(keys, ["Spotify.exe", "Chrome", "Spotify.exe#1"]);
        let mut sel = SessionSelector::default();
        is(
            poll(
                &mut sel,
                &[s(&keys[0], true), s(&keys[1], false), s(&keys[2], false)],
            ),
            "Spotify.exe",
        );
        // The app's second session starts: that one, not the first, is shown.
        let c = [s(&keys[0], true), s(&keys[1], false), s(&keys[2], true)];
        is(poll(&mut sel, &c), "Spotify.exe#1");
        is(poll(&mut sel, &c), "Spotify.exe#1");
        // It pauses and the first session, still playing, is shown again.
        let c = [s(&keys[0], true), s(&keys[1], false), s(&keys[2], false)];
        is(poll(&mut sel, &c), "Spotify.exe");
    }

    #[test]
    fn tray_icons_match_unpackaged_apps_by_exact_executable_name() {
        let exe = r"C:\Users\me\AppData\Roaming\Spotify\Spotify.exe";
        assert!(source_matches_executable("Spotify.exe", exe, None));
        assert!(source_matches_executable(" spotify.EXE ", exe, None));
        assert!(source_matches_executable("Spotify", exe, None));
        assert!(source_matches_executable(
            "MSEdge",
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            None
        ));
        // No partial or prefix matches.
        assert!(!source_matches_executable(
            "Spotify.exe",
            r"C:\x\SpotifyHelper.exe",
            None
        ));
        assert!(!source_matches_executable("Spot", exe, None));
        // A dotted id is not cut at its first dot.
        assert!(!source_matches_executable(
            "Microsoft.Teams",
            r"C:\x\Microsoft.exe",
            None
        ));
    }

    #[test]
    fn tray_icons_match_a_full_path_session_exactly() {
        let id = r"C:\Program Files\VideoLAN\VLC\vlc.exe";
        assert!(source_matches_executable(
            id,
            r"c:/program files/videolan/vlc/VLC.EXE",
            None
        ));
        assert!(source_matches_executable(
            id,
            r"\\?\C:\Program Files\VideoLAN\VLC\vlc.exe",
            None
        ));
        assert!(source_matches_executable(&format!("\"{id}\""), id, None));
        assert!(!source_matches_executable(
            id,
            r"D:\Portable\VLC\vlc.exe",
            None
        ));
    }

    #[test]
    fn packaged_apps_match_only_by_their_process_aumid() {
        let id = "SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify";
        let exe = r"C:\Program Files\WindowsApps\SpotifyAB.SpotifyMusic_1.0_x64__zpdnekdrzrea0\Spotify.exe";
        assert!(source_matches_executable(id, exe, Some(id)));
        assert!(source_matches_executable(
            id,
            exe,
            Some("spotifyab.spotifymusic_zpdnekdrzrea0!SPOTIFY")
        ));
        // Without the owner's AUMID there is no guessing from the executable.
        assert!(!source_matches_executable(id, exe, None));
        assert!(!source_matches_executable(
            id,
            exe,
            Some("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Other")
        ));
    }

    #[test]
    fn unrelated_tray_icons_never_match() {
        assert!(!source_matches_executable(
            "Spotify.exe",
            r"C:\x\Discord.exe",
            None
        ));
        assert!(!source_matches_executable(
            "Spotify.exe",
            r"C:\x\Discord.exe",
            Some("Discord")
        ));
        assert!(!source_matches_executable("", r"C:\x\Spotify.exe", None));
        assert!(!source_matches_executable("Spotify.exe", "", None));
    }

    #[test]
    fn only_one_unambiguous_tray_icon_is_chosen() {
        let one = vec!["key-a".to_string()];
        let two = vec!["key-a".to_string(), "key-b".to_string()];
        let none: Vec<String> = vec![];
        assert_eq!(choose_tray_icon([one.as_slice()]).as_deref(), Some("key-a"));
        assert_eq!(choose_tray_icon(Vec::<&[String]>::new()), None);
        assert_eq!(choose_tray_icon([two.as_slice()]), None);
        assert_eq!(choose_tray_icon([none.as_slice()]), None);
        assert_eq!(choose_tray_icon([one.as_slice(), one.as_slice()]), None);
    }

    /// Scripted desktop: records every call, shows a window `appears_after`
    /// waits after a successful tray invoke (or from the start).
    #[derive(Default)]
    struct Desk {
        visible_at_start: bool,
        icon: Option<&'static str>,
        invoke_ok: bool,
        appears_after: Option<u32>,
        activate_ok: bool,
        invoked: bool,
        waits: u32,
        log: Vec<String>,
    }

    impl SourceActivator for Desk {
        type Window = u8;
        fn visible_window(&mut self) -> Option<u8> {
            self.log.push("find".into());
            let restored =
                self.invoked && self.appears_after.is_some_and(|after| self.waits >= after);
            (self.visible_at_start || restored).then_some(1)
        }
        fn activate(&mut self, _: u8) -> bool {
            self.log.push("activate".into());
            self.activate_ok
        }
        fn tray_icon(&mut self) -> Option<String> {
            self.log.push("tray".into());
            self.icon.map(String::from)
        }
        fn invoke_tray_icon(&mut self, key: &str) -> bool {
            self.log.push(format!("invoke {key}"));
            self.invoked = self.invoke_ok;
            self.invoke_ok
        }
        fn wait(&mut self) {
            self.waits += 1;
        }
    }

    #[test]
    fn a_visible_window_is_activated_and_the_tray_is_never_touched() {
        let mut desk = Desk {
            visible_at_start: true,
            icon: Some("k"),
            activate_ok: true,
            ..Default::default()
        };
        assert!(activate_source(&mut desk, 5));
        assert_eq!(desk.log, ["find", "activate"]);
        // A refused activation stays a failure; it does not fall back to the tray.
        let mut desk = Desk {
            visible_at_start: true,
            icon: Some("k"),
            ..Default::default()
        };
        assert!(!activate_source(&mut desk, 5));
        assert_eq!(desk.log, ["find", "activate"]);
    }

    #[test]
    fn without_a_window_or_tray_icon_nothing_is_invoked() {
        let mut desk = Desk::default();
        assert!(!activate_source(&mut desk, 5));
        assert_eq!(desk.log, ["find", "tray"]);
        assert_eq!(desk.waits, 0);
    }

    #[test]
    fn a_failed_tray_invoke_is_a_failure_without_waiting() {
        let mut desk = Desk {
            icon: Some("k"),
            appears_after: Some(0),
            activate_ok: true,
            ..Default::default()
        };
        assert!(!activate_source(&mut desk, 5));
        assert_eq!(desk.log, ["find", "tray", "invoke k"]);
        assert_eq!(desk.waits, 0);
    }

    #[test]
    fn tray_restoration_succeeds_only_once_the_window_appears_and_activates() {
        let mut desk = Desk {
            icon: Some("k"),
            invoke_ok: true,
            appears_after: Some(3),
            activate_ok: true,
            ..Default::default()
        };
        assert!(activate_source(&mut desk, 5));
        assert_eq!(desk.waits, 3);
        assert_eq!(
            desk.log,
            ["find", "tray", "invoke k", "find", "find", "find", "activate"]
        );
    }

    #[test]
    fn a_tray_icon_that_restores_nothing_fails_after_the_bounded_wait() {
        let mut desk = Desk {
            icon: Some("k"),
            invoke_ok: true,
            activate_ok: true,
            ..Default::default()
        };
        assert!(!activate_source(&mut desk, 5));
        assert_eq!(desk.waits, 5);
        assert!(!desk.log.contains(&"activate".to_string()));
        // It also fails when the window appears only after the wait is over.
        let mut desk = Desk {
            icon: Some("k"),
            invoke_ok: true,
            appears_after: Some(6),
            activate_ok: true,
            ..Default::default()
        };
        assert!(!activate_source(&mut desk, 5));
    }

    #[test]
    fn a_restored_window_that_refuses_activation_is_a_failure() {
        let mut desk = Desk {
            icon: Some("k"),
            invoke_ok: true,
            appears_after: Some(1),
            ..Default::default()
        };
        assert!(!activate_source(&mut desk, 5));
        assert_eq!(desk.log.last().map(String::as_str), Some("activate"));
    }

    #[test]
    fn aumid_comparison() {
        assert!(aumid_matches(
            "SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify",
            "spotifyab.spotifymusic_zpdnekdrzrea0!SPOTIFY "
        ));
        assert!(!aumid_matches("Spotify.exe", "Chrome"));
        assert!(!aumid_matches("", ""));
    }

    #[test]
    fn artwork_cache_is_scoped_to_the_same_session_and_track() {
        assert!(artwork_cache_matches(
            Some("Spotify.exe"),
            "Song",
            "Artist",
            "Spotify.exe",
            "Song",
            "Artist"
        ));
        assert!(!artwork_cache_matches(
            Some("Chrome"),
            "Song",
            "Artist",
            "Spotify.exe",
            "Song",
            "Artist"
        ));
        assert!(!artwork_cache_matches(
            Some("Spotify.exe"),
            "Song",
            "Artist",
            "Spotify.exe",
            "Other",
            "Artist"
        ));
        assert!(!artwork_cache_matches(
            None,
            "Song",
            "Artist",
            "Spotify.exe",
            "Song",
            "Artist"
        ));
    }
}
