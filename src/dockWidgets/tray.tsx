import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { DockIconImage } from "../dockIcon";
import { useStoredFlag, useStoredString } from "../settings/useStoredSetting";
import {
	TRAY_FOLLOW_KEY,
	TRAY_PLACEMENT_KEY,
	iconLabels,
	parsePlacements,
	visibilityOf,
	type TrayIconInfo,
	type TrayState
} from "../trayLayout";
import type { WidgetSize } from "./model";

/**
 * The tray widget beside the dock: a tray button that opens the system tray
 * above it when pointed at (or clicked), and, wide or large, three of the
 * tray's apps beside it to reach in one click: the favourites picked in its
 * menu that are running, then the next icons in the tray's order. They work
 * as in the tray: click, double click, right-click for the app's own menu.
 */

export interface TrayData {
	icons: TrayIconInfo[];
	/** The icons the tray shows (not hidden), in its order. */
	shown: TrayIconInfo[];
	labels: Map<string, string>;
}

/** How many apps the wide and large widget show beside the tray button. */
export const QUICK_APPS = 3;

/** The tray, live, while a tray widget is placed. */
export function useTray(on: boolean): TrayData | null {
	const [state, setState] = useState<TrayState | null>(null);
	const [placementsRaw] = useStoredString(TRAY_PLACEMENT_KEY, "{}");
	const [followManager] = useStoredFlag(TRAY_FOLLOW_KEY, true);
	const busy = useRef(false);
	const again = useRef(false);
	useEffect(() => {
		if (!on) return;
		let alive = true;
		const load = async () => {
			if (busy.current) {
				again.current = true;
				return;
			}
			busy.current = true;
			try {
				do {
					again.current = false;
					const next = await invoke<TrayState>("get_tray_state");
					if (alive) setState(next);
				} while (again.current && alive);
			} catch {
				// The last state stays.
			} finally {
				busy.current = false;
			}
		};
		void load();
		const changed = listen("tray-changed", () => void load());
		return () => {
			alive = false;
			void changed.then((f) => f());
		};
	}, [on]);
	return useMemo(() => {
		if (!state) return null;
		const placements = parsePlacements(placementsRaw);
		const shown = state.icons.filter((icon) => visibilityOf(icon, placements, followManager) === "shown");
		return { icons: state.icons, shown, labels: iconLabels(state.icons) };
	}, [state, placementsRaw, followManager]);
}

/** The favourite apps (their program paths, lower case), as kept in the widget's options. */
export function readFavourites(options: Record<string, string> | undefined): string[] {
	try {
		const parsed: unknown = JSON.parse(options?.favourites ?? "[]");
		return Array.isArray(parsed)
			? parsed.filter((p): p is string => typeof p === "string").slice(0, QUICK_APPS)
			: [];
	} catch {
		return [];
	}
}

export const appKey = (icon: TrayIconInfo) => icon.path.toLowerCase();

/**
 * The apps beside the tray button: the favourites that are running, in the
 * order picked, then the next icons in the tray's order.
 */
export function quickApps(tray: TrayData, favourites: string[], count = QUICK_APPS): TrayIconInfo[] {
	const out: TrayIconInfo[] = [];
	for (const favourite of favourites) {
		const icon = tray.icons.find((i) => appKey(i) === favourite);
		if (icon && !out.includes(icon)) out.push(icon);
	}
	for (const icon of tray.shown) {
		if (out.length >= count) break;
		if (!out.some((o) => o === icon || appKey(o) === appKey(icon))) out.push(icon);
	}
	return out.slice(0, count);
}

/** Program icons, for tray icons with no live picture. */
const programIcons = new Map<string, string | null>();

/** A tray icon's picture: its live one, or its program's icon. */
export function TrayIconImage({ icon, label, className }: { icon: TrayIconInfo; label: string; className?: string }) {
	const programPath = icon.icon_path ?? icon.path;
	const live = icon.icon_path ? null : icon.image;
	const [programIcon, setProgramIcon] = useState<string | null>(() => programIcons.get(programPath) ?? null);
	useEffect(() => {
		if (live) return;
		if (programIcons.has(programPath)) {
			setProgramIcon(programIcons.get(programPath) ?? null);
			return;
		}
		void invoke<string | null>("get_app_icon", { path: programPath })
			.then((value) => {
				programIcons.set(programPath, value ?? null);
				setProgramIcon(value ?? null);
			})
			.catch(() => programIcons.set(programPath, null));
	}, [programPath, live]);
	const image = live ?? programIcon;
	return image ? (
		<DockIconImage className={className} src={image} alt="" />
	) : (
		<span className={`${className ?? ""} dw-tray-letter`}>{label[0]}</span>
	);
}

/** Says to the widgets' layer to open, toggle or let go of a tray widget's tray. */
export function sayTray(id: string, action: "hover" | "toggle" | "leave") {
	window.dispatchEvent(new CustomEvent("dw-tray", { detail: { id, action } }));
}

function TrayGlyph({ size }: { size: number }) {
	return (
		<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round">
			<rect x="3" y="3" width="7" height="7" rx="1.5" />
			<rect x="14" y="3" width="7" height="7" rx="1.5" />
			<rect x="14" y="14" width="7" height="7" rx="1.5" />
			<rect x="3" y="14" width="7" height="7" rx="1.5" />
		</svg>
	);
}

export function TrayWidget({
	id,
	size,
	options,
	tray
}: {
	id: string;
	size: WidgetSize;
	options: Record<string, string> | undefined;
	tray: TrayData | null;
}) {
	const favourites = readFavourites(options);
	const quick = size === "small" || !tray ? [] : quickApps(tray, favourites);
	const count = tray?.shown.length ?? 0;
	return (
		<div className={`dw-tray dw-tray--${size}`}>
			<button
				type="button"
				className="dw-tray-button"
				title="System tray"
				onPointerEnter={() => sayTray(id, "hover")}
				onPointerLeave={() => sayTray(id, "leave")}
				onClick={(e) => {
					e.stopPropagation();
					sayTray(id, "toggle");
				}}
			>
				<TrayGlyph size={size === "large" ? 18 : 16} />
				{size === "small" && count > 0 && <span className="dw-tray-count">{count}</span>}
			</button>
			{quick.map((icon) => {
				const label = tray?.labels.get(icon.id) ?? icon.name;
				return (
					<button
						type="button"
						key={icon.id}
						className="dw-tray-app"
						title={`${label}${icon.tooltip && icon.tooltip !== label ? ` (${icon.tooltip})` : ""}: click to open, right-click for its menu`}
						onClick={(e) => {
							e.stopPropagation();
							// The second click of a double click is the icon's double click.
							const command = e.detail >= 2 ? "double_click_tray_icon" : "activate_tray_icon";
							void invoke(command, { trayId: icon.id }).catch(() => {});
						}}
						onContextMenu={(e) => {
							// The app's own menu, not the widget's.
							e.preventDefault();
							e.stopPropagation();
							void invoke("show_tray_context_menu", { trayId: icon.id }).catch(() => {});
						}}
					>
						<TrayIconImage icon={icon} label={label} className="dw-tray-app-icon" />
					</button>
				);
			})}
		</div>
	);
}
