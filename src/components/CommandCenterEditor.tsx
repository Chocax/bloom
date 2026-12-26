import {
	createContext,
	useCallback,
	useContext,
	useRef,
	useState,
	type CSSProperties
} from "react";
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
import { CSS } from "@dnd-kit/utilities";
import { useReducedMotion } from "framer-motion";
import { Check, ChevronLeft, Plus, X } from "lucide-react";
import {
	COMMAND_CENTER_BUTTONS,
	COMMAND_CENTER_SECTIONS,
	COMMAND_CENTER_SLIDERS,
	COMMAND_CENTER_TILES,
	defaultCommandCenterConfig,
	isDefaultCommandCenterConfig,
	itemsForSection,
	maxForSection,
	type CommandCenterConfig,
	type CommandCenterSection
} from "../commandCenter";
import { commandCenterItemMeta } from "../commandCenterItems";
import { useTranslation } from "../i18n";
import "./CommandCenterEditor.css";

export interface CommandCenterEditorProps {
	config: CommandCenterConfig;
	onChange: (next: CommandCenterConfig) => void;
	onDone: () => void;
}

const SECTION_TITLE_KEYS: Record<CommandCenterSection, string> = {
	tiles: "notch.commandCenter.tilesSection",
	buttons: "notch.commandCenter.buttonsSection",
	sliders: "notch.commandCenter.slidersSection"
};

const SECTION_ADD_KEYS: Record<CommandCenterSection, string> = {
	tiles: "notch.commandCenter.addTile",
	buttons: "notch.commandCenter.addButton",
	sliders: "notch.commandCenter.addSlider"
};

/*
 * The notch applies the interface scale with CSS `zoom`, but dnd-kit measures
 * rects and pointer movement in on-screen pixels, which already include that
 * zoom. Transforms set inside the zoomed tree are zoomed again, so the drag
 * transform is divided by the zoom (same fix as StatusWidgetConfig).
 */
const CssZoomContext = createContext(1);

/** Sortable ids are prefixed so the section can be recovered from the active/over id. */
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

function removeFromConfig(
	config: CommandCenterConfig,
	section: CommandCenterSection,
	itemId: string
): CommandCenterConfig {
	if (section === "tiles") {
		return { ...config, tiles: config.tiles.filter((id) => id !== itemId) };
	}
	if (section === "buttons") {
		return { ...config, buttons: config.buttons.filter((id) => id !== itemId) };
	}
	return { ...config, sliders: config.sliders.filter((id) => id !== itemId) };
}

function addToConfig(
	config: CommandCenterConfig,
	section: CommandCenterSection,
	itemId: string
): CommandCenterConfig {
	if (section === "tiles") {
		const id = COMMAND_CENTER_TILES.find((candidate) => candidate === itemId);
		if (!id || config.tiles.includes(id)) return config;
		return { ...config, tiles: [...config.tiles, id] };
	}
	if (section === "buttons") {
		const id = COMMAND_CENTER_BUTTONS.find((candidate) => candidate === itemId);
		if (!id || config.buttons.includes(id)) return config;
		return { ...config, buttons: [...config.buttons, id] };
	}
	const id = COMMAND_CENTER_SLIDERS.find((candidate) => candidate === itemId);
	if (!id || config.sliders.includes(id)) return config;
	return { ...config, sliders: [...config.sliders, id] };
}

function reorderInConfig(
	config: CommandCenterConfig,
	section: CommandCenterSection,
	activeItemId: string,
	overItemId: string
): CommandCenterConfig | null {
	if (section === "tiles") {
		const from = config.tiles.findIndex((id) => id === activeItemId);
		const to = config.tiles.findIndex((id) => id === overItemId);
		if (from < 0 || to < 0 || from === to) return null;
		return { ...config, tiles: arrayMove(config.tiles, from, to) };
	}
	if (section === "buttons") {
		const from = config.buttons.findIndex((id) => id === activeItemId);
		const to = config.buttons.findIndex((id) => id === overItemId);
		if (from < 0 || to < 0 || from === to) return null;
		return { ...config, buttons: arrayMove(config.buttons, from, to) };
	}
	const from = config.sliders.findIndex((id) => id === activeItemId);
	const to = config.sliders.findIndex((id) => id === overItemId);
	if (from < 0 || to < 0 || from === to) return null;
	return { ...config, sliders: arrayMove(config.sliders, from, to) };
}

/* ── Sortable placed item ── */
function SortableItem({
	section,
	itemId,
	onRemove
}: {
	section: CommandCenterSection;
	itemId: string;
	onRemove: (itemId: string) => void;
}) {
	const { t } = useTranslation();
	const reducedMotion = useReducedMotion();
	const meta = commandCenterItemMeta(section, itemId);
	const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
		id: dndId(section, itemId)
	});
	const zoom = useContext(CssZoomContext);

	if (!meta) return null;

	const Icon = meta.icon;
	const name = t(meta.labelKey);
	const removeLabel = t("notch.commandCenter.removeItem", { name });
	const moveLabel = t("notch.commandCenter.moveItem", { name });

	const style: CSSProperties = {
		transform: CSS.Transform.toString(
			transform && { ...transform, x: transform.x / zoom, y: transform.y / zoom }
		),
		transition: reducedMotion ? "none" : transition
	};
	const dragClassName = isDragging ? " cce-dragging" : "";

	const removeButton = (
		<button
			type="button"
			className="cce-remove"
			aria-label={removeLabel}
			title={removeLabel}
			onPointerDown={(event) => event.stopPropagation()}
			onClick={(event) => {
				event.stopPropagation();
				onRemove(itemId);
			}}
		>
			<X size={10} strokeWidth={2.6} aria-hidden="true" />
		</button>
	);

	if (section === "tiles") {
		return (
			<div ref={setNodeRef} style={style} className={`cce-tile-item${dragClassName}`}>
				<div
					className="cce-drag-area cce-tile-drag"
					title={moveLabel}
					aria-label={moveLabel}
					{...attributes}
					{...listeners}
				>
					<Icon size={14} strokeWidth={2} aria-hidden="true" />
					<span className="cce-tile-label">{name}</span>
				</div>
				{removeButton}
			</div>
		);
	}

	if (section === "buttons") {
		return (
			<div ref={setNodeRef} style={style} className={`cce-button-item${dragClassName}`}>
				<div
					className="cce-drag-area cce-button-drag"
					title={moveLabel}
					aria-label={moveLabel}
					{...attributes}
					{...listeners}
				>
					<Icon size={16} strokeWidth={2} aria-hidden="true" />
				</div>
				{removeButton}
			</div>
		);
	}

	return (
		<div ref={setNodeRef} style={style} className={`cce-slider-item${dragClassName}`}>
			<div
				className="cce-drag-area cce-slider-drag"
				title={moveLabel}
				aria-label={moveLabel}
				{...attributes}
				{...listeners}
			>
				<span className="cce-slider-label">
					<Icon size={14} strokeWidth={2} aria-hidden="true" />
					<span className="cce-slider-name">{name}</span>
				</span>
				<span className="cce-slider-track" aria-hidden="true">
					<span className="cce-slider-fill" />
				</span>
			</div>
			{removeButton}
		</div>
	);
}

/* ── Section: caption row + grouped card with sortable layout ── */
function SectionBlock({
	section,
	config,
	onChange,
	onOpenLibrary
}: {
	section: CommandCenterSection;
	config: CommandCenterConfig;
	onChange: (next: CommandCenterConfig) => void;
	onOpenLibrary: () => void;
}) {
	const { t } = useTranslation();
	const items: readonly string[] = config[section];
	const ids = items.map((itemId) => dndId(section, itemId));
	const max = maxForSection(section);
	const atCapacity = items.length >= max;
	const isEmpty = items.length === 0;
	const addLabel = t(SECTION_ADD_KEYS[section]);
	const maxLabel = t("notch.commandCenter.maxReached", { max: String(max) });

	const handleRemove = (itemId: string) => {
		onChange(removeFromConfig(config, section, itemId));
	};

	return (
		<section className="cce-section">
			<div className="cce-section-head">
				<h3 className="cce-section-title">{t(SECTION_TITLE_KEYS[section])}</h3>
				<span className="cce-count">
					{items.length}/{max}
				</span>
				{!isEmpty && (
					<button
						type="button"
						className="cce-add-icon"
						disabled={atCapacity}
						aria-label={atCapacity ? maxLabel : addLabel}
						title={atCapacity ? maxLabel : addLabel}
						onClick={onOpenLibrary}
					>
						<Plus size={11} strokeWidth={2.5} aria-hidden="true" />
					</button>
				)}
			</div>
			<div className="cce-card">
				{section === "tiles" ? (
					<div className={`cce-tiles${items.length % 2 === 1 ? " cce-tiles--odd" : ""}`}>
						<SortableContext items={ids} strategy={rectSortingStrategy}>
							{items.map((itemId) => (
								<SortableItem
									key={itemId}
									section={section}
									itemId={itemId}
									onRemove={handleRemove}
								/>
							))}
						</SortableContext>
						{isEmpty && (
							<button
								type="button"
								className="cce-add cce-add-tile"
								disabled={atCapacity}
								aria-label={atCapacity ? maxLabel : addLabel}
								title={atCapacity ? maxLabel : addLabel}
								onClick={onOpenLibrary}
							>
								<Plus size={12} strokeWidth={2.2} aria-hidden="true" />
								<span>{addLabel}</span>
							</button>
						)}
					</div>
				) : section === "buttons" ? (
					<div className="cce-buttons" data-count={items.length}>
						<SortableContext items={ids} strategy={rectSortingStrategy}>
							{items.map((itemId) => (
								<SortableItem
									key={itemId}
									section={section}
									itemId={itemId}
									onRemove={handleRemove}
								/>
							))}
						</SortableContext>
						{isEmpty && (
							<button
								type="button"
								className="cce-add cce-add-button"
								disabled={atCapacity}
								aria-label={atCapacity ? maxLabel : addLabel}
								title={atCapacity ? maxLabel : addLabel}
								onClick={onOpenLibrary}
							>
								<Plus size={15} strokeWidth={2} aria-hidden="true" />
							</button>
						)}
					</div>
				) : (
					<div className="cce-sliders">
						<SortableContext items={ids} strategy={verticalListSortingStrategy}>
							{items.map((itemId) => (
								<SortableItem
									key={itemId}
									section={section}
									itemId={itemId}
									onRemove={handleRemove}
								/>
							))}
						</SortableContext>
						{isEmpty && (
							<button
								type="button"
								className="cce-add cce-add-slider"
								disabled={atCapacity}
								aria-label={atCapacity ? maxLabel : addLabel}
								title={atCapacity ? maxLabel : addLabel}
								onClick={onOpenLibrary}
							>
								<Plus size={12} strokeWidth={2.2} aria-hidden="true" />
								<span>{addLabel}</span>
							</button>
						)}
					</div>
				)}
			</div>
		</section>
	);
}

/* ── Library sub-view: add missing items for one section ── */
function LibraryView({
	section,
	config,
	onChange,
	onBack
}: {
	section: CommandCenterSection;
	config: CommandCenterConfig;
	onChange: (next: CommandCenterConfig) => void;
	onBack: () => void;
}) {
	const { t } = useTranslation();
	const currentIds: readonly string[] = config[section];
	const available = itemsForSection(section).filter((id) => !currentIds.includes(id));
	const max = maxForSection(section);
	const atCapacity = currentIds.length >= max;
	const maxLabel = t("notch.commandCenter.maxReached", { max: String(max) });
	const backLabel = t("notch.commandCenter.back");

	const handleAdd = (itemId: string) => {
		if (atCapacity) return;
		onChange(addToConfig(config, section, itemId));
	};

	return (
		<div className="cce-view">
			<div className="cce-header cce-header--library">
				<button
					type="button"
					className="cce-back"
					aria-label={backLabel}
					title={backLabel}
					onClick={onBack}
				>
					<ChevronLeft size={16} strokeWidth={2.2} aria-hidden="true" />
				</button>
				<span className="cce-title">{t(SECTION_ADD_KEYS[section])}</span>
				<span className="cce-count">
					{currentIds.length}/{max}
				</span>
			</div>
			<div className="cce-library">
				{atCapacity && <div className="cce-note">{maxLabel}</div>}
				{available.length > 0 ? (
					<div className="cce-library-group">
						{available.map((itemId) => {
							const meta = commandCenterItemMeta(section, itemId);
							if (!meta) return null;
							const Icon = meta.icon;
							const name = t(meta.labelKey);
							const addItemLabel = t("notch.commandCenter.addItem", { name });
							return (
								<button
									key={itemId}
									type="button"
									className="cce-library-row"
									disabled={atCapacity}
									aria-label={addItemLabel}
									title={atCapacity ? maxLabel : addItemLabel}
									onClick={() => handleAdd(itemId)}
								>
									<span className="cce-library-icon">
										<Icon size={15} strokeWidth={2} aria-hidden="true" />
									</span>
									<span className="cce-library-name">{name}</span>
									<span className="cce-library-plus" aria-hidden="true">
										<Plus size={12} strokeWidth={2.2} />
									</span>
								</button>
							);
						})}
					</div>
				) : (
					<div className="cce-library-empty">
						<span className="cce-library-empty-icon" aria-hidden="true">
							<Check size={16} strokeWidth={2.2} />
						</span>
						<span>{t("notch.commandCenter.libraryEmpty")}</span>
					</div>
				)}
			</div>
		</div>
	);
}

/* ── Main component ── */
export function CommandCenterEditor({ config, onChange, onDone }: CommandCenterEditorProps) {
	const { t } = useTranslation();
	const [librarySection, setLibrarySection] = useState<CommandCenterSection | null>(null);
	const [zoom, setZoom] = useState(1);
	const containerRef = useRef<HTMLDivElement>(null);
	const sensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
		useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
	);

	const handleDragStart = useCallback(() => {
		setZoom(containerRef.current?.currentCSSZoom || 1);
	}, []);

	const handleDragEnd = useCallback(
		(event: DragEndEvent) => {
			const { active, over } = event;
			if (!over || active.id === over.id) return;
			const activeTarget = parseDndId(String(active.id));
			const overTarget = parseDndId(String(over.id));
			if (!activeTarget || !overTarget || activeTarget.section !== overTarget.section) return;
			const next = reorderInConfig(
				config,
				activeTarget.section,
				activeTarget.itemId,
				overTarget.itemId
			);
			if (next) onChange(next);
		},
		[config, onChange]
	);

	return (
		<div ref={containerRef} className="cc-editor" onClick={(event) => event.stopPropagation()}>
			{librarySection ? (
				<LibraryView
					section={librarySection}
					config={config}
					onChange={onChange}
					onBack={() => setLibrarySection(null)}
				/>
			) : (
				<CssZoomContext.Provider value={zoom}>
					<div className="cce-view cce-view--canvas">
						<div className="cce-header">
							<span className="cce-title">{t("notch.commandCenter.editCommandCenter")}</span>
							<div className="cce-actions">
								<button
									type="button"
									className="cce-reset"
									disabled={isDefaultCommandCenterConfig(config)}
									onClick={() => onChange(defaultCommandCenterConfig())}
								>
									{t("notch.commandCenter.resetToDefault")}
								</button>
								<button type="button" className="cce-done" onClick={onDone}>
									{t("notch.commandCenter.done")}
								</button>
							</div>
						</div>
						<DndContext
							sensors={sensors}
							collisionDetection={closestCenter}
							onDragStart={handleDragStart}
							onDragEnd={handleDragEnd}
						>
							<div className="cce-body">
								{COMMAND_CENTER_SECTIONS.map((section) => (
									<SectionBlock
										key={section}
										section={section}
										config={config}
										onChange={onChange}
										onOpenLibrary={() => setLibrarySection(section)}
									/>
								))}
							</div>
						</DndContext>
					</div>
				</CssZoomContext.Provider>
			)}
		</div>
	);
}
