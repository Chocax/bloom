import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
	COMMAND_TOGGLES,
	isCommandToggle,
	type CommandCenterButtonId,
	type CommandToggleId
} from "../commandCenter";

/** `null` when this PC can't do it, e.g. no microphone to mute. */
type ToggleStates = Partial<Record<CommandToggleId, boolean | null>>;

/**
 * State of the toggles among `buttons`, read while `active` so changes made
 * outside Bloom (Windows quick settings, a schedule) show up. Nothing is read
 * while the Command Center is closed.
 */
export function useCommandToggles(buttons: readonly CommandCenterButtonId[], active: boolean) {
	const [states, setStates] = useState<ToggleStates>({});
	const statesRef = useRef(states);
	statesRef.current = states;
	// A read that was in flight when the user clicked reports the old state.
	const writesRef = useRef(0);
	const shown = buttons.filter(isCommandToggle).join(",");

	const refresh = useCallback(() => {
		for (const id of shown.split(",") as CommandToggleId[]) {
			if (!COMMAND_TOGGLES[id]) continue;
			const writes = writesRef.current;
			invoke<boolean | null>(COMMAND_TOGGLES[id].get)
				.then((state) => {
					if (writes === writesRef.current) setStates((prev) => ({ ...prev, [id]: state }));
				})
				.catch((e) => console.error(`Failed to read ${id}:`, e));
		}
	}, [shown]);

	useEffect(() => {
		if (!active || !shown) return;
		refresh();
		const interval = setInterval(refresh, 5000);
		return () => clearInterval(interval);
	}, [active, shown, refresh]);

	const toggle = useCallback(
		(id: CommandToggleId) => {
			const enabled = !statesRef.current[id];
			writesRef.current += 1;
			setStates((prev) => ({ ...prev, [id]: enabled }));
			invoke(COMMAND_TOGGLES[id].set, { enabled }).catch((e) => {
				console.error(`Failed to set ${id}:`, e);
				refresh();
			});
		},
		[refresh]
	);

	return { states, toggle };
}
