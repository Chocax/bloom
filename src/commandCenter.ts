/**
 * The Command Center's layout: which tiles, round buttons and sliders appear,
 * and in what order. Stored as JSON in settings (`bloom-command-center-layout`).
 *
 * The three sections keep their own form: tiles fill a two-column grid, round
 * buttons sit in one row, and sliders stack full-width. An item can be removed
 * and added back from the library, and every section is optional.
 */
export const COMMAND_CENTER_CONFIG_KEY = "bloom-command-center-layout";

export const COMMAND_CENTER_TILES = [
	"wifi",
	"bluetooth",
	"sound",
	"power",
	"dock-mode",
	"notch-mode"
] as const;
export type CommandCenterTileId = (typeof COMMAND_CENTER_TILES)[number];

export const COMMAND_CENTER_BUTTONS = [
	"do-not-disturb",
	"energy-saver",
	"system-tray",
	"notification-center",
	"bloom-settings",
	"restart-bloom",
	"night-light",
	"dark-mode",
	"mic-mute",
	"keep-awake",
	"lock-pc"
] as const;
export type CommandCenterButtonId = (typeof COMMAND_CENTER_BUTTONS)[number];

export const COMMAND_CENTER_SLIDERS = ["volume", "brightness"] as const;
export type CommandCenterSliderId = (typeof COMMAND_CENTER_SLIDERS)[number];

export interface CommandCenterConfig {
	tiles: CommandCenterTileId[];
	buttons: CommandCenterButtonId[];
	sliders: CommandCenterSliderId[];
}

export type CommandCenterSection = keyof CommandCenterConfig;
export const COMMAND_CENTER_SECTIONS: readonly CommandCenterSection[] = [
	"tiles",
	"buttons",
	"sliders"
];

// Capacities that fit the Command Center without clipping: tiles always use
// the same two-column size (up to three rows), the round bubbles fit one
// centred row of six, and two sliders stack.
export const MAX_COMMAND_CENTER_TILES = 6;
export const MAX_COMMAND_CENTER_BUTTONS = 6;
export const MAX_COMMAND_CENTER_SLIDERS = 2;

/** Today's Command Center, so existing users see no change. */
export const DEFAULT_COMMAND_CENTER_CONFIG: Readonly<{
	tiles: readonly CommandCenterTileId[];
	buttons: readonly CommandCenterButtonId[];
	sliders: readonly CommandCenterSliderId[];
}> = {
	tiles: ["wifi", "dock-mode", "bluetooth", "notch-mode"],
	buttons: [
		"do-not-disturb",
		"energy-saver",
		"system-tray",
		"notification-center",
		"bloom-settings",
		"restart-bloom"
	],
	sliders: ["volume", "brightness"]
};

export function defaultCommandCenterConfig(): CommandCenterConfig {
	return {
		tiles: [...DEFAULT_COMMAND_CENTER_CONFIG.tiles],
		buttons: [...DEFAULT_COMMAND_CENTER_CONFIG.buttons],
		sliders: [...DEFAULT_COMMAND_CENTER_CONFIG.sliders]
	};
}

export function itemsForSection(section: CommandCenterSection): readonly string[] {
	if (section === "tiles") return COMMAND_CENTER_TILES;
	if (section === "buttons") return COMMAND_CENTER_BUTTONS;
	return COMMAND_CENTER_SLIDERS;
}

export function maxForSection(section: CommandCenterSection): number {
	if (section === "tiles") return MAX_COMMAND_CENTER_TILES;
	if (section === "buttons") return MAX_COMMAND_CENTER_BUTTONS;
	return MAX_COMMAND_CENTER_SLIDERS;
}

function sanitizeSection<T extends string>(
	value: unknown,
	allowed: readonly T[],
	max: number,
	fallback: readonly T[]
): T[] {
	if (!Array.isArray(value)) return [...fallback];
	const seen = new Set<string>();
	const result: T[] = [];
	for (const candidate of value) {
		if (typeof candidate !== "string") continue;
		if (seen.has(candidate)) continue;
		if (!allowed.includes(candidate as T)) continue;
		seen.add(candidate);
		result.push(candidate as T);
		if (result.length >= max) break;
	}
	return result;
}

/** Sanitizes a partial/deserialized config; missing or malformed sections fall back to defaults. */
export function normalizeCommandCenterConfig(
	config: Partial<CommandCenterConfig> | null | undefined
): CommandCenterConfig {
	return {
		tiles: sanitizeSection(
			config?.tiles,
			COMMAND_CENTER_TILES,
			MAX_COMMAND_CENTER_TILES,
			DEFAULT_COMMAND_CENTER_CONFIG.tiles
		),
		buttons: sanitizeSection(
			config?.buttons,
			COMMAND_CENTER_BUTTONS,
			MAX_COMMAND_CENTER_BUTTONS,
			DEFAULT_COMMAND_CENTER_CONFIG.buttons
		),
		sliders: sanitizeSection(
			config?.sliders,
			COMMAND_CENTER_SLIDERS,
			MAX_COMMAND_CENTER_SLIDERS,
			DEFAULT_COMMAND_CENTER_CONFIG.sliders
		)
	};
}

/**
 * Reads a stored value (JSON string or object). An empty array in the stored
 * config is kept: the user removed everything in that section.
 */
export function parseCommandCenterConfig(value: unknown): CommandCenterConfig {
	let raw: unknown = value;
	if (typeof value === "string") {
		if (!value.trim()) return defaultCommandCenterConfig();
		try {
			raw = JSON.parse(value);
		} catch {
			return defaultCommandCenterConfig();
		}
	}
	if (!raw || typeof raw !== "object") return defaultCommandCenterConfig();
	return normalizeCommandCenterConfig(raw as Partial<CommandCenterConfig>);
}

export function serializeCommandCenterConfig(config: CommandCenterConfig): string {
	return JSON.stringify(normalizeCommandCenterConfig(config));
}

export function isDefaultCommandCenterConfig(config: CommandCenterConfig): boolean {
	return COMMAND_CENTER_SECTIONS.every((section) => {
		const current = config[section];
		const base = DEFAULT_COMMAND_CENTER_CONFIG[section];
		return current.length === base.length && current.every((id, i) => id === base[i]);
	});
}

export function isCommandCenterEmpty(config: CommandCenterConfig): boolean {
	return config.tiles.length === 0 && config.buttons.length === 0 && config.sliders.length === 0;
}

// ── Geometry ─────────────────────────────────────────────────────────────────
// Kept next to the layout so the notch window height and the CSS line up.
export const COMMAND_CENTER_WIDTH = 375;
export const COMMAND_CENTER_EDIT_WIDTH = 480;
export const COMMAND_CENTER_EDIT_HEIGHT = 380;

/**
 * Edit mode's fixed 380px height clips a full 6-tile / 2-slider layout, so
 * grow the window just enough to avoid scrolling for every valid layout.
 */
export function commandCenterEditHeight(config: CommandCenterConfig): number {
	const section = (inner: number) => 18 + 4 + inner + 8; // head + gap + card chrome
	const tileRows = Math.ceil(config.tiles.length / 2);
	const tiles =
		config.tiles.length > 0 ? tileRows * 34 + (tileRows - 1) * 8 : 34;
	const buttons = 38;
	const sliders =
		config.sliders.length > 0
			? config.sliders.length * 32 + (config.sliders.length - 1) * 6
			: 32;
	const body = section(tiles) + section(buttons) + section(sliders) + 6 * 2;
	const needed = 36 + 10 + 28 + 7 + body + 4;
	return Math.max(COMMAND_CENTER_EDIT_HEIGHT, needed);
}

const CC_TOP_STRIP = 36;
const CC_PAD_TOP = 12;
const CC_PAD_BOTTOM = 12;
const CC_SECTION_GAP = 8;
const CC_TILE_ROW = 34;
const CC_TILE_GAP = 10;
const CC_BUBBLE_SIZE = 38;
const CC_SLIDER_ROW = 18;
const CC_SLIDER_GAP = 8;
const CC_EMPTY_HEIGHT = 56;

/** Notch height that fits the visible sections exactly, plus the 36px top strip. */
export function commandCenterHeight(config: CommandCenterConfig): number {
	const sections: number[] = [];
	if (config.tiles.length > 0) {
		const rows = Math.ceil(config.tiles.length / 2);
		sections.push(rows * CC_TILE_ROW + (rows - 1) * CC_TILE_GAP);
	}
	if (config.buttons.length > 0) {
		sections.push(CC_BUBBLE_SIZE);
	}
	if (config.sliders.length > 0) {
		sections.push(
			config.sliders.length * CC_SLIDER_ROW + (config.sliders.length - 1) * CC_SLIDER_GAP
		);
	}
	const base = CC_TOP_STRIP + CC_PAD_TOP + CC_PAD_BOTTOM;
	if (sections.length === 0) return base + CC_EMPTY_HEIGHT;
	return (
		base +
		sections.reduce((sum, height) => sum + height, 0) +
		(sections.length - 1) * CC_SECTION_GAP
	);
}

// ── Toggle-backed buttons ────────────────────────────────────────────────────
/** Buttons that switch a Windows state on and off in place. */
export const COMMAND_TOGGLES = {
	"night-light": { get: "get_night_light", set: "set_night_light" },
	"dark-mode": { get: "get_dark_mode", set: "set_dark_mode" },
	"mic-mute": { get: "get_mic_mute", set: "set_mic_mute" },
	"keep-awake": { get: "get_keep_awake", set: "set_keep_awake" }
} as const satisfies Partial<Record<CommandCenterButtonId, { get: string; set: string }>>;

export type CommandToggleId = keyof typeof COMMAND_TOGGLES;

export function isCommandToggle(id: CommandCenterButtonId): id is CommandToggleId {
	return id in COMMAND_TOGGLES;
}
