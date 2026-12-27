import { describe, expect, test } from "bun:test";
import {
	canMatchByProgram,
	isSameWebApp,
	dockIconKey,
	matchesPackagedExecutable,
	matchesPinnedExecutable,
	mergeTrayApps,
	parseHiddenBackgroundPaths,
	pinnableApp,
	refreshDockPins,
	selectDockTrayApps,
	selectHiddenTrayApps,
	trayIconLabel,
	trayInteractionIds,
	type AppInfo,
	type TrayApp
} from "../src/dockApps";
const tray: TrayApp = {
	name: "Discord",
	path: "C:\\Apps\\Discord.exe",
	tray_ids: ["42"],
	window_handles: [11, 12]
};
const windowApp: AppInfo = {
	name: "Discord",
	path: "com.squirrel.Discord.Discord",
	icon: null,
	is_running: true,
	hwnd: 11,
	all_hwnds: [[11, "Discord"]]
};

describe("apps pinned by their shell id", () => {
	const pin = (path: string, executable?: string): AppInfo => ({
		name: "App",
		path,
		executable,
		icon: null,
		is_running: false
	});
	const open = (path: string): AppInfo => ({
		...pin(path, path.split("\\").pop()),
		is_running: true
	});

	test.each([
		["Google.AntigravityIDE", "C:\\Programs\\Antigravity IDE\\Antigravity IDE.exe"],
		["cc.arduino.IDE2", "C:\\Programs\\Arduino IDE\\Arduino IDE.exe"],
		["Docker.DockerForWindows.Settings", "C:\\Docker\\frontend\\Docker Desktop.exe"],
		["com.nvidia.nvapp", "C:\\NVIDIA App\\CEF\\NVIDIA App.exe"]
	])("%s matches its window by the program it starts", (id, path) => {
		const window = open(path);
		expect(matchesPinnedExecutable(pin(id, window.executable), window)).toBe(true);
		expect(matchesPinnedExecutable(window, pin(id, window.executable))).toBe(true);
	});

	test("does not match another program, an unknown one or another id", () => {
		const window = open("C:\\NVIDIA App\\CEF\\NVIDIA App.exe");
		expect(matchesPinnedExecutable(pin("cc.arduino.IDE2", "Arduino IDE.exe"), window)).toBe(false);
		expect(matchesPinnedExecutable(pin("com.nvidia.nvapp"), window)).toBe(false);
		expect(
			matchesPinnedExecutable(pin("Suite.Writer", "suite.exe"), pin("Suite.Calc", "suite.exe"))
		).toBe(false);
	});

	test("a web app never claims its browser's windows", () => {
		const window = open("C:\\Vivaldi\\vivaldi.exe");
		expect(matchesPinnedExecutable(pin("Vivaldi._crx_abc", "vivaldi.exe"), window)).toBe(false);
	});
});

describe("hidden tray icons", () => {
	test("includes apps that have never opened a window", () => {
		expect(selectHiddenTrayApps([tray], [])).toEqual([tray]);
	});

	test("excludes icons already represented by a dock item", () => {
		expect(selectHiddenTrayApps([tray], [{ ...windowApp, tray_ids: ["42"] }])).toEqual([]);
	});

	test("keeps a distinct tray icon even when its app shares a dock executable", () => {
		const app = { ...windowApp, path: tray.path, tray_ids: ["other"] };
		expect(selectHiddenTrayApps([tray], [app])).toEqual([tray]);
	});

	test("filters individual icons and removes duplicate tray ids", () => {
		const multiple = { ...tray, tray_ids: ["42", "43", "43", ""] };
		const dock = [{ ...windowApp, tray_ids: ["42"] }];
		expect(selectHiddenTrayApps([multiple, multiple], dock)).toEqual([
			{ ...multiple, tray_ids: ["43"] }
		]);
	});

	test("does not hide unrelated apps with the same display name", () => {
		expect(selectHiddenTrayApps([tray], [windowApp])).toEqual([tray]);
	});

	test("keeps per-icon names aligned when filtering tray ids", () => {
		const named = {
			...tray,
			tray_ids: ["42", "43"],
			tray_names: ["NVIDIA Settings", "NVIDIA GPU"]
		};
		expect(selectHiddenTrayApps([named], [{ ...windowApp, tray_ids: ["42"] }])).toEqual([
			{ ...named, tray_ids: ["43"], tray_names: ["NVIDIA GPU"] }
		]);
	});
});

describe("tray interactions", () => {
	const multi = {
		...tray,
		tray_ids: ["settings", "gpu", "settings"],
		tray_names: ["NVIDIA Settings", "", "NVIDIA Settings"]
	};

	test("tries the clicked icon first, then its siblings without duplicates", () => {
		expect(trayInteractionIds(multi, "gpu")).toEqual(["gpu", "settings"]);
		expect(trayInteractionIds(multi, "settings")).toEqual(["settings", "gpu"]);
	});

	test("handles single-icon apps and a stale selected id", () => {
		expect(trayInteractionIds(tray, "42")).toEqual(["42"]);
		expect(trayInteractionIds(multi, "missing")).toEqual(["missing", "settings", "gpu"]);
	});

	test("labels each icon from its own tooltip, falling back to the app name", () => {
		expect(trayIconLabel(multi, 0)).toBe("NVIDIA Settings");
		expect(trayIconLabel(multi, 1)).toBe("Discord");
		expect(trayIconLabel(multi, 2)).toBe("NVIDIA Settings");
		expect(trayIconLabel(multi, 9)).toBe("Discord");
	});
});

describe("hidden background paths", () => {
	test("reads a JSON setting, normalizes paths and removes duplicates", () => {
		expect(
			parseHiddenBackgroundPaths('["C:\\\\Apps\\\\WinHawk.exe"," c:\\\\apps\\\\winhawk.exe ",""]')
		).toEqual(["c:\\apps\\winhawk.exe"]);
	});

	test("accepts an array and ignores malformed values", () => {
		expect(parseHiddenBackgroundPaths(["C:\\Apps\\A.exe"])).toEqual(["c:\\apps\\a.exe"]);
		expect(parseHiddenBackgroundPaths("not json")).toEqual([]);
		expect(parseHiddenBackgroundPaths(null)).toEqual([]);
	});
});
test("a running pinned browser uses the live icon name without sharing another web app's icon", () => {
	const pin = {
		path: "C:\\Browser\\chrome.exe",
		name: "Chrome",
		icon_name: "Google Chrome",
		hwnd: 12
	};
	expect(dockIconKey(pin, true)).toBe("C:\\Browser\\chrome.exe:google chrome");
	expect(dockIconKey({ ...pin, icon_name: "YouTube" }, true)).not.toBe(dockIconKey(pin, true));
	expect(dockIconKey({ ...pin, icon_name: undefined }, true)).toBe(
		"C:\\Browser\\chrome.exe:chrome"
	);
	expect(dockIconKey(pin, false)).toBe("C:\\Browser\\chrome.exe-12");
	expect(dockIconKey({ ...pin, icon_path: "C:\\Updated\\chrome.exe" }, true)).toBe(
		"C:\\Updated\\chrome.exe:google chrome"
	);
});
describe("dock tray lifecycle", () => {
	test("merges a helper-owned Steam window through its resolved executable identity", () => {
		const steam = { ...tray, path: "C:\\Steam\\steam.exe", window_handles: [22] };
		const helper = {
			...windowApp,
			path: "c:/steam/Steam.exe",
			hwnd: 33,
			all_hwnds: [[33, "Steam"]] as [number, string][]
		};
		const selected = selectDockTrayApps([helper], [steam], new Set(), () => false);
		expect(selected.visible).toEqual([steam]);
		expect(mergeTrayApps([helper], selected.visible)).toMatchObject([
			{ path: helper.path, tray_ids: ["42"], is_background: false }
		]);
	});
	test("does not attach a shared browser tray by executable path alone", () => {
		const browserTray = { ...tray, path: "C:\\Browser\\brave.exe" };
		const browserWindow = {
			...windowApp,
			path: browserTray.path,
			hwnd: 99,
			all_hwnds: [[99, "Browser"]] as [number, string][]
		};
		expect(mergeTrayApps([browserWindow], [browserTray])).toHaveLength(2);
	});
	test("does not show every tray app when the dock starts", () => {
		const selected = selectDockTrayApps([], [tray], new Set(), () => false);
		expect(selected.visible).toEqual([]);
		expect(selected.observed.size).toBe(0);
	});
	test("shows an unpinned app only after its window was observed, then forgets it on exit", () => {
		const opened = selectDockTrayApps([windowApp], [tray], new Set(), () => false);
		expect(opened.visible).toEqual([tray]);
		const background = selectDockTrayApps([], [tray], opened.observed, () => false);
		expect(mergeTrayApps([], background.visible)[0].is_background).toBe(true);
		const exited = selectDockTrayApps([], [], background.observed, () => false);
		expect(exited.observed.size).toBe(0);
		expect(selectDockTrayApps([], [tray], exited.observed, () => false).visible).toEqual([]);
	});
	test("shows a pinned app's background dot immediately at startup", () => {
		const selected = selectDockTrayApps([], [tray], new Set(), (app) => app.path === tray.path);
		expect(mergeTrayApps([], selected.visible)[0]).toMatchObject({
			is_background: true,
			tray_ids: ["42"]
		});
		expect(selected.observed.size).toBe(0);
	});
	test("does not treat an unrelated same-name window as opening the tray app", () => {
		const other = { ...windowApp, hwnd: 99, all_hwnds: [[99, "Discord"]] as [number, string][] };
		expect(selectDockTrayApps([other], [tray], new Set(), () => false).visible).toEqual([]);
	});
	test("keeps a zero-window app running with exactly the tray identity", () => {
		const apps = mergeTrayApps([], [tray]);
		expect(apps).toHaveLength(1);
		expect(apps[0]).toMatchObject({
			is_running: true,
			is_background: true,
			all_hwnds: [],
			tray_ids: ["42"]
		});
		expect(apps[0].hwnd).toBeUndefined();
	});
	test("reconciles a shell-id window with its executable tray without a duplicate", () => {
		const apps = mergeTrayApps([windowApp], [tray]);
		expect(apps).toHaveLength(1);
		expect(apps[0]).toMatchObject({ path: windowApp.path, is_background: false, tray_ids: ["42"] });
		expect(windowApp.tray_ids).toBeUndefined();
	});
	test("returns to background and disappears after a true exit", () => {
		expect(mergeTrayApps([windowApp], [tray])[0].is_background).toBe(false);
		expect(mergeTrayApps([], [tray])[0].is_background).toBe(true);
		expect(mergeTrayApps([], [])).toEqual([]);
	});
	test("does not collapse independent PWAs or attach a shared tray to one of them", () => {
		const second = {
			...windowApp,
			name: "Other PWA",
			path: "other-id",
			hwnd: 12,
			all_hwnds: [[12, "Other"]] as [number, string][]
		};
		const apps = mergeTrayApps([windowApp, second], [tray]);
		expect(apps).toHaveLength(2);
		expect(apps.every((a) => !a.is_background && a.tray_ids === undefined)).toBe(true);
	});
	test("does not match a different process by display name", () => {
		const other = { ...windowApp, hwnd: 99, all_hwnds: [[99, "Discord"]] as [number, string][] };
		expect(mergeTrayApps([other], [tray])).toHaveLength(2);
	});
});

describe("packaged executable identity", () => {
	const pin = { name: "Snipping Tool", path: "Microsoft.ScreenSketch_8wekyb3d8bbwe!App" };
	const executable = {
		name: "Snipping Tool",
		path: String.raw`C:\Program Files\WindowsApps\Microsoft.ScreenSketch_11.2.3.0_x64__8wekyb3d8bbwe\SnippingTool.exe`
	};
	test("matches a package executable to its shell identity in either direction", () => {
		expect(matchesPackagedExecutable(pin, executable)).toBe(true);
		expect(matchesPackagedExecutable(executable, pin)).toBe(true);
	});
	test("keeps distinct apps and publishers separate", () => {
		expect(matchesPackagedExecutable(pin, { ...executable, name: "Other app" })).toBe(false);
		expect(
			matchesPackagedExecutable(pin, {
				...executable,
				path: executable.path.replace("8wekyb3d8bbwe", "otherpublisher")
			})
		).toBe(false);
		expect(
			matchesPackagedExecutable(pin, { ...pin, path: pin.path.replace("!App", "!Other") })
		).toBe(false);
		expect(
			matchesPackagedExecutable(pin, {
				...executable,
				path: executable.path.replace("WindowsApps", "OtherFolder")
			})
		).toBe(false);
		expect(matchesPackagedExecutable({ ...pin, name: "" }, { ...executable, name: "" })).toBe(
			false
		);
	});
	test("merges a packaged window and executable tray without a second dock item", () => {
		const window = {
			...windowApp,
			...pin,
			hwnd: 55,
			all_hwnds: [[55, pin.name]] as [number, string][]
		};
		const icon = { ...tray, ...executable, window_handles: [] };
		const selected = selectDockTrayApps([window], [icon], new Set(), () => false);
		expect(selected.visible).toEqual([icon]);
		expect(mergeTrayApps([window], [icon])).toMatchObject([
			{ path: pin.path, tray_ids: icon.tray_ids }
		]);
		expect(mergeTrayApps([window], [icon])).toHaveLength(1);
	});
});

describe("web apps", () => {
	const app = (name: string, path: string): AppInfo => ({ name, path, icon: null, is_running: false });
	const chrome = String.raw`C:\Program Files\Google\Chrome\Application\chrome.exe`;
	const installed = [
		app("Google Chrome", "Chrome"),
		app("Netflix", "Chrome._crx_eppojlglocmnohnlnionkobfln"),
		app("Spotify", "SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify")
	];

	test("pins a running web app as the web app, not its browser", () => {
		const window = { ...app("Netflix", chrome), is_running: true, executable: "chrome.exe", hwnd: 7 };
		expect(pinnableApp(window, installed).path).toBe("Chrome._crx_eppojlglocmnohnlnionkobfln");
		// The browser's own window, and a web app that isn't installed, pin as they are.
		expect(pinnableApp(app("Google Chrome", chrome), installed).path).toBe(chrome);
		expect(pinnableApp(app("YouTube", chrome), installed).path).toBe(chrome);
		// Other apps are untouched.
		const spotify = app("Spotify", String.raw`C:\Spotify\Spotify.exe`);
		expect(pinnableApp(spotify, installed)).toBe(spotify);
	});

	test("matches a pinned web app with its running window by name", () => {
		const pin = app("Netflix", "Chrome._crx_eppojlglocmnohnlnionkobfln");
		expect(isSameWebApp(pin, app("Netflix", chrome))).toBe(true);
		expect(isSameWebApp(app("Netflix", chrome), pin)).toBe(true);
		// Another web app's window, or the browser itself, isn't it.
		expect(isSameWebApp(pin, app("YouTube", chrome))).toBe(false);
		expect(isSameWebApp(pin, app("Google Chrome", chrome))).toBe(false);
		// Two plain apps aren't web apps at all.
		const spotify = String.raw`C:\Spotify\Spotify.exe`;
		expect(isSameWebApp(app("Spotify", spotify), app("Spotify", spotify))).toBe(false);
	});
});

describe("matching pins to running windows by their program", () => {
	const app = (name: string, path: string, executable?: string): AppInfo => ({
		name,
		path,
		icon: null,
		is_running: true,
		executable
	});
	const chrome = String.raw`C:\Program Files\Google\Chrome\Application\chrome.exe`;
	const youtube = app("YouTube", chrome, "chrome.exe");

	test("a web app pin never claims another browser window", () => {
		const netflix = app("Netflix", "Chrome._crx_eppojlglocmnohnlnionkobfln", "chrome.exe");
		expect(canMatchByProgram(netflix, youtube)).toBe(false);
		expect(canMatchByProgram(netflix, app("Netflix", chrome, "chrome.exe"))).toBe(false);
	});

	test("a browser window only counts with the pin's own name", () => {
		expect(canMatchByProgram(app("Google Chrome", chrome, "chrome.exe"), youtube)).toBe(false);
		expect(canMatchByProgram(app("Google Chrome", chrome, "chrome.exe"), app("Google Chrome", chrome, "chrome.exe"))).toBe(true);
	});

	test("other programs still match by executable", () => {
		const discord = app("Discord", String.raw`C:\Users\x\AppData\Local\Discord\app-1.0.9262\Discord.exe`, "Discord.exe");
		const window = app("Discord - #general", String.raw`C:\Users\x\AppData\Local\Discord\app-1.0.9264\Discord.exe`, "Discord.exe");
		expect(canMatchByProgram(discord, window)).toBe(true);
	});
});

describe("installed-app refresh of pinned apps", () => {
	const first = { ...windowApp, path: "first.exe", executable: "first.exe" };
	const second = { ...windowApp, path: "second.exe", executable: "second.exe" };

	test("retries after reordering pins while an old scan response is pending", async () => {
		let current = [first, second];
		let finishOld!: (apps: AppInfo[]) => void;
		const oldResponse = new Promise<AppInfo[]>((resolve) => {
			finishOld = resolve;
		});
		const saved: AppInfo[][] = [];
		const pending = refreshDockPins(
			() => current,
			(apps) =>
				apps[0] === first
					? oldResponse
					: Promise.resolve(apps.map((app) => ({ ...app, name: app.path }))),
			(apps) => {
				saved.push(apps);
			}
		);
		current = [second, first];
		finishOld([{ ...first, name: "outdated" }, second]);
		await pending;
		expect(saved).toEqual([
			[
				{ ...second, name: second.path },
				{ ...first, name: first.path }
			]
		]);
	});

	test("fills in a missing program and keeps one the pin already has", async () => {
		const saved: AppInfo[][] = [];
		const missing = { ...first, executable: undefined };
		const known = { ...second, executable: "known.exe" };
		const current = [missing, known];
		await refreshDockPins(
			() => current,
			async (apps) => apps.map((app) => ({ ...app, executable: "scanned.exe" })),
			(apps) => {
				saved.push(apps);
			}
		);
		expect(saved).toEqual([[{ ...missing, executable: "scanned.exe" }, known]]);
	});

	test("applies a migrated web-app identity without losing pin metadata", async () => {
		const saved: AppInfo[][] = [];
		const pin = { ...first, is_pinned: true };
		const current = [pin];
		await refreshDockPins(
			() => current,
			async () => [{ ...pin, is_pinned: undefined, path: "Chrome._crx_example" }],
			(apps) => {
				saved.push(apps);
			}
		);
		expect(saved).toEqual([[{ ...pin, path: "Chrome._crx_example" }]]);
	});
});
