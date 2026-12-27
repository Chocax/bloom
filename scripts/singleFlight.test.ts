import { expect, test } from "bun:test";
import { singleFlight } from "../src/singleFlight";

test("calls made while the action runs are ignored", async () => {
	let finish!: () => void;
	let calls = 0;
	const run = singleFlight(() => {
		calls += 1;
		return new Promise<void>((resolve) => { finish = resolve; });
	});
	const first = run();
	await run();
	await run();
	expect(calls).toBe(1);
	finish();
	await first;
});

test("the next call is accepted once the action has finished", async () => {
	let calls = 0;
	const run = singleFlight(async () => { calls += 1; });
	await run();
	await run();
	expect(calls).toBe(2);
});

test("a failing action releases the guard", async () => {
	let calls = 0;
	const run = singleFlight(async () => {
		calls += 1;
		throw new Error("boom");
	});
	await expect(run()).rejects.toThrow("boom");
	await expect(run()).rejects.toThrow("boom");
	expect(calls).toBe(2);
});
