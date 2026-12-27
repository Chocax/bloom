export interface AppInfo {
	name: string;
	path: string;
	icon: string | null;
	is_running: boolean;
	is_pinned?: boolean;
	hwnd?: number;
	executable?: string;
	all_hwnds?: [number, string][];
	tray_ids?: string[];
	is_background?: boolean;
	// A pin keeps its display name, but its icon is cached under the live name.
	icon_name?: string;
	icon_path?: string;
}

// Resolve names and paths against the current pins, including in-flight user edits.
export async function refreshDockPins(
	read: () => AppInfo[] | null,
	resolve: (snapshot: AppInfo[]) => Promise<AppInfo[]>,
	apply: (apps: AppInfo[]) => void
) {
	let snapshot = read();
	while (snapshot) {
		const refreshed = await resolve(snapshot);
		const current = read();
		if (current === snapshot) {
			if (
				refreshed.some(
					(app, index) =>
						app.path !== current[index].path ||
						app.name !== current[index].name ||
						(!!app.executable && !current[index].executable)
				)
			) {
				apply(
					current.map((app, index) => ({
						...app,
						name: refreshed[index].name,
						path: refreshed[index].path,
						executable: app.executable || refreshed[index].executable
					}))
				);
			}
			return;
		}
		snapshot = current;
	}
}

export interface TrayApp {
	name: string;
	path: string;
	tray_ids: string[];
	/** Per-icon tooltip aligned with `tray_ids`; empty entries use `name`. */
	tray_names?: string[];
	window_handles: number[];
}

export function dockIconKey(
	app: Pick<AppInfo, "path" | "name" | "hwnd" | "icon_name" | "icon_path">,
	isHost: boolean
) {
	const path = app.icon_path ?? app.path;
	return isHost
		? `${path}:${(app.icon_name ?? app.name).toLowerCase()}`
		: app.hwnd
			? `${path}-${app.hwnd}`
			: path;
}

// Match an AUMID to an executable inside its exact Windows package family.
// Requiring the same display name avoids merging separate apps shipped in one
// package; two different AUMIDs never match through this fallback.
export function matchesPackagedExecutable(
	a: Pick<AppInfo, "path" | "name">,
	b: Pick<AppInfo, "path" | "name">
): boolean {
	if (!a.name.trim() || a.name.trim().toLowerCase() !== b.name.trim().toLowerCase()) return false;
	const family = (path: string) => {
		const match = /^([^/\\!]+_[^/\\!_]+)![^/\\!]+$/.exec(path.toLowerCase());
		return match?.[1];
	};
	const executableFamily = (path: string) => {
		const match = /(?:^|\/)windowsapps\/([^/]+)\/.+\.exe$/.exec(
			path.toLowerCase().replace(/\\/g, "/")
		);
		if (!match) return undefined;
		const parts = match[1].split("_");
		if (parts.length !== 5 || !/^\d+\.\d+\.\d+\.\d+$/.test(parts[1]) || !parts[4]) return undefined;
		return `${parts[0]}_${parts[4]}`;
	};
	const aFamily = family(a.path);
	const bFamily = family(b.path);
	if (!!aFamily === !!bFamily) return false;
	return aFamily ? aFamily === executableFamily(b.path) : bFamily === executableFamily(a.path);
}

/** A browser-installed web app's shell id, such as Chrome._crx_<app id>. */
export const isWebAppId = (path: string) => !/[\\/]/.test(path) && path.toLowerCase().includes("_crx_");

const BROWSER_HOSTS = ["chrome.exe", "msedge.exe", "brave.exe", "vivaldi.exe"];
const isBrowserProcess = (path: string) => BROWSER_HOSTS.some((host) => path.toLowerCase().endsWith(host));

/**
 * What to pin for a dock item. A web app's window runs as its browser
 * (chrome.exe), so pinning that would launch the browser and show its icon;
 * pin the installed web app it is instead, found by name among the installed
 * apps, which launches the web app and carries its icon.
 */
export function pinnableApp(app: AppInfo, installed: AppInfo[]): AppInfo {
	if (!isBrowserProcess(app.path)) return app;
	const name = app.name.toLowerCase();
	const webApp = installed.find((i) => isWebAppId(i.path) && i.name.toLowerCase() === name);
	return webApp ? { ...app, path: webApp.path } : app;
}

/**
 * Whether a pin may stand for a running window found only by its program
 * (the same executable). A browser runs the browser and every web app
 * installed from it, all as one program, so a browser window counts only
 * with the pin's own name: a pin must never claim another web app's window
 * (a Netflix pin showing as a running YouTube), and a web app pin matches
 * nothing by its program at all.
 */
export function canMatchByProgram(pin: AppInfo, window: AppInfo): boolean {
	if (isWebAppId(pin.path)) return false;
	if (!isBrowserProcess(window.executable ?? window.path)) return true;
	return pin.name.toLowerCase() === window.name.toLowerCase();
}

/**
 * Whether an app pinned by its shell id and a window's program are the same
 * app: the installed-apps scan reads which program each id starts. Only file
 * names are compared, since an app can start its window from another folder
 * (Docker Desktop does).
 */
export function matchesPinnedExecutable(a: AppInfo, b: AppInfo): boolean {
	const isId = (app: AppInfo) => !/[\\/]/.test(app.path);
	if (isId(a) === isId(b)) return false;
	const [pin, window] = isId(a) ? [a, b] : [b, a];
	const windowExe = window.executable || window.path.split(/[\\/]/).pop();
	return (
		!!pin.executable &&
		pin.executable.toLowerCase() === windowExe?.toLowerCase() &&
		canMatchByProgram(pin, window)
	);
}

/**
 * Whether a web app pinned by its id and a browser window are the same app:
 * a web app's window is its browser's process, titled with the app's name.
 */
export function isSameWebApp(a: AppInfo, b: AppInfo): boolean {
	const [pin, window] = isWebAppId(a.path) ? [a, b] : [b, a];
	return (
		isWebAppId(pin.path) &&
		isBrowserProcess(window.path) &&
		pin.name.toLowerCase() === window.name.toLowerCase()
	);
}

const trayPath = (app: TrayApp) => app.path.toLowerCase().replace(/\\/g, "/");

export function selectHiddenTrayApps(tray: TrayApp[], dock: AppInfo[]): TrayApp[] {
	const represented = new Set(dock.flatMap((app) => app.tray_ids ?? []));
	const hidden: TrayApp[] = [];
	for (const app of tray) {
		const tray_ids: string[] = [];
		const tray_names: string[] = [];
		app.tray_ids.forEach((id, index) => {
			if (!id || represented.has(id)) return;
			represented.add(id);
			tray_ids.push(id);
			tray_names.push(app.tray_names?.[index] ?? "");
		});
		if (!tray_ids.length) continue;
		const next = { ...app, tray_ids };
		if (app.tray_names) next.tray_names = tray_names;
		hidden.push(next);
	}
	return hidden;
}

/** Display name for one tray icon, falling back to the app's display name. */
export function trayIconLabel(app: TrayApp, index: number): string {
	return app.tray_names?.[index]?.trim() || app.name;
}

/**
 * Tray ids to try for a click or right-click: the icon the user picked first,
 * then the app's other icons if that registry entry is stale.
 */
export function trayInteractionIds(app: TrayApp, selected: string): string[] {
	return [...new Set([selected, ...app.tray_ids].filter(Boolean))];
}

/** Paths of apps hidden from the dock while they only run in the background. */
export function parseHiddenBackgroundPaths(value: unknown): string[] {
	let parsed: unknown = value;
	if (typeof value === "string") {
		try {
			parsed = JSON.parse(value);
		} catch {
			return [];
		}
	}
	if (!Array.isArray(parsed)) return [];
	return [
		...new Set(
			parsed
				.filter((path): path is string => typeof path === "string")
				.map((path) => path.trim().toLowerCase())
				.filter(Boolean)
		)
	];
}

const isBrowserHostPath = (p: string) => /(msedge|chrome|brave|vivaldi|firefox)\.exe$/i.test(p);

const ownsVisibleWindow = (window: AppInfo, tray: TrayApp) =>
	(window.all_hwnds ?? (window.hwnd ? [[window.hwnd, window.name]] : [])).some(([hwnd]) =>
		tray.window_handles.includes(hwnd as number)
	) ||
	// A window whose UI runs in a helper process (Steam's steamwebhelper.exe)
	// is reported under the app's own exe; its tray icon belongs to that exe.
	// Browser hosts are excluded: one exe hosts many unrelated web apps.
	matchesPackagedExecutable(window, tray) ||
	(!isBrowserHostPath(window.path) &&
		window.path.toLowerCase().replace(/\\/g, "/") === trayPath(tray));

// An unpinned notification icon becomes a dock item only after its app has
// appeared with a window. Pinned apps are eligible immediately at startup.
// Forget observed apps when their tray icon exits, so a later tray-only launch
// does not inherit a previous session's dock slot.
export function selectDockTrayApps(
	windows: AppInfo[],
	tray: TrayApp[],
	previouslyOpened: Set<string>,
	isPinned: (app: TrayApp) => boolean
): { visible: TrayApp[]; observed: Set<string> } {
	const observed = new Set<string>();
	for (const app of tray) {
		const path = trayPath(app);
		if (previouslyOpened.has(path) || windows.some((window) => ownsVisibleWindow(window, app))) {
			observed.add(path);
		}
	}
	return {
		visible: tray.filter((app) => observed.has(trayPath(app)) || isPinned(app)),
		observed
	};
}

// Associate through actual owner windows, including AUMID/PWA entries whose
// launch path differs from their executable. Never attach a tray to a different
// app just because it has the same display name or executable basename.
export function mergeTrayApps(windows: AppInfo[], tray: TrayApp[]): AppInfo[] {
	const result = windows.map((app) => ({
		...app,
		is_background: false,
		tray_ids: undefined as string[] | undefined
	}));
	for (const app of tray) {
		const owners = result.filter((item) => ownsVisibleWindow(item, app));
		if (owners.length) {
			// A browser tray can own several unrelated PWAs. Keep the running
			// items distinct and don't give any one PWA the browser's tray menu.
			if (owners.length === 1) owners[0].tray_ids = app.tray_ids;
			continue;
		}
		result.push({
			name: app.name,
			path: app.path,
			icon: null,
			is_running: true,
			is_background: true,
			all_hwnds: [],
			tray_ids: app.tray_ids,
			executable: app.path.split(/[\\/]/).pop()
		});
	}
	return result;
}
