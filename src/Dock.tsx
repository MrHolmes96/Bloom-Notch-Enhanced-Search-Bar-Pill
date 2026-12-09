import { DesktopMenu, isDesktopMenuOpen } from "./components/DesktopMenu";
import { useState, useEffect, useLayoutEffect, useMemo, useRef, memo } from "react";
import { readScale, scaleSyncHandlers } from "./uiScale";
import { motion, AnimatePresence, Reorder } from "framer-motion";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import "./Dock.css";
import { EdgeSurface } from "./components/EdgeSurface";
import { DockWidgets } from "./dockWidgets/DockWidgets";
import { initTheme } from "./theme";
import { useSettingsSync } from "./hooks/useSettingsSync";
import { usePerfWatch } from "./hooks/usePerfWatch";
import { reloadIfMirrorWasStale } from "./hooks/settingsMirror";

import { mergeTrayApps, selectDockTrayApps, type AppInfo, type TrayApp } from "./dockApps";
import { binDoubleClickAction, removeCustomFolder, type DockExtra } from "./dockExtras";
import { DockIconImage } from "./dockIcon";
import { progressByItem, type ShownProgress, type WindowProgress } from "./dockProgress";
import { DownloadPanel } from "./components/DownloadPanel";
import { fetchJumpList, hasJumpList, openJumpItem, type JumpGroup } from "./jumpList";

// Host processes (Edge/Chrome/Brave/ApplicationFrameHost) run every PWA/UWP
// window, so their window title must be part of their identity — otherwise two
// PWAs running under the same browser collapse into a single dock item.
const HOST_PROCESSES = ["msedge.exe", "chrome.exe", "brave.exe", "applicationframehost.exe"];
export function isBrowserHost(path: string) {
	const p = path.toLowerCase();
	return HOST_PROCESSES.some((host) => p.includes(host));
}

// Stable identity for a dock item.
export function appIdentity(p: string, executable?: string, name?: string) {
	if (!p) return "";
	const normalized = p.toLowerCase().replace(/\\/g, "/");
	// Shell application ids (AUMIDs) and bare names are unique on their own.
	if (!normalized.includes("/")) return normalized;
	if (name && isBrowserHost(normalized)) {
		return `${normalized}:${name.toLowerCase()}`;
	}
	if (executable) return `${normalized}:${executable.toLowerCase()}`;
	return normalized;
}

const itemKey = (app: AppInfo) => appIdentity(app.path, app.executable, app.name);

// Fuzzy identity: a running window and its installed/pinned entry often carry
// different paths (exe vs .lnk vs AUMID), so exact keys miss and the same app
// looks pinnable twice. Mirrors the dock list's own pinned↔running matching.
export function isSameApp(a: AppInfo, b: AppInfo): boolean {
	if (!a.path || !b.path) return false;
	if (itemKey(a) === itemKey(b)) return true;
	// Browser hosts run many apps under one exe — only the full identity
	// (which folds in the window/AUMID name) can match those.
	if (isBrowserHost(a.path) || isBrowserHost(b.path)) return false;
	const aId = isIdentifier(a.path);
	const bId = isIdentifier(b.path);
	// Two opaque shell ids match only exactly (checked above).
	if (aId && bId) return false;
	if (aId !== bId) {
		// One side is a shell id (AUMID), the other a file path. AUMIDs embed
		// the product name (ZedIndustries.Zed, com.squirrel.Figma.Figma), so
		// match on overlapping display names plus id/stem cross-containment.
		// This is the common shape: installed entries come from the AppsFolder
		// scan (AUMID) while pinned entries are exe/.lnk paths.
		const fileSide = aId ? b : a;
		const idLower = (aId ? a : b).path.toLowerCase();
		const na = a.name.toLowerCase();
		const nb = b.name.toLowerCase();
		if (na !== nb && !na.includes(nb) && !nb.includes(na)) return false;
		const stem = (fileSide.executable?.toLowerCase() || fileOf(fileSide.path)).replace(
			/\.(exe|lnk)$/,
			""
		);
		return stem.length >= 3 && idLower.includes(stem);
	}
	if (appIdentity(a.path) === appIdentity(b.path)) return true;
	const normExe = (s: string) => (s.endsWith(".exe") ? s : `${s}.exe`);
	const aExe = a.executable?.toLowerCase() || fileOf(a.path);
	const bExe = b.executable?.toLowerCase() || fileOf(b.path);
	if (!aExe || !bExe) return false;
	return normExe(aExe) === normExe(bExe);
}

const fileOf = (p: string) =>
	(p.split("/").pop()?.split("\\").pop()?.toLowerCase() || "").replace(/\.lnk$/, "");

// Shell application ids (AUMIDs) identify one specific app; two different PWAs
// running in the same browser must never be matched by their shared exe name.
const isIdentifier = (p: string) => !p.includes("/") && !p.includes("\\");

/** The dividers' strength in percent (Settings > Dock > Divider Opacity). */
const DEFAULT_DIVIDER_OPACITY = 24;
function readDividerOpacity(value: string | null | undefined): number {
	const parsed = Number.parseFloat(value ?? "");
	if (!Number.isFinite(parsed)) return DEFAULT_DIVIDER_OPACITY;
	return Math.min(100, Math.max(0, Math.round(parsed)));
}

/** The dividers' width in CSS pixels: a whole number of screen pixels. */
function dividerWidthForScreen(): number {
	const ratio = window.devicePixelRatio || 1;
	return Math.max(1, Math.ceil(ratio - 0.01)) / ratio;
}

// Resolve the configured start-button icon to a public asset, or to the data
// URI of a user-uploaded icon (stored with a "custom:" prefix).
function resolveStartIcon(startIcon: string): string {
	if (startIcon === "bloom-colorful") return "/bloom-colorful.png";
	if (startIcon === "bloom-golden") return "/bloom-golden.png";
	if (startIcon === "bloom-biscuit") return "/bloom-biscuit.png";
	if (startIcon === "windows") return "/windows-11.png";
	if (startIcon.startsWith("custom:")) return startIcon.slice("custom:".length);
	return "/bloom.png";
}

// Stable module-level constants so object references never change between renders,
// preventing Framer Motion from re-triggering animations on every re-render.
const ITEM_ENTRY_TRANSITION = {
	opacity: { duration: 0.15, delay: 0.15 },
	scale: { type: "spring" as const, stiffness: 400, damping: 25, delay: 0.15 }
};
const ITEM_INITIAL = { opacity: 0, scale: 0 };
const ITEM_ANIMATE = { opacity: 1, scale: 1 };
const ITEM_EXIT = { opacity: 0, scale: 0 };

/** The square a preview's picture is fitted into, in pixels (as the backend's
 *  window_capture::PREVIEW_BOX): its longer side fills it, as in Windows. */
const PREVIEW_BOX = 360;

/** Icon Size steps an app can be set to, below and above its automatic size. */
const ICON_SIZE_MIN = -3;
const ICON_SIZE_MAX = 4;

function readIconSizes(raw: string | null): Record<string, number> {
	try {
		const parsed = raw ? JSON.parse(raw) : {};
		if (!parsed || typeof parsed !== "object") return {};
		const out: Record<string, number> = {};
		for (const [key, value] of Object.entries(parsed)) {
			if (typeof value === "number" && Number.isFinite(value) && value !== 0) out[key] = Math.round(value);
		}
		return out;
	} catch {
		return {};
	}
}

/** A preview card for a window Bloom has no picture of yet: the app's icon. */
function PreviewPlaceholder({ hwnd, icon }: { hwnd: number; icon?: string }) {
	return (
		<div
			className="preview-placeholder"
			data-hwnd={hwnd}
			style={icon ? { backgroundImage: `url("${icon}")` } : undefined}
		/>
	);
}

// One dot per open window, capped at three.
function WindowDots({ count, background }: { count: number; background?: boolean }) {
	return (
		<div
			className="window-dots"
			role="img"
			aria-label={background ? "Running in background" : `${count} open windows`}
		>
			{Array.from({ length: background ? 1 : Math.min(Math.max(count, 1), 3) }, (_, i) => (
				<div key={i} className={`active-indicator${background ? " background-indicator" : ""}`} />
			))}
		</div>
	);
}

// An app's progress (a download, a copy) in place of its dots, as Windows'
// taskbar draws it along its button: same spot and height, so nothing moves.
function ProgressBar({ progress }: { progress: ShownProgress }) {
	const percent = progress.value === null ? undefined : Math.round(progress.value * 100);
	return (
		<div
			className={`dock-progress dock-progress--${progress.state}${progress.value === null ? " dock-progress--sweep" : ""}`}
			role="progressbar"
			aria-valuemin={0}
			aria-valuemax={100}
			aria-valuenow={percent}
		>
			<div
				className="dock-progress-fill"
				style={percent === undefined ? undefined : { width: `${progress.value! * 100}%` }}
			/>
		</div>
	);
}

const Dock = memo(function Dock() {
	usePerfWatch("dock");
	useEffect(() => {
		return initTheme();
	}, []);

	const [pinnedApps, setPinnedApps] = useState<AppInfo[]>([]);
	const [activeApps, setActiveApps] = useState<AppInfo[]>([]);
	const iconsRef = useRef<Record<string, string>>({});
	const [, setIconsTick] = useState(0);
	const [dockMode, setDockMode] = useState(() => {
		const raw = localStorage.getItem("bloom-dock-mode") || "smart";
		if (raw === "auto-hide") return "smart";
		return raw;
	});
	const [dockPreviewEnabled, setDockPreviewEnabled] = useState(
		() => localStorage.getItem("bloom-dock-preview-enabled") !== "false"
	);
	const [dockIconOnly, setDockIconOnly] = useState(
		() => localStorage.getItem("bloom-dock-icon-only") === "true"
	);
	const [dockSeparatorEnabled, setDockSeparatorEnabled] = useState(
		() => localStorage.getItem("bloom-dock-separator-enabled") !== "false"
	);
	// How visible the dock's dividers are, in percent (Settings > Dock).
	const [dividerOpacity, setDividerOpacity] = useState(() =>
		readDividerOpacity(localStorage.getItem("bloom-dock-divider-opacity"))
	);
	// A whole number of screen pixels wide: a line of a fraction of a pixel
	// is drawn one pixel wide in one place and two in another, so dividers
	// at different places looked different.
	const [dividerWidth, setDividerWidth] = useState(dividerWidthForScreen);
	useEffect(() => {
		const update = () => setDividerWidth(dividerWidthForScreen());
		window.addEventListener("resize", update);
		return () => window.removeEventListener("resize", update);
	}, []);
	const [dockAdaptive, setDockAdaptive] = useState(
		() => localStorage.getItem("bloom-dock-adaptive") === "true"
	);
	const [startIcon, setStartIcon] = useState(
		() => localStorage.getItem("bloom-start-icon") || "default"
	);
	const [dockExtrasPosition, setDockExtrasPosition] = useState(
		() => localStorage.getItem("bloom-dock-extras-position") || "off"
	);
	const [dockExtras, setDockExtras] = useState<DockExtra[]>([]);
	// The Recycle Bin at the end of the dock, with Tray Bin's fill levels.
	const [binEnabled, setBinEnabled] = useState(
		() => localStorage.getItem("bloom-dock-extras-recycle-bin") !== "false"
	);
	const [recycleBin, setRecycleBin] = useState<DockExtra | null>(null);
	// "end": its own section at the right end; "start": right after Start.
	const [binPosition, setBinPosition] = useState(
		() => localStorage.getItem("bloom-dock-bin-position") ?? "end"
	);
	const [dockExtrasRevision, setDockExtrasRevision] = useState(0);
	const [isMaximized, setIsMaximized] = useState(false);
	// "live": Windows' own moving thumbnails over the preview cards.
	const [previewStyle, setPreviewStyle] = useState(
		() => localStorage.getItem("bloom-dock-preview-style") ?? "static"
	);
	const previewStyleRef = useRef(previewStyle);
	previewStyleRef.current = previewStyle;
	const [previewData, setPreviewData] = useState<{
		id: string;
		previews: { hwnd: number; title: string; image: string }[];
	} | null>(null);
	const [isDockHovered, setIsDockHovered] = useState(false);
	const [isEdgeHovered, setIsEdgeHovered] = useState(false);
	const [isOverlapped, setIsOverlapped] = useState(false);
	const [isVisible, setIsVisible] = useState(true);
	const [showAddPopup, setShowAddPopup] = useState(false);
	const [contextMenu, setContextMenu] = useState<{
		x: number;
		y: number;
		app: AppInfo | null;
		extra?: DockExtra | null;
	} | null>(null);
	const [activeSubmenu, setActiveSubmenu] = useState<string | null>(null);
	const [jumpList, setJumpList] = useState<JumpGroup[]>([]);
	// Ignores a jump list that arrives after its menu was closed or replaced.
	const jumpListRequestRef = useRef(0);
	const [activeOrder, setActiveOrder] = useState<string[]>([]);
	const observedTrayPathsRef = useRef(new Set<string>());
	// The last tray scan, used while a new one is still running.
	const lastTrayRef = useRef<TrayApp[] | null>(null);
	const [isDragging, setIsDragging] = useState(false);
	const [hoveredApp, setHoveredApp] = useState<string | null>(null);
	const [pressedApp, setPressedApp] = useState<string | null>(null);
	const [isReady, setIsReady] = useState(false);
	const [isImpacted, setIsImpacted] = useState(false);
	const [isExpanded, setIsExpanded] = useState(false);
	/** The dock height last sent to Bloom (`set_dock_height`). */
	const sentDockHeight = useRef(0);
	/** Sends a new dock height once it has held for a moment. */
	const heightTimer = useRef<number | null>(null);
	const [startupAnimating, setStartupAnimating] = useState(false);
	const [customIcons, setCustomIcons] = useState<Record<string, string>>({});
	// Per-app icon size steps (right-click > Icon Size), for an app whose icon
	// still reads smaller or bigger than the rest after the automatic sizing
	// (a dark tile on a dark dock, say). One step is 2 px on a 30 px icon.
	const [iconSizes, setIconSizes] = useState<Record<string, number>>(() =>
		readIconSizes(localStorage.getItem("bloom-dock-icon-sizes"))
	);
	// Icon Size shows in the right-click menu only when turned on (Settings >
	// Dock > Icon Size in the Right-Click Menu); sizes already set stay.
	const [iconSizeMenu, setIconSizeMenu] = useState(
		() => localStorage.getItem("bloom-dock-icon-size-menu") === "true"
	);
	const iconSizeKey = (app: AppInfo) =>
		(isBrowserHost(app.path) ? `${app.path}:${app.name}` : app.path).toLowerCase();
	const iconSizeStyle = (app: AppInfo): React.CSSProperties | undefined => {
		const step = iconSizes[iconSizeKey(app)] ?? 0;
		return step ? { transform: `scale(${1 + step / 15})` } : undefined;
	};
	const setIconSize = (app: AppInfo, step: number) => {
		const key = iconSizeKey(app);
		const next = { ...iconSizes };
		const clamped = Math.max(ICON_SIZE_MIN, Math.min(ICON_SIZE_MAX, step));
		if (clamped === 0) delete next[key];
		else next[key] = clamped;
		setIconSizes(next);
		const value = JSON.stringify(next);
		localStorage.setItem("bloom-dock-icon-sizes", value);
		invoke("save_setting", { key: "bloom-dock-icon-sizes", value }).catch(console.error);
	};
	const [toast, setToast] = useState<string | null>(null);
	const iconPickerTargetRef = useRef<string | null>(null);
	const toastTimerRef = useRef<any>(null);
	const dockRef = useRef<HTMLDivElement>(null);
	// Reports the dock's click area again (once a preview has drawn).
	const reportDockRect = useRef<() => void>(() => {});
	const [popupBottom, setPopupBottom] = useState(56);
	const pinnedItemsRef = useRef<AppInfo[]>([]);
	const handleAppClickRef = useRef<(app: AppInfo) => void>(() => {});
	const [scale, setScale] = useState(() => readScale("dock"));
	const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);

	useEffect(() => {
		const onResize = () => setViewportWidth(window.innerWidth);
		window.addEventListener("resize", onResize);
		return () => window.removeEventListener("resize", onResize);
	}, []);

	// Measure the dock pill when the popup opens; the card tucks ~14px
	// behind the pill (which paints above it), so the seam stays fused even
	// if the measurement is off by a few px at some scale.
	useEffect(() => {
		if (showAddPopup) {
			const h = dockRef.current?.getBoundingClientRect().height ?? 0;
			if (h > 0) setPopupBottom(h / (scale || 1) - 14);
		}
	}, [showAddPopup, scale]);

	const isCurrentlyHovered = isDockHovered || isEdgeHovered;
	const [interactionState, setInteractionState] = useState<"active" | "grace" | "none">("none");
	const isAnyInteraction = isCurrentlyHovered || !!contextMenu || showAddPopup;

	const previewTimerRef = useRef<any>(null);
	const isPreviewHoveredRef = useRef(false);
	const hoveredAppRef = useRef<string | null>(null);
	// The card whose windows were taken again since it opened (once per opening).
	const refreshedCardRef = useRef<string | null>(null);

	useEffect(() => {
		if (isAnyInteraction) {
			setInteractionState("active");
		} else if (interactionState !== "none") {
			setInteractionState("grace");
			const timer = setTimeout(() => setInteractionState("none"), 800);
			return () => clearTimeout(timer);
		}
	}, [isAnyInteraction]);

	const isHidden =
		!startupAnimating &&
		((dockMode === "smart" && isOverlapped && interactionState === "none") ||
			(dockMode === "peek" && interactionState === "none"));

	// Adaptive mode (fixed dock only): stretch into a full-width taskbar while a
	// standard maximized window is in the foreground, so the reserved strip no
	// longer looks like a cut-out around the centered pill.
	const isAdaptive =
		dockAdaptive && dockMode === "fixed" && isMaximized && isExpanded && !isHidden && isVisible;
	// Nearly full width — 24px margin per side at the visual (scaled) size.
	// Pre-transform: visual = width * scale, so width = (viewport - 48*scale) / scale.
	const adaptiveWidth = (viewportWidth - 48 * scale) / scale;

	// Tell Bloom the dock's page is ready to be shown, so it can take over
	// from Windows' taskbar. (Not on the next frame: a hidden window has none.)
	useEffect(() => {
		invoke("dock_page_ready").catch(() => {});
	}, []);

	useEffect(() => {
		let cleared = false;

		const checkVisibility = async (): Promise<boolean> => {
			try {
				const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
				const visible = await getCurrentWebviewWindow().isVisible();
				if (visible) {
					void invoke("startup_mark", { what: "the dock's entrance starts" }).catch(() => {});
					setStartupAnimating(true);
					setIsReady(true);
					setTimeout(() => setIsImpacted(true), 280);
					setTimeout(() => setIsExpanded(true), 350);
					setTimeout(() => setStartupAnimating(false), 1500);
					return true;
				}
			} catch (_) {}
			return false;
		};

		// Keep checking until visible — no time cap, since the dock can be
		// enabled at runtime from settings after any delay. Quickly at first
		// (start-up), then once a second while the dock stays turned off.
		let timer: ReturnType<typeof setTimeout> | undefined;
		let tries = 0;
		const check = async () => {
			if (cleared) return;
			if (await checkVisibility()) {
				cleared = true;
				return;
			}
			if (cleared) return;
			tries += 1;
			// Every 50 ms for the first seconds (start-up), so the dock comes
			// in the moment it is shown.
			timer = setTimeout(check, tries < 100 ? 50 : 1000);
		};
		void check();

		return () => {
			if (timer) clearTimeout(timer);
			cleared = true;
		};
	}, []);

	useEffect(() => {
		// The area that takes clicks: the dock, and while a window preview is
		// up, the preview itself (its close buttons sit at its top corners), as
		// big as it really is at any dock size. Until the preview is drawn, a
		// generous area around the dock.
		const updateRect = () => {
			if (dockRef.current) {
				const rect = dockRef.current.getBoundingClientRect();
				let left = rect.left;
				let top = rect.top;
				let right = rect.right;
				let bottom = rect.bottom;
				if (previewData) {
					const previews = Array.from(document.querySelectorAll(".preview-tooltip"));
					if (previews.length === 0) {
						left -= 500;
						right += 500;
						top -= 320;
					}
					for (const preview of previews) {
						const box = preview.getBoundingClientRect();
						left = Math.min(left, box.left - 16);
						right = Math.max(right, box.right + 16);
						top = Math.min(top, box.top - 16);
						bottom = Math.max(bottom, box.bottom);
					}
				}
				// The dock's own height at rest: the strip Windows keeps free for
				// it is that plus the gap setting, so snapped and maximized
				// windows stop just above it. Measured from its content and
				// padding, never from its animated outline (which passes through
				// every height while it opens or springs), whole pixels only, and
				// sent once it has held for a second: each new height moves
				// every maximized window, so it must never change in a stream.
				if (isExpanded && !isHidden && isVisible && !previewData) {
					const dock = dockRef.current;
					const content = dock.querySelector<HTMLElement>(":scope > .dock-reorder-container");
					if (content) {
						const style = getComputedStyle(dock);
						const rest =
							content.offsetHeight +
							parseFloat(style.paddingTop || "0") +
							parseFloat(style.paddingBottom || "0");
						const height = Math.round(rest * scale);
						if (rest >= 34 && height !== sentDockHeight.current) {
							if (heightTimer.current !== null) window.clearTimeout(heightTimer.current);
							heightTimer.current = window.setTimeout(() => {
								heightTimer.current = null;
								if (height === sentDockHeight.current) return;
								sentDockHeight.current = height;
								invoke("set_dock_height", { height }).catch(() => {});
							}, 1000);
						}
					}
				}
				invoke("update_dock_rect", {
					rect: {
						x: Math.round(left),
						y: Math.round(top),
						width: Math.round(right - left),
						height: Math.round(bottom - top)
					}
				}).catch(() => {});
			}
		};
		reportDockRect.current = updateRect;

		updateRect();
		window.addEventListener("resize", updateRect);
		const observer = new ResizeObserver(updateRect);
		if (dockRef.current) observer.observe(dockRef.current);

		return () => {
			window.removeEventListener("resize", updateRect);
			observer.disconnect();
		};
	}, [pinnedApps, activeApps, isHidden, isVisible, isExpanded, previewData, scale]);

	useEffect(() => {
		const init = async () => {
			const settings: any = await invoke("load_settings").catch(() => ({}));
			if (await reloadIfMirrorWasStale(settings)) return;
			const getVal = (key: string, fallback: string | null = null) => {
				const val = settings[key];
				if (val !== undefined && val !== null) return String(val);
				const local = localStorage.getItem(key);
				if (local !== null) return local;
				return fallback;
			};

			const dMode = getVal("bloom-dock-mode", "smart");
			if (dMode) {
				const mapped = dMode === "auto-hide" ? "smart" : dMode;
				setDockMode(mapped);
			}

			const preview = getVal("bloom-dock-preview-enabled", "true");
			setDockPreviewEnabled(preview === "true");

			const iconOnly = getVal("bloom-dock-icon-only", "false");
			setDockIconOnly(iconOnly === "true");

			const separator = getVal("bloom-dock-separator-enabled", "true");
			setDockSeparatorEnabled(separator === "true");
			setDividerOpacity(readDividerOpacity(getVal("bloom-dock-divider-opacity", null)));

			const adaptive = getVal("bloom-dock-adaptive", "false");
			setDockAdaptive(adaptive === "true");

			const startIconVal = getVal("bloom-start-icon", "default") || "default";
			setStartIcon(startIconVal);

			const extrasPosition = getVal("bloom-dock-extras-position", "off");
			if (extrasPosition) setDockExtrasPosition(extrasPosition);

			setScale(readScale("dock", getVal));

			const pinned = await invoke<AppInfo[]>("load_pinned_apps");
			setPinnedApps(pinned.map((a) => ({ ...a, is_pinned: true })));
			pinned.forEach((app) => fetchIcon(app.path));

			// Warm the installed-apps cache in the background so the add-app
			// popup opens with data ready instead of waiting on the scan.
			invoke<AppInfo[]>("get_installed_apps").catch(() => {});

			// Load custom icons
			try {
				const icons = await invoke<Record<string, string>>("get_custom_icons");
				setCustomIcons(icons);
			} catch (_) {}
		};
		init();

		// The installed-apps scan finishes after the first load; pins saved under
		// their executable's name then get their Start menu name.
		const unlistenInstalledApps = listen("installed-apps-updated", async () => {
			try {
				const refreshed = await invoke<AppInfo[]>("load_pinned_apps");
				const names = new Map(refreshed.map((a) => [a.path, a.name]));
				setPinnedApps((prev) => {
					const next = prev.map((a) => ({ ...a, name: names.get(a.path) ?? a.name }));
					if (!next.some((a, i) => a.name !== prev[i].name)) return prev;
					// Pins are otherwise saved only when they change; keep the names.
					queueMicrotask(() => {
						invoke("save_pinned_apps", { apps: next }).catch(console.error);
					});
					return next;
				});
			} catch (_) {}
		});

		const unlistenOverlap = listen<boolean>("dock-overlap", (event) => {
			setIsOverlapped(event.payload);
		});

		const unlistenEdgeHover = listen<boolean>("dock-edge-hover", (event) => {
			setIsEdgeHovered(event.payload);
		});

		const unlistenVisibility = listen<boolean>("visibility-change", (event) => {
			setIsVisible(event.payload);
		});

		const unlistenMaximized = listen<boolean>("dock-maximized", (event) => {
			setIsMaximized(event.payload);
		});

		return () => {
			unlistenOverlap.then((f) => f());
			unlistenInstalledApps.then((f) => f());
			unlistenEdgeHover.then((f) => f());
			unlistenVisibility.then((f) => f());
			unlistenMaximized.then((f) => f());
		};
	}, []);

	useSettingsSync({
		"bloom-dock-mode": setDockMode,
		"bloom-dock-preview-enabled": setDockPreviewEnabled,
		"bloom-dock-preview-style": (v: unknown) => setPreviewStyle(String(v)),
		"bloom-dock-icon-only": setDockIconOnly,
		"bloom-dock-separator-enabled": setDockSeparatorEnabled,
		"bloom-dock-divider-opacity": (v: unknown) => setDividerOpacity(readDividerOpacity(String(v))),
		"bloom-dock-adaptive": setDockAdaptive,
		"bloom-start-icon": setStartIcon,
		...scaleSyncHandlers("dock", setScale),
		"bloom-dock-extras-position": setDockExtrasPosition,
		"bloom-dock-extras-drives": () => setDockExtrasRevision((r) => r + 1),
		"bloom-dock-extras-recycle-bin": (v: unknown) => setBinEnabled(v !== false && v !== "false"),
		"bloom-dock-extras-folders": () => setDockExtrasRevision((r) => r + 1),
		"bloom-dock-extras-custom-folders": () => setDockExtrasRevision((r) => r + 1),
		"bloom-dock-bin-icons": () => refreshRecycleBin(),
		"bloom-dock-bin-position": (v: unknown) => setBinPosition(String(v) === "start" ? "start" : "end"),
		"bloom-dock-bin-only-empty-full": () => refreshRecycleBin(),
		"bloom-dock-icon-size-menu": (v: unknown) => setIconSizeMenu(v === true || v === "true"),
		"bloom-dock-icon-sizes": (v: unknown) => setIconSizes(readIconSizes(typeof v === "string" ? v : JSON.stringify(v)))
	});

	// Redraws only the bin when its contents change (the backend watches it)
	// or its icon settings change, without re-reading drives and folders.
	const refreshRecycleBin = () => {
		if (localStorage.getItem("bloom-dock-extras-recycle-bin") === "false") return;
		void invoke<DockExtra | null>("get_recycle_bin_extra").then((bin) => {
			if (bin) setRecycleBin(bin);
		});
	};

	useEffect(() => {
		if (!binEnabled) {
			setRecycleBin(null);
			return;
		}
		let stopped = false;
		void invoke<DockExtra | null>("get_recycle_bin_extra").then((bin) => {
			if (!stopped && bin) setRecycleBin(bin);
		});
		return () => {
			stopped = true;
		};
	}, [binEnabled]);

	useEffect(() => {
		const unlisten = listen("recycle-bin-changed", () => refreshRecycleBin());
		return () => {
			unlisten.then((f) => f());
		};
	}, []);

	useEffect(() => {
		if (dockExtrasPosition === "off") {
			setDockExtras([]);
			return;
		}
		let stopped = false;
		let loadSeq = 0;
		const load = async () => {
			const seq = ++loadSeq;
			try {
				const extras = await invoke<DockExtra[]>("get_dock_extras");
				// A slow load must never overwrite a newer one that already landed.
				if (!stopped && seq === loadSeq) setDockExtras(extras);
			} catch (e) {
				console.error("Failed to load dock extras:", e);
			}
		};
		load();

		// Drives can be plugged in or removed at any time; converge like the
		// window list does instead of trusting a one-shot fetch.
		const interval = setInterval(load, 10000);
		return () => {
			stopped = true;
			clearInterval(interval);
		};
	}, [dockExtrasPosition, dockExtrasRevision]);

	useEffect(() => {
		let pollSeq = 0;
		let stopped = false;

		const apply = (windows: AppInfo[], tray: TrayApp[]) => {
			const selected = selectDockTrayApps(windows, tray, observedTrayPathsRef.current, (app) =>
				pinnedApps.some((pinned) =>
					isSameApp(pinned, {
						name: app.name,
						path: app.path,
						icon: null,
						is_running: true,
						executable: fileOf(app.path)
					})
				)
			);
			observedTrayPathsRef.current = selected.observed;
			const running = mergeTrayApps(windows, selected.visible);
			setActiveApps(running);

			setActiveOrder((prev) => {
				const newPaths = running.map((r) => appIdentity(r.path, r.executable, r.name));
				const existingPaths = prev.filter((p) => newPaths.includes(p));
				const addedPaths = newPaths.filter((p) => !prev.includes(p));
				return [...existingPaths, ...addedPaths];
			});

			running.forEach((app) => fetchIcon(app.path, app.name, app.hwnd));
		};

		const poll = async () => {
			if (isDragging) return;
			const seq = ++pollSeq;
			const trayScan = invoke<TrayApp[]>("get_tray_apps").catch(() => lastTrayRef.current ?? []);
			const windows = await invoke<AppInfo[]>("get_active_windows");
			// Ignore responses that arrive out of order: an older poll must never
			// overwrite a newer state, which would resurrect closed apps.
			if (stopped || seq !== pollSeq) return;
			// The tray scan is the slow half: show the window change straight away
			// with the last scan, then settle on the fresh one.
			if (lastTrayRef.current) apply(windows, lastTrayRef.current);
			const tray = await trayScan;
			if (stopped || seq !== pollSeq) return;
			lastTrayRef.current = tray;
			apply(windows, tray);
		};

		poll();

		const unlistenWindowChange = listen("windows-changed", () => {
			poll();
		});

		// Safety net: even if a window event is missed, converge on the real state
		const interval = setInterval(poll, 10000);

		return () => {
			stopped = true;
			clearInterval(interval);
			unlistenWindowChange.then((f) => f());
		};
	}, [isDragging, pinnedApps]);

	const fetchIcon = async (path: string, name?: string, hwnd?: number, retryCount = 0) => {
		const isHost = isBrowserHost(path);
		const cacheKey =
			isHost && name ? `${path}:${name.toLowerCase()}` : hwnd ? `${path}-${hwnd}` : path;

		if (iconsRef.current[cacheKey]) return;
		try {
			const icon = await invoke<string | null>("get_app_icon", {
				path,
				name: name || null,
				hwnd: hwnd || null,
				// The size the icon is drawn at, in screen pixels, so the program's
				// own picture for that size is used, as on the taskbar.
				size: Math.ceil((dockIconOnly ? 30 : 28) * scale * (window.devicePixelRatio || 1))
			});
			if (icon) {
				iconsRef.current[cacheKey] = icon;
				if (!isHost) iconsRef.current[path] = icon;
				setIconsTick((t) => t + 1);
			} else if (retryCount < 3 && !hwnd) {
				setTimeout(() => fetchIcon(path, name, undefined, retryCount + 1), 3000 * (retryCount + 1));
			}
		} catch (e) {
			console.error(`Failed to fetch icon for ${path}:`, e);
			if (retryCount < 3 && !hwnd) {
				setTimeout(() => fetchIcon(path, name, undefined, retryCount + 1), 3000 * (retryCount + 1));
			}
		}
	};

	// Live previews: once the cards have finished appearing, Windows draws each
	// window's live thumbnail over its picture; they go when the cards do.
	const livePreviewShown =
		previewStyle === "live" &&
		dockPreviewEnabled &&
		!!previewData &&
		hoveredApp === previewData.id;
	useEffect(() => {
		if (!livePreviewShown) {
			void invoke("dock_live_previews", { items: [] }).catch(() => {});
			return;
		}
		const timer = window.setTimeout(() => {
			const dpr = window.devicePixelRatio || 1;
			const items = Array.from(
				document.querySelectorAll<HTMLElement>(".preview-tooltip [data-hwnd]")
			).map((img) => {
				const r = img.getBoundingClientRect();
				return {
					hwnd: Number(img.dataset.hwnd),
					left: Math.round(r.left * dpr),
					top: Math.round(r.top * dpr),
					right: Math.round(r.right * dpr),
					bottom: Math.round(r.bottom * dpr)
				};
			});
			void invoke("dock_live_previews", { items }).catch(() => {});
		}, 220);
		return () => {
			window.clearTimeout(timer);
			void invoke("dock_live_previews", { items: [] }).catch(() => {});
		};
	}, [livePreviewShown, previewData]);

	const handleClearIconCache = async () => {
		try {
			await invoke("clear_icon_cache");
			iconsRef.current = {};
			setIconsTick((t) => t + 1);
			pinnedApps.forEach((app) => fetchIcon(app.path));
		} catch (e) {
			console.error("Failed to clear icon cache:", e);
		}
	};

	const handleIconFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
		const file = e.target.files?.[0];
		const target = iconPickerTargetRef.current;
		if (!file || !target) return;

		const reader = new FileReader();
		reader.onload = async () => {
			const dataUri = reader.result as string;
			try {
				const newIcon = await invoke<string>("set_custom_icon", {
					cacheKey: target,
					iconData: dataUri
				});
				setCustomIcons((prev) => ({ ...prev, [target]: newIcon }));
			} catch (err) {
				const msg = typeof err === "string" ? err : "Failed to set icon";
				if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
				setToast(msg);
				toastTimerRef.current = setTimeout(() => setToast(null), 4000);
			}
		};
		reader.readAsDataURL(file);
		e.target.value = "";
	};

	const handleRemoveCustomIcon = async (app: AppInfo) => {
		try {
			await invoke("remove_custom_icon", { path: app.path, name: app.name || null });
			const isHost = isBrowserHost(app.path);
			const ck =
				isHost && app.name
					? `${app.path}:${app.name.toLowerCase()}`
					: app.hwnd
						? `${app.path}-${app.hwnd}`
						: app.path;
			setCustomIcons((prev) => {
				const next = { ...prev };
				delete next[ck];
				delete next[app.path];
				return next;
			});
			// Invalidate only this app's cached icon and re-fetch only this app
			delete iconsRef.current[ck];
			delete iconsRef.current[app.path];
			if (app.hwnd) delete iconsRef.current[`${app.path}-${app.hwnd}`];
			setIconsTick((t) => t + 1);
			fetchIcon(app.path, app.name, app.hwnd);
		} catch (err) {
			console.error("Failed to remove custom icon:", err);
		}
	};

	// The app's dock icon, for a preview card that has no picture of its window.
	const appIconOf = (app: AppInfo): string | undefined => {
		const isHost = isBrowserHost(app.path);
		const cacheKey = isHost
			? `${app.path}:${app.name.toLowerCase()}`
			: app.hwnd
				? `${app.path}-${app.hwnd}`
				: app.path;
		const allowPathFallback = !isHost || !app.is_running;
		return (
			customIcons[cacheKey] ||
			(allowPathFallback && customIcons[app.path]) ||
			iconsRef.current[cacheKey] ||
			(allowPathFallback && iconsRef.current[app.path]) ||
			app.icon ||
			undefined
		);
	};

	// The window whose preview close button was just pressed: the press closes
	// it at once, and the click that follows never focuses it instead (when
	// the button shrinks under the pointer, the release can land beside it).
	const closingHwndRef = useRef<number | null>(null);
	const closePreviewProps = (hwnd: number) => ({
		onPointerDown: (e: React.PointerEvent) => {
			if (e.button !== 0) return;
			e.preventDefault();
			e.stopPropagation();
			if (closingHwndRef.current === hwnd) return;
			closingHwndRef.current = hwnd;
			void handleClosePreview(e, hwnd);
		},
		onClick: (e: React.MouseEvent) => {
			e.stopPropagation();
			// From the keyboard (no press came first).
			if (e.detail === 0 && closingHwndRef.current !== hwnd) void handleClosePreview(e, hwnd);
		}
	});
	// A click on a window's preview brings that window to the front, as the
	// taskbar's thumbnails do: as it was (a minimised one restored to its
	// place), never resized, never minimised, and no other window touched.
	const focusPreview = (e: React.MouseEvent, hwnd: number) => {
		// The previews sit inside the app's dock icon: without this the click
		// also reached the icon, which then minimised the window just brought
		// forward, or switched on to the app's next window.
		e.stopPropagation();
		if (closingHwndRef.current === hwnd) return;
		void invoke("switch_to_window", { hwnd });
	};

	const handleClosePreview = async (e: React.SyntheticEvent, hwnd: number) => {
		e.stopPropagation();
		try {
			await invoke("close_window", { hwnd });
			setPreviewData((prev) => {
				if (!prev) return null;
				const remaining = prev.previews.filter((p) => p.hwnd !== hwnd);
				if (remaining.length === 0) {
					setHoveredApp(null);
					return null;
				}
				return { ...prev, previews: remaining };
			});
		} catch (err) {
			console.error("Failed to close window:", err);
		} finally {
			// A moment later, so the release of this press is still ignored.
			window.setTimeout(() => {
				if (closingHwndRef.current === hwnd) closingHwndRef.current = null;
			}, 400);
		}
	};

	const handleAppClick = async (app: AppInfo) => {
		try {
			if (app.path === "start") {
				await invoke("open_app", { appName: "start" });
			} else if (app.is_background && app.tray_ids?.length === 1) {
				await invoke("activate_tray_icon", { trayId: app.tray_ids[0] });
			} else if (app.all_hwnds && app.all_hwnds.length > 1) {
				// Several windows: bring the most recent forward, then cycle.
				await invoke("focus_app_windows", { hwnds: app.all_hwnds.map(([hwnd]) => hwnd) });
			} else if (app.hwnd) {
				await invoke("focus_window", { hwnd: app.hwnd });
			} else {
				await invoke("open_app", { appName: app.path });
			}
		} catch (e) {
			console.error(`Failed to interact with ${app.name}:`, e);
			showActionError(e);
		}
	};

	const handleNewInstance = async (app: AppInfo) => {
		if (!app || app.path === "start") return;
		try {
			await invoke("launch_new_instance", { appPath: app.path, appName: app.name });
		} catch (e) {
			console.error(`Failed to launch a new instance of ${app.name}:`, e);
		}
	};

	// Middle-click opens a new instance, matching the native taskbar. The
	// mousedown preventDefault suppresses Chromium's autoscroll cursor.
	const handleMiddleClick = (e: React.MouseEvent, app: AppInfo) => {
		if (e.button !== 1) return;
		e.preventDefault();
		e.stopPropagation();
		handleNewInstance(app);
	};

	const togglePin = async (app: AppInfo) => {
		let newPinned;
		if (app.is_pinned) {
			newPinned = pinnedApps.filter((a) => itemKey(a) !== itemKey(app));
		} else {
			// Fuzzy guard: the same app pinned via another entry shape (running
			// window vs installed shortcut) must never create a duplicate.
			if (pinnedApps.some((a) => isSameApp(a, app))) return;
			newPinned = [...pinnedApps, { ...app, is_pinned: true, is_running: false, hwnd: undefined }];
			fetchIcon(app.path, app.name);
		}
		setPinnedApps(newPinned);
		await invoke("save_pinned_apps", { apps: newPinned });
		closeMenu();
	};

	const menuRef = useRef<HTMLDivElement>(null);
	const popupRef = useRef<HTMLDivElement>(null);

	const showActionError = (error: unknown) => {
		if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
		setToast(typeof error === "string" ? error : "Could not complete this action.");
		toastTimerRef.current = setTimeout(() => setToast(null), 5000);
	};

	const openTrayMenu = async (trayId: string) => {
		closeMenu();
		setPreviewData(null);
		try {
			await invoke("show_tray_context_menu", { trayId });
		} catch (error) {
			showActionError(error);
		}
	};

	const handleContextMenu = (e: React.MouseEvent, app: AppInfo | null) => {
		e.stopPropagation();
		e.preventDefault();
		// Shift-right-click keeps Bloom pin/customization controls available.
		if (app?.is_background && app.tray_ids?.length === 1 && !e.shiftKey) {
			void openTrayMenu(app.tray_ids[0]);
			return;
		}
		setContextMenu({ x: e.clientX, y: e.clientY, app });
		const request = ++jumpListRequestRef.current;
		setJumpList([]);
		if (hasJumpList(app)) {
			void fetchJumpList(app).then((groups) => {
				if (jumpListRequestRef.current === request) setJumpList(groups);
			});
		}
	};

	const handleExtraClick = (extra: DockExtra) => {
		invoke("open_dock_extra", { kind: extra.kind, path: extra.path }).catch(showActionError);
	};

	// The bin works like Tray Bin's tray icon: a double click opens or empties
	// it (a setting). A single click opens it; when a double click empties,
	// the single click waits briefly so the two never both run.
	const binClickTimerRef = useRef<number | null>(null);
	const lastBinClickRef = useRef(0);
	const handleBinClick = (extra: DockExtra) => {
		const now = Date.now();
		const isDouble = now - lastBinClickRef.current < 400;
		lastBinClickRef.current = isDouble ? 0 : now;
		if (binClickTimerRef.current !== null) {
			window.clearTimeout(binClickTimerRef.current);
			binClickTimerRef.current = null;
		}
		const action = binDoubleClickAction();
		if (isDouble) {
			if (action === "empty") emptyRecycleBin();
			// "open": the first click already opened it.
			return;
		}
		if (action === "open") {
			handleExtraClick(extra);
			return;
		}
		binClickTimerRef.current = window.setTimeout(() => {
			binClickTimerRef.current = null;
			handleExtraClick(extra);
		}, 400);
	};

	const emptyRecycleBin = () => {
		closeMenu();
		invoke("empty_recycle_bin").catch(showActionError);
	};

	const handleExtraContextMenu = (e: React.MouseEvent, extra: DockExtra) => {
		e.stopPropagation();
		e.preventDefault();
		jumpListRequestRef.current++;
		setJumpList([]);
		setContextMenu({ x: e.clientX, y: e.clientY, app: null, extra });
	};

	const ejectExtra = (extra: DockExtra) => {
		closeMenu();
		invoke("eject_dock_extra", { path: extra.path }).catch(showActionError);
	};

	const removeExtraFromDock = (extra: DockExtra) => {
		const next = removeCustomFolder(
			localStorage.getItem("bloom-dock-extras-custom-folders"),
			extra.path
		);
		localStorage.setItem("bloom-dock-extras-custom-folders", next);
		invoke("save_setting", {
			key: "bloom-dock-extras-custom-folders",
			value: next
		}).catch(console.error);
		closeMenu();
	};

	// Measured before paint: the menu's height depends on which items it shows,
	// so it opens just above the cursor and stays inside the dock window.
	// Positions are in visual pixels; the menu's CSS zoom scales left/top.
	const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);
	useLayoutEffect(() => {
		if (!contextMenu || !menuRef.current) {
			setMenuPos(null);
			return;
		}
		const margin = 8;
		const r = menuRef.current.getBoundingClientRect();
		setMenuPos({
			left: Math.max(margin, Math.min(contextMenu.x, window.innerWidth - r.width - margin)),
			top: Math.max(margin, contextMenu.y - r.height - margin)
		});
	}, [contextMenu, scale, jumpList]);

	const closeMenu = () => {
		setContextMenu(null);
		setActiveSubmenu(null);
		jumpListRequestRef.current++;
		setJumpList([]);
		if (!isDesktopMenuOpen()) invoke("set_menu_open", { open: false, rect: null }).catch(() => {});
	};

	const closePopup = () => {
		setShowAddPopup(false);
		invoke("set_menu_open", { open: false, rect: null }).catch(() => {});
	};

	useEffect(() => {
		let open = false;
		let rect = null;

		if (contextMenu && menuRef.current) {
			const r = menuRef.current.getBoundingClientRect();
			rect = {
				x: Math.round(r.x),
				y: Math.round(r.y),
				width: Math.round(r.width + (activeSubmenu ? 160 : 0)),
				height: Math.round(r.height)
			};
			open = true;
		} else if (showAddPopup && popupRef.current) {
			const r = popupRef.current.getBoundingClientRect();
			rect = {
				x: Math.round(r.x),
				y: Math.round(r.y),
				width: Math.round(r.width),
				height: Math.round(r.height)
			};
			open = true;
		}

		// The desktop's menu has the click area while it's open.
		if (!open && isDesktopMenuOpen()) return;
		invoke("set_menu_open", { open, rect }).catch(() => {});
	}, [contextMenu, menuPos, showAddPopup, pinnedApps, activeApps, activeSubmenu, scale, jumpList]);

	const dockItems = useMemo(() => {
		const runningMap = new Map();
		activeApps.forEach((a) => {
			const id = appIdentity(a.path, a.executable, a.name);
			if (!runningMap.has(id)) runningMap.set(id, a);
		});

		const matchedRunningKeys = new Set<string>();

		const findRunningApp = (p: AppInfo) => {
			// 1. Try exact match by identity
			const id = appIdentity(p.path, p.executable, p.name);
			let running = runningMap.get(id);
			if (running) {
				matchedRunningKeys.add(appIdentity(running.path, running.executable, running.name));
				return running;
			}

			// 2. Try match by path (without executable)
			const pathId = appIdentity(p.path);
			running = runningMap.get(pathId);
			if (running) {
				matchedRunningKeys.add(appIdentity(running.path, running.executable, running.name));
				return running;
			}

			// 3. Try fallback match by executable name if defined
			if (p.executable) {
				const targetExe = p.executable.toLowerCase();
				const found = activeApps.find(
					(a) => !isIdentifier(a.path) && a.executable?.toLowerCase() === targetExe
				);
				if (found) {
					matchedRunningKeys.add(appIdentity(found.path, found.executable, found.name));
					return found;
				}
			}

			// 4. Try fallback match by path's file name (e.g., if path is "msedge" and running app's executable is "msedge.exe")
			const pinFilename = p.path.split("/").pop()?.split("\\").pop()?.toLowerCase() || "";
			if (pinFilename) {
				const found = activeApps.find((a) => {
					if (isIdentifier(a.path)) return false;
					const runExe =
						a.executable?.toLowerCase() ||
						a.path.split("/").pop()?.split("\\").pop()?.toLowerCase() ||
						"";
					return (
						runExe === pinFilename ||
						runExe === `${pinFilename}.exe` ||
						`${runExe}.exe` === pinFilename
					);
				});
				if (found) {
					matchedRunningKeys.add(appIdentity(found.path, found.executable, found.name));
					return found;
				}
			}

			// A pinned shell id and a visible window can have different paths
			// (for example com.mrholmes.bloom and bloom.exe). Match both visible
			// and background apps so the window cannot become a second dock item.
			const equivalent = activeApps.find(
				(app) => !matchedRunningKeys.has(itemKey(app)) && isSameApp(p, app)
			);
			if (equivalent) {
				matchedRunningKeys.add(itemKey(equivalent));
				return equivalent;
			}
			return undefined;
		};

		const pinned: AppInfo[] = [
			{
				name: "Start",
				path: "start",
				icon: null,
				is_running: false,
				is_pinned: true,
				hwnd: undefined,
				all_hwnds: undefined,
				executable: undefined
			},
			...pinnedApps.map((p) => {
				const running = findRunningApp(p);
				return {
					...p,
					is_running: !!running,
					hwnd: running?.hwnd,
					all_hwnds: running?.all_hwnds,
					tray_ids: running?.tray_ids,
					is_background: running?.is_background
				};
			})
		];

		const unpinned = activeOrder
			.map((id) => activeApps.find((a) => appIdentity(a.path, a.executable, a.name) === id))
			.filter(
				(a): a is AppInfo =>
					!!a && !matchedRunningKeys.has(appIdentity(a.path, a.executable, a.name))
			);

		return [...pinned, ...unpinned];
	}, [pinnedApps, activeApps, activeOrder]);

	const startItem = useMemo(
		() => dockItems.find((i) => i.path === "start") as AppInfo,
		[dockItems]
	);
	const pinnedItems = useMemo(
		() => dockItems.filter((i) => i.path !== "start" && i.is_pinned),
		[dockItems]
	);
	const unpinnedItems = useMemo(() => dockItems.filter((i) => !i.is_pinned), [dockItems]);

	// Progress apps show on their taskbar button (Steam's downloads, copies),
	// drawn on their dock icon.
	const [taskProgress, setTaskProgress] = useState<WindowProgress[]>([]);
	useEffect(() => {
		invoke<WindowProgress[]>("get_taskbar_progress")
			.then(setTaskProgress)
			.catch(() => {});
		const unlisten = listen<WindowProgress[]>("taskbar-progress", (event) => setTaskProgress(event.payload));
		return () => {
			unlisten.then((f) => f());
		};
	}, []);
	const progressOf = useMemo(
		() => progressByItem(dockItems, activeApps, taskProgress, itemKey),
		[dockItems, activeApps, taskProgress]
	);

	// Latest state for the Win+Number listener, which subscribes only once.
	useEffect(() => {
		pinnedItemsRef.current = pinnedItems;
		handleAppClickRef.current = handleAppClick;
	});

	useEffect(() => {
		// The backend claims Win+1-9 while the native taskbar is hidden and reports
		// which pinned slot was pressed; behaviour matches a click on that icon.
		const unlisten = listen<number>("dock-win-number", (event) => {
			const app = pinnedItemsRef.current[event.payload];
			if (app) handleAppClickRef.current(app);
		});
		return () => {
			unlisten.then((f) => f());
		};
	}, []);

	// Items are keyed by identity, not path: web apps running in the same
	// browser share one executable path.
	const handleReorder = (newKeys: string[]) => {
		const oldKeys = pinnedApps.map(itemKey);
		if (JSON.stringify(newKeys) !== JSON.stringify(oldKeys)) {
			const reordered = newKeys
				.map((key) => pinnedApps.find((p) => itemKey(p) === key))
				.filter((p): p is AppInfo => !!p);
			setPinnedApps(reordered);
		}
	};

	const handleDragEnd = () => {
		setIsDragging(false);
		setPressedApp(null);
		invoke("save_pinned_apps", { apps: pinnedApps }).catch(console.error);
	};

	useEffect(() => {
		// Only report true dock-window hover, not the edge-hover from Rust,
		// to avoid a feedback loop that keeps the dock open.
		invoke("set_dock_hovered", { hovered: isDockHovered }).catch(() => {});
	}, [isDockHovered]);

	useEffect(() => {
		const handleBlur = () => {
			closeMenu();
			closePopup();
		};
		window.addEventListener("blur", handleBlur);
		// A press outside the menu: the dock window lets it through to the app
		// there, so Bloom tells the page instead.
		const unlistenDismiss = listen("dock-dismiss-menus", handleBlur);
		// Back from a full-screen app: say again where the dock takes clicks.
		const unlistenReport = listen("dock-report-rect", () => reportDockRect.current());
		return () => {
			window.removeEventListener("blur", handleBlur);
			unlistenDismiss.then((f) => f());
			unlistenReport.then((f) => f());
		};
	}, []);

	useEffect(() => {
		if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
		isPreviewHoveredRef.current = false;
		hoveredAppRef.current = hoveredApp;

		if (!hoveredApp) {
			refreshedCardRef.current = null;
			const timer = setTimeout(() => setPreviewData(null), 100);
			return () => clearTimeout(timer);
		}

		if (hoveredApp && !isDragging) {
			const app = dockItems.find((a) => itemKey(a) === hoveredApp);
			if (app && app.is_running && !app.is_background) {
				const hwndsToCapture = app.all_hwnds || (app.hwnd ? [[app.hwnd, app.name]] : []);

				previewTimerRef.current = setTimeout(async () => {
					try {
						const results = await Promise.all(
							hwndsToCapture.map(async ([hwnd, title]) => {
								try {
									const res = await invoke<[string, number] | null>("capture_window_thumbnail", {
										hwnd,
										maxWidth: PREVIEW_BOX,
										maxHeight: PREVIEW_BOX
									});
									if (res) {
										const [image, lastFocused] = res;
										return { hwnd, title, image, lastFocused };
									}
								} catch {}
								return null;
							})
						);

						const captured = results
							.filter(
								(r): r is { hwnd: number; title: string; image: string; lastFocused: number } =>
									r !== null
							)
							.sort((a, b) => b.lastFocused - a.lastFocused)
							.map(({ hwnd, title, image }) => ({ hwnd, title, image }));

						const key = itemKey(app);
						const currentHovered = hoveredAppRef.current;
						if (captured.length > 0 && currentHovered === key) {
							setPreviewData({ id: key, previews: captured });
							// The card shows at once with the snapshots; then each of
							// its windows that is on screen is taken again and shown as
							// it is now. Once per opening, only these windows, and only
							// static cards (live ones are drawn by Windows as they are).
							if (previewStyleRef.current !== "live" && refreshedCardRef.current !== key) {
								refreshedCardRef.current = key;
								captured.forEach(({ hwnd }) => {
									void invoke<[string, number] | null>("capture_window_thumbnail", {
										hwnd,
										maxWidth: PREVIEW_BOX,
										maxHeight: PREVIEW_BOX,
										fresh: true
									})
										.then((res) => {
											if (!res?.[0] || hoveredAppRef.current !== key) return;
											const image = res[0];
											setPreviewData((prev) =>
												prev && prev.id === key
													? {
															...prev,
															previews: prev.previews.map((p) =>
																p.hwnd === hwnd ? { ...p, image } : p
															)
														}
													: prev
											);
										})
										.catch(() => {});
								});
							}
						} else if (currentHovered === key) {
							setPreviewData(null);
						}
					} catch (e) {
						console.error("Failed to capture thumbnails:", e);
						setPreviewData(null);
					}
				}, 300);
			} else {
				setPreviewData(null);
			}
		}

		return () => {
			if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
		};
	}, [hoveredApp, isDragging, dockItems]);

	const iconVariants = {
		idle: { y: 0, scale: 1 },
		hover: { y: -5, scale: 1.1 },
		drag: { y: -10, scale: 1.1, opacity: 0.8 },
		tap: { scale: 0.95 }
	};

	const renderExtra = (extra: DockExtra) => (
		<motion.div
			key={extra.id}
			layout
			initial={{ opacity: 0, scale: 0 }}
			animate={{ opacity: 1, scale: 1 }}
			exit={{ opacity: 0, scale: 0, transition: { duration: 0.12 } }}
			className="dock-icon-wrapper"
			onContextMenu={(e) => handleExtraContextMenu(e, extra)}
			onMouseEnter={() => setHoveredApp(extra.id)}
			onMouseLeave={() => {
				setHoveredApp(null);
				setPressedApp(null);
			}}
			onMouseDown={(e) => {
				if (e.button === 1) e.preventDefault();
			}}
			onClick={(e) => {
				e.stopPropagation();
				if (extra.kind === "recycle-bin") handleBinClick(extra);
				else handleExtraClick(extra);
			}}
		>
			{hoveredApp === extra.id && (
				<div className={`tooltip${extra.detail ? " tooltip-two-line" : ""}`}>
					{extra.name}
					{extra.detail && <span className="tooltip-detail">{extra.detail}</span>}
				</div>
			)}
			<motion.div
				className="dock-icon"
				variants={iconVariants}
				animate={pressedApp === extra.id ? "tap" : hoveredApp === extra.id ? "hover" : "idle"}
				onPointerDown={() => setPressedApp(extra.id)}
				onPointerUp={() => setPressedApp(null)}
				onPointerCancel={() => setPressedApp(null)}
			>
				{extra.icon && extra.icon_light ? (
					<>
						<DockIconImage
							className={`extra-icon-dark-bg${extra.kind === "recycle-bin" ? " dock-bin-glyph" : ""}`}
							src={extra.icon}
							alt={extra.name}
							pixelArt={extra.pixelated}
						/>
						<DockIconImage
							className={`extra-icon-light-bg${extra.kind === "recycle-bin" ? " dock-bin-glyph" : ""}`}
							src={extra.icon_light}
							alt={extra.name}
							pixelArt={extra.pixelated}
						/>
					</>
				) : extra.icon ? (
					<DockIconImage src={extra.icon} alt={extra.name} pixelArt={extra.pixelated} />
				) : (
					<div className="fallback-icon">{extra.name[0]}</div>
				)}
			</motion.div>
		</motion.div>
	);

	return (
		<div className={`dock-container ${isDragging ? "dragging" : ""}`} onClick={closeMenu}>
			<div
				style={{
					width: "100%",
					height: "100%",
					display: "flex",
					justifyContent: "center",
					alignItems: "flex-end"
				}}
			>
				<motion.div
					ref={dockRef}
					layout
					className={`dock ${isExpanded && !isHidden ? "dock-expanded" : ""} ${isImpacted && !isExpanded && !isHidden ? "dock-impacted" : ""} ${dockIconOnly ? "dock-icon-only" : ""} ${isAdaptive ? "dock-adaptive" : ""}`}
					onMouseEnter={() => setIsDockHovered(true)}
					onMouseLeave={() => {
						setIsDockHovered(false);
						setHoveredApp(null);
						setPressedApp(null);
					}}
					initial={{
						y: -800,
						opacity: 1,
						width: 34,
						height: 34,
						borderTopLeftRadius: 17,
						borderTopRightRadius: 17,
						borderBottomLeftRadius: 17,
						borderBottomRightRadius: 17
					}}
					animate={{
						y: !isReady ? -800 : isVisible ? (isHidden ? 100 : 0) : 150,
						width:
							isExpanded && !isHidden && isVisible ? (isAdaptive ? adaptiveWidth : "auto") : 34,
						height: isExpanded && !isHidden && isVisible ? "auto" : 34,
						borderTopLeftRadius: (isImpacted || isExpanded) && !isHidden && isVisible ? 18 : 17,
						borderTopRightRadius: (isImpacted || isExpanded) && !isHidden && isVisible ? 18 : 17,
						borderBottomLeftRadius: (isImpacted || isExpanded) && !isHidden && isVisible ? 0 : 17,
						borderBottomRightRadius: (isImpacted || isExpanded) && !isHidden && isVisible ? 0 : 17,
						opacity: isVisible ? 1 : 0,
						scale: scale
					}}
					transition={{
						y: { type: "spring", stiffness: 400, damping: 35, mass: 0.8 },
						width: { type: "spring", stiffness: 250, damping: 22, mass: 0.8 },
						height: { type: "spring", stiffness: 250, damping: 22, mass: 0.8 },
						layout: isDragging ? { duration: 0 } : { type: "spring", stiffness: 300, damping: 25 },
						borderTopLeftRadius: { type: "spring", stiffness: 500, damping: 30 },
						borderTopRightRadius: { type: "spring", stiffness: 500, damping: 30 },
						borderBottomLeftRadius: { type: "spring", stiffness: 500, damping: 30 },
						borderBottomRightRadius: { type: "spring", stiffness: 500, damping: 30 },
						opacity: { type: "tween", duration: 0.2 },
						scale: { duration: 0 }
					}}
					style={
						{
							originX: 0.5,
							originY: 1,
							minWidth: 34,
							"--dock-divider-strength": `${dividerOpacity}%`,
							"--dock-divider-width": `${dividerWidth}px`
						} as React.CSSProperties & Record<string, string | number>
					}
					onContextMenu={(e) => handleContextMenu(e, null)}
					// Where the dock ends up after sliding away or back (a full-screen
					// app, hover, startup) is where it takes clicks. A slide changes no
					// size, so nothing else reports it, and the dock kept the place it
					// had while slid away: back on screen it then let clicks through
					// until the pointer rested on the bottom edge, as in Smart mode.
					onAnimationComplete={() => reportDockRect.current()}
				>
					<EdgeSurface edge="bottom" flares={isExpanded && !isHidden} />
					<AnimatePresence>
						{isExpanded && (
							<motion.div
								key="dock-content"
								initial={{ opacity: 0 }}
								animate={{ opacity: 1 }}
								exit={{ opacity: 0 }}
								transition={{ duration: 0.15 }}
								className="dock-reorder-container"
							>
								{startItem && (
									<motion.div
										initial={{ opacity: 0, scale: 0 }}
										animate={{ opacity: 1, scale: 1 }}
										transition={{
											opacity: { duration: 0.15, delay: 0.15 },
											scale: { type: "spring", stiffness: 400, damping: 25, delay: 0.15 }
										}}
										className="dock-icon-wrapper"
										onContextMenu={(e) => handleContextMenu(e, startItem)}
										onMouseEnter={() => setHoveredApp(itemKey(startItem))}
										onMouseLeave={() => {
											setHoveredApp(null);
											setPressedApp(null);
										}}
									>
										{(!dockPreviewEnabled ||
											(dockPreviewEnabled && hoveredApp === itemKey(startItem))) && (
											<div className="tooltip">{startItem.name}</div>
										)}
										<motion.div
											className="dock-icon"
											variants={iconVariants}
											animate={
												pressedApp === itemKey(startItem)
													? "tap"
													: hoveredApp === itemKey(startItem)
														? "hover"
														: "idle"
											}
											onPointerDown={() => setPressedApp(itemKey(startItem))}
											onPointerUp={() => setPressedApp(null)}
											onPointerCancel={() => setPressedApp(null)}
											onClick={(e) => {
												e.stopPropagation();
												handleAppClick(startItem);
											}}
										>
											<DockIconImage
												src={resolveStartIcon(startIcon)}
												alt="Start"
												className="bloom-icon-img"
												style={
													startIcon.startsWith("custom:") ? { borderRadius: "8px" } : undefined
												}
											/>
										</motion.div>
									</motion.div>
								)}

								{binEnabled && recycleBin && binPosition === "start" && renderExtra(recycleBin)}

								{dockExtrasPosition === "left" && dockExtras.length > 0 && (
									<>
										{dockExtras.map((extra) => renderExtra(extra))}
										<div
											className="dock-app-divider"
											role="separator"
											aria-orientation="vertical"
										/>
									</>
								)}

								<Reorder.Group
									as="div"
									axis="x"
									values={pinnedItems.map(itemKey)}
									onReorder={handleReorder}
									className="dock-reorder-group"
								>
									{pinnedItems.map((app) => (
										<Reorder.Item
											as="div"
											key={itemKey(app)}
											value={itemKey(app)}
											style={{ position: "relative" }}
											onDragStart={() => {
												setIsDragging(true);
												setHoveredApp(null);
												setPressedApp(null);
											}}
											onDragEnd={handleDragEnd}
											onContextMenu={(e) => handleContextMenu(e, app)}
											onMouseDown={(e) => {
												if (e.button === 1) e.preventDefault();
											}}
											onAuxClick={(e) => handleMiddleClick(e, app)}
											onClick={(e) => {
												e.stopPropagation();
												if (!isDragging) handleAppClick(app);
											}}
										>
											<motion.div
												className="dock-icon-wrapper"
												initial={ITEM_INITIAL}
												animate={ITEM_ANIMATE}
												exit={ITEM_EXIT}
												transition={ITEM_ENTRY_TRANSITION}
												onMouseEnter={() => setHoveredApp(itemKey(app))}
												onMouseLeave={() => {
													if (!isPreviewHoveredRef.current) {
														setHoveredApp(null);
														setPressedApp(null);
													}
												}}
											>
												<AnimatePresence>
													{dockPreviewEnabled &&
														previewData &&
														previewData.id === itemKey(app) &&
														hoveredApp === itemKey(app) && (
															<motion.div
																className={`preview-tooltip ${previewData.previews.length > 1 ? "multi" : ""} ${previewStyle === "live" ? "live" : ""}`}
																initial={{ opacity: 0, y: 10, scale: 0.95 }}
																animate={{ opacity: 1, y: 0, scale: 1 }}
																exit={{ opacity: 0, scale: 0.95 }}
																transition={{ duration: 0.15 }}
																onAnimationComplete={() => reportDockRect.current()}
																onClick={(e) => e.stopPropagation()}
																onMouseEnter={() => {
																	isPreviewHoveredRef.current = true;
																}}
																onMouseLeave={() => {
																	isPreviewHoveredRef.current = false;
																	setHoveredApp(null);
																	setPressedApp(null);
																}}
															>
																<div className="preview-items">
																	{previewData.previews.map((prev, idx) => (
																		<div
																			key={prev.hwnd}
																			className="preview-item"
																			onClick={(e) => focusPreview(e, prev.hwnd)}
																		>
																			{prev.image ? (
																				<img src={prev.image} alt={`Preview ${idx}`} data-hwnd={prev.hwnd} />
																			) : (
																				<PreviewPlaceholder hwnd={prev.hwnd} icon={appIconOf(app)} />
																			)}
																			<div className="preview-label">{prev.title || app.name}</div>
																			<button
																				className="preview-close-btn"
																				{...closePreviewProps(prev.hwnd)}
																				title="Close Window"
																			>
																				<svg
																					width="10"
																					height="10"
																					viewBox="0 0 24 24"
																					fill="none"
																					stroke="currentColor"
																					strokeWidth="3"
																					strokeLinecap="round"
																				>
																					<line x1="18" y1="6" x2="6" y2="18"></line>
																					<line x1="6" y1="6" x2="18" y2="18"></line>
																				</svg>
																			</button>
																		</div>
																	))}
																</div>
																{progressOf.has(itemKey(app)) && (
																	<DownloadPanel
																		hwnd={progressOf.get(itemKey(app))!.hwnd}
																		progress={progressOf.get(itemKey(app))!}
																		onLayout={() => reportDockRect.current()}
																	/>
																)}
															</motion.div>
														)}
												</AnimatePresence>

												{/* Fallback to text tooltip if previews are disabled, app isn't running, or preview failed to load */}
												{(!dockPreviewEnabled ||
													(dockPreviewEnabled && hoveredApp === itemKey(app) && !previewData)) && (
													<div className="tooltip">{app.name}</div>
												)}
												<motion.div
													className="dock-icon"
													variants={iconVariants}
													animate={
														pressedApp === itemKey(app)
															? "tap"
															: isDragging && !app.is_pinned
																? "idle"
																: hoveredApp === itemKey(app) && !isDragging
																	? "hover"
																	: "idle"
													}
													whileDrag="drag"
													onPointerDown={() => setPressedApp(itemKey(app))}
													onPointerUp={() => setPressedApp(null)}
													onPointerCancel={() => setPressedApp(null)}
												>
													{(() => {
														const isHost = isBrowserHost(app.path);
														const cacheKey = isHost
															? `${app.path}:${app.name.toLowerCase()}`
															: app.hwnd
																? `${app.path}-${app.hwnd}`
																: app.path;
														// Running host items must not use the shared path fallback: the
														// browser and its PWAs share one path, so it would leak one item's
														// icon onto the others.
														const allowPathFallback = !isHost || !app.is_running;
														const icon =
															customIcons[cacheKey] ||
															(allowPathFallback && customIcons[app.path]) ||
															iconsRef.current[cacheKey] ||
															(allowPathFallback && iconsRef.current[app.path]) ||
															app.icon;

														const isBloomOrSettings =
															app.name.toLowerCase() === "settings" ||
															app.name.toLowerCase() === "bloom" ||
															app.path.toLowerCase().includes("bloom.exe");

														return icon ? (
															<DockIconImage
																src={icon}
																alt={app.name}
																className={isBloomOrSettings ? "bloom-icon-img" : ""}
																style={iconSizeStyle(app)}
															/>
														) : (
															<div className="fallback-icon">{app.name[0]}</div>
														);
													})()}
												</motion.div>
												{progressOf.has(itemKey(app)) ? (
													<ProgressBar progress={progressOf.get(itemKey(app))!} />
												) : (
													app.is_running && (
														<WindowDots
															count={app.all_hwnds?.length ?? 1}
															background={app.is_background}
														/>
													)
												)}
											</motion.div>
										</Reorder.Item>
									))}
								</Reorder.Group>

								{dockSeparatorEnabled &&
									unpinnedItems.length > 0 &&
									(pinnedItems.length > 0 || startItem) && (
										<div
											className="dock-app-divider"
											role="separator"
											aria-orientation="vertical"
										/>
									)}

								{unpinnedItems.map((app) => (
									<motion.div
										key={itemKey(app)}
										layout
										initial={{ opacity: 0, scale: 0 }}
										animate={{
											opacity: 1,
											scale: 1,
											transition: {
												opacity: { duration: 0.15, delay: 0.15 },
												scale: { type: "spring", stiffness: 400, damping: 25, delay: 0.15 }
											}
										}}
										exit={{ opacity: 0, scale: 0, transition: { duration: 0.12 } }}
										className="dock-icon-wrapper"
										onContextMenu={(e) => handleContextMenu(e, app)}
										onMouseEnter={() => setHoveredApp(itemKey(app))}
										onMouseLeave={() => {
											if (!isPreviewHoveredRef.current) {
												setHoveredApp(null);
												setPressedApp(null);
											}
										}}
										onMouseDown={(e) => {
											if (e.button === 1) e.preventDefault();
										}}
										onAuxClick={(e) => handleMiddleClick(e, app)}
										onClick={(e) => {
											e.stopPropagation();
											handleAppClick(app);
										}}
									>
										<AnimatePresence>
											{dockPreviewEnabled &&
												previewData &&
												previewData.id === itemKey(app) &&
												hoveredApp === itemKey(app) && (
													<motion.div
														className={`preview-tooltip ${previewData.previews.length > 1 ? "multi" : ""} ${previewStyle === "live" ? "live" : ""}`}
														initial={{ opacity: 0, y: 10, scale: 0.95 }}
														animate={{ opacity: 1, y: 0, scale: 1 }}
														exit={{ opacity: 0, scale: 0.95 }}
														transition={{ duration: 0.15 }}
														onAnimationComplete={() => reportDockRect.current()}
														onClick={(e) => e.stopPropagation()}
														onMouseEnter={() => {
															isPreviewHoveredRef.current = true;
														}}
														onMouseLeave={() => {
															isPreviewHoveredRef.current = false;
															setHoveredApp(null);
															setPressedApp(null);
														}}
													>
														<div className="preview-items">
															{previewData.previews.map((prev, idx) => (
																<div
																	key={prev.hwnd}
																	className="preview-item"
																	onClick={(e) => focusPreview(e, prev.hwnd)}
																>
																	{prev.image ? (
																		<img src={prev.image} alt={`Preview ${idx}`} data-hwnd={prev.hwnd} />
																	) : (
																		<PreviewPlaceholder hwnd={prev.hwnd} icon={appIconOf(app)} />
																	)}
																	<div className="preview-label">{prev.title || app.name}</div>
																	<button
																		className="preview-close-btn"
																		{...closePreviewProps(prev.hwnd)}
																		title="Close Window"
																	>
																		<svg
																			width="10"
																			height="10"
																			viewBox="0 0 24 24"
																			fill="none"
																			stroke="currentColor"
																			strokeWidth="3"
																			strokeLinecap="round"
																		>
																			<line x1="18" y1="6" x2="6" y2="18"></line>
																			<line x1="6" y1="6" x2="18" y2="18"></line>
																		</svg>
																	</button>
																</div>
															))}
														</div>
														{progressOf.has(itemKey(app)) && (
															<DownloadPanel
																hwnd={progressOf.get(itemKey(app))!.hwnd}
																progress={progressOf.get(itemKey(app))!}
																onLayout={() => reportDockRect.current()}
															/>
														)}
													</motion.div>
												)}
										</AnimatePresence>
										{(!dockPreviewEnabled ||
											(dockPreviewEnabled && hoveredApp === itemKey(app) && !previewData)) && (
											<div className="tooltip">{app.name}</div>
										)}
										<motion.div
											className="dock-icon"
											variants={iconVariants}
											animate={
												pressedApp === itemKey(app)
													? "tap"
													: hoveredApp === itemKey(app) && !isDragging
														? "hover"
														: "idle"
											}
											onPointerDown={() => setPressedApp(itemKey(app))}
											onPointerUp={() => setPressedApp(null)}
											onPointerCancel={() => setPressedApp(null)}
										>
											{(() => {
												const isHost = isBrowserHost(app.path);
												const cacheKey = isHost
													? `${app.path}:${app.name.toLowerCase()}`
													: app.hwnd
														? `${app.path}-${app.hwnd}`
														: app.path;
												// Running host items must not use the shared path fallback: the
												// browser and its PWAs share one path, so it would leak one item's
												// icon onto the others.
												const allowPathFallback = !isHost || !app.is_running;
												const icon =
													customIcons[cacheKey] ||
													(allowPathFallback && customIcons[app.path]) ||
													iconsRef.current[cacheKey] ||
													(allowPathFallback && iconsRef.current[app.path]) ||
													app.icon;
												const isBloomOrSettings =
													app.name.toLowerCase() === "settings" ||
													app.name.toLowerCase() === "bloom" ||
													app.path.toLowerCase().includes("bloom.exe");
												return icon ? (
													<DockIconImage
														src={icon}
														alt={app.name}
														className={isBloomOrSettings ? "bloom-icon-img" : ""}
														style={iconSizeStyle(app)}
													/>
												) : (
													<div className="fallback-icon">{app.name[0]}</div>
												);
											})()}
										</motion.div>
										{progressOf.has(itemKey(app)) ? (
											<ProgressBar progress={progressOf.get(itemKey(app))!} />
										) : (
											app.is_running && (
												<WindowDots
													count={app.all_hwnds?.length ?? 1}
													background={app.is_background}
												/>
											)
										)}
									</motion.div>
								))}

								{dockExtrasPosition === "right" && dockExtras.length > 0 && (
									<>
										<div
											className="dock-app-divider"
											role="separator"
											aria-orientation="vertical"
										/>
										{dockExtras.map((extra) => renderExtra(extra))}
									</>
								)}

								{binEnabled && recycleBin && binPosition !== "start" && (
									<>
										<div
											className="dock-app-divider"
											role="separator"
											aria-orientation="vertical"
										/>
										{renderExtra(recycleBin)}
									</>
								)}
							</motion.div>
						)}
					</AnimatePresence>
				</motion.div>
			</div>

			<DesktopMenu />
			<DockWidgets
				dockRef={dockRef}
				scale={scale}
				hidden={!isReady || !isVisible || isHidden}
				stepAside={dockMode === "smart" && interactionState === "none"}
				resting={isReady && isVisible && isExpanded && !isHidden && !isAdaptive}
			/>

			{contextMenu && (
				<div
					ref={menuRef}
					className="context-menu"
					style={{
						left: (menuPos?.left ?? contextMenu.x) / scale,
						top: (menuPos?.top ?? contextMenu.y) / scale,
						visibility: menuPos ? "visible" : "hidden",
						zoom: scale
					}}
					onClick={(e) => e.stopPropagation()}
				>
					{!contextMenu.extra && (!contextMenu.app || contextMenu.app.path === "start") && (
						<div
							style={{
								maxHeight: Math.max(64, window.innerHeight / scale - 200),
								overflowY: "auto"
							}}
						>
							{(contextMenu.app
								? [
										["installed-apps", "Installed Apps"],
										["power-options", "Power Options"],
										["device-manager", "Device Manager"],
										["network-connections", "Network Connections"],
										["disk-management", "Disk Management"],
										["computer-management", "Computer Management"],
										["task-manager", "Task Manager"],
										["settings", "Settings"]
									]
								: [
										["task-manager", "Task Manager"],
										["taskbar-settings", "Taskbar Settings"]
									]
							).map(([action, label]) => (
								<div
									key={action}
									className="menu-item"
									onClick={() => {
										closeMenu();
										invoke("open_system_action", { action }).catch(showActionError);
									}}
								>
									{label}
								</div>
							))}
							<div className="menu-divider" />
						</div>
					)}
					{contextMenu.extra ? (
						<>
							<div
								className="menu-item"
								onClick={() => {
									const extra = contextMenu.extra!;
									closeMenu();
									handleExtraClick(extra);
								}}
							>
								Open
							</div>
							{contextMenu.extra.kind === "recycle-bin" && (
								<div className="menu-item" onClick={emptyRecycleBin}>
									Empty Recycle Bin
								</div>
							)}
							{contextMenu.extra.kind === "drive" && contextMenu.extra.removable && (
								<div className="menu-item" onClick={() => ejectExtra(contextMenu.extra!)}>
									Eject
								</div>
							)}
							{contextMenu.extra.kind === "custom" && (
								<>
									<div className="menu-divider" />
									<div
										className="menu-item quit"
										onClick={() => removeExtraFromDock(contextMenu.extra!)}
									>
										Remove from Dock
									</div>
								</>
							)}
						</>
					) : contextMenu.app ? (
						<>
							{jumpList.length > 0 && (
								<>
									<div
										className="jump-list"
										style={{ maxHeight: Math.max(120, window.innerHeight / scale - 260) }}
									>
										{jumpList.map((group) => (
											<div key={`${group.kind}:${group.name}`} className="jump-group">
												<div className="menu-heading">{group.name}</div>
												{group.items.map((item, index) =>
													item.separator ? (
														<div key={`sep-${index}`} className="menu-divider" />
													) : (
														<div
															key={item.id}
															className="menu-item jump-item"
															title={item.title}
															onClick={() => {
																closeMenu();
																openJumpItem(item.id);
															}}
														>
															{item.title}
														</div>
													)
												)}
											</div>
										))}
									</div>
									<div className="menu-divider" />
								</>
							)}
							<div className="menu-item" onClick={() => togglePin(contextMenu.app!)}>
								{contextMenu.app.is_pinned ? "Unpin from Dock" : "Pin to Dock"}
							</div>
							{iconSizeMenu &&
								contextMenu.app.path !== "start" &&
								(() => {
									const app = contextMenu.app!;
									const step = iconSizes[iconSizeKey(app)] ?? 0;
									return (
										<div className="menu-item menu-item--stepper" onClick={(e) => e.stopPropagation()}>
											<span>Icon Size</span>
											<span className="menu-stepper">
												<button
													type="button"
													aria-label="Smaller"
													disabled={step <= ICON_SIZE_MIN}
													onClick={() => setIconSize(app, step - 1)}
												>
													−
												</button>
												<span className="menu-stepper-value">
													{step === 0 ? "Auto" : step > 0 ? `+${step}` : `−${-step}`}
												</span>
												<button
													type="button"
													aria-label="Bigger"
													disabled={step >= ICON_SIZE_MAX}
													onClick={() => setIconSize(app, step + 1)}
												>
													+
												</button>
											</span>
										</div>
									);
								})()}
							{contextMenu.app.is_pinned && contextMenu.app.path !== "start" && (
								<>
									<div className="menu-divider" />
									<div
										className="menu-item"
										onClick={() => {
											const isHost = isBrowserHost(contextMenu.app!.path);
											const ck = isHost
												? `${contextMenu.app!.path}:${contextMenu.app!.name.toLowerCase()}`
												: contextMenu.app!.path;
											iconPickerTargetRef.current = ck;
											closeMenu();
											setTimeout(() => {
												document.getElementById("icon-file-input")?.click();
											}, 50);
										}}
									>
										Change Icon...
									</div>
									{(() => {
										const isHost = isBrowserHost(contextMenu.app!.path);
										const ck = isHost
											? `${contextMenu.app!.path}:${contextMenu.app!.name.toLowerCase()}`
											: contextMenu.app!.path;
										return customIcons[ck] ? (
											<div
												className="menu-item"
												onClick={() => {
													handleRemoveCustomIcon(contextMenu.app!);
													closeMenu();
												}}
											>
												Reset Icon
											</div>
										) : null;
									})()}
								</>
							)}
							<div className="menu-divider" />
							<div
								className="menu-item"
								onClick={() => {
									setShowAddPopup(true);
									closeMenu();
								}}
							>
								Add App to Dock...
							</div>
							<div
								className="menu-item has-submenu"
								onMouseEnter={() => setActiveSubmenu("bloom")}
								onMouseLeave={() => setActiveSubmenu(null)}
							>
								Bloom Options
								<span className="submenu-arrow">▶</span>
								<div className="submenu">
									<div
										className="menu-item"
										onClick={() => {
											invoke("open_settings_window");
											closeMenu();
										}}
									>
										Open Settings
									</div>
									<div className="menu-item" onClick={() => invoke("restart_bloom")}>
										Restart Bloom
									</div>
									<div
										className="menu-item"
										onClick={() => {
											handleClearIconCache();
											closeMenu();
										}}
									>
										Clear Icon Cache
									</div>
									<div className="menu-divider" />
									<div className="menu-item quit" onClick={() => invoke("quit_bloom")}>
										Quit Bloom
									</div>
								</div>
							</div>
							{(() => {
								// App actions sit together just above Close, like the taskbar's
								// jump list: the app's tray menus, then a new instance.
								const app = contextMenu.app!;
								const canOpenNew = app.is_running && app.path !== "start";
								if (!app.tray_ids?.length && !canOpenNew) return null;
								return (
									<>
										<div className="menu-divider" />
										{app.tray_ids?.map((id, index, ids) => (
											<div key={id} className="menu-item" onClick={() => void openTrayMenu(id)}>
												{ids.length > 1 ? `Tray menu ${index + 1}` : "App tray menu"}
											</div>
										))}
										{canOpenNew && (
											<div
												className="menu-item"
												onClick={() => {
													handleNewInstance(app);
													closeMenu();
												}}
											>
												Open New Instance
											</div>
										)}
									</>
								);
							})()}
							{contextMenu.app.is_running && !contextMenu.app.is_background && (
								<>
									{contextMenu.app.path === "start" && !contextMenu.app.tray_ids?.length && (
										<div className="menu-divider" />
									)}
									<div
										className="menu-item quit"
										onClick={async () => {
											// Close every window of the item, like the taskbar's
											// "Close all windows", not just the first one.
											const app = contextMenu.app;
											const hwnds =
												app?.all_hwnds?.map(([hwnd]) => hwnd) ?? (app?.hwnd ? [app.hwnd] : []);
											await Promise.all(hwnds.map((hwnd) => invoke("close_window", { hwnd })));
											closeMenu();
										}}
									>
										Close{" "}
										{contextMenu.app.all_hwnds && contextMenu.app.all_hwnds.length > 1
											? "all windows"
											: "window"}
									</div>
								</>
							)}
							{contextMenu.app.is_running && contextMenu.app.path !== "start" && (
								<div
									className="menu-item quit"
									onClick={() => {
										// Windows' developer "End task": ends the app's processes.
										const app = contextMenu.app!;
										const hwnds =
											app.all_hwnds?.map(([hwnd]) => hwnd) ?? (app.hwnd ? [app.hwnd] : []);
										closeMenu();
										invoke("end_task", { path: app.path, hwnds }).catch(showActionError);
									}}
								>
									End Task
								</div>
							)}
						</>
					) : (
						<>
							<div
								className="menu-item"
								onClick={() => {
									setShowAddPopup(true);
									closeMenu();
								}}
							>
								Add App to Dock...
							</div>
							<div
								className="menu-item has-submenu"
								onMouseEnter={() => setActiveSubmenu("bloom")}
								onMouseLeave={() => setActiveSubmenu(null)}
							>
								Bloom Options
								<span className="submenu-arrow">▶</span>
								<div className="submenu">
									<div
										className="menu-item"
										onClick={() => {
											invoke("open_settings_window");
											closeMenu();
										}}
									>
										Open Settings
									</div>
									<div className="menu-item" onClick={() => invoke("restart_bloom")}>
										Restart Bloom
									</div>
									<div
										className="menu-item"
										onClick={() => {
											handleClearIconCache();
											closeMenu();
										}}
									>
										Clear Icon Cache
									</div>
									<div className="menu-divider" />
									<div className="menu-item quit" onClick={() => invoke("quit_bloom")}>
										Quit Bloom
									</div>
								</div>
							</div>
						</>
					)}
				</div>
			)}

			<input
				id="icon-file-input"
				type="file"
				accept=".png,.ico,.jpg,.jpeg,.svg,.bmp"
				style={{ display: "none" }}
				onChange={handleIconFileSelect}
			/>

			<AnimatePresence>
				{showAddPopup && (
					<AddAppPopup
						containerRef={popupRef}
						onClose={closePopup}
						onAdd={(app: AppInfo) => {
							togglePin(app);
							closePopup();
						}}
						scale={scale}
						runningApps={activeApps}
						pinned={pinnedApps}
						bottom={popupBottom}
					/>
				)}
			</AnimatePresence>

			<AnimatePresence>
				{toast && (
					<motion.div
						className="dock-toast"
						initial={{ opacity: 0, y: 10 }}
						animate={{ opacity: 1, y: 0 }}
						exit={{ opacity: 0, y: 10 }}
						transition={{ duration: 0.2 }}
						style={{ zoom: scale }}
					>
						{toast}
					</motion.div>
				)}
			</AnimatePresence>
		</div>
	);
});

function AddAppPopup({
	onClose,
	onAdd,
	containerRef,
	scale,
	runningApps,
	pinned,
	bottom
}: {
	onClose: () => void;
	onAdd: (app: AppInfo) => void;
	containerRef: React.RefObject<HTMLDivElement | null>;
	scale: number;
	runningApps: AppInfo[];
	pinned: AppInfo[];
	bottom: number;
}) {
	const [apps, setApps] = useState<AppInfo[]>([]);
	const [search, setSearch] = useState("");
	const [debouncedSearch, setDebouncedSearch] = useState("");
	const [loading, setLoading] = useState(true);
	const [listIcons, setListIcons] = useState<Record<string, string>>({});
	const [selectedIndex, setSelectedIndex] = useState(0);
	const inputRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const mountedRef = useRef(false);

	useEffect(() => {
		const timer = setTimeout(() => setDebouncedSearch(search), 150);
		return () => clearTimeout(timer);
	}, [search]);

	useEffect(() => {
		inputRef.current?.focus();
	}, []);

	// Reset selection when search changes
	useEffect(() => {
		setSelectedIndex(0);
	}, [debouncedSearch]);

	// Running, unpinned apps — already in memory, so the default view is
	// instant and relevant instead of the first 20 alphabetical installs.
	// Pinned matching is fuzzy: a pinned .lnk and its running .exe are the
	// same app and must not show up as pinnable again.
	const runningSuggestions = useMemo(
		() => runningApps.filter((a) => a.path !== "start" && !pinned.some((p) => isSameApp(p, a))),
		[runningApps, pinned]
	);

	const sections = useMemo(() => {
		const s = debouncedSearch.trim().toLowerCase();
		// No query: running apps first, then the full installed list.
		// Already-pinned entries are excluded; backend filters helper junk
		// (uninstallers, help/readme entries) out of the scan itself.
		if (!s) {
			const runningIds = new Set(runningSuggestions.map((a) => itemKey(a)));
			const rest = apps
				.filter(
					(a) =>
						a.path !== "start" &&
						!pinned.some((p) => isSameApp(p, a)) &&
						!runningIds.has(itemKey(a))
				)
				.slice(0, 60);
			const out: { title: string | null; items: AppInfo[] }[] = [];
			if (runningSuggestions.length > 0) out.push({ title: "Running", items: runningSuggestions });
			if (rest.length > 0) out.push({ title: "All apps", items: rest });
			return out;
		}
		const starts: AppInfo[] = [];
		const contains: AppInfo[] = [];
		for (const a of apps) {
			// Search covers everything, including pinned — unlike the browse
			// view, which skips what's already on the dock.
			if (a.path === "start") continue;
			const n = a.name.toLowerCase();
			if (n.startsWith(s)) starts.push(a);
			else if (n.includes(s)) contains.push(a);
		}
		const byName = (x: AppInfo, y: AppInfo) => x.name.localeCompare(y.name);
		starts.sort(byName);
		contains.sort(byName);
		return [{ title: null, items: [...starts, ...contains].slice(0, 50) }];
	}, [apps, debouncedSearch, pinned, runningSuggestions]);

	// Flat selectable list; section headers are not selectable.
	const flat = useMemo(() => sections.flatMap((s) => s.items), [sections]);
	const flatIndex = useMemo(() => new Map(flat.map((a, i) => [a, i])), [flat]);

	// Keep selection in range as results narrow.
	useEffect(() => {
		setSelectedIndex((i) => Math.min(i, Math.max(0, flat.length - 1)));
	}, [flat.length]);

	// Scroll selected item into view on keyboard nav only — never on mount,
	// where it yanks the freshly-opened list and reads as jitter.
	useEffect(() => {
		if (!mountedRef.current) {
			mountedRef.current = true;
			return;
		}
		if (!listRef.current) return;
		const row = listRef.current.querySelector(
			`[data-idx="${selectedIndex}"]`
		) as HTMLElement | null;
		if (row) row.scrollIntoView({ block: "nearest" });
	}, [selectedIndex]);

	useEffect(() => {
		const load = async () => {
			try {
				const res = await invoke<AppInfo[]>("get_installed_apps");
				setApps(res.sort((a, b) => a.name.localeCompare(b.name)));
			} finally {
				setLoading(false);
			}
		};
		load();
	}, []);

	useEffect(() => {
		const handleKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				onClose();
				return;
			}
			if (e.key === "ArrowDown") {
				e.preventDefault();
				setSelectedIndex((i) => Math.min(i + 1, flat.length - 1));
			} else if (e.key === "ArrowUp") {
				e.preventDefault();
				setSelectedIndex((i) => Math.max(i - 1, 0));
			} else if (e.key === "Enter") {
				e.preventDefault();
				const target = flat[selectedIndex];
				if (!target) return;
				// Already on the dock: just dismiss, never pin twice.
				if (pinned.some((p) => isSameApp(p, target))) onClose();
				else onAdd(target);
			}
		};
		const handleMouseDown = (e: MouseEvent) => {
			const popup = containerRef.current;
			if (popup && !popup.contains(e.target as Node)) {
				onClose();
			}
		};
		const handleBlur = () => onClose();
		window.addEventListener("keydown", handleKeyDown);
		window.addEventListener("blur", handleBlur);
		document.addEventListener("mousedown", handleMouseDown, true);
		return () => {
			window.removeEventListener("keydown", handleKeyDown);
			window.removeEventListener("blur", handleBlur);
			document.removeEventListener("mousedown", handleMouseDown, true);
		};
	}, [onClose, containerRef, flat, selectedIndex, onAdd, pinned]);

	// Fetch visible icons in parallel and commit as one batch. The old
	// sequential 20ms-per-icon loop popped icons in one by one, which read as
	// the list shifting after open. Row and icon boxes are fixed-size and
	// images fade in via onLoad, so late icons never move layout.
	useEffect(() => {
		let active = true;
		const targets = flat.slice(0, 25).filter((a) => !listIcons[a.path]);
		if (targets.length === 0) return;
		Promise.all(
			targets.map(async (app) => {
				try {
					const icon = await invoke<string | null>("get_app_icon", { path: app.path });
					return [app.path, icon] as const;
				} catch (err) {
					console.error(err);
					return [app.path, null] as const;
				}
			})
		).then((pairs) => {
			if (!active) return;
			const batch: Record<string, string> = {};
			for (const [path, icon] of pairs) if (icon) batch[path] = icon;
			if (Object.keys(batch).length > 0) setListIcons((prev) => ({ ...prev, ...batch }));
		});
		return () => {
			active = false;
		};
	}, [flat, listIcons]);

	return (
		<div className="add-popup-anchor" style={{ zoom: scale, bottom }}>
			<motion.div
				ref={containerRef}
				className="add-app-popup"
				style={{ transformOrigin: "bottom center" }}
				initial={{ opacity: 0, scaleY: 0 }}
				animate={{ opacity: 1, scaleY: 1 }}
				exit={{ opacity: 0, scaleY: 0, transition: { duration: 0.16, ease: "easeIn" } }}
				transition={{
					opacity: { duration: 0.15 },
					scaleY: { type: "spring", stiffness: 300, damping: 28, mass: 0.9 }
				}}
				onClick={(e) => e.stopPropagation()}
			>
				<div className="popup-search-row">
					<svg
						className="popup-search-icon"
						width="14"
						height="14"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						strokeWidth="2"
						strokeLinecap="round"
						strokeLinejoin="round"
					>
						<circle cx="11" cy="11" r="8" />
						<line x1="21" y1="21" x2="16.65" y2="16.65" />
					</svg>
					<input
						ref={inputRef}
						type="text"
						className="popup-search-input"
						placeholder="Search apps..."
						value={search}
						onChange={(e) => setSearch(e.target.value)}
					/>
				</div>
				<div className="popup-apps-scroll" ref={listRef}>
					{loading ? (
						<div aria-hidden>
							{Array.from({ length: 8 }, (_, i) => (
								<div className="popup-app-row popup-skeleton-row" key={i}>
									<div className="popup-app-icon popup-skeleton-box" />
									<div className="popup-skeleton-line" />
								</div>
							))}
						</div>
					) : flat.length > 0 ? (
						sections.map((sec) => (
							<div key={sec.title ?? "all"}>
								{sec.title && <div className="popup-section-label">{sec.title}</div>}
								{sec.items.map((app) => {
									const gi = flatIndex.get(app) ?? 0;
									const icon = listIcons[app.path];
									const alreadyPinned = pinned.some((p) => isSameApp(p, app));
									return (
										<div
											key={`${app.path}::${app.name}`}
											data-idx={gi}
											className={`popup-app-row${gi === selectedIndex ? " selected" : ""}${alreadyPinned ? " is-pinned" : ""}`}
											onClick={() => (alreadyPinned ? onClose() : onAdd(app))}
											onMouseEnter={() => setSelectedIndex(gi)}
										>
											<div className="popup-app-icon">
												{icon ? (
													<img
														key={icon}
														src={icon}
														alt=""
														draggable={false}
														style={{ opacity: 0 }}
														onLoad={(e) => {
															e.currentTarget.style.opacity = "1";
														}}
													/>
												) : (
													<span className="popup-app-initial">{app.name[0]}</span>
												)}
											</div>
											<span className="popup-app-name">{app.name}</span>
											<span className="popup-app-pin">{alreadyPinned ? "✓" : "+"}</span>
										</div>
									);
								})}
							</div>
						))
					) : (
						<div className="popup-empty">
							{debouncedSearch.trim()
								? "No results"
								: "Running apps show up here — search to pin anything else"}
						</div>
					)}
				</div>
			</motion.div>
		</div>
	);
}

export default Dock;
