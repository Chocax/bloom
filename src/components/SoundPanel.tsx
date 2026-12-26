import { t, useTranslation } from "../i18n";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
	Cable,
	Check,
	ChevronLeft,
	Headphones,
	Headset,
	LoaderCircle,
	Mic,
	Monitor,
	Speaker
} from "lucide-react";
import "./QuickPanel.css";

interface AudioDevice {
	id: string;
	name: string;
	kind: "speakers" | "headphones" | "headset" | "display" | "digital" | "microphone";
	is_default: boolean;
}

interface AudioDevices {
	outputs: AudioDevice[];
	inputs: AudioDevice[];
}

/** Picks up devices plugged in or switched outside Bloom while it's open. */
const REFRESH_MS = 3000;

function KindIcon({ kind }: { kind: AudioDevice["kind"] }) {
	switch (kind) {
		case "headphones":
			return <Headphones />;
		case "headset":
			return <Headset />;
		case "display":
			return <Monitor />;
		case "digital":
			return <Cable />;
		case "microphone":
			return <Mic />;
		default:
			return <Speaker />;
	}
}

interface SoundPanelProps {
	onBack: () => void;
}

/** The notch's sound view: picks the Windows default output and input. */
export function SoundPanel({ onBack }: SoundPanelProps) {
	useTranslation();
	const [devices, setDevices] = useState<AudioDevices | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	// A read that was in flight when the user switched reports the old default.
	const switchesRef = useRef(0);
	const switchingRef = useRef(false);

	const refresh = useCallback(async () => {
		const switches = switchesRef.current;
		try {
			const next = await invoke<AudioDevices>("list_audio_devices");
			if (switches === switchesRef.current && !switchingRef.current) setDevices(next);
		} catch (e) {
			console.error("[sound] list failed:", e);
			if (switches === switchesRef.current) setDevices({ outputs: [], inputs: [] });
		}
	}, []);

	useEffect(() => {
		void refresh();
		const interval = window.setInterval(() => void refresh(), REFRESH_MS);
		return () => window.clearInterval(interval);
	}, [refresh]);

	const select = async (device: AudioDevice, output: boolean) => {
		if (device.is_default || busy) return;
		switchesRef.current += 1;
		switchingRef.current = true;
		setBusy(device.id);
		setError(null);
		const group = output ? "outputs" : "inputs";
		setDevices((prev) =>
			prev
				? {
						...prev,
						[group]: prev[group].map((d) => ({ ...d, is_default: d.id === device.id }))
					}
				: prev
		);
		try {
			await invoke("set_default_audio_device", { id: device.id });
		} catch (e) {
			console.error("[sound] switch failed:", e);
			setError(device.id);
		} finally {
			switchesRef.current += 1;
			switchingRef.current = false;
			setBusy(null);
			void refresh();
		}
	};

	const renderGroup = (
		title: string,
		list: AudioDevice[],
		output: boolean,
		empty: string
	): ReactNode => (
		<div className="qp-group">
			<span className="qp-group-title">{title}</span>
			{list.length === 0 ? (
				<div className="qp-group-empty">{empty}</div>
			) : (
				<ul className="qp-list">
					{list.map((d) => (
						<li key={d.id} className={`qp-row ${d.is_default ? "active" : ""}`}>
							<button
								className="qp-row-main"
								onClick={() => void select(d, output)}
								aria-pressed={d.is_default}
								disabled={busy !== null && busy !== d.id}
							>
								<span className="qp-row-icon">
									<KindIcon kind={d.kind} />
								</span>
								<span className="qp-row-text">
									<span className="qp-row-name" title={d.name}>
										{d.name}
									</span>
									{d.is_default && <span className="qp-row-sub">{t("ui.soundPanel.inUse")}</span>}
								</span>
								{busy === d.id ? (
									<LoaderCircle className="qp-row-badge qp-spin" />
								) : (
									d.is_default && <Check className="qp-row-badge" />
								)}
							</button>
							{error === d.id && (
								<div className="qp-error">{t("ui.soundPanel.couldNotSwitch")}</div>
							)}
						</li>
					))}
				</ul>
			)}
		</div>
	);

	return (
		<div className="qp" onClick={(e) => e.stopPropagation()}>
			<div className="qp-header">
				<button
					className="qp-icon-btn"
					onClick={onBack}
					aria-label={t("ui.bluetoothPanel.backToControls")}
				>
					<ChevronLeft />
				</button>
				<span className="qp-title">{t("ui.soundPanel.title")}</span>
			</div>
			<div className="qp-body qp-scroll">
				{devices === null ? (
					<div className="qp-empty">
						<LoaderCircle className="qp-spin" />
					</div>
				) : (
					<>
						{renderGroup(
							t("ui.soundPanel.output"),
							devices.outputs,
							true,
							t("ui.soundPanel.noOutputs")
						)}
						{renderGroup(
							t("ui.soundPanel.input"),
							devices.inputs,
							false,
							t("ui.soundPanel.noInputs")
						)}
					</>
				)}
			</div>
			<button
				className="qp-footer"
				onClick={() => invoke("open_app", { appName: "ms-settings:sound" }).catch(console.error)}
			>
				{t("ui.soundPanel.moreSoundSettings")}
			</button>
		</div>
	);
}
