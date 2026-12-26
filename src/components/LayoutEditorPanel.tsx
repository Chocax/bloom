import { createContext, type ReactNode } from "react";
import { CSS, type Transform } from "@dnd-kit/utilities";
import { ChevronLeft, Plus, X, type LucideIcon } from "lucide-react";
import { useTranslation } from "../i18n";
import "./LayoutEditor.css";

/*
 * Settings applies the interface scale with CSS `zoom` on an ancestor, but
 * dnd-kit measures rects and pointer movement in on-screen pixels, which
 * already include that zoom. A transform set inside the zoomed tree is zoomed
 * again, so it is divided by the zoom here (same fix as the in-notch editors).
 */
export const CssZoomContext = createContext(1);

export function zoomTransform(transform: Transform | null, zoom: number): string | undefined {
	return CSS.Transform.toString(
		transform && { ...transform, x: transform.x / zoom, y: transform.y / zoom }
	);
}

export function scrollLibraryIntoView(node: HTMLElement | null) {
	if (!node) return;
	const reduceMotion =
		typeof window !== "undefined" &&
		typeof window.matchMedia === "function" &&
		window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	node.scrollIntoView({ block: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
}

/* ── Panel header shared by both layout editors ── */
export interface LayoutEditorPanelProps {
	title: string;
	hint?: string;
	canReset: boolean;
	onReset: () => void;
	onDone: () => void;
	children: ReactNode;
}

export function LayoutEditorPanel({
	title,
	hint,
	canReset,
	onReset,
	onDone,
	children
}: LayoutEditorPanelProps) {
	const { t } = useTranslation();
	const backLabel = t("settings.layout.back");
	const resetLabel = t("settings.layout.reset");

	return (
		<div className="lae-root">
			<div className="lae-header">
				<button
					type="button"
					className="lae-back"
					onClick={onDone}
					aria-label={backLabel}
					title={backLabel}
				>
					<ChevronLeft size={17} strokeWidth={2} aria-hidden="true" />
				</button>
				<div className="lae-heading">
					<h2 className="lae-title">{title}</h2>
					{hint && <p className="lae-hint">{hint}</p>}
				</div>
				<div className="lae-header-actions">
					<button
						type="button"
						className="lae-reset"
						disabled={!canReset}
						title={resetLabel}
						onClick={onReset}
					>
						{resetLabel}
					</button>
					<button type="button" className="lae-done" onClick={onDone}>
						{t("settings.layout.done")}
					</button>
				</div>
			</div>
			{children}
		</div>
	);
}

/* ── Add-library card below the canvas ── */
export interface LayoutLibraryTab {
	id: string;
	label: string;
	active: boolean;
	onSelect: () => void;
}

export interface LayoutLibraryProps {
	title: string;
	tabsLabel?: string;
	tabs?: readonly LayoutLibraryTab[];
	note?: string | null;
	empty?: boolean;
	children?: ReactNode;
}

export function LayoutLibrary({
	title,
	tabsLabel,
	tabs,
	note,
	empty = false,
	children
}: LayoutLibraryProps) {
	const { t } = useTranslation();
	return (
		<section className="lae-library">
			<div className="lae-library-head">
				<h3 className="lae-library-title">{title}</h3>
				{tabs && tabs.length > 0 && (
					<div className="lae-tabs" role="group" aria-label={tabsLabel ?? title}>
						{tabs.map((tab) => (
							<button
								key={tab.id}
								type="button"
								className={`lae-tab${tab.active ? " is-active" : ""}`}
								aria-pressed={tab.active}
								onClick={tab.onSelect}
							>
								{tab.label}
							</button>
						))}
					</div>
				)}
			</div>
			{empty ? (
				<div className="lae-library-empty">{t("settings.layout.allPlaced")}</div>
			) : (
				<>
					{note && <p className="lae-library-note">{note}</p>}
					<div className="lae-library-items">{children}</div>
				</>
			)}
		</section>
	);
}

/* ── One available item in the library ── */
export interface LayoutLibraryItemProps {
	icon: LucideIcon;
	iconColor?: string;
	label: string;
	disabled?: boolean;
	disabledReason?: string;
	onClick: () => void;
}

export function LayoutLibraryItem({
	icon: Icon,
	iconColor,
	label,
	disabled = false,
	disabledReason,
	onClick
}: LayoutLibraryItemProps) {
	const { t } = useTranslation();
	const addLabel = t("settings.layout.addItem", { name: label });
	return (
		<button
			type="button"
			className="lae-library-item"
			disabled={disabled}
			aria-label={addLabel}
			title={disabled ? (disabledReason ?? addLabel) : addLabel}
			onClick={onClick}
		>
			<Icon
				size={14}
				strokeWidth={2}
				aria-hidden="true"
				className="lae-library-icon"
				style={iconColor ? { color: iconColor } : undefined}
			/>
			<span className="lae-library-name">{label}</span>
			<Plus className="lae-library-plus" size={12} strokeWidth={2.2} aria-hidden="true" />
		</button>
	);
}

/* ── Remove badge revealed on hover / focus of a placed item ── */
export function LayoutRemoveButton({ label, onRemove }: { label: string; onRemove: () => void }) {
	return (
		<button
			type="button"
			className="lae-remove"
			aria-label={label}
			title={label}
			onPointerDown={(event) => event.stopPropagation()}
			onClick={(event) => {
				event.stopPropagation();
				onRemove();
			}}
		>
			<X size={10} strokeWidth={2.4} aria-hidden="true" />
		</button>
	);
}

/* ── Dashed "add" placeholder for an empty Command Center section ── */
export function LayoutCanvasAdd({
	variant,
	label,
	onClick
}: {
	variant: "tile" | "button" | "slider";
	label: string;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			className={`lae-empty-add lae-empty-add--${variant}`}
			aria-label={label}
			title={label}
			onClick={onClick}
		>
			<Plus size={variant === "button" ? 14 : 12} strokeWidth={2.2} aria-hidden="true" />
			{variant !== "button" && <span>{label}</span>}
		</button>
	);
}
