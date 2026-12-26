import { t, useTranslation } from "../i18n";
import { useEffect, useState, type ComponentType } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
	ChevronLeft,
	LoaderCircle,
	Lock,
	Moon,
	Power,
	RotateCw,
	TriangleAlert,
	type LucideProps
} from "lucide-react";
import "./QuickPanel.css";

type PowerAction = "lock" | "sleep" | "restart" | "shutdown";

interface PowerRow {
	action: PowerAction;
	icon: ComponentType<LucideProps>;
	labelKey: string;
	descKey: string;
}

const ROWS: PowerRow[] = [
	{
		action: "lock",
		icon: Lock,
		labelKey: "ui.powerPanel.lock",
		descKey: "ui.powerPanel.lockDesc"
	},
	{
		action: "sleep",
		icon: Moon,
		labelKey: "ui.powerPanel.sleep",
		descKey: "ui.powerPanel.sleepDesc"
	},
	{
		action: "restart",
		icon: RotateCw,
		labelKey: "ui.powerPanel.restart",
		descKey: "ui.powerPanel.restartDesc"
	},
	{
		action: "shutdown",
		icon: Power,
		labelKey: "ui.powerPanel.shutDown",
		descKey: "ui.powerPanel.shutDownDesc"
	}
];

interface PowerPanelProps {
	onBack: () => void;
	/** Keeps the notch open while a destructive confirmation is showing. */
	onPinChange: (pinned: boolean) => void;
}

/** The notch's power view: lock, sleep, restart and shut down. */
export function PowerPanel({ onBack, onPinChange }: PowerPanelProps) {
	useTranslation();
	const [confirm, setConfirm] = useState<"restart" | "shutdown" | null>(null);
	const [busy, setBusy] = useState<PowerAction | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		onPinChange(confirm !== null);
		return () => onPinChange(false);
	}, [confirm, onPinChange]);

	const run = async (action: PowerAction) => {
		if (busy) return;
		setBusy(action);
		setError(null);
		try {
			await invoke("system_power_action", { action });
			if (action === "lock" || action === "sleep") {
				setConfirm(null);
				onBack();
			}
			setBusy(null);
		} catch (e) {
			console.error("[power] action failed:", e);
			setError(t("ui.powerPanel.failed"));
			setBusy(null);
		}
	};

	const ask = (action: "restart" | "shutdown") => {
		setError(null);
		setConfirm(action);
	};

	const title = confirm === "restart" ? t("ui.powerPanel.restartTitle") : t("ui.powerPanel.shutDownTitle");
	const confirmLabel =
		confirm === "restart" ? t("ui.powerPanel.restart") : t("ui.powerPanel.shutDown");

	return (
		<div className="qp" onClick={(e) => e.stopPropagation()}>
			<div className="qp-header">
				<button
					className="qp-icon-btn"
					onClick={onBack}
					aria-label={t("ui.bluetoothPanel.backToControls")}
					title={t("ui.bluetoothPanel.backToControls")}
				>
					<ChevronLeft />
				</button>
				<span className="qp-title">{t("ui.powerPanel.title")}</span>
			</div>
			<div className="qp-body qp-scroll">
				{confirm === null ? (
					<div className="qp-group">
						<span className="qp-group-title">{t("ui.powerPanel.actions")}</span>
						<ul className="qp-list">
							{ROWS.map(({ action, icon: Icon, labelKey, descKey }) => (
								<li key={action} className="qp-row">
									<button
										type="button"
										className="qp-row-main power-row"
										disabled={busy !== null}
										onClick={() =>
											action === "restart" || action === "shutdown"
												? ask(action)
												: void run(action)
										}
									>
										<span className="qp-row-icon">
											{busy === action ? (
												<LoaderCircle className="qp-spin" />
											) : (
												<Icon />
											)}
										</span>
										<span className="qp-row-text">
											<span className="qp-row-name">{t(labelKey)}</span>
											<span className="qp-row-sub">{t(descKey)}</span>
										</span>
									</button>
								</li>
							))}
						</ul>
						{error && <div className="qp-error power-error">{error}</div>}
					</div>
				) : (
					<div className="power-confirm">
						<span className="power-confirm-icon">
							<TriangleAlert />
						</span>
						<span className="power-confirm-title">{title}</span>
						<p className="power-confirm-warning">{t("ui.powerPanel.warning")}</p>
						{error && <div className="power-error">{error}</div>}
						<div className="power-confirm-actions">
							<button
								type="button"
								className="qp-btn"
								disabled={busy !== null}
								onClick={() => {
									setError(null);
									setConfirm(null);
								}}
							>
								{t("common.cancel")}
							</button>
							<button
								type="button"
								className="qp-btn danger"
								disabled={busy !== null}
								onClick={() => void run(confirm)}
							>
								{busy === confirm ? <LoaderCircle className="qp-spin" /> : confirmLabel}
							</button>
						</div>
					</div>
				)}
			</div>
			<button
				className="qp-footer"
				onClick={() => invoke("open_app", { appName: "ms-settings:powersleep" }).catch(console.error)}
			>
				{t("ui.powerPanel.morePowerSettings")}
			</button>
		</div>
	);
}
