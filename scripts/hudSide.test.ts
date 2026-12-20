import { describe, expect, test } from "bun:test";
import {
	asHudSide,
	BRIGHTNESS_POSITION_KEY,
	DEFAULT_BRIGHTNESS_SIDE,
	DEFAULT_BLOOM_SCALE,
	DEFAULT_VOLUME_SIDE,
	fitHudsToLayout,
	geometryCurrent,
	geometryRetryDelay,
	type GeometryEvent,
	type GeometrySync,
	hideHud,
	hidingVolumeClosesMixer,
	HUDS,
	nextGeometry,
	NO_GEOMETRY,
	NO_HUDS,
	otherHud,
	parseBloomScale,
	sameHuds,
	showHud,
	showingClosesMixer,
	type HudSide,
	type HudVisibility,
	HUD_CARD_HEIGHT,
	HUD_CARD_WIDTH,
	HUD_FLARE,
	hudDisplay,
	hudHomeZones,
	hudLayout,
	type HudLayout,
	hoverWanted,
	layoutKeeps,
	HUD_ZONE_PAD,
	HUD_STACK_EXTENT,
	HUD_STACK_GAP,
	HUD_STACK_HEIGHT,
	HUD_STACK_OFFSET,
	hudSlotOffsets,
	hudStackFits,
	VOLUME_POSITION_KEY
} from "../src/hudSide";
import type { RegionRect } from "../src/windowRegion";

describe("HUD side", () => {
	test("accepts only left and right", () => {
		expect(asHudSide("left", "right")).toBe("left");
		expect(asHudSide("right", "left")).toBe("right");
	});

	test("falls back like the mouse hook for anything else", () => {
		for (const invalid of [null, undefined, "", "top", "Left", " right", true, 0]) {
			expect(asHudSide(invalid, "left")).toBe("left");
			expect(asHudSide(invalid, "right")).toBe("right");
		}
	});

	test("defaults keep the original layout", () => {
		expect(DEFAULT_VOLUME_SIDE).toBe("left");
		expect(DEFAULT_BRIGHTNESS_SIDE).toBe("right");
		expect(VOLUME_POSITION_KEY).toBe("bloom-volume-overlay-position");
		expect(BRIGHTNESS_POSITION_KEY).toBe("bloom-brightness-overlay-position");
	});
});

describe("HUD slot layout", () => {
	// A 1080p screen at 100%: the pair (450 px with its flares) fits.
	const HEIGHT = 1080;
	const STACKED = { volume: -114, brightness: 114 };
	const CENTRED = { volume: 0, brightness: 0 };

	test("uses a 196 px card, a 32 px gap and 13 px flares", () => {
		expect(HUD_CARD_HEIGHT).toBe(196);
		expect(HUD_STACK_GAP).toBe(32);
		expect(HUD_FLARE).toBe(13);
		expect(HUD_STACK_HEIGHT).toBe(424);
		expect(HUD_STACK_EXTENT).toBe(450);
		expect(HUD_STACK_OFFSET).toBe(114);
		expect(HUD_STACK_OFFSET).toBe((HUD_CARD_HEIGHT + HUD_STACK_GAP) / 2);
		// The gap must clear the flares below the top card and above the bottom one.
		expect(HUD_STACK_GAP).toBeGreaterThanOrEqual(HUD_FLARE * 2);
	});

	test("both HUDs on the left stack volume above brightness", () => {
		expect(hudSlotOffsets("left", "left", HEIGHT, 1)).toEqual(STACKED);
	});

	test("both HUDs on the right stack volume above brightness", () => {
		expect(hudSlotOffsets("right", "right", HEIGHT, 1)).toEqual(STACKED);
	});

	test("volume left and brightness right stay centred", () => {
		expect(hudSlotOffsets("left", "right", HEIGHT, 1)).toEqual(CENTRED);
	});

	test("volume right and brightness left stay centred", () => {
		expect(hudSlotOffsets("right", "left", HEIGHT, 1)).toEqual(CENTRED);
	});

	test("default settings keep the original centred layout", () => {
		expect(hudSlotOffsets(DEFAULT_VOLUME_SIDE, DEFAULT_BRIGHTNESS_SIDE, HEIGHT, 1)).toEqual(
			CENTRED
		);
	});

	test("the stacked group, flares included, is centred on the screen", () => {
		const { volume, brightness } = hudSlotOffsets("left", "left", HEIGHT, 1);
		const centre = HEIGHT / 2;
		const volumeTop = centre + volume - HUD_CARD_HEIGHT / 2;
		const brightnessBottom = centre + brightness + HUD_CARD_HEIGHT / 2;
		expect(volumeTop).toBe(centre - HUD_STACK_HEIGHT / 2);
		expect(brightnessBottom).toBe(centre + HUD_STACK_HEIGHT / 2);
		expect(volumeTop - HUD_FLARE).toBe(centre - HUD_STACK_EXTENT / 2);
		expect(brightnessBottom + HUD_FLARE).toBe(centre + HUD_STACK_EXTENT / 2);
		// Exactly the gap between the two cards.
		const volumeBottom = centre + volume + HUD_CARD_HEIGHT / 2;
		const brightnessTop = centre + brightness - HUD_CARD_HEIGHT / 2;
		expect(brightnessTop - volumeBottom).toBe(HUD_STACK_GAP);
	});

	// [devicePixelRatio, bloom-scale, the fewest physical rows that fit]. The
	// same table is in services.rs (`FIT_THRESHOLDS`), so both sides must
	// reach the same decision at every boundary.
	const FIT_THRESHOLDS: [number, number, number][] = [
		[1, 1, 450],
		[1.25, 1, 563],
		[1.5, 1, 675],
		[1.75, 1, 788],
		[2, 1, 900],
		[1.25, 1.1, 619],
		[1.5, 1.1, 743],
		[1.75, 0.9, 709],
		// 1.5 * 0.8 is 1.2000000000000002 in binary, so 540.0000000000001 rows.
		[1.5, 0.8, 541],
		[1, 1.3, 585],
		[1.25, 1.15, 647],
		[1.75, 1.2, 945]
	];

	test("stacks from exactly the threshold, for whole and fractional scales", () => {
		for (const [dpr, bloomScale, threshold] of FIT_THRESHOLDS) {
			const scale = dpr * bloomScale;
			expect(hudStackFits(threshold - 1, scale)).toBe(false);
			expect(hudStackFits(threshold, scale)).toBe(true);
			expect(hudStackFits(threshold + 1, scale)).toBe(true);
			expect(hudSlotOffsets("left", "left", threshold - 1, scale)).toEqual(CENTRED);
			expect(hudSlotOffsets("left", "left", threshold, scale)).toEqual(STACKED);
			expect(hudSlotOffsets("right", "right", threshold + 1, scale)).toEqual(STACKED);
		}
	});

	test("a screen too short for the pair falls back to centred", () => {
		// 424 px of cards fit 440, but not with their flares.
		expect(hudStackFits(440, 1)).toBe(false);
		expect(hudSlotOffsets("left", "left", 440, 1)).toEqual(CENTRED);
		expect(hudSlotOffsets("right", "right", 300, 1)).toEqual(CENTRED);
		// 1366x768 at 175%: 788 rows needed.
		expect(hudSlotOffsets("left", "left", 768, 1.75)).toEqual(CENTRED);
	});

	test("a scale too large for the screen falls back to centred", () => {
		// 450 * 2 = 900 rows: fits 1080, not 768.
		expect(hudSlotOffsets("left", "left", 1080, 2)).toEqual(STACKED);
		expect(hudSlotOffsets("left", "left", 768, 2)).toEqual(CENTRED);
		expect(hudSlotOffsets("right", "right", 1080, 3)).toEqual(CENTRED);
		expect(hudSlotOffsets("left", "left", 2160, 1e300)).toEqual(CENTRED);
	});

	test("invalid or missing sides fall back to the default, centred layout", () => {
		for (const invalid of [null, undefined, "", "top", "Left", " right", true, 0]) {
			const volumeSide = asHudSide(invalid, DEFAULT_VOLUME_SIDE);
			const brightnessSide = asHudSide(invalid, DEFAULT_BRIGHTNESS_SIDE);
			expect(hudSlotOffsets(volumeSide, brightnessSide, HEIGHT, 1)).toEqual(CENTRED);
		}
		// One valid setting is still honoured next to an invalid one.
		const brightnessSide = asHudSide("nonsense", DEFAULT_BRIGHTNESS_SIDE);
		expect(hudSlotOffsets("right", brightnessSide, HEIGHT, 1)).toEqual(STACKED);
	});

	test("invalid screen sizes and scales fall back to centred", () => {
		for (const [height, scale] of [
			[Number.NaN, 1],
			[HEIGHT, Number.NaN],
			[Number.POSITIVE_INFINITY, 1],
			[HEIGHT, Number.POSITIVE_INFINITY],
			[0, 1],
			[-1080, 1],
			[HEIGHT, 0],
			[HEIGHT, -1],
			// Not a whole number of physical pixels: a CSS height times the ratio.
			[767.5, 1],
			[Number.MAX_SAFE_INTEGER + 1, 1]
		]) {
			expect(hudStackFits(height, scale)).toBe(false);
			expect(hudSlotOffsets("left", "left", height, scale)).toEqual(CENTRED);
		}
	});
});

describe("HUD layout", () => {
	test("is stacked only on one edge with room for the pair", () => {
		for (const side of ["left", "right"] as HudSide[]) {
			expect(hudLayout(side, side, 1080, 1)).toBe("stacked");
			// 1366x768 at 175%: 788 rows needed.
			expect(hudLayout(side, side, 768, 1.75)).toBe("centred");
		}
		expect(hudLayout("left", "right", 1080, 1)).toBe("opposite");
		expect(hudLayout("right", "left", 768, 1.75)).toBe("opposite");
	});

	test("decides the slots: only stacked moves them", () => {
		expect(hudSlotOffsets("left", "left", 1080, 1)).toEqual({ volume: -114, brightness: 114 });
		expect(hudSlotOffsets("left", "left", 768, 1.75)).toEqual({ volume: 0, brightness: 0 });
		expect(hudSlotOffsets("left", "right", 1080, 1)).toEqual({ volume: 0, brightness: 0 });
	});

	test("uses the same fit as hudStackFits at its boundary", () => {
		// 450 rows at 100%.
		expect(hudLayout("left", "left", 450, 1)).toBe("stacked");
		expect(hudLayout("left", "left", 449, 1)).toBe("centred");
		// No geometry yet: centred, never stacked.
		expect(hudLayout("left", "left", 0, 0)).toBe("centred");
	});
});

describe("HUD visibility", () => {
	const BOTH: HudVisibility = { volume: true, brightness: true };
	const VOLUME: HudVisibility = { volume: true, brightness: false };
	const BRIGHTNESS: HudVisibility = { volume: false, brightness: true };
	const ONE_AT_A_TIME: HudLayout[] = ["opposite", "centred"];

	test("names both HUDs and pairs each with the other", () => {
		expect(HUDS).toEqual(["volume", "brightness"]);
		expect(otherHud("volume")).toBe("brightness");
		expect(otherHud("brightness")).toBe("volume");
		expect(NO_HUDS).toEqual({ volume: false, brightness: false });
	});

	test("stacked, both HUDs stay up, in either key order", () => {
		const volumeFirst = showHud(showHud(NO_HUDS, "volume", "stacked"), "brightness", "stacked");
		const brightnessFirst = showHud(showHud(NO_HUDS, "brightness", "stacked"), "volume", "stacked");
		expect(volumeFirst).toEqual(BOTH);
		expect(brightnessFirst).toEqual(BOTH);
	});

	test("on opposite edges showing one hides the other, as before, in either key order", () => {
		expect(showHud(showHud(NO_HUDS, "volume", "opposite"), "brightness", "opposite")).toEqual(
			BRIGHTNESS
		);
		expect(showHud(showHud(NO_HUDS, "brightness", "opposite"), "volume", "opposite")).toEqual(
			VOLUME
		);
	});

	test("centred on one edge, showing volume hides brightness", () => {
		expect(showHud(BRIGHTNESS, "volume", "centred")).toEqual(VOLUME);
		expect(showHud(BOTH, "volume", "centred")).toEqual(VOLUME);
	});

	test("centred on one edge, showing brightness hides volume", () => {
		expect(showHud(VOLUME, "brightness", "centred")).toEqual(BRIGHTNESS);
		expect(showHud(BOTH, "brightness", "centred")).toEqual(BRIGHTNESS);
	});

	test("showing a HUD that is already up changes nothing else", () => {
		for (const layout of ["stacked", ...ONE_AT_A_TIME] as HudLayout[]) {
			expect(showHud(VOLUME, "volume", layout)).toEqual(VOLUME);
			expect(showHud(BRIGHTNESS, "brightness", layout)).toEqual(BRIGHTNESS);
		}
		expect(showHud(BOTH, "volume", "stacked")).toEqual(BOTH);
		expect(showHud(BOTH, "brightness", "stacked")).toEqual(BOTH);
	});

	test("hiding one HUD never hides the other", () => {
		expect(hideHud(BOTH, "volume")).toEqual(BRIGHTNESS);
		expect(hideHud(BOTH, "brightness")).toEqual(VOLUME);
		expect(hideHud(VOLUME, "brightness")).toEqual(VOLUME);
		expect(hideHud(BRIGHTNESS, "volume")).toEqual(BRIGHTNESS);
		expect(hideHud(VOLUME, "volume")).toEqual(NO_HUDS);
	});

	test("never changes the visibility it is given", () => {
		const before = { ...VOLUME };
		showHud(before, "brightness", "opposite");
		hideHud(before, "volume");
		fitHudsToLayout(before, "volume", "centred");
		expect(before).toEqual(VOLUME);
	});

	test("a layout that can't hold both keeps only the one shown last", () => {
		for (const layout of ONE_AT_A_TIME) {
			expect(fitHudsToLayout(BOTH, "volume", layout)).toEqual(VOLUME);
			expect(fitHudsToLayout(BOTH, "brightness", layout)).toEqual(BRIGHTNESS);
		}
	});

	test("a layout change leaves a single HUD, or a stacked pair, alone", () => {
		for (const layout of ["stacked", ...ONE_AT_A_TIME] as HudLayout[]) {
			for (const visible of [NO_HUDS, VOLUME, BRIGHTNESS]) {
				expect(fitHudsToLayout(visible, "volume", layout)).toEqual(visible);
				expect(fitHudsToLayout(visible, "brightness", layout)).toEqual(visible);
			}
		}
		expect(fitHudsToLayout(BOTH, "volume", "stacked")).toEqual(BOTH);
	});

	test("switching between fit and no fit on one edge while HUDs are up", () => {
		// Stacked on 1080 px: both up.
		let layout = hudLayout("left", "left", 1080, 1.75);
		let visible = showHud(showHud(NO_HUDS, "volume", layout), "brightness", layout);
		expect(visible).toEqual(BOTH);
		// The monitor becomes 768 px: no room, so brightness (shown last) stays.
		layout = hudLayout("left", "left", 768, 1.75);
		expect(layout).toBe("centred");
		visible = fitHudsToLayout(visible, "brightness", layout);
		expect(visible).toEqual(BRIGHTNESS);
		// A volume key there takes over.
		visible = showHud(visible, "volume", layout);
		expect(visible).toEqual(VOLUME);
		// Back on 1080 px: stacked again, and brightness joins volume.
		layout = hudLayout("left", "left", 1080, 1.75);
		visible = fitHudsToLayout(visible, "volume", layout);
		expect(visible).toEqual(VOLUME);
		visible = showHud(visible, "brightness", layout);
		expect(visible).toEqual(BOTH);
	});

	test("moving between a shared edge and opposite edges follows the rules at each step", () => {
		let visible = showHud(showHud(NO_HUDS, "volume", "stacked"), "brightness", "stacked");
		expect(visible).toEqual(BOTH);
		// Brightness moves to the right: brightness was shown last, so it stays.
		visible = fitHudsToLayout(visible, "brightness", hudLayout("left", "right", 1080, 1));
		expect(visible).toEqual(BRIGHTNESS);
		visible = showHud(visible, "volume", "opposite");
		expect(visible).toEqual(VOLUME);
		visible = fitHudsToLayout(visible, "volume", hudLayout("right", "right", 1080, 1));
		visible = showHud(visible, "brightness", "stacked");
		expect(visible).toEqual(BOTH);
	});

	test("compares visibility by value", () => {
		expect(sameHuds(VOLUME, { volume: true, brightness: false })).toBe(true);
		expect(sameHuds(VOLUME, BRIGHTNESS)).toBe(false);
		expect(sameHuds(NO_HUDS, { ...NO_HUDS })).toBe(true);
		expect(sameHuds(BOTH, VOLUME)).toBe(false);
	});
});

describe("HUD layout on real screens", () => {
	const STACKED = { volume: -114, brightness: 114 };
	const CENTRED = { volume: 0, brightness: 0 };

	test("768 px at 100% stacks", () => {
		expect(hudSlotOffsets("left", "left", 768, 1)).toEqual(STACKED);
	});

	test("768 px at 150% stacks: 675 rows needed", () => {
		expect(hudSlotOffsets("right", "right", 768, 1.5)).toEqual(STACKED);
	});

	test("768 px at 175% doesn't fit: 788 rows needed", () => {
		expect(hudSlotOffsets("left", "left", 768, 1.75)).toEqual(CENTRED);
		// Nor at 125% display scale with bloom-scale 1.4 (1.75 again).
		expect(hudSlotOffsets("left", "left", 768, 1.25 * 1.4)).toEqual(CENTRED);
	});

	test("1080 px at 100% stacks, and stops fitting past 240%", () => {
		expect(hudSlotOffsets("left", "left", 1080, 1)).toEqual(STACKED);
		expect(hudSlotOffsets("left", "left", 1080, 2.4)).toEqual(STACKED);
		expect(hudSlotOffsets("left", "left", 1080, 2.41)).toEqual(CENTRED);
	});

	test("fractional display and bloom scales combine before the fit", () => {
		// 1.25 x 1.1 = 1.375: 619 rows.
		expect(hudSlotOffsets("left", "left", 619, 1.25 * 1.1)).toEqual(STACKED);
		expect(hudSlotOffsets("left", "left", 618, 1.25 * 1.1)).toEqual(CENTRED);
	});
});

describe("HUD home zones", () => {
	const WIDTH = 1920;
	const HEIGHT = 1080;
	const MIXER = HUD_CARD_WIDTH + 200;
	const CENTRED = { volume: 0, brightness: 0 };

	// The two zones the overlay sent before HUDs could share an edge: one per
	// edge, the volume HUD's side as wide as `volumeWidth`.
	function legacyZones(
		bloomScale: number,
		volumeSide: HudSide,
		volumeWidth: number
	): [RegionRect, RegionRect] {
		const pad = 24 * bloomScale;
		const cardWidth = 42 * bloomScale;
		const cardHeight = 196 * bloomScale;
		const volume = volumeWidth * bloomScale;
		const leftWidth = volumeSide === "left" ? volume : cardWidth;
		const rightWidth = volumeSide === "right" ? volume : cardWidth;
		const zone = (x: number, w: number): RegionRect => ({
			x,
			y: (HEIGHT - cardHeight) / 2 - pad,
			width: w,
			height: cardHeight + pad * 2
		});
		return [zone(0, leftWidth + pad), zone(WIDTH - rightWidth - pad, rightWidth + pad)];
	}

	// A card in its slot, flares included, in window CSS px.
	function drawn(side: HudSide, offset: number, bloomScale: number, cardWidth = HUD_CARD_WIDTH) {
		const width = cardWidth * bloomScale;
		const top = (HEIGHT - HUD_CARD_HEIGHT * bloomScale) / 2 + offset * bloomScale;
		return {
			x: side === "left" ? 0 : WIDTH - width,
			y: top - HUD_FLARE * bloomScale,
			width,
			height: (HUD_CARD_HEIGHT + HUD_FLARE * 2) * bloomScale
		};
	}

	const contains = (outer: RegionRect, inner: RegionRect) =>
		inner.x >= outer.x &&
		inner.y >= outer.y &&
		inner.x + inner.width <= outer.x + outer.width &&
		inner.y + inner.height <= outer.y + outer.height;

	const intersects = (a: RegionRect, b: RegionRect) =>
		a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

	test("pad the cards more than their flares", () => {
		expect(HUD_CARD_WIDTH).toBe(42);
		expect(HUD_ZONE_PAD).toBeGreaterThan(HUD_FLARE);
	});

	test("opposite edges keep exactly the zones from before", () => {
		for (const bloomScale of [1, 1.25, 1.5]) {
			for (const volumeWidth of [HUD_CARD_WIDTH, MIXER]) {
				for (const [volumeSide, brightnessSide] of [
					["left", "right"],
					["right", "left"]
				] as [HudSide, HudSide][]) {
					const offsets = hudSlotOffsets(volumeSide, brightnessSide, 1080, bloomScale);
					expect(offsets).toEqual(CENTRED);
					const [volume, brightness] = hudHomeZones(
						WIDTH,
						HEIGHT,
						bloomScale,
						volumeSide,
						brightnessSide,
						offsets,
						volumeWidth
					);
					const [left, right] = legacyZones(bloomScale, volumeSide, volumeWidth);
					expect(volumeSide === "left" ? [volume, brightness] : [brightness, volume]).toEqual([
						left,
						right
					]);
				}
			}
		}
	});

	test("a shared edge gives each stacked card its own zone on that edge", () => {
		for (const side of ["left", "right"] as HudSide[]) {
			for (const bloomScale of [1, 1.5]) {
				const offsets = hudSlotOffsets(side, side, 1080, bloomScale);
				expect(offsets).toEqual({ volume: -114, brightness: 114 });
				const [volume, brightness] = hudHomeZones(
					WIDTH,
					HEIGHT,
					bloomScale,
					side,
					side,
					offsets,
					HUD_CARD_WIDTH
				);
				// Each zone holds its whole card, flares included.
				expect(contains(volume, drawn(side, offsets.volume, bloomScale))).toBe(true);
				expect(contains(brightness, drawn(side, offsets.brightness, bloomScale))).toBe(true);
				// Both hug the shared edge.
				const atEdge = (zone: RegionRect) =>
					side === "left" ? zone.x === 0 : zone.x + zone.width === WIDTH;
				expect(atEdge(volume)).toBe(true);
				expect(atEdge(brightness)).toBe(true);
				// Volume's zone is above brightness's.
				expect(volume.y).toBeLessThan(brightness.y);
			}
		}
	});

	test("the open mixer widens only the volume slot's zone, clear of the brightness card", () => {
		for (const side of ["left", "right"] as HudSide[]) {
			for (const bloomScale of [1, 1.25, 1.5]) {
				const offsets = hudSlotOffsets(side, side, 1080, bloomScale);
				const [closed] = hudHomeZones(
					WIDTH,
					HEIGHT,
					bloomScale,
					side,
					side,
					offsets,
					HUD_CARD_WIDTH
				);
				const [volume, brightness] = hudHomeZones(
					WIDTH,
					HEIGHT,
					bloomScale,
					side,
					side,
					offsets,
					MIXER
				);
				// Wider, same rows.
				expect(volume.width).toBeGreaterThan(closed.width);
				expect(volume.y).toBe(closed.y);
				expect(volume.height).toBe(closed.height);
				// Brightness keeps its own card-wide zone below.
				expect(brightness.width).toBe((HUD_CARD_WIDTH + HUD_ZONE_PAD) * bloomScale);
				// The widened zone never reaches the brightness card itself.
				const brightnessCard = {
					...drawn(side, offsets.brightness, bloomScale),
					y: (HEIGHT - HUD_CARD_HEIGHT * bloomScale) / 2 + offsets.brightness * bloomScale,
					height: HUD_CARD_HEIGHT * bloomScale
				};
				expect(intersects(volume, brightnessCard)).toBe(false);
				// And the mixer panel, drawn at the volume card's rows, is inside its zone.
				expect(contains(volume, drawn(side, offsets.volume, bloomScale, MIXER))).toBe(true);
			}
		}
	});

	test("a shared edge that is too short falls back to the centred zone", () => {
		// 768 physical px at 175%: no room to stack.
		const offsets = hudSlotOffsets("left", "left", 768, 1.75);
		expect(offsets).toEqual(CENTRED);
		const [volume, brightness] = hudHomeZones(
			1366 / 1.75,
			768 / 1.75,
			1,
			"left",
			"left",
			offsets,
			HUD_CARD_WIDTH
		);
		expect(volume).toEqual(brightness);
		expect(volume.x).toBe(0);
		expect(volume.y).toBe((768 / 1.75 - HUD_CARD_HEIGHT) / 2 - HUD_ZONE_PAD);
	});
});

describe("bloom-scale, as the mouse hook reads it", () => {
	// [settings value, bloom-scale]. The same table is in utils.rs
	// (`BLOOM_SCALES`) for `bloom_scale_from`.
	const BLOOM_SCALES: [string, number][] = [
		["1", 1],
		["1.0", 1],
		["1.25", 1.25],
		["0.8", 0.8],
		["1.3", 1.3],
		["+1.25", 1.25],
		["01.5", 1.5],
		["1.", 1],
		[".5", 0.5],
		["1e0", 1],
		["1E0", 1],
		["12.5e-1", 1.25],
		["1.2000000000000002", 1.2000000000000002],
		// Whitespace, empty and non-numeric: the default.
		[" 1.25", 1],
		["1.25 ", 1],
		["\t1.25", 1],
		["", 1],
		[" ", 1],
		["abc", 1],
		["1.25abc", 1],
		["0x10", 1],
		["1,25", 1],
		["1_0", 1],
		[".", 1],
		["e5", 1],
		["1e", 1],
		["--1", 1],
		// Zero and negatives are read as they are.
		["0", 0],
		["-0", -0],
		["-1", -1],
		["-1.25", -1.25],
		// Infinity, in any case and by overflow.
		["inf", Infinity],
		["Infinity", Infinity],
		["INF", Infinity],
		["-inf", -Infinity],
		["1e309", Infinity],
		["-1e400", -Infinity],
		["1e-400", 0],
		["1e308", 1e308]
	];

	test("reads each value exactly as Rust does", () => {
		expect(BLOOM_SCALES.length).toBe(39);
		for (const [text, expected] of BLOOM_SCALES) {
			// Object.is tells -0 from 0.
			expect([text, Object.is(parseBloomScale(text), expected)]).toEqual([text, true]);
		}
		for (const text of ["NaN", "nan", "-nan", "+NaN"]) {
			expect(Number.isNaN(parseBloomScale(text))).toBe(true);
		}
	});

	test("anything but a string, or nothing, is the default", () => {
		expect(DEFAULT_BLOOM_SCALE).toBe(1);
		for (const value of [1.25, 2, true, null, undefined, ["1.25"], {}]) {
			expect(parseBloomScale(value)).toBe(1);
		}
	});

	test("Number alone would disagree with the mouse hook", () => {
		// What the settings hook's conversion would have made of these.
		expect(Number(" 1.25")).toBe(1.25);
		expect(parseBloomScale(" 1.25")).toBe(1);
		expect(Number("0x10")).toBe(16);
		expect(parseBloomScale("0x10")).toBe(1);
		expect(Number("")).toBe(0);
		expect(parseBloomScale("")).toBe(1);
	});

	test("an unreadable scale can't make the two sides stack differently", () => {
		// Rust reads these as 1.0, so the pair stacks on 768 px at 100%.
		for (const text of [" 1.25", "1.25abc", "", "abc"]) {
			expect(hudSlotOffsets("left", "left", 768, 1 * parseBloomScale(text))).toEqual({
				volume: -114,
				brightness: 114
			});
		}
		// Zero, negative, NaN and infinite scales never stack, on either side.
		for (const text of ["0", "-1", "NaN", "inf"]) {
			expect(hudSlotOffsets("left", "left", 2160, parseBloomScale(text))).toEqual({
				volume: 0,
				brightness: 0
			});
		}
	});
});

describe("volume returning with the mixer open", () => {
	const VOLUME: HudVisibility = { volume: true, brightness: false };
	const BRIGHTNESS: HudVisibility = { volume: false, brightness: true };

	test("closes the mixer when volume comes back while still hidden", () => {
		// Volume is exiting (hidden) with the mixer open, and a key brings it back.
		expect(showingClosesMixer(NO_HUDS, "volume", true)).toBe(true);
		expect(showingClosesMixer(BRIGHTNESS, "volume", true)).toBe(true);
	});

	test("leaves the mixer alone otherwise", () => {
		// Volume already up: a key or hover keeps the open mixer pinned.
		expect(showingClosesMixer(VOLUME, "volume", true)).toBe(false);
		// Mixer closed: nothing to close.
		expect(showingClosesMixer(NO_HUDS, "volume", false)).toBe(false);
		// Brightness never touches the mixer.
		for (const visible of [NO_HUDS, VOLUME, BRIGHTNESS]) {
			expect(showingClosesMixer(visible, "brightness", true)).toBe(false);
		}
	});

	test("a brightness key on opposite edges hides volume, and volume's return then closes the mixer", () => {
		// Mixer open on the left volume HUD; brightness (right) replaces it.
		let visible = showHud(VOLUME, "brightness", "opposite");
		expect(visible).toEqual(BRIGHTNESS);
		// A volume key during volume's exit: the mixer must close first.
		expect(showingClosesMixer(visible, "volume", true)).toBe(true);
		visible = showHud(visible, "volume", "opposite");
		expect(visible).toEqual(VOLUME);
	});
});

describe("monitor geometry sync", () => {
	const VOLUME: HudVisibility = { volume: true, brightness: false };
	const BOTH: HudVisibility = { volume: true, brightness: true };
	const STACKED = { volume: -114, brightness: 114 };
	const CENTRED = { volume: 0, brightness: 0 };

	const run = (state: GeometrySync, ...events: GeometryEvent[]) =>
		events.reduce(nextGeometry, state);
	const showing = (request: number): GeometryEvent => ({ type: "request", request, showing: true });
	const refresh = (request: number): GeometryEvent => ({ type: "request", request });
	const reply = (request: number, height: number | null, ratio = 1): GeometryEvent => ({
		type: "reply",
		request,
		height,
		ratio
	});
	// The layout the overlay draws from a sync, at bloom-scale 1, both HUDs on the left.
	const offsets = (state: GeometrySync) =>
		hudSlotOffsets("left", "left", state.geometry?.height ?? 0, (state.geometry?.ratio ?? 0) * 1);

	test("a hidden overlay shows once the read made for this showing lands", () => {
		let state = NO_GEOMETRY;
		expect(hudDisplay(state, VOLUME, NO_HUDS, false)).toEqual({ draw: NO_HUDS, show: false });
		state = run(state, showing(1));
		expect(hudDisplay(state, VOLUME, NO_HUDS, false)).toEqual({ draw: NO_HUDS, show: false });
		state = run(state, reply(1, 1080));
		expect(state.geometry).toEqual({ height: 1080, ratio: 1 });
		expect(hudDisplay(state, VOLUME, NO_HUDS, false)).toEqual({ draw: VOLUME, show: true });
		expect(offsets(state)).toEqual(STACKED);
	});

	test("a read made while hidden, before the showing, can't bring it on screen", () => {
		// A resize while hidden: good, but the monitor may change again unseen.
		let state = run(NO_GEOMETRY, refresh(1), reply(1, 1080));
		expect(state.fresh).toBe(true);
		expect(geometryCurrent(state, false)).toBe(false);
		expect(hudDisplay(state, VOLUME, NO_HUDS, false).show).toBe(false);
		state = run(state, showing(2), reply(2, 1080));
		expect(hudDisplay(state, VOLUME, NO_HUDS, false).show).toBe(true);
	});

	test("going off screen means the next showing needs its own read", () => {
		let state = run(NO_GEOMETRY, showing(1), reply(1, 1080));
		expect(geometryCurrent(state, false)).toBe(true);
		state = run(state, { type: "hidden" });
		expect(geometryCurrent(state, false)).toBe(false);
		expect(hudDisplay(state, VOLUME, NO_HUDS, false)).toEqual({ draw: NO_HUDS, show: false });
	});

	test("a failed first read keeps the HUD off screen, never centred, until a read succeeds", () => {
		let state = run(NO_GEOMETRY, showing(1), reply(1, null));
		expect(state.geometry).toBeNull();
		expect(state.failures).toBe(1);
		expect(hudDisplay(state, VOLUME, NO_HUDS, false)).toEqual({ draw: NO_HUDS, show: false });
		// Retries, backing off, are plain reads; a good one lands.
		state = run(state, refresh(2), reply(2, null));
		expect(state.failures).toBe(2);
		expect(hudDisplay(state, VOLUME, NO_HUDS, false).show).toBe(false);
		state = run(state, refresh(3), reply(3, 1080));
		expect(state.failures).toBe(0);
		expect(hudDisplay(state, VOLUME, NO_HUDS, false)).toEqual({ draw: VOLUME, show: true });
		expect(offsets(state)).toEqual(STACKED);
	});

	test("a failed read for a new showing doesn't fall back to the last good geometry", () => {
		let state = run(NO_GEOMETRY, showing(1), reply(1, 1080), { type: "hidden" });
		state = run(state, showing(2), reply(2, null));
		expect(state.geometry).toEqual({ height: 1080, ratio: 1 });
		expect(hudDisplay(state, VOLUME, NO_HUDS, false)).toEqual({ draw: NO_HUDS, show: false });
	});

	test("bad replies count as failures", () => {
		for (const [height, ratio] of [
			[0, 1],
			[-768, 1],
			[767.5, 1],
			[Number.NaN, 1],
			[1080, 0],
			[1080, Number.NaN],
			[1080, Number.POSITIVE_INFINITY]
		]) {
			const state = run(NO_GEOMETRY, showing(1), reply(1, height, ratio));
			expect(state.fresh).toBe(false);
			expect(state.failures).toBe(1);
		}
	});

	test("retries back off, capped, so a failing monitor is never polled in a tight loop", () => {
		expect([1, 2, 3, 4, 5, 10].map(geometryRetryDelay)).toEqual([250, 500, 1000, 2000, 2000, 2000]);
	});

	test("a stale reply after a newer read is dropped", () => {
		// The showing read, then a resize read; the newer answers first.
		let state = run(NO_GEOMETRY, showing(1), refresh(2), reply(2, 768, 1.75));
		expect(state.geometry).toEqual({ height: 768, ratio: 1.75 });
		expect(hudDisplay(state, VOLUME, NO_HUDS, false).show).toBe(true);
		state = run(state, reply(1, 1080, 1));
		expect(state.geometry).toEqual({ height: 768, ratio: 1.75 });
		// And a stale reply before the newer one lands changes nothing either.
		state = run(NO_GEOMETRY, showing(1), refresh(2), reply(1, 1080));
		expect(state.fresh).toBe(false);
		expect(state.geometry).toBeNull();
		expect(hudDisplay(state, VOLUME, NO_HUDS, false).show).toBe(false);
	});

	test("a monitor too short to stack: cards on screen hold, then move when the read lands", () => {
		// On screen, both stacked on 1080 px at 175% (788 rows needed).
		let state = run(NO_GEOMETRY, showing(1), reply(1, 1080, 1.75));
		expect(offsets(state)).toEqual(STACKED);
		let drawn = hudDisplay(state, VOLUME, NO_HUDS, true).draw;
		expect(drawn).toEqual(VOLUME);
		// A resize starts a refresh. Volume holds its card; brightness, wanted
		// now, waits rather than appear in a layout about to change.
		state = run(state, refresh(2));
		let display = hudDisplay(state, BOTH, drawn, true);
		expect(display.draw).toEqual(VOLUME);
		expect(offsets(state)).toEqual(STACKED);
		drawn = display.draw;
		// 768 px lands: centred, and brightness may appear.
		state = run(state, reply(2, 768, 1.75));
		display = hudDisplay(state, BOTH, drawn, true);
		expect(display.draw).toEqual(BOTH);
		expect(offsets(state)).toEqual(CENTRED);
	});

	test("a monitor tall enough to stack again: centred cards move up and down when the read lands", () => {
		let state = run(NO_GEOMETRY, showing(1), reply(1, 768, 1.75));
		expect(offsets(state)).toEqual(CENTRED);
		const drawn = hudDisplay(state, BOTH, NO_HUDS, true).draw;
		expect(drawn).toEqual(BOTH);
		state = run(state, refresh(2));
		expect(hudDisplay(state, BOTH, drawn, true).draw).toEqual(BOTH);
		expect(offsets(state)).toEqual(CENTRED);
		state = run(state, reply(2, 1080, 1.75));
		expect(hudDisplay(state, BOTH, drawn, true).draw).toEqual(BOTH);
		expect(offsets(state)).toEqual(STACKED);
	});

	test("a HUD hidden while a refresh is out waits for it if wanted again", () => {
		let state = run(NO_GEOMETRY, showing(1), reply(1, 1080));
		let drawn = hudDisplay(state, BOTH, NO_HUDS, true).draw;
		state = run(state, refresh(2));
		// Brightness hides (its timer), then a key wants it back before the read lands.
		drawn = hudDisplay(state, VOLUME, drawn, true).draw;
		expect(drawn).toEqual(VOLUME);
		drawn = hudDisplay(state, BOTH, drawn, true).draw;
		expect(drawn).toEqual(VOLUME);
		state = run(state, reply(2, 1080));
		expect(hudDisplay(state, BOTH, drawn, true).draw).toEqual(BOTH);
	});

	test("a refresh never takes away the card under an open mixer, and its zone follows the layout", () => {
		const MIXER = HUD_CARD_WIDTH + 200;
		let state = run(NO_GEOMETRY, showing(1), reply(1, 1080, 1.75));
		const drawn = hudDisplay(state, VOLUME, NO_HUDS, true).draw;
		const zone = (sync: GeometrySync) =>
			hudHomeZones(1920 / 1.75, 1080 / 1.75, 1, "left", "left", offsets(sync), MIXER)[0];
		const stackedZone = zone(state);
		state = run(state, refresh(2));
		// Still drawn, so the mixer stays open, in the last good layout.
		expect(hudDisplay(state, VOLUME, drawn, true).draw).toEqual(VOLUME);
		expect(zone(state)).toEqual(stackedZone);
		// The read lands: centred. The widened zone moves with the card.
		state = run(state, reply(2, 768, 1.75));
		expect(hudDisplay(state, VOLUME, drawn, true).draw).toEqual(VOLUME);
		const centredZone = zone(state);
		expect(centredZone.y).toBe(stackedZone.y + 114);
		expect(centredZone.width).toBe(stackedZone.width);
	});
});

describe("the mixer when the HUDs can't stack", () => {
	const VOLUME: HudVisibility = { volume: true, brightness: false };
	const BRIGHTNESS: HudVisibility = { volume: false, brightness: true };
	const BOTH: HudVisibility = { volume: true, brightness: true };

	test("brightness taking volume's centred place closes an open mixer at once", () => {
		const next = showHud(VOLUME, "brightness", "centred");
		expect(next).toEqual(BRIGHTNESS);
		expect(hidingVolumeClosesMixer(VOLUME, next, "centred", true)).toBe(true);
	});

	test("a layout change that drops volume, centred, closes the mixer too", () => {
		const next = fitHudsToLayout(BOTH, "brightness", "centred");
		expect(hidingVolumeClosesMixer(BOTH, next, "centred", true)).toBe(true);
	});

	test("the mixer retracts with its HUD everywhere else, as before", () => {
		// Opposite edges: the brightness HUD is on the other edge.
		const opposite = showHud(VOLUME, "brightness", "opposite");
		expect(hidingVolumeClosesMixer(VOLUME, opposite, "opposite", true)).toBe(false);
		// Stacked: brightness doesn't hide volume, and volume's own timeout
		// retracts the mixer in its slot, clear of brightness.
		expect(showHud(VOLUME, "brightness", "stacked")).toEqual(BOTH);
		expect(hidingVolumeClosesMixer(BOTH, BRIGHTNESS, "stacked", true)).toBe(false);
	});

	test("nothing to close without an open mixer, or with volume staying", () => {
		expect(hidingVolumeClosesMixer(VOLUME, BRIGHTNESS, "centred", false)).toBe(false);
		expect(hidingVolumeClosesMixer(VOLUME, VOLUME, "centred", true)).toBe(false);
		expect(hidingVolumeClosesMixer(BRIGHTNESS, BRIGHTNESS, "centred", true)).toBe(false);
	});

	test("volume back during its exit, centred: the mixer is already closed, so it starts plain", () => {
		// Brightness took over and closed the mixer when volume went.
		let visible = showHud(VOLUME, "brightness", "centred");
		const mixerOpen = !hidingVolumeClosesMixer(VOLUME, visible, "centred", true);
		expect(mixerOpen).toBe(false);
		// Volume returns mid-exit: nothing left to close, and brightness goes.
		expect(showingClosesMixer(visible, "volume", mixerOpen)).toBe(false);
		visible = showHud(visible, "volume", "centred");
		expect(visible).toEqual(VOLUME);
	});

	test("volume back during its exit on opposite edges: the still-open mixer closes first", () => {
		// The mixer retracts with volume's exit there, so it is still open.
		let visible = showHud(VOLUME, "brightness", "opposite");
		expect(hidingVolumeClosesMixer(VOLUME, visible, "opposite", true)).toBe(false);
		expect(showingClosesMixer(visible, "volume", true)).toBe(true);
		visible = showHud(visible, "volume", "opposite");
		expect(visible).toEqual(VOLUME);
	});
});

describe("edge hover on a shared edge", () => {
	const VOLUME: HudVisibility = { volume: true, brightness: false };
	const BRIGHTNESS: HudVisibility = { volume: false, brightness: true };
	const BOTH: HudVisibility = { volume: true, brightness: true };

	// What a run of hover starts shows: each start shows its HUD if
	// `hoverWanted` allows it, as the overlay's handler does.
	function startHovers(huds: ("volume" | "brightness")[], layout: HudLayout) {
		let hovered = NO_HUDS;
		let visible = NO_HUDS;
		for (const hud of huds) {
			hovered = { ...hovered, [hud]: true };
			if (hoverWanted(hovered, layout)[hud]) visible = showHud(visible, hud, layout);
		}
		return { hovered, visible };
	}

	test("stacked on the right or the left, one hover shows both HUDs", () => {
		for (const side of ["right", "left"] as HudSide[]) {
			const layout = hudLayout(side, side, 1080, 1);
			expect(layout).toBe("stacked");
			// The mouse hook sends volume's start, then brightness's.
			expect(startHovers(["volume", "brightness"], layout).visible).toEqual(BOTH);
			expect(hudSlotOffsets(side, side, 1080, 1)).toEqual({ volume: -114, brightness: 114 });
		}
	});

	test("with one HUD's edge hover off, the hook only starts the other, which shows", () => {
		for (const layout of ["stacked", "centred"] as HudLayout[]) {
			expect(startHovers(["brightness"], layout).visible).toEqual(BRIGHTNESS);
			expect(startHovers(["volume"], layout).visible).toEqual(VOLUME);
		}
	});

	test("without room to stack, one HUD at a time, volume first", () => {
		const layout = hudLayout("right", "right", 768, 1.75);
		expect(layout).toBe("centred");
		// The hook only starts volume there; and if it started both (its
		// layout ahead of the overlay's), brightness still waits.
		expect(startHovers(["volume"], layout).visible).toEqual(VOLUME);
		expect(startHovers(["volume", "brightness"], layout).visible).toEqual(VOLUME);
		expect(startHovers(["brightness", "volume"], layout).visible).toEqual(VOLUME);
		expect(hoverWanted(BOTH, layout)).toEqual(VOLUME);
	});

	test("opposite edges: each edge's hover shows its own HUD, as before", () => {
		// One edge at a time: the hook ends one hover before the other starts.
		expect(startHovers(["volume"], "opposite").visible).toEqual(VOLUME);
		expect(startHovers(["brightness"], "opposite").visible).toEqual(BRIGHTNESS);
		expect(hoverWanted(VOLUME, "opposite")).toEqual(VOLUME);
		expect(hoverWanted(BRIGHTNESS, "opposite")).toEqual(BRIGHTNESS);
	});

	test("one hover ending leaves the other HUD's hover alone", () => {
		// On the volume card, off the edge: brightness's hover ends, volume's holds.
		const hovered = { ...BOTH, brightness: false };
		expect(hoverWanted(hovered, "stacked")).toEqual(VOLUME);
		expect(hideHud(BOTH, "brightness")).toEqual(VOLUME);
	});

	test("a held-back hover shows once the overlay's layout catches up to stacked", () => {
		// Before its first monitor read the overlay sees no room: centred.
		const early = startHovers(["volume", "brightness"], hudLayout("right", "right", 0, 0));
		expect(early.visible).toEqual(VOLUME);
		// The read lands and the layout is stacked: brightness, still hovered, joins.
		const wanted = hoverWanted(early.hovered, hudLayout("right", "right", 1080, 1));
		expect(wanted).toEqual(BOTH);
		let visible = early.visible;
		for (const hud of HUDS) {
			if (wanted[hud] && !visible[hud]) visible = showHud(visible, hud, "stacked");
		}
		expect(visible).toEqual(BOTH);
	});

	test("a layout change that can't hold both keeps volume while both are hovered", () => {
		expect(layoutKeeps("brightness", BOTH)).toBe("volume");
		expect(fitHudsToLayout(BOTH, layoutKeeps("brightness", BOTH), "centred")).toEqual(VOLUME);
		// Otherwise the one shown last, as before.
		expect(layoutKeeps("brightness", VOLUME)).toBe("brightness");
		expect(layoutKeeps("brightness", NO_HUDS)).toBe("brightness");
		expect(layoutKeeps("volume", BRIGHTNESS)).toBe("volume");
	});
});
