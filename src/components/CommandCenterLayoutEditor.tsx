import { useCallback, useContext, useRef, useState, type CSSProperties } from "react";
import {
	closestCenter,
	DndContext,
	KeyboardSensor,
	PointerSensor,
	useSensor,
	useSensors,
	type DragEndEvent
} from "@dnd-kit/core";
import {
	arrayMove,
	rectSortingStrategy,
	SortableContext,
	sortableKeyboardCoordinates,
	useSortable,
	verticalListSortingStrategy
} from "@dnd-kit/sortable";
import { Plus } from "lucide-react";
import {
	COMMAND_CENTER_SECTIONS,
	defaultCommandCenterConfig,
	isDefaultCommandCenterConfig,
	itemsForSection,
	maxForSection,
	type CommandCenterButtonId,
	type CommandCenterConfig,
	type CommandCenterSection,
	type CommandCenterSliderId,
	type CommandCenterTileId
} from "../commandCenter";
import { commandCenterItemMeta } from "../commandCenterItems";
import { useTranslation } from "../i18n";
import {
	CssZoomContext,
	LayoutCanvasAdd,
	LayoutEditorPanel,
	LayoutLibrary,
	LayoutLibraryItem,
	LayoutRemoveButton,
	scrollLibraryIntoView,
	zoomTransform
} from "./LayoutEditorPanel";

const SECTION_TITLE_KEYS: Record<CommandCenterSection, string> = {
	tiles: "notch.commandCenter.tilesSection",
	buttons: "notch.commandCenter.buttonsSection",
	sliders: "notch.commandCenter.slidersSection"
};

const SECTION_ADD_KEYS: Record<CommandCenterSection, string> = {
	tiles: "settings.layout.addTile",
	buttons: "settings.layout.addButton",
	sliders: "settings.layout.addSlider"
};

/** Sortable ids are prefixed so the section survives a cross-section drag. */
function dndId(section: CommandCenterSection, itemId: string): string {
	return `${section}:${itemId}`;
}

function parseDndId(value: string): { section: CommandCenterSection; itemId: string } | null {
	const separator = value.indexOf(":");
	if (separator <= 0 || separator === value.length - 1) return null;
	const section = value.slice(0, separator);
	if (section !== "tiles" && section !== "buttons" && section !== "sliders") return null;
	return { section, itemId: value.slice(separator + 1) };
}

function itemsOf(config: CommandCenterConfig, section: CommandCenterSection): readonly string[] {
	if (section === "tiles") return config.tiles;
	if (section === "buttons") return config.buttons;
	return config.sliders;
}

function withSection(
	config: CommandCenterConfig,
	section: CommandCenterSection,
	items: readonly string[]
): CommandCenterConfig {
	if (section === "tiles") return { ...config, tiles: items as CommandCenterTileId[] };
	if (section === "buttons") return { ...config, buttons: items as CommandCenterButtonId[] };
	return { ...config, sliders: items as CommandCenterSliderId[] };
}

function addToSection(
	config: CommandCenterConfig,
	section: CommandCenterSection,
	itemId: string
): CommandCenterConfig {
	const current = itemsOf(config, section);
	if (current.includes(itemId)) return config;
	if (current.length >= maxForSection(section)) return config;
	if (!itemsForSection(section).includes(itemId)) return config;
	return withSection(config, section, [...current, itemId]);
}

function removeFromSection(
	config: CommandCenterConfig,
	section: CommandCenterSection,
	itemId: string
): CommandCenterConfig {
	const current = itemsOf(config, section);
	if (!current.includes(itemId)) return config;
	return withSection(
		config,
		section,
		current.filter((id) => id !== itemId)
	);
}

/* ── Sortable placed item (tile, round button or slider row) ── */
function SortableCommandCenterItem({
	section,
	itemId,
	onRemove
}: {
	section: CommandCenterSection;
	itemId: string;
	onRemove: (section: CommandCenterSection, itemId: string) => void;
}) {
	const { t } = useTranslation();
	const meta = commandCenterItemMeta(section, itemId);
	const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
		id: dndId(section, itemId)
	});
	const zoom = useContext(CssZoomContext);

	if (!meta) return null;

	const style: CSSProperties = {
		transform: zoomTransform(transform, zoom),
		transition,
		zIndex: isDragging ? 30 : undefined
	};
	const Icon = meta.icon;
	const name = t(meta.labelKey);
	const removeLabel = t("settings.layout.removeItem", { name });
	const dragLabel = t("settings.layout.dragItem", { name });
	const itemClass = `lae-item${isDragging ? " is-dragging" : ""}`;
	const removeButton = (
		<LayoutRemoveButton label={removeLabel} onRemove={() => onRemove(section, itemId)} />
	);

	if (section === "tiles") {
		return (
			<div ref={setNodeRef} style={style} className={`${itemClass} lae-cc-tile-item`}>
				<div
					className="lae-cc-tile lae-drag-handle"
					{...attributes}
					{...listeners}
					aria-label={dragLabel}
					title={dragLabel}
				>
					<Icon size={14} strokeWidth={2} aria-hidden="true" />
					<span className="lae-cc-tile-name">{name}</span>
				</div>
				{removeButton}
			</div>
		);
	}

	if (section === "buttons") {
		return (
			<div ref={setNodeRef} style={style} className={`${itemClass} lae-cc-button-item`}>
				<div
					className="lae-cc-button lae-drag-handle"
					{...attributes}
					{...listeners}
					aria-label={dragLabel}
					title={dragLabel}
				>
					<Icon size={16} strokeWidth={2} aria-hidden="true" />
				</div>
				{removeButton}
			</div>
		);
	}

	return (
		<div ref={setNodeRef} style={style} className={`${itemClass} lae-cc-slider-item`}>
			<div
				className="lae-cc-slider lae-drag-handle"
				{...attributes}
				{...listeners}
				aria-label={dragLabel}
				title={dragLabel}
			>
				<span className="lae-cc-slider-label">
					<Icon size={14} strokeWidth={2} aria-hidden="true" />
					<span className="lae-cc-slider-name">{name}</span>
				</span>
				<span className="lae-cc-slider-track" aria-hidden="true">
					<span className="lae-cc-slider-fill" />
				</span>
			</div>
			{removeButton}
		</div>
	);
}

/* ── One Command Center section: caption row + placed items / add placeholder ── */
function CommandCenterSectionBlock({
	section,
	items,
	onRemove,
	onOpenLibrary
}: {
	section: CommandCenterSection;
	items: readonly string[];
	onRemove: (section: CommandCenterSection, itemId: string) => void;
	onOpenLibrary: (section: CommandCenterSection) => void;
}) {
	const { t } = useTranslation();
	const max = maxForSection(section);
	const atCapacity = items.length >= max;
	const addLabel = t(SECTION_ADD_KEYS[section]);
	const maxLabel = t("settings.layout.maxReached", { max });
	const ids = items.map((itemId) => dndId(section, itemId));

	let content;
	if (items.length === 0) {
		const variant = section === "tiles" ? "tile" : section === "buttons" ? "button" : "slider";
		content = (
			<LayoutCanvasAdd variant={variant} label={addLabel} onClick={() => onOpenLibrary(section)} />
		);
	} else if (section === "tiles") {
		content = (
			<SortableContext items={ids} strategy={rectSortingStrategy}>
				<div
					className={`lae-cc-tiles${items.length % 2 === 1 ? " lae-cc-tiles--odd" : ""}`}
				>
					{items.map((itemId) => (
						<SortableCommandCenterItem
							key={itemId}
							section="tiles"
							itemId={itemId}
							onRemove={onRemove}
						/>
					))}
				</div>
			</SortableContext>
		);
	} else if (section === "buttons") {
		content = (
			<SortableContext items={ids} strategy={rectSortingStrategy}>
				<div className="lae-cc-buttons" data-count={items.length}>
					{items.map((itemId) => (
						<SortableCommandCenterItem
							key={itemId}
							section="buttons"
							itemId={itemId}
							onRemove={onRemove}
						/>
					))}
				</div>
			</SortableContext>
		);
	} else {
		content = (
			<SortableContext items={ids} strategy={verticalListSortingStrategy}>
				<div className="lae-cc-sliders">
					{items.map((itemId) => (
						<SortableCommandCenterItem
							key={itemId}
							section="sliders"
							itemId={itemId}
							onRemove={onRemove}
						/>
					))}
				</div>
			</SortableContext>
		);
	}

	return (
		<div className="lae-cc-section">
			<div className="lae-cc-section-head">
				<span className="lae-cc-section-title">{t(SECTION_TITLE_KEYS[section])}</span>
				<span className="lae-cc-section-count" aria-hidden="true">
					{items.length}/{max}
				</span>
				<button
					type="button"
					className="lae-cc-section-add"
					disabled={atCapacity}
					aria-label={atCapacity ? maxLabel : addLabel}
					title={atCapacity ? maxLabel : addLabel}
					onClick={() => onOpenLibrary(section)}
				>
					<Plus size={12} strokeWidth={2.4} aria-hidden="true" />
				</button>
			</div>
			{content}
		</div>
	);
}

/* ── Main component ── */
export interface CommandCenterLayoutEditorProps {
	config: CommandCenterConfig;
	onChange: (next: CommandCenterConfig) => void;
	onDone: () => void;
}

export function CommandCenterLayoutEditor({
	config,
	onChange,
	onDone
}: CommandCenterLayoutEditorProps) {
	const { t } = useTranslation();
	const [libraryTab, setLibraryTab] = useState<CommandCenterSection>("tiles");
	const [zoom, setZoom] = useState(1);
	const containerRef = useRef<HTMLDivElement>(null);
	const libraryRef = useRef<HTMLDivElement>(null);
	const sensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
		useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
	);

	const openLibrary = useCallback((section: CommandCenterSection) => {
		setLibraryTab(section);
		requestAnimationFrame(() => scrollLibraryIntoView(libraryRef.current));
	}, []);

	const handleDragStart = useCallback(() => {
		setZoom(containerRef.current?.currentCSSZoom || 1);
	}, []);

	const handleDragEnd = useCallback(
		(event: DragEndEvent) => {
			const { active, over } = event;
			if (!over || active.id === over.id) return;
			const from = parseDndId(String(active.id));
			const to = parseDndId(String(over.id));
			if (!from || !to || from.section !== to.section) return;
			const items = itemsOf(config, from.section);
			const oldIndex = items.indexOf(from.itemId);
			const newIndex = items.indexOf(to.itemId);
			if (oldIndex < 0 || newIndex < 0 || oldIndex === newIndex) return;
			onChange(withSection(config, from.section, arrayMove([...items], oldIndex, newIndex)));
		},
		[config, onChange]
	);

	const handleRemove = useCallback(
		(section: CommandCenterSection, itemId: string) => {
			onChange(removeFromSection(config, section, itemId));
		},
		[config, onChange]
	);

	const handleAdd = useCallback(
		(section: CommandCenterSection, itemId: string) => {
			onChange(addToSection(config, section, itemId));
		},
		[config, onChange]
	);

	const tabItems = itemsOf(config, libraryTab);
	const available = itemsForSection(libraryTab).filter((itemId) => !tabItems.includes(itemId));
	const max = maxForSection(libraryTab);
	const atCapacity = tabItems.length >= max;
	const capacityNote = atCapacity ? t("settings.layout.maxReached", { max }) : null;
	const tabs = COMMAND_CENTER_SECTIONS.map((section) => ({
		id: section,
		label: t(SECTION_TITLE_KEYS[section]),
		active: libraryTab === section,
		onSelect: () => setLibraryTab(section)
	}));

	return (
		<LayoutEditorPanel
			title={t("settings.layout.commandCenterTitle")}
			hint={t("settings.commandCenter.desc")}
			canReset={!isDefaultCommandCenterConfig(config)}
			onReset={() => onChange(defaultCommandCenterConfig())}
			onDone={onDone}
		>
			<div className="lae-stage">
				<div ref={containerRef} className="lae-canvas lae-cc-canvas">
					<div className="lae-cc-clock" aria-hidden="true">
						15:42
					</div>
					<DndContext
						sensors={sensors}
						collisionDetection={closestCenter}
						onDragStart={handleDragStart}
						onDragEnd={handleDragEnd}
					>
						<CssZoomContext.Provider value={zoom}>
							<div className="lae-cc-body">
								{COMMAND_CENTER_SECTIONS.map((section) => (
									<CommandCenterSectionBlock
										key={section}
										section={section}
										items={itemsOf(config, section)}
										onRemove={handleRemove}
										onOpenLibrary={openLibrary}
									/>
								))}
							</div>
						</CssZoomContext.Provider>
					</DndContext>
				</div>
			</div>
			<div ref={libraryRef} className="lae-library-wrap">
				<LayoutLibrary
					title={t("settings.layout.libraryTitle")}
					tabsLabel={t("settings.layout.libraryTitle")}
					tabs={tabs}
					note={available.length > 0 ? capacityNote : null}
					empty={available.length === 0}
				>
					{available.map((itemId) => {
						const meta = commandCenterItemMeta(libraryTab, itemId);
						if (!meta) return null;
						return (
							<LayoutLibraryItem
								key={itemId}
								icon={meta.icon}
								label={t(meta.labelKey)}
								disabled={atCapacity}
								disabledReason={capacityNote ?? undefined}
								onClick={() => handleAdd(libraryTab, itemId)}
							/>
						);
					})}
				</LayoutLibrary>
			</div>
		</LayoutEditorPanel>
	);
}
