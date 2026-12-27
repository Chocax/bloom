/**
 * Wraps an async action so a call made while a previous one is still running
 * is ignored. The guard lasts exactly as long as the action, so a fast
 * second click after it finishes is accepted, unlike a fixed debounce.
 */
export function singleFlight<A extends unknown[]>(
	action: (...args: A) => Promise<unknown>
): (...args: A) => Promise<void> {
	let running = false;
	return async (...args: A) => {
		if (running) return;
		running = true;
		try {
			await action(...args);
		} finally {
			running = false;
		}
	};
}
