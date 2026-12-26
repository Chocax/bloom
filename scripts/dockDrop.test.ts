import { expect, test } from "bun:test";
import { droppedFiles, insertionIndex, isAppItem, isPinningDrag } from "../src/dockDrop";

test("programs, shortcuts and app ids are apps; other paths are files", () => {
	for (const app of ["C:\\Tools\\tool.EXE", "C:\\Start\\Tool.lnk", "MSEdge", "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"]) {
		expect(isAppItem(app)).toBe(true);
	}
	for (const file of ["C:\\Notes\\todo.txt", "C:\\Pictures", "\\\\server\\share\\a.pdf", " "]) {
		expect(isAppItem(file)).toBe(false);
	}
});

test("a drag pins only when everything in it is an app", () => {
	const item = (path: string) => ({ path, name: "" });
	expect(isPinningDrag([])).toBe(false);
	expect(isPinningDrag([item("C:\\a.exe"), item("MSEdge")])).toBe(true);
	expect(isPinningDrag([item("C:\\a.exe"), item("C:\\b.txt")])).toBe(false);
});

test("only real paths are handed to an app", () => {
	const item = (path: string) => ({ path, name: "" });
	expect(droppedFiles([item("C:\\a.txt"), item("::{20D04FE0-3AEA-1069-A2D8-08002B30309D}"), item("MSEdge")])).toEqual([
		"C:\\a.txt"
	]);
});

test("a pin goes before the first icon whose centre is right of the drop", () => {
	expect(insertionIndex(5, [10, 30, 50])).toBe(0);
	expect(insertionIndex(35, [10, 30, 50])).toBe(2);
	expect(insertionIndex(90, [10, 30, 50])).toBe(3);
	expect(insertionIndex(10, [])).toBe(0);
});
