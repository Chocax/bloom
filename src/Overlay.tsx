import {
	StrictMode,
	useState,
	useEffect,
	useRef,
	useCallback,
	useLayoutEffect,
	useMemo,
	useReducer
} from "react";
import { createRoot } from "react-dom/client";
import { motion, AnimatePresence } from "framer-motion";
import { listen, emit } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { useSettingsSync } from "./hooks/useSettingsSync";
import { useTrailingThrottle } from "./hooks/useTrailingThrottle";
import { getVersion } from "@tauri-apps/api/app";
import { reloadIfMirrorWasStale } from "./hooks/settingsMirror";
import { t, initI18n, resolveLanguage, setLocale, useTranslation } from "./i18n";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { primaryMonitor } from "@tauri-apps/api/window";
import { MixerIcon, SpeakerIcon } from "./icons";
import "./Overlay.css";
import { EdgeSurface } from "./components/EdgeSurface";
import { initTheme } from "./theme";
import { Onboarding } from "./components/Onboarding";
import { createRegionSender, measureElements, onPixelRatioChange } from "./windowRegion";
import {
	asHudSide,
	BRIGHTNESS_POSITION_KEY,
	DEFAULT_BRIGHTNESS_SIDE,
	DEFAULT_VOLUME_SIDE,
	fitHudsToLayout,
	geometryRetryDelay,
	hideHud,
	hidingVolumeClosesMixer,
	HUD_CARD_WIDTH,
	hudDisplay,
	hudHomeZones,
	hudLayout,
	HUDS,
	hoverWanted,
	layoutKeeps,
	hudSlotOffsets,
	nextGeometry,
	NO_GEOMETRY,
	NO_HUDS,
	parseBloomScale,
	sameHuds,
	showHud,
	showingClosesMixer,
	VOLUME_POSITION_KEY,
	type Hud,
	type HudLayout,
	type HudSide,
	type HudVisibility
} from "./hudSide";

// ─── App Volume Mixer ───────────────────────────────────────────────────────

interface AudioSession {
	pid: number;
	name: string;
	process_path: string | null;
	volume: number;
	is_muted: boolean;
}

// Sliders can unmount or lose focus while a drag is in progress. Always drop
// their document listeners so an old slider cannot keep sending changes.
function useMouseSliderDrag(onMove: (clientY: number) => void, onEnd?: () => void) {
	const moveRef = useRef(onMove);
	const endRef = useRef(onEnd);
	const cleanupRef = useRef<(() => void) | null>(null);
	moveRef.current = onMove;
	endRef.current = onEnd;

	useEffect(() => () => cleanupRef.current?.(), []);

	return (clientY: number) => {
		cleanupRef.current?.();
		moveRef.current(clientY);
		const handleMove = (event: MouseEvent) => moveRef.current(event.clientY);
		const cleanup = () => {
			document.removeEventListener("mousemove", handleMove);
			document.removeEventListener("mouseup", cleanup);
			window.removeEventListener("blur", cleanup);
			cleanupRef.current = null;
			endRef.current?.();
		};
		cleanupRef.current = cleanup;
		document.addEventListener("mousemove", handleMove);
		document.addEventListener("mouseup", cleanup);
		window.addEventListener("blur", cleanup);
	};
}

function MixerTile({
	session,
	onVolumeChange,
	onMuteToggle,
	draggingRef
}: {
	session: AudioSession;
	onVolumeChange: (pid: number, volume: number) => void;
	onMuteToggle: (pid: number) => void;
	draggingRef: { current: number | null };
}) {
	useTranslation();
	const [icon, setIcon] = useState<string | null>(null);
	const [showPercentage, setShowPercentage] = useState(false);
	const barRef = useRef<HTMLDivElement>(null);
	const percentageTimeoutRef = useRef<any>(null);
	const lastPercentageRef = useRef<number | null>(null);

	useEffect(() => {
		if (!session.process_path) return;
		let alive = true;
		invoke<string | null>("get_app_icon", {
			path: session.process_path,
			name: session.name,
			hwnd: null
		})
			.then((data) => {
				if (alive) setIcon(data);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [session.process_path, session.name]);

	const percentage = Math.round((session.is_muted ? 0 : session.volume) * 100);

	// Flash the percentage in place of the app logo while its volume changes,
	// matching the main notch's action button.
	useEffect(() => {
		const previous = lastPercentageRef.current;
		lastPercentageRef.current = percentage;
		if (previous === null || previous === percentage) return;
		setShowPercentage(true);
		if (percentageTimeoutRef.current) clearTimeout(percentageTimeoutRef.current);
		percentageTimeoutRef.current = setTimeout(() => setShowPercentage(false), 1200);
		return () => {
			if (percentageTimeoutRef.current) clearTimeout(percentageTimeoutRef.current);
		};
	}, [percentage]);

	const volumeFromY = (clientY: number) => {
		if (!barRef.current) return;
		const rect = barRef.current.getBoundingClientRect();
		const relativeY = rect.bottom - clientY;
		onVolumeChange(session.pid, Math.max(0, Math.min(1, relativeY / rect.height)));
	};
	const startDrag = useMouseSliderDrag(volumeFromY, () => {
		draggingRef.current = null;
	});

	const handleMouseDown = (e: React.MouseEvent) => {
		startDrag(e.clientY);
		draggingRef.current = session.pid;
	};

	return (
		<div className="volume-mixer-tile">
			<div
				ref={barRef}
				className="volume-mixer-bar"
				onMouseDown={handleMouseDown}
				onTouchStart={(e) => volumeFromY(e.touches[0].clientY)}
				title={`${session.name} — ${percentage}%`}
				style={{ cursor: "pointer" }}
			>
				<motion.div
					className="volume-mixer-fill"
					initial={false}
					animate={{ height: `${percentage}%` }}
					transition={{ type: "spring", stiffness: 300, damping: 35 }}
				/>
			</div>
			<button
				className={`volume-mixer-action ${session.is_muted ? "muted" : ""} ${
					showPercentage ? "showing-percent" : ""
				}`}
				onClick={() => onMuteToggle(session.pid)}
				title={session.is_muted ? t("overlay.volume.unmute") : t("overlay.volume.mute")}
			>
				{icon ? (
					<img src={icon} alt="" draggable={false} />
				) : (
					<span className="volume-mixer-action-fallback">
						{session.name.charAt(0).toUpperCase()}
					</span>
				)}
				<span className="volume-mixer-action-pct">{percentage}%</span>
			</button>
		</div>
	);
}

// ─── Volume Notch ───────────────────────────────────────────────────────────

// Mixer panel geometry. The expanded card grows with the number of apps (one
// narrow column each) up to a max, so a single app doesn't open a wide card.
// `MIXER_PANEL_PADDING` must match the horizontal padding on .volume-mixer-list.
const MIXER_COLUMN_WIDTH = 44;
const MIXER_COLUMN_GAP = 4;
const MIXER_PANEL_PADDING = 8;
const MIXER_MAX_COLUMNS = 4;
const MIXER_EMPTY_COLUMNS = 2;
// The widest the mixer panel gets, for the overlay's window region.
const MIXER_MAX_PANEL_WIDTH =
	MIXER_PANEL_PADDING * 2 +
	MIXER_MAX_COLUMNS * MIXER_COLUMN_WIDTH +
	(MIXER_MAX_COLUMNS - 1) * MIXER_COLUMN_GAP;

// Last fetched session list, so reopening the mixer renders at the right width
// immediately instead of growing out of the empty-state width.
let lastKnownSessions: AudioSession[] = [];

function VolumeNotch({
	volume,
	isMuted,
	onVolumeChange,
	mixerExpanded,
	onMixerExpandedChange,
	side,
	offset
}: {
	volume: number;
	isMuted: boolean;
	onVolumeChange: (vol: number) => void;
	mixerExpanded: boolean;
	onMixerExpandedChange: (expanded: boolean) => void;
	/** The screen edge the card hangs from; the mixer opens away from it. */
	side: HudSide;
	/** Its slot's offset from the vertical centre (`hudSlotOffsets`). */
	offset: number;
}) {
	useTranslation();
	// Horizontal motion towards the edge the card hangs from.
	const towardEdge = side === "left" ? -1 : 1;
	const percentage = Math.round(volume * 100);
	const barRef = useRef<HTMLDivElement>(null);
	const shellRef = useRef<HTMLDivElement>(null);
	const draggingRef = useRef<number | null>(null);

	const [sessions, setSessions] = useState<AudioSession[]>(lastKnownSessions);
	const [sessionsLoaded, setSessionsLoaded] = useState(false);
	const [sessionsError, setSessionsError] = useState(false);
	const [showPercentage, setShowPercentage] = useState(false);
	const percentageTimeoutRef = useRef<any>(null);

	// Panel width follows the app count (empty state keeps room for the message).
	const mixerColumns =
		sessions.length === 0 ? MIXER_EMPTY_COLUMNS : Math.min(sessions.length, MIXER_MAX_COLUMNS);
	const mixerPanelWidth =
		MIXER_PANEL_PADDING * 2 +
		mixerColumns * MIXER_COLUMN_WIDTH +
		(mixerColumns - 1) * MIXER_COLUMN_GAP;

	// Flash the percentage in place of the icon whenever the volume changes.
	useEffect(() => {
		setShowPercentage(true);
		if (percentageTimeoutRef.current) clearTimeout(percentageTimeoutRef.current);
		percentageTimeoutRef.current = setTimeout(() => setShowPercentage(false), 1200);
		return () => {
			if (percentageTimeoutRef.current) clearTimeout(percentageTimeoutRef.current);
		};
	}, [volume]);

	// A slider drag can end anywhere (including outside the panel); clear the
	// drag marker globally so the polling refresh stops preserving its local value.
	useEffect(() => {
		const clearDrag = () => {
			draggingRef.current = null;
		};
		window.addEventListener("pointerup", clearDrag);
		window.addEventListener("pointercancel", clearDrag);
		return () => {
			window.removeEventListener("pointerup", clearDrag);
			window.removeEventListener("pointercancel", clearDrag);
		};
	}, []);

	const refreshSessions = useCallback(() => {
		invoke<AudioSession[]>("get_audio_sessions")
			.then((list) => {
				lastKnownSessions = list;
				setSessions((prev) => {
					const prevByPid = new Map(prev.map((s) => [s.pid, s]));
					return list.map((session) => {
						if (draggingRef.current === session.pid) {
							const local = prevByPid.get(session.pid);
							if (local) {
								return { ...session, volume: local.volume, is_muted: local.is_muted };
							}
						}
						return session;
					});
				});
				setSessionsLoaded(true);
				setSessionsError(false);
			})
			.catch(() => {
				setSessionsLoaded(true);
				setSessionsError(true);
			});
	}, []);

	useEffect(() => {
		if (!mixerExpanded) return;
		refreshSessions();
		const interval = setInterval(refreshSessions, 2000);
		return () => clearInterval(interval);
	}, [mixerExpanded, refreshSessions]);

	// Report the shell bounds (notch + expanded panel) so the mouse hook keeps
	// the whole card clickable and closes it as soon as the cursor leaves.
	const expandedRef = useRef(mixerExpanded);
	useEffect(() => {
		expandedRef.current = mixerExpanded;
	}, [mixerExpanded]);

	const reportPanelBounds = useCallback(() => {
		if (!expandedRef.current) return;
		const el = shellRef.current;
		if (!el) return;
		const rect = el.getBoundingClientRect();
		invoke("set_volume_mixer_rect", {
			x: rect.x,
			y: rect.y,
			width: rect.width,
			height: rect.height,
			scale: window.devicePixelRatio
		}).catch(() => {});
	}, []);

	useLayoutEffect(() => {
		if (!mixerExpanded) return;
		reportPanelBounds();
		const el = shellRef.current;
		const observer = el ? new ResizeObserver(reportPanelBounds) : null;
		if (el && observer) observer.observe(el);
		return () => {
			observer?.disconnect();
			invoke("clear_volume_mixer_rect").catch(() => {});
		};
	}, [mixerExpanded, reportPanelBounds]);

	// Moving the HUD to the other edge or slot doesn't resize the card, so
	// report the open card's new bounds here (a no-op while the mixer is closed).
	useLayoutEffect(() => {
		reportPanelBounds();
	}, [side, offset, reportPanelBounds]);

	// Slider drags fire many times per second. Coalesce into one backend call
	// per ~60ms and always flush the final value, so releasing quickly doesn't
	// leave the backend (and the next poll) snapped back to a stale volume.
	const pendingAppVolumes = useRef<Map<number, number>>(new Map());
	const appVolumeFlushRef = useRef<any>(null);

	const flushAppVolumes = useCallback(() => {
		appVolumeFlushRef.current = null;
		const pending = pendingAppVolumes.current;
		pendingAppVolumes.current = new Map();
		pending.forEach((volume, pid) => {
			invoke("set_app_volume", { pid, volume }).catch(() => {});
		});
	}, []);

	const handleAppVolumeChange = useCallback(
		(pid: number, newVol: number) => {
			setSessions((prev) =>
				prev.map((s) =>
					s.pid === pid ? { ...s, volume: newVol, is_muted: newVol === 0 ? s.is_muted : false } : s
				)
			);
			pendingAppVolumes.current.set(pid, newVol);
			if (appVolumeFlushRef.current === null) {
				appVolumeFlushRef.current = setTimeout(flushAppVolumes, 60);
			}
		},
		[flushAppVolumes]
	);

	// Send anything still queued when the panel goes away.
	useEffect(
		() => () => {
			if (appVolumeFlushRef.current !== null) {
				clearTimeout(appVolumeFlushRef.current);
				flushAppVolumes();
			}
		},
		[flushAppVolumes]
	);

	const handleAppMuteToggle = useCallback(
		(pid: number) => {
			const session = sessions.find((s) => s.pid === pid);
			const muted = !(session?.is_muted ?? false);
			setSessions((prev) => prev.map((s) => (s.pid === pid ? { ...s, is_muted: muted } : s)));
			invoke("set_app_mute", { pid, muted }).catch(() => {});
		},
		[sessions]
	);

	const handleBarInteraction = (e: React.MouseEvent | React.TouchEvent) => {
		if (!barRef.current) return;
		const rect = barRef.current.getBoundingClientRect();
		const clientY = "touches" in e ? e.touches[0].clientY : e.clientY;
		const relativeY = rect.bottom - clientY;
		const newVolume = Math.max(0, Math.min(1, relativeY / rect.height));
		onVolumeChange(newVolume);
	};

	const startDrag = useMouseSliderDrag((clientY) => {
		if (!barRef.current) return;
		const rect = barRef.current.getBoundingClientRect();
		const relativeY = rect.bottom - clientY;
		const newVolume = Math.max(0, Math.min(1, relativeY / rect.height));
		onVolumeChange(newVolume);
	});
	const handleMouseDown = (e: React.MouseEvent) => {
		startDrag(e.clientY);
	};

	return (
		<motion.div
			className={`volume-notch-wrapper${side === "right" ? " volume-notch-wrapper--right" : ""}`}
			// The slot offset is a margin, so it moves the card without touching
			// the transforms animated below.
			style={{ transformOrigin: `${side} center`, marginTop: offset }}
			initial={{ scaleX: 0, scaleY: 0.5, opacity: 0, filter: "blur(12px)", y: "-50%" }}
			animate={{ scaleX: 1, scaleY: 1, opacity: 1, filter: "blur(0px)", y: "-50%" }}
			exit={
				mixerExpanded
					? {
							// Retract the expanded card as one surface. Scaling X would
							// squash the app list into the edge.
							x: 64 * towardEdge,
							opacity: 0,
							filter: "blur(8px)",
							y: "-50%",
							transition: { duration: 0.22, ease: [0.32, 0.72, 0, 1] }
						}
					: {
							scaleX: 0,
							scaleY: 0.8,
							opacity: 0,
							filter: "blur(12px)",
							y: "-50%",
							transition: { duration: 0.2, ease: [0.32, 0.72, 0, 1] }
						}
			}
			transition={{ type: "spring", stiffness: 450, damping: 25, mass: 0.7 }}
		>
			<EdgeSurface edge={side} />
			<motion.div
				ref={shellRef}
				className="volume-notch"
				animate={{ width: mixerExpanded ? 42 + mixerPanelWidth : 42 }}
				transition={{ type: "spring", bounce: 0, duration: 0.35 }}
				onAnimationComplete={reportPanelBounds}
			>
				<motion.div
					className="volume-notch-content-group"
					initial={{ opacity: 0, x: 10 * towardEdge }}
					animate={{ opacity: 1, x: 0 }}
					exit={{ opacity: 0, x: 5 * towardEdge, transition: { duration: 0.15 } }}
					transition={{ delay: 0.05, duration: 0.2, ease: "easeOut" }}
				>
					<div
						ref={barRef}
						className="volume-notch-bar"
						onMouseDown={handleMouseDown}
						onTouchStart={handleBarInteraction}
						style={{ cursor: "pointer" }}
					>
						<motion.div
							className="volume-notch-fill"
							initial={false}
							animate={{ height: isMuted ? "0%" : `${percentage}%` }}
							transition={{ type: "spring", stiffness: 300, damping: 35 }}
						/>
					</div>
					<button
						className={`volume-notch-action ${mixerExpanded ? "active" : ""} ${
							showPercentage ? "showing-percent" : ""
						}`}
						onClick={(e) => {
							e.stopPropagation();
							onMixerExpandedChange(!mixerExpanded);
						}}
						title={t("overlay.volume.mixer")}
					>
						<span className="volume-notch-action-icon">
							<SpeakerIcon size={16} muted={isMuted} />
						</span>
						<span className="volume-notch-action-mixer">
							<MixerIcon size={16} />
						</span>
						<span className="volume-notch-action-percent">{isMuted ? "0%" : `${percentage}%`}</span>
					</button>
				</motion.div>

				<AnimatePresence>
					{mixerExpanded && (
						<motion.div
							className="volume-mixer-panel"
							style={{ width: mixerPanelWidth }}
							initial={{ opacity: 0 }}
							animate={{ opacity: 1 }}
							exit={{
								opacity: 0,
								x: 18 * towardEdge,
								transition: {
									x: { duration: 0.28, ease: [0.32, 0.72, 0, 1] },
									opacity: { duration: 0.18, delay: 0.1 }
								}
							}}
						>
							<div
								className="volume-mixer-list"
								style={{ gridTemplateColumns: `repeat(${mixerColumns}, 1fr)` }}
							>
								{sessions.length === 0 ? (
									<div className="volume-mixer-empty">
										{!sessionsLoaded
											? t("overlay.volume.loading")
											: sessionsError
												? t("overlay.volume.sessionsError")
												: t("overlay.volume.noApps")}
									</div>
								) : (
									sessions.map((session) => (
										<MixerTile
											key={session.pid}
											session={session}
											onVolumeChange={handleAppVolumeChange}
											onMuteToggle={handleAppMuteToggle}
											draggingRef={draggingRef}
										/>
									))
								)}
							</div>
						</motion.div>
					)}
				</AnimatePresence>
			</motion.div>
		</motion.div>
	);
}

// ─── Brightness Notch ───────────────────────────────────────────────────────

const SunIcon = ({ brightness }: { brightness: number }) => (
	<motion.div
		className="brightness-icon-container"
		animate={{ rotate: (brightness / 100) * 180 }}
		transition={{ type: "spring", stiffness: 200, damping: 25 }}
	>
		<svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
			<circle cx="12" cy="12" r="5" stroke="currentColor" strokeWidth="2.5" />
			<path
				d="M12 2V4M12 20V22M4.93 4.93L6.34 6.34M17.66 17.66L19.07 19.07M2 12H4M20 12H22M4.93 19.07L6.34 17.66M17.66 6.34L19.07 4.93"
				stroke="currentColor"
				strokeWidth="2.5"
				strokeLinecap="round"
			/>
		</svg>
	</motion.div>
);

function BrightnessNotch({
	brightness,
	onBrightnessChange,
	side,
	offset
}: {
	brightness: number;
	onBrightnessChange: (val: number) => void;
	/** The screen edge the card hangs from. */
	side: HudSide;
	/** Its slot's offset from the vertical centre (`hudSlotOffsets`). */
	offset: number;
}) {
	// Horizontal motion towards the edge the card hangs from.
	const towardEdge = side === "left" ? -1 : 1;
	const barRef = useRef<HTMLDivElement>(null);

	const handleBarInteraction = (e: React.MouseEvent | React.TouchEvent) => {
		if (!barRef.current) return;
		const rect = barRef.current.getBoundingClientRect();
		const clientY = "touches" in e ? e.touches[0].clientY : e.clientY;
		const relativeY = rect.bottom - clientY;
		const newBrightness = Math.max(0, Math.min(100, (relativeY / rect.height) * 100));
		onBrightnessChange(newBrightness);
	};

	const startDrag = useMouseSliderDrag((clientY) => {
		if (!barRef.current) return;
		const rect = barRef.current.getBoundingClientRect();
		const relativeY = rect.bottom - clientY;
		const newBrightness = Math.max(0, Math.min(100, (relativeY / rect.height) * 100));
		onBrightnessChange(newBrightness);
	});
	const handleMouseDown = (e: React.MouseEvent) => {
		startDrag(e.clientY);
	};

	return (
		<motion.div
			className={`brightness-notch-wrapper${side === "left" ? " brightness-notch-wrapper--left" : ""}`}
			// The slot offset is a margin, so it moves the card without touching
			// the transforms animated below.
			style={{ transformOrigin: `${side} center`, marginTop: offset }}
			initial={{ scaleX: 0, scaleY: 0.5, opacity: 0, filter: "blur(12px)", y: "-50%" }}
			animate={{ scaleX: 1, scaleY: 1, opacity: 1, filter: "blur(0px)", y: "-50%" }}
			exit={{
				scaleX: 0,
				scaleY: 0.8,
				opacity: 0,
				filter: "blur(12px)",
				y: "-50%",
				transition: { duration: 0.2, ease: [0.32, 0.72, 0, 1] }
			}}
			transition={{ type: "spring", stiffness: 450, damping: 25, mass: 0.7 }}
		>
			<div className="brightness-notch">
				<EdgeSurface edge={side} />
				<motion.div
					className="brightness-notch-content-group"
					initial={{ opacity: 0, x: 10 * towardEdge }}
					animate={{ opacity: 1, x: 0 }}
					exit={{ opacity: 0, x: 5 * towardEdge, transition: { duration: 0.15 } }}
					transition={{ delay: 0.05, duration: 0.2, ease: "easeOut" }}
				>
					<div
						ref={barRef}
						className="brightness-notch-bar"
						onMouseDown={handleMouseDown}
						onTouchStart={handleBarInteraction}
						style={{ cursor: "pointer" }}
					>
						<motion.div
							className="brightness-notch-fill"
							initial={false}
							animate={{ height: `${brightness}%` }}
							transition={{ type: "spring", stiffness: 300, damping: 35 }}
						/>
					</div>
					<div className="brightness-notch-icon">
						<SunIcon brightness={brightness} />
					</div>
				</motion.div>
			</div>
		</motion.div>
	);
}

// ─── Main Overlay Component ─────────────────────────────────────────────────

function OverlayApp() {
	useTranslation();

	useEffect(() => {
		return initTheme();
	}, []);

	// Splash, update and onboarding each take over the overlay; "hud" is the
	// normal screen, where the volume and brightness HUDs come and go.
	type Screen = "hud" | "splash" | "updating" | "onboarding";
	const [screen, setScreen] = useState<Screen>("hud");
	// Which HUDs are on screen. Each shows and hides on its own (see
	// `showHud`). `hudsRef` changes with the state, in `applyHuds`, so an
	// event right behind another sees its change.
	const [huds, setHuds] = useState<HudVisibility>(NO_HUDS);
	const hudsRef = useRef<HudVisibility>(NO_HUDS);
	// The HUD shown last: the one that stays if the HUDs move to opposite
	// edges while both are on screen.
	const lastShownHudRef = useRef<Hud>("volume");
	// The mouse hook's edge hovers under way: started and not yet ended,
	// whether or not they showed their HUD (see `hoverWanted`).
	const hoveredRef = useRef<HudVisibility>(NO_HUDS);
	const [updateStatus, setUpdateStatus] = useState<string>("checking");
	const [updateProgress, setUpdateProgress] = useState(0);

	// Volume state
	const [volume, setVolume] = useState(0.5);
	const [isMuted, setIsMuted] = useState(false);
	const [mixerExpanded, setMixerExpanded] = useState(false);
	const [volumeOverlayEnabled, setVolumeOverlayEnabled] = useState(
		() => localStorage.getItem("bloom-volume-overlay-enabled") !== "false"
	);

	// Brightness state
	const [brightness, setBrightness] = useState(50);
	const [brightnessOverlayEnabled, setBrightnessOverlayEnabled] = useState(
		() => localStorage.getItem("bloom-brightness-overlay-enabled") !== "false"
	);
	// Edge hover settings are applied by the mouse hook, which only starts a
	// hover for a HUD that can claim its edge (see the edge hover listeners).

	// The screen edge each HUD hangs from.
	const [volumeSide, setVolumeSide] = useState<HudSide>(() =>
		asHudSide(localStorage.getItem(VOLUME_POSITION_KEY), DEFAULT_VOLUME_SIDE)
	);
	const [brightnessSide, setBrightnessSide] = useState<HudSide>(() =>
		asHudSide(localStorage.getItem(BRIGHTNESS_POSITION_KEY), DEFAULT_BRIGHTNESS_SIDE)
	);
	// The layout (see `hudLayout`), for the event listeners, which outlive a
	// render; set where the layout is worked out, from the monitor geometry.
	const layoutRef = useRef<HudLayout>("opposite");

	// Shared state
	// `bloom-scale` exactly as the mouse hook reads it (see `parseBloomScale`),
	// so the HUDs are drawn and stacked where they are hit-tested.
	const [scale, setScale] = useState(() =>
		parseBloomScale(localStorage.getItem("bloom-scale") ?? undefined)
	);
	// Each HUD's own hide timer.
	const hideTimersRef = useRef<Record<Hud, ReturnType<typeof setTimeout> | null>>({
		volume: null,
		brightness: null
	});
	const hideWindowTimeoutRef = useRef<any>(null);
	const splashActiveRef = useRef(false);
	const mixerExpandedRef = useRef(false);
	const onboardingActiveRef = useRef(false);
	const onboardingPendingRef = useRef(false);
	const splashCompletionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

	// ── HUD Visibility ──
	const clearHideTimer = useCallback((hud: Hud) => {
		const timer = hideTimersRef.current[hud];
		if (timer !== null) clearTimeout(timer);
		hideTimersRef.current[hud] = null;
	}, []);

	const collapseMixer = useCallback(() => {
		mixerExpandedRef.current = false;
		setMixerExpanded(false);
	}, []);

	// The only writer of HUD visibility. A HUD that goes away drops its hide
	// timer, so a timer left over from before can't hide it once it is back.
	// Centred on a shared edge, a volume HUD going away closes its mixer at
	// once, so it can't spread over the brightness HUD taking its place.
	const applyHuds = useCallback(
		(next: HudVisibility) => {
			const previous = hudsRef.current;
			if (sameHuds(previous, next)) return;
			if (hidingVolumeClosesMixer(previous, next, layoutRef.current, mixerExpandedRef.current)) {
				collapseMixer();
			}
			for (const hud of HUDS) {
				if (previous[hud] && !next[hud]) clearHideTimer(hud);
			}
			hudsRef.current = next;
			setHuds(next);
		},
		[clearHideTimer, collapseMixer]
	);

	const showHudNow = useCallback(
		(hud: Hud) => {
			// Volume back while its exit with the mixer open still runs: the
			// exit is cancelled, so its collapse never comes. Close the mixer
			// now, or it would pin the returning HUD with no timer to hide it.
			if (showingClosesMixer(hudsRef.current, hud, mixerExpandedRef.current)) collapseMixer();
			lastShownHudRef.current = hud;
			applyHuds(showHud(hudsRef.current, hud, layoutRef.current));
		},
		[applyHuds, collapseMixer]
	);

	const hideHudNow = useCallback(
		(hud: Hud) => applyHuds(hideHud(hudsRef.current, hud)),
		[applyHuds]
	);

	// For the screens that take over the overlay.
	const hideAllHuds = useCallback(() => {
		for (const hud of HUDS) clearHideTimer(hud);
		applyHuds(NO_HUDS);
	}, [applyHuds, clearHideTimer]);

	const scheduleHide = useCallback(
		(hud: Hud, delay: number) => {
			clearHideTimer(hud);
			hideTimersRef.current[hud] = setTimeout(() => {
				hideTimersRef.current[hud] = null;
				if (!splashActiveRef.current) hideHudNow(hud);
			}, delay);
		},
		[clearHideTimer, hideHudNow]
	);

	// Keep the volume HUD pinned while the mixer panel is open: it closes on
	// mouse leave via the edge-hover timeout instead, so a timer that is
	// already running is left alone.
	const resetVolumeHide = useCallback(() => {
		if (mixerExpandedRef.current) return;
		scheduleHide("volume", 2000);
	}, [scheduleHide]);

	const resetBrightnessHide = useCallback(() => {
		scheduleHide("brightness", 2000);
	}, [scheduleHide]);

	const beginOnboarding = useCallback(async () => {
		if (onboardingActiveRef.current) return;
		onboardingActiveRef.current = true;
		splashActiveRef.current = true;
		hideAllHuds();
		if (hideWindowTimeoutRef.current) clearTimeout(hideWindowTimeoutRef.current);
		setScreen("onboarding");
		try {
			await invoke("set_onboarding_active", { active: true });
		} catch (error) {
			console.error("Could not open onboarding", error);
			await invoke("set_onboarding_active", { active: false }).catch(console.error);
			onboardingActiveRef.current = false;
			splashActiveRef.current = false;
			setScreen("hud");
		}
	}, [hideAllHuds]);

	const finishOnboarding = useCallback(async () => {
		await invoke("complete_onboarding");
		try {
			await invoke("set_onboarding_active", { active: false }).catch(console.error);
		} finally {
			onboardingActiveRef.current = false;
			splashActiveRef.current = false;
			setScreen("hud");
		}
	}, []);

	useEffect(() => {
		const unlisten = listen("open-onboarding", () => {
			void beginOnboarding();
		});
		return () => {
			void unlisten.then((stop) => stop());
		};
	}, [beginOnboarding]);

	// Load scale from settings
	useEffect(() => {
		invoke("load_settings")
			.then(async (settings: any) => {
				if (await reloadIfMirrorWasStale(settings)) return;
				setLocale(resolveLanguage(settings?.["bloom-language"] ?? null));
				// A missing or unreadable value means 1.0 to the mouse hook too.
				if (settings) setScale(parseBloomScale(settings["bloom-scale"]));
				if (settings && settings["bloom-brightness-overlay-enabled"] !== undefined) {
					setBrightnessOverlayEnabled(settings["bloom-brightness-overlay-enabled"] === "true");
				}
				if (settings && settings["bloom-volume-overlay-enabled"] !== undefined) {
					setVolumeOverlayEnabled(settings["bloom-volume-overlay-enabled"] === "true");
				}
				if (settings && settings[VOLUME_POSITION_KEY] !== undefined) {
					setVolumeSide(asHudSide(settings[VOLUME_POSITION_KEY], DEFAULT_VOLUME_SIDE));
				}
				if (settings && settings[BRIGHTNESS_POSITION_KEY] !== undefined) {
					setBrightnessSide(asHudSide(settings[BRIGHTNESS_POSITION_KEY], DEFAULT_BRIGHTNESS_SIDE));
				}
			})
			.catch(console.error);
	}, []);

	// Seed the HUD with the live system volume; the system worker's only
	// startup event fires before this webview can register listeners.
	useEffect(() => {
		invoke<{ volume: number; is_muted: boolean }>("get_volume_state")
			.then((state) => {
				setVolume(state.volume);
				setIsMuted(state.is_muted);
			})
			.catch(() => {});
	}, []);

	// ── Splash Detection ──
	useEffect(() => {
		let disposed = false;
		let doneTimer: ReturnType<typeof setTimeout> | undefined;
		const firstRun = localStorage.getItem("bloom-first-run") === null;
		const storedVersion = localStorage.getItem("bloom-app-version");
		void Promise.all([
			invoke<boolean>("get_onboarding_completed").catch((error) => {
				console.error("Could not read onboarding state", error);
				return true;
			}),
			getVersion().catch(() => storedVersion)
		]).then(([completed, currentVersion]) => {
			if (disposed || onboardingActiveRef.current) return;
			onboardingPendingRef.current = !completed;
			if (firstRun || storedVersion === null || storedVersion !== currentVersion) {
				splashActiveRef.current = true;
				hideAllHuds();
				setScreen("splash");
				void invoke("set_splash_fullscreen", { fullscreen: true });
				if (currentVersion) localStorage.setItem("bloom-app-version", currentVersion);
				doneTimer = setTimeout(() => {
					void emit("splash-done");
				}, 2800);
			} else {
				void emit("splash-done");
				if (!completed) {
					onboardingPendingRef.current = false;
					void beginOnboarding();
				}
			}
		});
		return () => {
			disposed = true;
			if (doneTimer) clearTimeout(doneTimer);
			if (splashCompletionTimer.current) clearTimeout(splashCompletionTimer.current);
		};
	}, [beginOnboarding, hideAllHuds]);

	const onSplashComplete = useCallback(() => {
		localStorage.setItem("bloom-first-run", "done");
		splashCompletionTimer.current = setTimeout(() => {
			splashActiveRef.current = false;
			void invoke("set_splash_fullscreen", { fullscreen: false })
				.then(() => {
					if (onboardingPendingRef.current) {
						onboardingPendingRef.current = false;
						void beginOnboarding();
					} else setScreen("hud");
				})
				.catch(console.error);
		}, 300);
	}, [beginOnboarding]);

	// ── Event Listeners ──
	useEffect(() => {
		const preventContext = (e: MouseEvent) => e.preventDefault();
		document.addEventListener("contextmenu", preventContext);

		const volPromise = listen("volume-change", (event: any) => {
			if (splashActiveRef.current || !volumeOverlayEnabled) return;
			invoke("hide_native_osd");
			const { volume: newVolume, is_muted } = event.payload;
			setVolume(newVolume);
			setIsMuted(is_muted);
			showHudNow("volume");
			resetVolumeHide();
		});

		const brightPromise = listen("brightness-change", (event: any) => {
			if (splashActiveRef.current || !brightnessOverlayEnabled) return;
			invoke("hide_native_osd");
			const { brightness: newBrightness } = event.payload;
			setBrightness(newBrightness);
			showHudNow("brightness");
			resetBrightnessHide();
		});

		const autoUpdatePromise = listen<{ status: string; progress?: number }>(
			"auto-update-status",
			(event) => {
				if (onboardingActiveRef.current) return;
				const { status, progress } = event.payload;
				setUpdateStatus(status);
				if (progress !== undefined) setUpdateProgress(progress);

				if (status === "checking" || status === "downloading" || status === "installing") {
					splashActiveRef.current = true;
					hideAllHuds();
					setScreen("updating");
					invoke("set_splash_fullscreen", { fullscreen: true });
				} else if (status === "done") {
					splashActiveRef.current = false;
					setScreen("hud");
					invoke("set_splash_fullscreen", { fullscreen: false });
				}
			}
		);

		return () => {
			volPromise.then((fn) => fn());
			brightPromise.then((fn) => fn());
			autoUpdatePromise.then((fn) => fn());
			document.removeEventListener("contextmenu", preventContext);
		};
	}, [
		volumeOverlayEnabled,
		brightnessOverlayEnabled,
		showHudNow,
		hideAllHuds,
		resetVolumeHide,
		resetBrightnessHide
	]);

	// ── Edge Hover ──
	// Registered once and never again: registering is asynchronous, so
	// listeners torn down by a settings change could miss the very hover
	// events that change makes the mouse hook send. The hook is the authority
	// on edge hover: it only starts a hover for a HUD whose overlay and edge
	// hover are on and that claims its edge (both of them, stacked on a
	// shared edge), sends each start and end once, and sends ends before
	// starts. A start shows its HUD and holds it, unless volume goes first
	// (`hoverWanted`); an end only times out its own HUD. Neither touches the
	// other HUD's timer. The callbacks used here are stable (they read refs
	// only), so this registers once.
	useEffect(() => {
		const onEdgeHover = (hud: Hud, hovered: boolean) => {
			hoveredRef.current = { ...hoveredRef.current, [hud]: hovered };
			if (splashActiveRef.current) return;
			if (hovered) {
				if (!hoverWanted(hoveredRef.current, layoutRef.current)[hud]) return;
				showHudNow(hud);
				clearHideTimer(hud);
			} else {
				if (!hudsRef.current[hud]) return;
				scheduleHide(hud, hud === "volume" && mixerExpandedRef.current ? 700 : 1500);
			}
		};

		const volEdgePromise = listen<boolean>("volume-edge-hover", (event) =>
			onEdgeHover("volume", event.payload)
		);
		const brightEdgePromise = listen<boolean>("brightness-edge-hover", (event) =>
			onEdgeHover("brightness", event.payload)
		);

		return () => {
			volEdgePromise.then((fn) => fn());
			brightEdgePromise.then((fn) => fn());
		};
	}, [showHudNow, clearHideTimer, scheduleHide]);

	useSettingsSync({
		"bloom-volume-overlay-enabled": setVolumeOverlayEnabled,
		"bloom-brightness-overlay-enabled": setBrightnessOverlayEnabled,
		[VOLUME_POSITION_KEY]: {
			set: (value) => setVolumeSide(asHudSide(value, DEFAULT_VOLUME_SIDE)),
			defaultValue: DEFAULT_VOLUME_SIDE
		},
		[BRIGHTNESS_POSITION_KEY]: {
			set: (value) => setBrightnessSide(asHudSide(value, DEFAULT_BRIGHTNESS_SIDE)),
			defaultValue: DEFAULT_BRIGHTNESS_SIDE
		},
		"bloom-scale": {
			set: (value) => setScale(parseBloomScale(value)),
			defaultValue: null,
			raw: true
		},
		"bloom-language": {
			set: (value) => setLocale(resolveLanguage(String(value))),
			defaultValue: "system"
		}
	});

	// Side effects: turning an overlay off hides its HUD at once, and only
	// that HUD. Only the change to off acts, on what is on screen now
	// (`hudsRef`): checking the setting on every visibility change could hide
	// a HUD the mouse hook showed just before this window heard that its
	// overlay was turned on.
	const volumeOverlayWasEnabled = useRef(volumeOverlayEnabled);
	useEffect(() => {
		const turnedOff = volumeOverlayWasEnabled.current && !volumeOverlayEnabled;
		volumeOverlayWasEnabled.current = volumeOverlayEnabled;
		if (!turnedOff || splashActiveRef.current) return;
		if (hudsRef.current.volume) hideHudNow("volume");
	}, [volumeOverlayEnabled, hideHudNow]);

	const brightnessOverlayWasEnabled = useRef(brightnessOverlayEnabled);
	useEffect(() => {
		const turnedOff = brightnessOverlayWasEnabled.current && !brightnessOverlayEnabled;
		brightnessOverlayWasEnabled.current = brightnessOverlayEnabled;
		if (!turnedOff || splashActiveRef.current) return;
		if (hudsRef.current.brightness) hideHudNow("brightness");
	}, [brightnessOverlayEnabled, hideHudNow]);

	const anyHudVisible = huds.volume || huds.brightness;

	// ── HUD Layout ──
	// The slots come from the inputs the mouse hook hit-tests with: the
	// primary monitor's height in physical px and the webview's pixel ratio
	// times `bloom-scale` (see `hudStackFits`). The hook reads the monitor
	// live; this window can only ask for it, so its reads are numbered
	// (`nextGeometry`) and a HUD comes on screen only once a read that is
	// current has landed (`hudDisplay`).
	const [geometrySync, dispatchGeometry] = useReducer(nextGeometry, NO_GEOMETRY);
	const geometryReadRef = useRef(0);
	const readMonitor = useCallback((showing: boolean) => {
		const request = ++geometryReadRef.current;
		const ratio = window.devicePixelRatio;
		dispatchGeometry({ type: "request", request, showing });
		primaryMonitor()
			.then((monitor) =>
				dispatchGeometry({ type: "reply", request, height: monitor?.size.height ?? null, ratio })
			)
			.catch((error) => {
				console.error("Could not read the primary monitor", error);
				dispatchGeometry({ type: "reply", request, height: null, ratio });
			});
	}, []);

	// Whether the overlay window is on screen, as this window last set it.
	const [overlayShown, setOverlayShown] = useState(false);
	const overlayShownRef = useRef(false);
	const markOverlayShown = useCallback((shown: boolean) => {
		overlayShownRef.current = shown;
		setOverlayShown(shown);
		if (!shown) dispatchGeometry({ type: "hidden" });
	}, []);

	// The layout, from the same geometry as the slots below.
	const geometry = geometrySync.geometry;
	const layout = hudLayout(
		volumeSide,
		brightnessSide,
		geometry?.height ?? 0,
		(geometry?.ratio ?? 0) * scale
	);
	layoutRef.current = layout;

	// Unless stacked, one HUD is on screen at a time: a layout change (sides,
	// monitor or scale) that finds both up keeps one (`layoutKeeps`). What is
	// drawn below is already fitted, so the other's card never appears for
	// the render before this lands. Then an edge hover the old layout held
	// back (both hovered, one at a time) shows once the new one allows it.
	useEffect(() => {
		const keep = layoutKeeps(lastShownHudRef.current, hoveredRef.current);
		applyHuds(fitHudsToLayout(hudsRef.current, keep, layout));
		if (splashActiveRef.current) return;
		const wanted = hoverWanted(hoveredRef.current, layout);
		for (const hud of HUDS) {
			if (!wanted[hud] || hudsRef.current[hud]) continue;
			showHudNow(hud);
			clearHideTimer(hud);
		}
	}, [layout, applyHuds, showHudNow, clearHideTimer]);

	// Which cards are drawn: what the last render drew carries a card on
	// screen through a refresh (see `hudDisplay`). Recomputed from itself, so
	// a repeated render draws the same.
	const drawnRef = useRef<HudVisibility>(NO_HUDS);
	const display = hudDisplay(
		geometrySync,
		screen === "hud"
			? fitHudsToLayout(huds, layoutKeeps(lastShownHudRef.current, hoveredRef.current), layout)
			: NO_HUDS,
		drawnRef.current,
		overlayShown
	);
	drawnRef.current = display.draw;

	// A display-scale change, or the overlay being resized onto another
	// monitor, changes the geometry. (No read at startup: a read only brings
	// a hidden overlay on screen if it is made as it starts showing.)
	useEffect(() => {
		const changed = () => readMonitor(false);
		window.addEventListener("resize", changed);
		const stopRatio = onPixelRatioChange(changed);
		return () => {
			window.removeEventListener("resize", changed);
			stopRatio();
		};
	}, [readMonitor]);

	// Nothing tells a hidden overlay that the primary monitor changed, so
	// each showing reads it afresh, after moving the window onto it so the
	// read sees its pixel ratio there too.
	useEffect(() => {
		if (screen !== "hud" || !anyHudVisible || overlayShownRef.current) return;
		let current = true;
		invoke("sync_overlay_position")
			.catch(() => {})
			.finally(() => {
				if (current) readMonitor(true);
			});
		return () => {
			current = false;
		};
	}, [screen, anyHudVisible, readMonitor]);

	// A failed read is retried, backing off, only while a HUD waits for it.
	const retryGeometry =
		screen === "hud" &&
		anyHudVisible &&
		!geometrySync.fresh &&
		!geometrySync.inFlight &&
		geometrySync.failures > 0;
	useEffect(() => {
		if (!retryGeometry) return;
		const timer = setTimeout(() => readMonitor(false), geometryRetryDelay(geometrySync.failures));
		return () => clearTimeout(timer);
	}, [retryGeometry, geometrySync.failures, readMonitor]);

	const slotOffsets = useMemo(
		() =>
			hudSlotOffsets(
				volumeSide,
				brightnessSide,
				geometry?.height ?? 0,
				(geometry?.ratio ?? 0) * scale
			),
		[volumeSide, brightnessSide, geometry, scale]
	);

	// ── Window Visibility Management ──
	useEffect(() => {
		const syncWindow = async () => {
			try {
				const appWindow = getCurrentWebviewWindow();
				if (hideWindowTimeoutRef.current) {
					clearTimeout(hideWindowTimeoutRef.current);
					hideWindowTimeoutRef.current = null;
				}

				if (screen === "hud" && !anyHudVisible) {
					// Wait for exit animation to finish before hiding
					hideWindowTimeoutRef.current = setTimeout(async () => {
						// Marked first, so a HUD that shows while the hide is
						// under way reads the monitor afresh.
						markOverlayShown(false);
						await appWindow.hide();
					}, 400);
				} else if (screen !== "hud" || display.show) {
					// Position the window first, then show
					await invoke("sync_overlay_position");
					markOverlayShown(true);
					await appWindow.show();
				}
				// Otherwise a HUD waits for a current monitor read (see
				// `hudDisplay`): a hidden window stays hidden, and one on
				// screen stays as it is.
			} catch (e) {
				console.error("Window management error:", e);
			}
		};

		// Don't manage window visibility during splash — Rust handles it
		if (screen !== "splash" && !splashActiveRef.current) {
			syncWindow();
		}

		return () => {
			if (hideWindowTimeoutRef.current) clearTimeout(hideWindowTimeoutRef.current);
		};
		// `huds`: re-sync whenever a HUD shows or hides, as each mode change did.
	}, [screen, huds, display.show, markOverlayShown]);

	// ── Volume Controls ──
	const sendVolume = useTrailingThrottle((newVol: number) => {
		invoke("set_volume", { volume: newVol }).catch(() => {});
	}, 50);
	const handleVolumeChange = useCallback(
		(newVol: number) => {
			setVolume(newVol);
			setIsMuted(newVol === 0);
			showHudNow("volume");
			resetVolumeHide();
			sendVolume(newVol);
		},
		[showHudNow, resetVolumeHide, sendVolume]
	);

	const handleMixerExpandedChange = useCallback(
		(expanded: boolean) => {
			mixerExpandedRef.current = expanded;
			setMixerExpanded(expanded);
			if (expanded) {
				// Cancel a volume hide scheduled before the mixer opened (e.g.
				// the edge-hover timeout) so opening it can't close it mid-click.
				// The brightness HUD keeps its own timer.
				clearHideTimer("volume");
			} else {
				resetVolumeHide();
			}
		},
		[clearHideTimer, resetVolumeHide]
	);

	// Collapse the mixer only after the notch's exit animation finishes (see
	// onExitComplete on the volume HUD's AnimatePresence) so an open panel
	// retracts as one surface. Splash/update/onboarding unmount the HUDs
	// without an exit, so reset there instead; otherwise the mixer would
	// reopen expanded.
	useEffect(() => {
		if (screen !== "hud" && mixerExpanded) {
			collapseMixer();
		}
	}, [screen, mixerExpanded, collapseMixer]);

	// ── Brightness Controls ──
	const sendBrightness = useTrailingThrottle((newBrightness: number) => {
		invoke("set_brightness", { brightness: Math.round(newBrightness) }).catch(() => {});
	}, 50);
	const handleBrightnessChange = useCallback(
		(newBrightness: number) => {
			setBrightness(newBrightness);
			showHudNow("brightness");
			resetBrightnessHide();
			sendBrightness(newBrightness);
		},
		[showHudNow, resetBrightnessHide, sendBrightness]
	);

	// The cards are `position: fixed`, so this only keeps the container as it
	// was: aligned to the side of the HUD on screen, volume first.
	const isLeft = huds.volume
		? volumeSide === "left"
		: huds.brightness
			? brightnessSide === "left"
			: false;

	const sendOverlayRegion = useMemo(
		() =>
			createRegionSender((rects) => {
				invoke("set_window_region", { rects, scale: window.devicePixelRatio }).catch(() => {});
			}),
		[]
	);

	// Clip the full-screen overlay to what it draws (see window_region.rs).
	// The splashes cover the screen. Otherwise each HUD has a home zone, its
	// full card in its slot (see `hudHomeZones`), so a card scaling in from
	// the edge is never clipped; with the mixer open the volume HUD's zone
	// spans the widest mixer, at the volume card's height only. The HUDs and
	// the mixer panel are measured on top, padded for their shadows. Which
	// parts take the mouse is the mouse hook's call (`hud::over_any_card`):
	// the gap between stacked cards stays click-through, though its flares
	// are drawn.
	useEffect(() => {
		const width = window.innerWidth;
		const height = window.innerHeight;
		if (screen === "onboarding") return; // Setup reports its own bounds as steps move.
		if (screen === "splash" || screen === "updating") {
			sendOverlayRegion([{ x: 0, y: 0, width, height }]);
			return;
		}
		const volumeWidth = mixerExpanded ? HUD_CARD_WIDTH + MIXER_MAX_PANEL_WIDTH : HUD_CARD_WIDTH;
		sendOverlayRegion([
			...hudHomeZones(width, height, scale, volumeSide, brightnessSide, slotOffsets, volumeWidth),
			...measureElements([
				[".volume-notch-wrapper", 24],
				[".volume-mixer-panel", 24],
				[".brightness-notch-wrapper", 24]
			])
		]);
	});

	return (
		<div className="overlay-container">
			{screen === "onboarding" && (
				<Onboarding scale={scale} onClose={finishOnboarding} onRegionChange={sendOverlayRegion} />
			)}
			{/* Splash Screen */}
			<AnimatePresence>
				{screen === "splash" && (
					<motion.div
						className="splash-screen"
						initial={{ opacity: 1 }}
						exit={{ opacity: 0 }}
						transition={{ duration: 0.3 }}
					>
						<motion.img
							src="/bloom.png"
							className="splash-logo"
							draggable={false}
							initial={{ scale: 0, opacity: 0, rotate: 0 }}
							animate={{
								scale: [0, 1.1, 1, 1.2, 1, 1, 0.2],
								opacity: [0, 1, 1, 1, 1, 1, 0],
								rotate: [0, 0, 0, 0, 0, 540, 1080]
							}}
							transition={{
								duration: 3.2,
								times: [0, 0.17, 0.3, 0.43, 0.56, 0.78, 1],
								ease: ["easeOut", "easeInOut", "easeInOut", "easeInOut", "linear", "linear"]
							}}
							onAnimationComplete={onSplashComplete}
						/>
					</motion.div>
				)}
			</AnimatePresence>

			{/* Auto-Update Splash */}
			<AnimatePresence>
				{screen === "updating" && (
					<motion.div
						className="update-splash"
						initial={{ opacity: 0 }}
						animate={{ opacity: 1 }}
						exit={{ opacity: 0 }}
						transition={{ duration: 0.3 }}
					>
						<img src="/bloom.png" className="update-splash-logo" alt="Bloom" />
						<p className="update-splash-text">
							{updateStatus === "checking" && t("overlay.update.checking")}
							{updateStatus === "downloading" &&
								t("overlay.update.downloading", { percent: updateProgress })}
							{updateStatus === "installing" && t("overlay.update.installing")}
						</p>
						{updateStatus === "downloading" && (
							<div className="update-progress-bar">
								<div className="update-progress-fill" style={{ width: `${updateProgress}%` }} />
							</div>
						)}
					</motion.div>
				)}
			</AnimatePresence>

			{/* Volume / Brightness Overlay */}
			{screen === "hud" && (
				<div
					style={{
						zoom: scale,
						height: "100%",
						display: "flex",
						alignItems: "center",
						justifyContent: isLeft ? "flex-start" : "flex-end",
						width: "100%"
					}}
				>
					{/* One presence per HUD, so each enters and exits on its own. */}
					<AnimatePresence
						onExitComplete={() => {
							if (mixerExpandedRef.current) collapseMixer();
						}}
					>
						{display.draw.volume && (
							<VolumeNotch
								volume={volume}
								isMuted={isMuted}
								onVolumeChange={handleVolumeChange}
								mixerExpanded={mixerExpanded}
								onMixerExpandedChange={handleMixerExpandedChange}
								side={volumeSide}
								offset={slotOffsets.volume}
								key="volume-island"
							/>
						)}
					</AnimatePresence>
					<AnimatePresence>
						{display.draw.brightness && (
							<BrightnessNotch
								brightness={brightness}
								onBrightnessChange={handleBrightnessChange}
								side={brightnessSide}
								offset={slotOffsets.brightness}
								key="brightness-island"
							/>
						)}
					</AnimatePresence>
				</div>
			)}
		</div>
	);
}

initI18n();

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<OverlayApp />
	</StrictMode>
);
