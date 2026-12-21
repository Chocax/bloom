import { Volume2, Sun, ArrowLeftToLine, ArrowRightToLine, MoveHorizontal } from "lucide-react";
import { SettingRow } from "./SettingRow";
import { t, useTranslation } from "../i18n";
import { asHudSide, type HudSide } from "../hudSide";

interface OverlaysTabProps {
	volumeOverlayEnabled: boolean;
	toggleVolumeOverlay: () => void;
	volumeEdgeEnabled: boolean;
	toggleVolumeEdge: () => void;
	brightnessOverlayEnabled: boolean;
	toggleBrightnessOverlay: () => void;
	brightnessEdgeEnabled: boolean;
	toggleBrightnessEdge: () => void;
	volumeOverlayPosition: HudSide;
	handleVolumeOverlayPositionChange: (position: HudSide) => void;
	brightnessOverlayPosition: HudSide;
	handleBrightnessOverlayPositionChange: (position: HudSide) => void;
}

const edgeIcon = (side: HudSide) => (side === "left" ? ArrowLeftToLine : ArrowRightToLine);

const edgeDesc = (side: HudSide) =>
	t(side === "left" ? "settings.overlays.edgeDescLeft" : "settings.overlays.edgeDescRight");

function SideSelect({
	value,
	fallback,
	onChange
}: {
	value: HudSide;
	fallback: HudSide;
	onChange: (position: HudSide) => void;
}) {
	return (
		<select
			className="settings-select"
			value={value}
			onChange={(e) => onChange(asHudSide(e.target.value, fallback))}
		>
			<option value="left">{t("common.left")}</option>
			<option value="right">{t("common.right")}</option>
		</select>
	);
}

export function OverlaysTab({
	volumeOverlayEnabled,
	toggleVolumeOverlay,
	volumeEdgeEnabled,
	toggleVolumeEdge,
	brightnessOverlayEnabled,
	toggleBrightnessOverlay,
	brightnessEdgeEnabled,
	toggleBrightnessEdge,
	volumeOverlayPosition,
	handleVolumeOverlayPositionChange,
	brightnessOverlayPosition,
	handleBrightnessOverlayPositionChange
}: OverlaysTabProps) {
	useTranslation();
	// With both HUDs on one edge and volume able to open from it, the edge is
	// shared: one hover opens both when they stack, else volume first (see
	// `hud::edge_claims` in services.rs). Settings can't tell which applies,
	// so the hint covers both.
	const volumeOwnsSharedEdge =
		volumeOverlayPosition === brightnessOverlayPosition &&
		volumeOverlayEnabled &&
		volumeEdgeEnabled;

	return (
		<>
			<div className="setting-group-label">{t("settings.groups.overlays")}</div>
			<div className="setting-group">
				<SettingRow
					previewId="volume-hud"
					icon={Volume2}
					label={t("settings.overlays.volume")}
					desc={t("settings.overlays.volumeDesc")}
				>
					<label className="toggle-switch">
						<input type="checkbox" checked={volumeOverlayEnabled} onChange={toggleVolumeOverlay} />
						<span className="slider"></span>
					</label>
				</SettingRow>

				{volumeOverlayEnabled && (
					<SettingRow
						previewId="volume-position"
						icon={MoveHorizontal}
						label={t("settings.overlays.position")}
						desc={t("settings.overlays.volumePositionDesc")}
					>
						<SideSelect
							value={volumeOverlayPosition}
							fallback="left"
							onChange={handleVolumeOverlayPositionChange}
						/>
					</SettingRow>
				)}

				{volumeOverlayEnabled && (
					<SettingRow
						previewId="volume-edge-hover"
						icon={edgeIcon(volumeOverlayPosition)}
						label={t("settings.overlays.volumeEdge")}
						desc={edgeDesc(volumeOverlayPosition)}
					>
						<label className="toggle-switch">
							<input type="checkbox" checked={volumeEdgeEnabled} onChange={toggleVolumeEdge} />
							<span className="slider"></span>
						</label>
					</SettingRow>
				)}

				<SettingRow
					previewId="brightness-hud"
					icon={Sun}
					label={t("settings.overlays.brightness")}
					desc={t("settings.overlays.brightnessDesc")}
				>
					<label className="toggle-switch">
						<input
							type="checkbox"
							checked={brightnessOverlayEnabled}
							onChange={toggleBrightnessOverlay}
						/>
						<span className="slider"></span>
					</label>
				</SettingRow>

				{brightnessOverlayEnabled && (
					<SettingRow
						previewId="brightness-position"
						icon={MoveHorizontal}
						label={t("settings.overlays.position")}
						desc={t("settings.overlays.brightnessPositionDesc")}
					>
						<SideSelect
							value={brightnessOverlayPosition}
							fallback="right"
							onChange={handleBrightnessOverlayPositionChange}
						/>
					</SettingRow>
				)}

				{brightnessOverlayEnabled && (
					<SettingRow
						previewId="brightness-edge-hover"
						icon={edgeIcon(brightnessOverlayPosition)}
						label={t("settings.overlays.brightnessEdge")}
						desc={
							volumeOwnsSharedEdge
								? t("settings.overlays.edgeSharedDesc")
								: edgeDesc(brightnessOverlayPosition)
						}
						divider={false}
					>
						<label className="toggle-switch">
							<input
								type="checkbox"
								checked={brightnessEdgeEnabled}
								onChange={toggleBrightnessEdge}
							/>
							<span className="slider"></span>
						</label>
					</SettingRow>
				)}
			</div>
		</>
	);
}
