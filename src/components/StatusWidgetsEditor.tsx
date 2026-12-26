import { useCallback, useContext, useRef, useState, type CSSProperties } from "react";
import {
	DndContext,
	KeyboardSensor,
	PointerSensor,
	rectIntersection,
	useDroppable,
	useSensor,
	useSensors,
	type DragEndEvent,
	type DragOverEvent
} from "@dnd-kit/core";
import {
	arrayMove,
	rectSortingStrategy,
	SortableContext,
	sortableKeyboardCoordinates,
	useSortable
} from "@dnd-kit/sortable";
import {
	ArrowUpDown,
	BatteryFull,
	CloudSun,
	Cpu,
	HardDrive,
	MemoryStick,
	type LucideIcon
} from "lucide-react";
import { useTranslation } from "../i18n";
import type { WidgetConfig } from "../settings/types";
import {
	CssZoomContext,
	LayoutEditorPanel,
	LayoutLibrary,
	LayoutLibraryItem,
	LayoutRemoveButton,
	zoomTransform
} from "./LayoutEditorPanel";

export interface StatusWidgetDef {
	id: string;
	labelKey: string;
	icon: LucideIcon;
	color: string;
}

export const STATUS_WIDGET_DEFS: readonly StatusWidgetDef[] = [
	{ id: "weather", labelKey: "settings.widgets.weather", icon: CloudSun, color: "#60a5fa" },
	{ id: "battery", labelKey: "settings.widgets.battery", icon: BatteryFull, color: "#4ade80" },
	{ id: "cpu", labelKey: "settings.widgets.cpu", icon: Cpu, color: "#f97316" },
	{ id: "ram", labelKey: "settings.widgets.ram", icon: MemoryStick, color: "#a78bfa" },
	{ id: "disk", labelKey: "settings.widgets.disk", icon: HardDrive, color: "#38bdf8" },
	{ id: "net", labelKey: "settings.widgets.net", icon: ArrowUpDown, color: "#2dd4bf" }
];

type Side = "left" | "right";
const SIDES: readonly Side[] = ["left", "right"];
const MAX_PER_SIDE = 2;

const DEFAULT_STATUS_WIDGETS: Readonly<Record<Side, readonly string[]>> = {
	left: ["weather"],
	right: ["battery"]
};

function cloneDefault(): WidgetConfig {
	return { left: [...DEFAULT_STATUS_WIDGETS.left], right: [...DEFAULT_STATUS_WIDGETS.right] };
}

function isDefaultWidgetConfig(config: WidgetConfig): boolean {
	return SIDES.every((side) => {
		const current = config[side];
		const base = DEFAULT_STATUS_WIDGETS[side];
		return current.length === base.length && current.every((id, index) => id === base[index]);
	});
}

function sideOf(config: WidgetConfig, widgetId: string): Side | null {
	if (config.left.includes(widgetId)) return "left";
	if (config.right.includes(widgetId)) return "right";
	return null;
}

/** Resolves which side a dnd `over` id means: the zone itself or a chip inside it. */
function sideForOverId(config: WidgetConfig, overId: string | undefined): Side | null {
	if (!overId) return null;
	if (overId === "zone-left") return "left";
	if (overId === "zone-right") return "right";
	return sideOf(config, overId);
}

/** Adds go to the left side first, then the right. */
function sideWithRoom(config: WidgetConfig): Side | null {
	if (config.left.length < MAX_PER_SIDE) return "left";
	if (config.right.length < MAX_PER_SIDE) return "right";
	return null;
}

function replaceSide(config: WidgetConfig, side: Side, items: string[]): WidgetConfig {
	if (side === "left") return { ...config, left: items };
	return { ...config, right: items };
}

/* ── Sortable placed widget chip ── */
function SortableWidgetChip({
	widgetId,
	onRemove
}: {
	widgetId: string;
	onRemove: (widgetId: string) => void;
}) {
	const { t } = useTranslation();
	const def = STATUS_WIDGET_DEFS.find((widget) => widget.id === widgetId);
	const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
		id: widgetId
	});
	const zoom = useContext(CssZoomContext);

	if (!def) return null;

	const style: CSSProperties = {
		transform: zoomTransform(transform, zoom),
		transition,
		zIndex: isDragging ? 30 : undefined
	};
	const Icon = def.icon;
	const name = t(def.labelKey);
	const removeLabel = t("settings.layout.removeItem", { name });
	const dragLabel = t("settings.layout.dragItem", { name });

	return (
		<div
			ref={setNodeRef}
			style={style}
			className={`lae-item lae-sw-chip${isDragging ? " is-dragging" : ""}`}
		>
			<div
				className="lae-sw-chip-handle lae-drag-handle"
				{...attributes}
				{...listeners}
				aria-label={dragLabel}
				title={dragLabel}
			>
				<Icon size={12} strokeWidth={2.2} aria-hidden="true" style={{ color: def.color }} />
				<span className="lae-sw-chip-name">{name}</span>
			</div>
			<LayoutRemoveButton label={removeLabel} onRemove={() => onRemove(widgetId)} />
		</div>
	);
}

/* ── Droppable left/right zone of the mini notch ── */
function StatusZone({
	side,
	items,
	highlight,
	onRemove
}: {
	side: Side;
	items: readonly string[];
	highlight: boolean;
	onRemove: (widgetId: string) => void;
}) {
	const { t } = useTranslation();
	const { setNodeRef, isOver } = useDroppable({ id: `zone-${side}` });
	const label = side === "left" ? t("settings.layout.left") : t("settings.layout.right");
	const active = highlight || isOver;

	return (
		<div ref={setNodeRef} className={`lae-sw-zone lae-sw-zone--${side}${active ? " is-over" : ""}`}>
			{items.length === 0 ? (
				<div className="lae-sw-empty">{label}</div>
			) : (
				<SortableContext items={[...items]} strategy={rectSortingStrategy}>
					{items.map((widgetId) => (
						<SortableWidgetChip key={widgetId} widgetId={widgetId} onRemove={onRemove} />
					))}
				</SortableContext>
			)}
		</div>
	);
}

/* ── Main component ── */
export interface StatusWidgetsEditorProps {
	value: WidgetConfig;
	onChange: (next: WidgetConfig) => void;
	onDone: () => void;
}

export function StatusWidgetsEditor({ value, onChange, onDone }: StatusWidgetsEditorProps) {
	const { t } = useTranslation();
	const [zoom, setZoom] = useState(1);
	const [overSide, setOverSide] = useState<Side | null>(null);
	const containerRef = useRef<HTMLDivElement>(null);
	const sensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
		useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
	);

	const handleDragStart = useCallback(() => {
		setZoom(containerRef.current?.currentCSSZoom || 1);
	}, []);

	const handleDragOver = useCallback(
		(event: DragOverEvent) => {
			setOverSide(sideForOverId(value, event.over ? String(event.over.id) : undefined));
		},
		[value]
	);

	const handleDragEnd = useCallback(
		(event: DragEndEvent) => {
			setOverSide(null);
			const { active, over } = event;
			if (!over) return;
			const activeId = String(active.id);
			const overId = String(over.id);
			const sourceSide = sideOf(value, activeId);
			const targetSide = sideForOverId(value, overId);
			if (!sourceSide || !targetSide) return;

			if (sourceSide === targetSide) {
				if (activeId === overId) return;
				const items = value[sourceSide];
				const from = items.indexOf(activeId);
				const to = items.indexOf(overId);
				if (from < 0 || to < 0 || from === to) return;
				onChange(replaceSide(value, sourceSide, arrayMove([...items], from, to)));
				return;
			}

			// Moving across sides only fits when the target side has room.
			const targetItems = value[targetSide];
			if (targetItems.length >= MAX_PER_SIDE) return;
			const sourceItems = value[sourceSide].filter((id) => id !== activeId);
			const insertAt =
				overId === `zone-${targetSide}` ? targetItems.length : targetItems.indexOf(overId);
			const nextTarget = [...targetItems];
			nextTarget.splice(insertAt >= 0 ? insertAt : nextTarget.length, 0, activeId);
			const nextSource = replaceSide(value, sourceSide, sourceItems);
			onChange(replaceSide(nextSource, targetSide, nextTarget));
		},
		[value, onChange]
	);

	const handleRemove = useCallback(
		(widgetId: string) => {
			const side = sideOf(value, widgetId);
			if (!side) return;
			onChange(
				replaceSide(
					value,
					side,
					value[side].filter((id) => id !== widgetId)
				)
			);
		},
		[value, onChange]
	);

	const handleAdd = useCallback(
		(widgetId: string) => {
			if (sideOf(value, widgetId)) return;
			const side = sideWithRoom(value);
			if (!side) return;
			onChange(replaceSide(value, side, [...value[side], widgetId]));
		},
		[value, onChange]
	);

	const placed = new Set([...value.left, ...value.right]);
	const available = STATUS_WIDGET_DEFS.filter((def) => !placed.has(def.id));
	const atCapacity = sideWithRoom(value) === null;
	const capacityNote = t("settings.layout.maxPerSide");

	return (
		<LayoutEditorPanel
			title={t("settings.layout.statusWidgetsTitle")}
			hint={t("ui.notchTab.arrangeWhatAppearsBesideTheClock")}
			canReset={!isDefaultWidgetConfig(value)}
			onReset={() => onChange(cloneDefault())}
			onDone={onDone}
		>
			<div className="lae-stage">
				<div ref={containerRef} className="lae-canvas lae-sw-canvas">
					<DndContext
						sensors={sensors}
						collisionDetection={rectIntersection}
						onDragStart={handleDragStart}
						onDragOver={handleDragOver}
						onDragEnd={handleDragEnd}
						onDragCancel={() => setOverSide(null)}
					>
						<CssZoomContext.Provider value={zoom}>
							<StatusZone
								side="left"
								items={value.left}
								highlight={overSide === "left"}
								onRemove={handleRemove}
							/>
							<div className="lae-sw-clock" aria-hidden="true">
								15:42
							</div>
							<StatusZone
								side="right"
								items={value.right}
								highlight={overSide === "right"}
								onRemove={handleRemove}
							/>
						</CssZoomContext.Provider>
					</DndContext>
				</div>
			</div>
			<div className="lae-library-wrap">
				<LayoutLibrary
					title={t("settings.layout.libraryWidgetsTitle")}
					note={available.length > 0 && atCapacity ? capacityNote : null}
					empty={available.length === 0}
				>
					{available.map((def) => (
						<LayoutLibraryItem
							key={def.id}
							icon={def.icon}
							iconColor={def.color}
							label={t(def.labelKey)}
							disabled={atCapacity}
							disabledReason={capacityNote}
							onClick={() => handleAdd(def.id)}
						/>
					))}
				</LayoutLibrary>
			</div>
		</LayoutEditorPanel>
	);
}
