import {
	Wifi,
	Bluetooth,
	Speaker,
	Power,
	PanelBottom,
	PanelTop,
	BellOff,
	BatteryCharging,
	LayoutGrid,
	Bell,
	Settings,
	RotateCw,
	SunMoon,
	Contrast,
	MicOff,
	Coffee,
	Lock,
	Volume2,
	SunMedium,
	type LucideIcon
} from "lucide-react";
import type {
	CommandCenterButtonId,
	CommandCenterSection,
	CommandCenterSliderId,
	CommandCenterTileId
} from "./commandCenter";

/** Label and icon shown for a Command Center item in the editor, library and settings. */
export interface CommandCenterItemMeta {
	labelKey: string;
	icon: LucideIcon;
}

export const COMMAND_CENTER_TILE_META: Record<CommandCenterTileId, CommandCenterItemMeta> = {
	wifi: { labelKey: "notch.commandCenter.wifi", icon: Wifi },
	bluetooth: { labelKey: "notch.commandCenter.bluetooth", icon: Bluetooth },
	sound: { labelKey: "notch.commandCenter.sound", icon: Speaker },
	power: { labelKey: "notch.commandCenter.power", icon: Power },
	"dock-mode": { labelKey: "notch.commandCenter.dockMode", icon: PanelBottom },
	"notch-mode": { labelKey: "notch.commandCenter.notchMode", icon: PanelTop }
};

export const COMMAND_CENTER_BUTTON_META: Record<CommandCenterButtonId, CommandCenterItemMeta> = {
	"do-not-disturb": {
		labelKey: "notch.commandCenter.buttonDoNotDisturb",
		icon: BellOff
	},
	"energy-saver": {
		labelKey: "notch.commandCenter.buttonEnergySaver",
		icon: BatteryCharging
	},
	"system-tray": {
		labelKey: "notch.commandCenter.systemTray",
		icon: LayoutGrid
	},
	"notification-center": {
		labelKey: "notch.commandCenter.notificationCenter",
		icon: Bell
	},
	"bloom-settings": {
		labelKey: "notch.commandCenter.bloomSettings",
		icon: Settings
	},
	"restart-bloom": {
		labelKey: "notch.commandCenter.restartBloom",
		icon: RotateCw
	},
	"night-light": {
		labelKey: "notch.commandCenter.buttonNightLight",
		icon: SunMoon
	},
	"dark-mode": {
		labelKey: "notch.commandCenter.buttonDarkMode",
		icon: Contrast
	},
	"mic-mute": {
		labelKey: "notch.commandCenter.buttonMicMute",
		icon: MicOff
	},
	"keep-awake": {
		labelKey: "notch.commandCenter.buttonKeepAwake",
		icon: Coffee
	},
	"lock-pc": {
		labelKey: "notch.commandCenter.buttonLockPc",
		icon: Lock
	}
};

export const COMMAND_CENTER_SLIDER_META: Record<CommandCenterSliderId, CommandCenterItemMeta> = {
	volume: { labelKey: "notch.commandCenter.volume", icon: Volume2 },
	brightness: { labelKey: "notch.commandCenter.brightness", icon: SunMedium }
};

export function commandCenterItemMeta(
	section: CommandCenterSection,
	id: string
): CommandCenterItemMeta | undefined {
	if (section === "tiles") return COMMAND_CENTER_TILE_META[id as CommandCenterTileId];
	if (section === "buttons") return COMMAND_CENTER_BUTTON_META[id as CommandCenterButtonId];
	return COMMAND_CENTER_SLIDER_META[id as CommandCenterSliderId];
}
