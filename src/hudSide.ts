import type { RegionRect } from "./windowRegion";

/** The screen edge a vertical volume or brightness HUD sits on. */
export type HudSide = "left" | "right";

export const VOLUME_POSITION_KEY = "bloom-volume-overlay-position";
export const BRIGHTNESS_POSITION_KEY = "bloom-brightness-overlay-position";

/** Bloom's layout before the HUD positions were configurable. */
export const DEFAULT_VOLUME_SIDE: HudSide = "left";
export const DEFAULT_BRIGHTNESS_SIDE: HudSide = "right";

/**
 * `"left"` or `"right"`; anything else, including a missing value, is
 * `fallback`. Matches exactly, as the mouse hook does (`hud::parse_side` in
 * services.rs), so the overlay and the edge hover always agree on a side.
 */
export function asHudSide(value: unknown, fallback: HudSide): HudSide {
	return value === "left" || value === "right" ? value : fallback;
}

/** The two HUDs, for layout rules that treat them differently. */
export type Hud = "volume" | "brightness";

/**
 * A HUD card's size in CSS px before `bloom-scale`. The mouse hook's
 * hit-testing uses the same 42x196 (`hud::CARD_WIDTH` and
 * `hud::CARD_HEIGHT` in services.rs).
 */
export const HUD_CARD_WIDTH = 42;
export const HUD_CARD_HEIGHT = 196;

/**
 * Space between the two cards when they share an edge, in CSS px before
 * `bloom-scale`. At least 26 px, so the 13 px flares above and below each
 * card don't overlap. Matches `hud::STACK_GAP` in services.rs.
 */
export const HUD_STACK_GAP = 32;

/** Height of the stacked pair, gap included, before `bloom-scale`. */
export const HUD_STACK_HEIGHT = HUD_CARD_HEIGHT * 2 + HUD_STACK_GAP;

/**
 * How far an `EdgeSurface` flare reaches past its card along the edge (the
 * 13 px in components/EdgeSurface.css). Matches `hud::FLARE` in services.rs.
 */
export const HUD_FLARE = 13;

/**
 * Everything the stacked pair draws along the edge: both cards, the gap, and
 * the outer flares above the top card and below the bottom one, before
 * `bloom-scale`. Matches `hud::STACK_EXTENT` in services.rs.
 */
export const HUD_STACK_EXTENT = HUD_STACK_HEIGHT + HUD_FLARE * 2;

/** How far each stacked card sits from the screen's vertical centre. */
export const HUD_STACK_OFFSET = (HUD_CARD_HEIGHT + HUD_STACK_GAP) / 2;

/**
 * Whether the stacked pair, flares included, fits a screen
 * `physicalHeight` device pixels tall, at `scale` device pixels per CSS px
 * before `bloom-scale` (`devicePixelRatio * bloomScale`, multiplied in that
 * order before calling). The pair needs `ceil(HUD_STACK_EXTENT * scale)`
 * whole rows: a partly covered row is still covered.
 *
 * Works in physical pixels, as the mouse hook does, so both make the same
 * decision from the same inputs: the height must be the exact integer
 * physical size (for the overlay, the primary monitor's, which the mouse
 * hook reads too), never `innerHeight * devicePixelRatio`, which is rounded
 * through CSS px. A non-integer or non-positive height, or a non-finite or
 * non-positive scale, doesn't fit, so a bad value falls back to the centred
 * layout.
 * Matches `hud::stack_fits` in services.rs.
 */
export function hudStackFits(physicalHeight: number, scale: number): boolean {
	if (!Number.isSafeInteger(physicalHeight) || physicalHeight <= 0) return false;
	if (!Number.isFinite(scale) || scale <= 0) return false;
	return Math.ceil(HUD_STACK_EXTENT * scale) <= physicalHeight;
}

/** Each HUD's vertical offset from the centred position. */
export interface HudSlotOffsets {
	volume: number;
	brightness: number;
}

/**
 * How the two HUDs share the screen:
 * - `"stacked"`: one edge, and the pair fits (`hudStackFits`). Volume in the
 *   upper slot, brightness in the lower; both can be on screen at once.
 * - `"opposite"`: one HUD per edge, each centred; one on screen at a time.
 * - `"centred"`: one edge, but the pair doesn't fit. Both centred in the
 *   same place, so, as on opposite edges, one on screen at a time.
 * Takes the same physical height and scale as `hudStackFits`.
 */
export type HudLayout = "stacked" | "opposite" | "centred";

export function hudLayout(
	volumeSide: HudSide,
	brightnessSide: HudSide,
	physicalHeight: number,
	scale: number
): HudLayout {
	if (volumeSide !== brightnessSide) return "opposite";
	return hudStackFits(physicalHeight, scale) ? "stacked" : "centred";
}

/**
 * Each HUD's vertical offset from the screen's centre, in CSS px before
 * `bloom-scale` (the overlay applies the scale as zoom). Stacked (see
 * `hudLayout`), the pair is centred as a group: volume in the upper slot,
 * brightness in the lower one, whether or not the other HUD is showing.
 * Otherwise both stay centred as before. Matches `hud::slot_offset` in
 * services.rs.
 */
export function hudSlotOffsets(
	volumeSide: HudSide,
	brightnessSide: HudSide,
	physicalHeight: number,
	scale: number
): HudSlotOffsets {
	if (hudLayout(volumeSide, brightnessSide, physicalHeight, scale) !== "stacked") {
		return { volume: 0, brightness: 0 };
	}
	return { volume: -HUD_STACK_OFFSET, brightness: HUD_STACK_OFFSET };
}

/** Which HUDs are on screen. */
export interface HudVisibility {
	volume: boolean;
	brightness: boolean;
}

export const NO_HUDS: HudVisibility = { volume: false, brightness: false };

export const HUDS: readonly Hud[] = ["volume", "brightness"];

export function otherHud(hud: Hud): Hud {
	return hud === "volume" ? "brightness" : "volume";
}

export function sameHuds(a: HudVisibility, b: HudVisibility): boolean {
	return a.volume === b.volume && a.brightness === b.brightness;
}

/**
 * `visible` with `hud` shown. Stacked, the other HUD keeps its state, so both
 * can be on screen at once. Otherwise (opposite edges, or one edge without
 * room to stack) showing one hides the other, as when the overlay showed one
 * HUD at a time.
 */
export function showHud(visible: HudVisibility, hud: Hud, layout: HudLayout): HudVisibility {
	const next = { ...visible, [hud]: true };
	if (layout !== "stacked") next[otherHud(hud)] = false;
	return next;
}

/** `visible` with `hud` hidden; the other HUD keeps its state. */
export function hideHud(visible: HudVisibility, hud: Hud): HudVisibility {
	return { ...visible, [hud]: false };
}

/**
 * Whether showing `hud` must first close the volume mixer: the volume HUD is
 * coming back while it is hidden with the mixer still open, which only
 * happens while its exit animation runs. Framer then cancels that exit, so
 * the collapse its end would bring never comes, and an open mixer would keep
 * the returning HUD pinned with no timer to hide it.
 */
export function showingClosesMixer(visible: HudVisibility, hud: Hud, mixerOpen: boolean): boolean {
	return hud === "volume" && !visible.volume && mixerOpen;
}

/**
 * Whether going from `previous` to `next` must close the open volume mixer
 * at once, rather than after the volume HUD's exit: centred on a shared
 * edge, the brightness HUD takes the volume HUD's place, and a mixer
 * retracting there would spread over it. Elsewhere the mixer retracts with
 * its HUD as before.
 */
export function hidingVolumeClosesMixer(
	previous: HudVisibility,
	next: HudVisibility,
	layout: HudLayout,
	mixerOpen: boolean
): boolean {
	return layout === "centred" && mixerOpen && previous.volume && !next.volume;
}

/**
 * `visible` after the layout changes (the sides, the monitor or the scale).
 * Unless stacked, only one HUD is on screen at a time, so if both are, only
 * `lastShown` stays.
 */
export function fitHudsToLayout(
	visible: HudVisibility,
	lastShown: Hud,
	layout: HudLayout
): HudVisibility {
	if (layout === "stacked" || !(visible.volume && visible.brightness)) return visible;
	return hideHud(visible, otherHud(lastShown));
}

/**
 * The HUDs the edge hovers under way (`hovered`: the mouse hook's hover
 * starts not yet ended) ask to show. Stacked, the hook opens both from a
 * shared edge, and both show. Otherwise one shows at a time, volume first,
 * as the hook decides for a shared edge without room to stack. That also
 * covers the moments the overlay's layout lags the hook's (before its first
 * monitor read, the hook may already send both starts).
 */
export function hoverWanted(hovered: HudVisibility, layout: HudLayout): HudVisibility {
	if (layout === "stacked" || !(hovered.volume && hovered.brightness)) return hovered;
	return { volume: true, brightness: false };
}

/**
 * The HUD to keep (see `fitHudsToLayout`) when a layout change finds both on
 * screen and can't hold them: the one shown last, unless both are hovered,
 * when volume goes first as it does at the edge.
 */
export function layoutKeeps(lastShown: Hud, hovered: HudVisibility): Hud {
	return hovered.volume && hovered.brightness ? "volume" : lastShown;
}

/**
 * Room around a HUD card for its shadow and flares, in CSS px before
 * `bloom-scale`; wider than `HUD_FLARE`, so the flares are always inside.
 */
export const HUD_ZONE_PAD = 24;

/**
 * Each HUD's home zone in the overlay's window region, in window CSS px: its
 * full card in its slot, padded by `HUD_ZONE_PAD`, so a card scaling in from
 * its edge is never clipped. `volumeWidth` is the volume card's width before
 * `bloom-scale`, wider while the mixer is open; the brightness card is always
 * `HUD_CARD_WIDTH` wide. `offsets` are `hudSlotOffsets`.
 *
 * On opposite edges these are the same two zones as before the HUDs could
 * share an edge. On a shared edge both are on that edge: stacked when the
 * pair fits, else both centred (the volume zone then covers the other).
 */
export function hudHomeZones(
	windowWidth: number,
	windowHeight: number,
	bloomScale: number,
	volumeSide: HudSide,
	brightnessSide: HudSide,
	offsets: HudSlotOffsets,
	volumeWidth: number
): [RegionRect, RegionRect] {
	const pad = HUD_ZONE_PAD * bloomScale;
	const cardHeight = HUD_CARD_HEIGHT * bloomScale;
	const zone = (side: HudSide, cardWidth: number, offset: number): RegionRect => {
		const width = cardWidth * bloomScale;
		return {
			x: side === "left" ? 0 : windowWidth - width - pad,
			y: (windowHeight - cardHeight) / 2 + offset * bloomScale - pad,
			width: width + pad,
			height: cardHeight + pad * 2
		};
	};
	return [
		zone(volumeSide, volumeWidth, offsets.volume),
		zone(brightnessSide, HUD_CARD_WIDTH, offsets.brightness)
	];
}

/** What `bloom-scale` means when it is missing or unreadable. */
export const DEFAULT_BLOOM_SCALE = 1;

// Rust's `str::parse::<f64>` grammar: no whitespace, optional sign, digits
// with an optional point (either side may be empty, not both), an optional
// exponent; or inf, infinity or nan in any case.
const RUST_FLOAT = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const RUST_INFINITY = /^[+-]?inf(?:inity)?$/i;
const RUST_NAN = /^[+-]?nan$/i;

/**
 * The `bloom-scale` a settings value means, exactly as the mouse hook reads
 * it (`utils::bloom_scale_from` in Rust): a string Rust's float parser
 * accepts, as is, with no trimming and no range check; anything else,
 * including a missing key or a JSON number, is `DEFAULT_BLOOM_SCALE`. The
 * overlay sizes and stacks its HUDs with this, so they always agree with the
 * hit-testing. Pass the raw value, not one `useSettingsSync` has converted.
 */
export function parseBloomScale(value: unknown): number {
	if (typeof value !== "string") return DEFAULT_BLOOM_SCALE;
	// Both parsers round decimal text correctly, so `Number` matches Rust here.
	if (RUST_FLOAT.test(value)) return Number(value);
	if (RUST_INFINITY.test(value)) return value.startsWith("-") ? -Infinity : Infinity;
	if (RUST_NAN.test(value)) return NaN;
	return DEFAULT_BLOOM_SCALE;
}

/** The primary monitor as the overlay last read it. */
export interface MonitorGeometry {
	/** Height in physical px, the height the mouse hook hit-tests with. */
	height: number;
	/** The webview's `devicePixelRatio` when it was read. */
	ratio: number;
}

/**
 * Where the overlay's monitor geometry stands. The mouse hook reads the
 * primary monitor live; the overlay can only ask for it asynchronously, so
 * it numbers its reads and tracks whether the latest has landed.
 */
export interface GeometrySync {
	/** The last good read; null until one lands. */
	geometry: MonitorGeometry | null;
	/** Whether the latest read landed good, so `geometry` is current. */
	fresh: boolean;
	/** The latest read's number; replies to older reads are dropped. */
	request: number;
	/** Whether the latest read is still out. */
	inFlight: boolean;
	/** Failed reads in a row, for the retry backoff. */
	failures: number;
	/**
	 * The read made as the hidden overlay started showing, or null. Nothing
	 * tells a hidden overlay that the monitor changed, so only a read from
	 * this one on may bring it on screen.
	 */
	showRead: number | null;
}

export const NO_GEOMETRY: GeometrySync = {
	geometry: null,
	fresh: false,
	request: 0,
	inFlight: false,
	failures: 0,
	showRead: null
};

export type GeometryEvent =
	/**
	 * Read number `request` starts; numbers only go up. `showing` marks the
	 * read made as the hidden overlay starts showing.
	 */
	| { type: "request"; request: number; showing?: boolean }
	/** Read number `request` answered: a height in physical px, or null if it failed. */
	| { type: "reply"; request: number; height: number | null; ratio: number }
	/** The overlay went off screen. */
	| { type: "hidden" };

export function nextGeometry(state: GeometrySync, event: GeometryEvent): GeometrySync {
	if (event.type === "hidden") return { ...state, showRead: null };
	if (event.type === "request") {
		return {
			...state,
			fresh: false,
			request: event.request,
			inFlight: true,
			showRead: event.showing ? event.request : state.showRead
		};
	}
	// An older read answering after a newer one started says nothing current.
	if (event.request !== state.request) return state;
	const { height, ratio } = event;
	const good =
		height !== null &&
		Number.isSafeInteger(height) &&
		height > 0 &&
		Number.isFinite(ratio) &&
		ratio > 0;
	if (!good) return { ...state, fresh: false, inFlight: false, failures: state.failures + 1 };
	return { ...state, geometry: { height, ratio }, fresh: true, inFlight: false, failures: 0 };
}

/**
 * Whether `sync.geometry` is the monitor as it is now, for an overlay on
 * screen or not: the latest read landed good, and for a hidden overlay it
 * was made as it started showing, or later.
 */
export function geometryCurrent(sync: GeometrySync, overlayShown: boolean): boolean {
	return sync.fresh && (overlayShown || (sync.showRead !== null && sync.request >= sync.showRead));
}

/**
 * Which HUD cards may be drawn, and whether the overlay window may be shown.
 * A card that isn't drawn yet waits for current geometry
 * (`geometryCurrent`), so no HUD appears in a layout the mouse hook doesn't
 * hit-test, however long that takes. A card already drawn on a window on
 * screen keeps its last good layout while a refresh is out, and moves when
 * it lands: hiding it would also drop an open mixer. `wanted` is the
 * visibility asked for, `drawn` what the last render drew.
 */
export function hudDisplay(
	sync: GeometrySync,
	wanted: HudVisibility,
	drawn: HudVisibility,
	overlayShown: boolean
): { draw: HudVisibility; show: boolean } {
	const current = geometryCurrent(sync, overlayShown);
	const draw = (hud: Hud) =>
		wanted[hud] && sync.geometry !== null && (current || (overlayShown && drawn[hud]));
	return {
		draw: { volume: draw("volume"), brightness: draw("brightness") },
		show: (wanted.volume || wanted.brightness) && current
	};
}

/** How long to wait before retrying after `failures` failed reads in a row. */
export function geometryRetryDelay(failures: number): number {
	return Math.min(250 * 2 ** Math.max(0, failures - 1), 2000);
}
