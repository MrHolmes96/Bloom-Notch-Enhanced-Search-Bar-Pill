import { useState, useEffect, type ReactNode } from "react";
import {
	CloudSun,
	BatteryFull,
	Cpu,
	MemoryStick,
	HardDrive,
	ArrowUpDown,
	Power,
	LayoutGrid,
	X,
	ArrowLeftRight,
	ChevronUp,
	ChevronDown,
	ChevronRight,
	Plus,
	Clock
} from "lucide-react";
import type { ComponentType, SVGProps } from "react";

export interface WidgetConfig {
	left: string[];
	right: string[];
}

interface WidgetDef {
	id: string;
	label: string;
	/** What it shows, for the list. */
	about?: string;
	icon: ComponentType<SVGProps<SVGSVGElement> & { size?: number; strokeWidth?: number }>;
	color: string;
}

const WIDGET_DEFS: WidgetDef[] = [
	{ id: "weather", label: "Weather", icon: CloudSun, color: "#60a5fa" , about: "Temperature and the sky, for your city" },
	{ id: "battery", label: "Battery", icon: BatteryFull, color: "#4ade80" , about: "Charge level, and charging" },
	{ id: "cpu", label: "CPU", icon: Cpu, color: "#f97316" , about: "How busy the processor is" },
	{ id: "ram", label: "RAM", icon: MemoryStick, color: "#a78bfa" , about: "How much memory is in use" },
	{ id: "disk", label: "Disk", icon: HardDrive, color: "#38bdf8" , about: "Free space on the system drive" },
	{ id: "net", label: "Net", icon: ArrowUpDown, color: "#2dd4bf" , about: "Upload and download speed" },
	{ id: "awake", label: "Power Timer", icon: Power, color: "#fbbf24" , about: "Keep the PC awake, and a sleep or shut-down timer" },
	{ id: "tray", label: "Tray", icon: LayoutGrid, color: "#f472b6" , about: "The system tray's icons" }
];

/** A stored widget list with only widgets that exist. */
export function knownWidgets(config: WidgetConfig): WidgetConfig {
	const known = (id: string) => WIDGET_DEFS.some((w) => w.id === id);
	return { left: config.left.filter(known), right: config.right.filter(known) };
}

/** Set once the tray's old settings were turned into its place in the list. */
export const TRAY_WIDGET_MIGRATED = "bloom-notch-tray-widget-v2";

/**
 * The tray was set on its own (bloom-notch-tray-bubble: on or off,
 * bloom-notch-tray-bubble-side: left or right); it is a widget of the list
 * now. Once: an enabled tray takes its place at that side's outer end.
 * Returns the new list, or null when there is nothing to change.
 */
export function migrateTrayWidget(
	config: WidgetConfig,
	read: (key: string) => string | null
): WidgetConfig | null {
	if (read(TRAY_WIDGET_MIGRATED) === "true") return null;
	if (config.left.includes("tray") || config.right.includes("tray")) return null;
	if (read("bloom-notch-tray-bubble") === "false") return { ...config };
	return read("bloom-notch-tray-bubble-side") === "right"
		? { left: config.left, right: [...config.right, "tray"] }
		: { left: ["tray", ...config.left], right: config.right };
}

const DEFAULT_CONFIG: WidgetConfig = {
	left: ["weather"],
	right: ["battery"]
};

const MAX_PER_ZONE = 2;

const defOf = (id: string) => WIDGET_DEFS.find((w) => w.id === id);

/* ── A widget in the active group ── */
function ActiveRow({
	id,
	side,
	idx,
	total,
	open,
	onToggle,
	onMove,
	onSwap,
	onRemove,
	canSwap,
	settings
}: {
	id: string;
	side: "left" | "right";
	idx: number;
	total: number;
	open: boolean;
	onToggle: () => void;
	onMove: (dir: -1 | 1) => void;
	onSwap: () => void;
	onRemove: () => void;
	canSwap: boolean;
	settings: ReactNode;
}) {
	const def = defOf(id);
	if (!def) return null;
	const Icon = def.icon;
	return (
		<div className={`wl-item${open ? " is-open" : ""}`}>
			<div className="wl-row">
				<button type="button" className="wl-expand" onClick={onToggle} aria-expanded={open} title={open ? "Hide its settings" : "Show its settings"}>
					<ChevronRight size={13} strokeWidth={2.4} className="wl-chevron" />
					<span className="wl-icon" style={{ color: def.color }}>
						<Icon size={13} strokeWidth={2.2} />
					</span>
					<span className="wl-text">
						<span className="wl-name">{def.label}</span>
						{def.about && <span className="wl-about">{def.about}</span>}
					</span>
				</button>
				<div className="wl-actions">
					<button type="button" className="wl-btn" title="Move left in the notch" disabled={idx === 0} onClick={() => onMove(-1)}>
						<ChevronUp size={12} />
					</button>
					<button type="button" className="wl-btn" title="Move right in the notch" disabled={idx === total - 1} onClick={() => onMove(1)}>
						<ChevronDown size={12} />
					</button>
					<button
						type="button"
						className="wl-btn"
						title={canSwap ? `Move to the ${side === "left" ? "right" : "left"} side` : "The other side is full"}
						disabled={!canSwap}
						onClick={onSwap}
					>
						<ArrowLeftRight size={12} />
					</button>
					<button type="button" className="wl-btn wl-btn--x" title="Remove" onClick={onRemove}>
						<X size={12} />
					</button>
				</div>
			</div>
			{open && <div className="wl-settings">{settings ?? <span className="wl-none">This widget has no settings.</span>}</div>}
		</div>
	);
}

/* ── Main component ── */
interface StatusWidgetConfigProps {
	value: WidgetConfig;
	onChange: (config: WidgetConfig) => void;
	/** A widget's own settings, shown under it when it is opened. */
	renderSettings?: (id: string) => ReactNode;
	/** The clock's settings (it always sits in the middle). */
	clockSettings?: ReactNode;
}

/**
 * Settings > Notch > Status Widgets: the widgets in the notch, grouped by the
 * side they sit on (left and right of the clock, at most two each), each with
 * an arrow that opens its own settings under it; then the ones not in use,
 * each added to a side with a click.
 */
export function StatusWidgetConfig({ value, onChange, renderSettings, clockSettings }: StatusWidgetConfigProps) {
	const [config, setConfig] = useState<WidgetConfig>(() => value || DEFAULT_CONFIG);
	const [open, setOpen] = useState<string | null>(null);

	useEffect(() => {
		setConfig(value || DEFAULT_CONFIG);
	}, [value]);

	const placed = new Set([...config.left, ...config.right]);
	const pool = WIDGET_DEFS.filter((w) => !placed.has(w.id));

	const emit = (next: WidgetConfig) => {
		setConfig(next);
		onChange(next);
	};
	const remove = (id: string) => {
		if (open === id) setOpen(null);
		emit({ left: config.left.filter((x) => x !== id), right: config.right.filter((x) => x !== id) });
	};
	const swapSide = (id: string) => {
		if (config.left.includes(id)) {
			emit({ left: config.left.filter((x) => x !== id), right: [...config.right, id] });
		} else {
			emit({ right: config.right.filter((x) => x !== id), left: [id, ...config.left] });
		}
	};
	const move = (side: "left" | "right", id: string, dir: -1 | 1) => {
		const arr = [...config[side]];
		const i = arr.indexOf(id);
		const j = i + dir;
		if (i < 0 || j < 0 || j >= arr.length) return;
		[arr[i], arr[j]] = [arr[j], arr[i]];
		emit({ ...config, [side]: arr });
	};
	const add = (id: string, side: "left" | "right") => {
		if (config[side].length >= MAX_PER_ZONE) return;
		// A new widget goes next to the clock on its side.
		emit({ ...config, [side]: side === "left" ? [...config.left, id] : [id, ...config.right] });
		setOpen(id);
	};
	const other = (side: "left" | "right") => (side === "left" ? "right" : "left");

	return (
		<div className="wl">
			<div className="wl-heading">In the notch</div>
			{clockSettings !== undefined && (
				<div className={`wl-item wl-item--fixed${open === "clock" ? " is-open" : ""}`}>
					<div className="wl-row">
						<button
							type="button"
							className="wl-expand"
							onClick={() => setOpen(open === "clock" ? null : "clock")}
							aria-expanded={open === "clock"}
						>
							<ChevronRight size={13} strokeWidth={2.4} className="wl-chevron" />
							<span className="wl-icon" style={{ color: "#e5e7eb" }}>
								<Clock size={13} strokeWidth={2.2} />
							</span>
							<span className="wl-text">
								<span className="wl-name">Clock</span>
								<span className="wl-about">Always in the middle</span>
							</span>
						</button>
					</div>
					{open === "clock" && <div className="wl-settings">{clockSettings}</div>}
				</div>
			)}
			{(["left", "right"] as const).map((side) => (
				<div className="wl-side" key={side}>
					<div className="wl-side-label">
						{side === "left" ? "Left of the clock" : "Right of the clock"}
						<span className="wl-count">
							{config[side].length}/{MAX_PER_ZONE}
						</span>
					</div>
					{config[side].length === 0 && <div className="wl-empty">Nothing here: add a widget below.</div>}
					{config[side].map((id, idx) => (
						<ActiveRow
							key={id}
							id={id}
							side={side}
							idx={idx}
							total={config[side].length}
							open={open === id}
							onToggle={() => setOpen(open === id ? null : id)}
							onMove={(dir) => move(side, id, dir)}
							onSwap={() => swapSide(id)}
							onRemove={() => remove(id)}
							canSwap={config[other(side)].length < MAX_PER_ZONE}
							settings={renderSettings?.(id)}
						/>
					))}
				</div>
			))}
			{pool.length > 0 && (
				<>
					<div className="wl-heading">Not in use</div>
					{pool.map((def) => {
						const Icon = def.icon;
						return (
							<div className="wl-item wl-item--pool" key={def.id}>
								<div className="wl-row">
									<div className="wl-expand wl-expand--static">
										<span className="wl-icon" style={{ color: def.color }}>
											<Icon size={13} strokeWidth={2.2} />
										</span>
										<span className="wl-text">
											<span className="wl-name">{def.label}</span>
											{def.about && <span className="wl-about">{def.about}</span>}
										</span>
									</div>
									<div className="wl-actions">
										{(["left", "right"] as const).map((side) => (
											<button
												type="button"
												key={side}
												className="wl-add"
												disabled={config[side].length >= MAX_PER_ZONE}
												title={config[side].length >= MAX_PER_ZONE ? `The ${side} side is full` : `Add on the ${side}`}
												onClick={() => add(def.id, side)}
											>
												<Plus size={11} strokeWidth={2.6} />
												{side === "left" ? "Left" : "Right"}
											</button>
										))}
									</div>
								</div>
							</div>
						);
					})}
				</>
			)}
		</div>
	);
}
