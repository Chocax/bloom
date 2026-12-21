// Drag and drop onto the dock from other apps (see src-tauri/src/dock_drop.rs).

/** One dragged item: a file path, or an app's id for an app dragged from Start. */
export interface DraggedItem {
	path: string;
	name: string;
}

/** A `dock-drag` event from the dock's native drop target. Positions are in
 * physical pixels of the dock window. */
export interface DockDragEvent {
	kind: "enter" | "over" | "leave" | "drop";
	x?: number;
	y?: number;
	items?: DraggedItem[];
}

/** How long a file dragged over a running app's icon waits before its window
 * comes forward, as on the taskbar. */
export const DRAG_RAISE_DELAY_MS = 600;

/** Matches `is_app_item` in dock_drop.rs: programs, shortcuts and app ids are
 * pinned; everything else is a file to open. */
export function isAppItem(path: string): boolean {
	const lower = path.toLowerCase();
	return (
		lower.endsWith(".exe") ||
		lower.endsWith(".lnk") ||
		(!path.includes("\\") && !path.includes("/") && path.trim().length > 0)
	);
}

/** A drag pins when everything in it is an app. */
export function isPinningDrag(items: DraggedItem[]): boolean {
	return items.length > 0 && items.every((item) => isAppItem(item.path));
}

/** Files a dropped drag can hand to an app: real paths, not virtual shell
 * items (`::{…}` folders such as This PC). */
export function droppedFiles(items: DraggedItem[]): string[] {
	return items.map((item) => item.path).filter((path) => !path.startsWith("::") && path.includes("\\"));
}

/** Where a pin dropped at `x` goes among pinned icons centred at `centers`
 * (left to right): before the first icon whose centre is right of it. */
export function insertionIndex(x: number, centers: number[]): number {
	const index = centers.findIndex((center) => x < center);
	return index === -1 ? centers.length : index;
}
