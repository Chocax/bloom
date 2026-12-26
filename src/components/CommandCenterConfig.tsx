import { createContext, useContext, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
	closestCenter,
	DndContext,
	DragOverlay,
	PointerSensor,
	useSensor,
	useSensors,
	type DragEndEvent,
	type DragStartEvent
} from "@dnd-kit/core";
import { arrayMove, rectSortingStrategy, SortableContext, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ChevronLeft, ChevronRight, Plus, X } from "lucide-react";
import {
	COMMAND_CENTER_SECTIONS,
	defaultCommandCenterConfig,
	itemsForSection,
	maxForSection,
	type CommandCenterButtonId,
	type CommandCenterConfig as CommandCenterConfigValue,
	type CommandCenterSection,
	type CommandCenterSliderId,
	type CommandCenterTileId
} from "../commandCenter";
import { commandCenterItemMeta } from "../commandCenterItems";
import { useTranslation } from "../i18n";

const SECTION_LABEL_KEYS: Record<CommandCenterSection, string> = {
	tiles: "settings.commandCenter.tiles",
	buttons: "settings.commandCenter.buttons",
	sliders: "settings.commandCenter.sliders"
};

function replaceSectionItems(
	config: CommandCenterConfigValue,
	section: CommandCenterSection,
	items: string[]
): CommandCenterConfigValue {
	if (section === "tiles") return { ...config, tiles: items as CommandCenterTileId[] };
	if (section === "buttons") return { ...config, buttons: items as CommandCenterButtonId[] };
	return { ...config, sliders: items as CommandCenterSliderId[] };
}

/*
 * Settings applies the interface scale with CSS `zoom` on its container, but
 * dnd-kit measures rects and pointer movement in on-screen pixels, which
 * already include that zoom. A transform set inside the zoomed tree is zoomed
 * again, so it is divided by the zoom here, and the drag overlay is portalled
 * out of the tree (see StatusWidgetConfig).
 */
const CssZoomContext = createContext(1);

function SortablePlacedChip({
	section,
	id,
	idx,
	total,
	onMove,
	onRemove
}: {
	section: CommandCenterSection;
	id: string;
	idx: number;
	total: number;
	onMove: (id: string, dir: -1 | 1) => void;
	onRemove: (id: string) => void;
}) {
	const { t } = useTranslation();
	const meta = commandCenterItemMeta(section, id);
	const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
		id
	});
	const zoom = useContext(CssZoomContext);

	if (!meta) return null;

	const style = {
		transform: CSS.Transform.toString(
			transform && { ...transform, x: transform.x / zoom, y: transform.y / zoom }
		),
		transition,
		opacity: isDragging ? 0.4 : 1,
		zIndex: isDragging ? 50 : ("auto" as const)
	};

	const Icon = meta.icon;
	const name = t(meta.labelKey);
	const moveEarlier = t("settings.commandCenter.moveEarlier", { name });
	const moveLater = t("settings.commandCenter.moveLater", { name });
	const remove = t("settings.commandCenter.removeItem", { name });

	return (
		<div
			ref={setNodeRef}
			style={style}
			className={`widget-pill widget-pill--placed ${isDragging ? "dragging" : ""}`}
		>
			<div {...attributes} {...listeners} className="widget-pill-drag-handle">
				<Icon size={12} strokeWidth={2} />
				<span>{name}</span>
			</div>
			<div className="widget-pill-btns">
				<button
					type="button"
					className="widget-pill-btn"
					title={moveEarlier}
					aria-label={moveEarlier}
					disabled={idx === 0}
					onClick={() => onMove(id, -1)}
				>
					<ChevronLeft size={9} />
				</button>
				<button
					type="button"
					className="widget-pill-btn"
					title={moveLater}
					aria-label={moveLater}
					disabled={idx === total - 1}
					onClick={() => onMove(id, 1)}
				>
					<ChevronRight size={9} />
				</button>
				<button
					type="button"
					className="widget-pill-btn widget-pill-btn--x"
					title={remove}
					aria-label={remove}
					onClick={() => onRemove(id)}
				>
					<X size={10} />
				</button>
			</div>
		</div>
	);
}

function ConfigSection({
	section,
	items,
	onChangeItems
}: {
	section: CommandCenterSection;
	items: readonly string[];
	onChangeItems: (items: string[]) => void;
}) {
	const { t } = useTranslation();
	const [activeId, setActiveId] = useState<string | null>(null);
	const [zoom, setZoom] = useState(1);
	const containerRef = useRef<HTMLDivElement>(null);
	const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
	const max = maxForSection(section);
	const full = items.length >= max;
	const available = itemsForSection(section).filter((id) => !items.includes(id));

	const handleDragStart = (event: DragStartEvent) => {
		setActiveId(String(event.active.id));
		setZoom(containerRef.current?.currentCSSZoom || 1);
	};

	const handleDragEnd = (event: DragEndEvent) => {
		setActiveId(null);
		const { active, over } = event;
		if (!over || active.id === over.id) return;
		const from = items.indexOf(String(active.id));
		const to = items.indexOf(String(over.id));
		if (from === -1 || to === -1) return;
		onChangeItems(arrayMove([...items], from, to));
	};

	const move = (id: string, dir: -1 | 1) => {
		const from = items.indexOf(id);
		const to = from + dir;
		if (from === -1 || to < 0 || to >= items.length) return;
		onChangeItems(arrayMove([...items], from, to));
	};

	const add = (id: string) => {
		if (full || items.includes(id)) return;
		onChangeItems([...items, id]);
	};

	const remove = (id: string) => onChangeItems(items.filter((other) => other !== id));

	const activeMeta = activeId ? commandCenterItemMeta(section, activeId) : undefined;
	const ActiveIcon = activeMeta?.icon;

	return (
		<div ref={containerRef} className="command-center-config-section">
			<div className="widget-config-zone">
				<span className="widget-config-side">{t(SECTION_LABEL_KEYS[section])}</span>
				<div className="widget-config-chips">
					<CssZoomContext.Provider value={zoom}>
						<DndContext
							sensors={sensors}
							collisionDetection={closestCenter}
							onDragStart={handleDragStart}
							onDragEnd={handleDragEnd}
							onDragCancel={() => setActiveId(null)}
						>
							<SortableContext items={[...items]} strategy={rectSortingStrategy}>
								{items.map((id, idx) => (
									<SortablePlacedChip
										key={id}
										section={section}
										id={id}
										idx={idx}
										total={items.length}
										onMove={move}
										onRemove={remove}
									/>
								))}
							</SortableContext>
							{createPortal(
								<DragOverlay>
									{activeMeta && ActiveIcon ? (
										<div
											className="widget-pill widget-pill--dragging"
											style={{ zoom, verticalAlign: "top" }}
										>
											<ActiveIcon size={12} strokeWidth={2} />
											<span>{t(activeMeta.labelKey)}</span>
										</div>
									) : null}
								</DragOverlay>,
								document.body
							)}
						</DndContext>
					</CssZoomContext.Provider>
					{items.length === 0 && (
						<span className="widget-config-empty">{t("settings.commandCenter.empty")}</span>
					)}
				</div>
			</div>
			{available.length > 0 && (
				<div className="widget-config-pool">
					<div className="widget-config-pool-label">{t("settings.commandCenter.available")}</div>
					<div className="widget-config-pool-chips">
						{available.map((id) => {
							const meta = commandCenterItemMeta(section, id);
							if (!meta) return null;
							const Icon = meta.icon;
							const name = t(meta.labelKey);
							const addLabel = t("settings.commandCenter.addItem", { name });
							return (
								<button
									key={id}
									type="button"
									className="widget-pill widget-pill--available"
									disabled={full}
									title={full ? t("settings.commandCenter.maxReached", { max }) : addLabel}
									aria-label={addLabel}
									onClick={() => add(id)}
								>
									<Icon size={12} strokeWidth={2} />
									<span>{name}</span>
									<Plus size={10} />
								</button>
							);
						})}
					</div>
				</div>
			)}
		</div>
	);
}

interface CommandCenterConfigProps {
	value: CommandCenterConfigValue;
	onChange: (next: CommandCenterConfigValue) => void;
}

export function CommandCenterConfig({ value, onChange }: CommandCenterConfigProps) {
	const { t } = useTranslation();
	return (
		<div className="widget-config command-center-config">
			{COMMAND_CENTER_SECTIONS.map((section) => (
				<ConfigSection
					key={section}
					section={section}
					items={value[section]}
					onChangeItems={(items) => onChange(replaceSectionItems(value, section, items))}
				/>
			))}
			<button
				type="button"
				className="command-center-config-reset"
				onClick={() => onChange(defaultCommandCenterConfig())}
			>
				{t("settings.commandCenter.reset")}
			</button>
		</div>
	);
}
