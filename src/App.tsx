import { motion, AnimatePresence, useAnimation } from "framer-motion";
import { readScale, scaleSyncHandlers } from "./uiScale";
import { useEffect, useLayoutEffect, useState, useCallback, useRef, useMemo, memo } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { getVersion } from "@tauri-apps/api/app";
import type { UpdateCheckResult } from "./updater";
import "./App.css";
import { initTheme } from "./theme";
import {
	PlayIcon,
	PauseIcon,
	SkipBackIcon,
	SkipForwardIcon,
	VolumeLowIcon,
	VolumeHighIcon,
	MusicNoteIcon,
	HeadphonesIcon
} from "./icons";
import { CompactMediaPlayer } from "./CompactMediaPlayer";
import { DeviceKindIcon, MiniBattery, type BtDeviceInfo } from "./components/BluetoothBattery";
import { useWeather } from "./hooks/useWeather";
import { useSettingsSync } from "./hooks/useSettingsSync";
import { usePerfWatch } from "./hooks/usePerfWatch";
import { useTrailingThrottle } from "./hooks/useTrailingThrottle";
import { reloadIfMirrorWasStale } from "./hooks/settingsMirror";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { startDrag } from "@crabnebula/tauri-plugin-drag";
import {
	knownWidgets,
	migrateTrayWidget,
	TRAY_WIDGET_MIGRATED,
	type WidgetConfig
} from "./components/StatusWidgetConfig";
import { EdgeSurface } from "./components/EdgeSurface";
import { ShelfTypeIcon } from "./components/ShelfTypeIcon";
import { WifiPanel } from "./components/WifiPanel";
import { BluetoothPanel } from "./components/BluetoothPanel";
import { TrayPanel, trayPanelHeight } from "./components/TrayPanel";
import { TrayGlyph, useTray } from "./dockWidgets/tray";
import { AwakePanel } from "./components/AwakePanel";
import { WeatherPanel } from "./components/WeatherPanel";
import { shortLeft, shownTimer, timeLeft, useAwake } from "./awake";
import { useStoredFlag, useStoredString } from "./settings/useStoredSetting";
import { KeyboardLayoutMenu } from "./components/KeyboardLayoutMenu";
import {
	BlitzitPanel,
	blitzitBoardSize,
	blitzitPanelHeight,
	type BlitzitView
} from "./components/BlitzitPanel";
import { GHelperPanel, ghelperPanelHeight } from "./components/GHelperPanel";
import { PAGE_ORDER_KEY, isNotchPageId, parsePageOrder, type NotchPageId } from "./notchPages";
import { isoWeek } from "./weekNumber";
import {
	NOTES_KEY,
	NotesPanel,
	initialNotesLayout,
	notesEditorSize,
	notesPanelHeight,
	type NotesLayout,
	parseNotes,
	type NoteItem
} from "./components/NotesPanel";
import { PanelBoundary } from "./components/PanelBoundary";
import {
	Captions as CaptionsGlyph,
	Cast as CastGlyph,
	Contrast as ContrastGlyph,
	Keyboard as KeyboardGlyph,
	MonitorUp as MonitorUpGlyph,
	PersonStanding as PersonStandingGlyph,
	Plane as PlaneGlyph,
	RadioTower as RadioTowerGlyph,
	RotateCcwSquare as RotateCcwSquareGlyph,
	Share2 as Share2Glyph,
	Shield as ShieldGlyph,
	SunMoon as SunMoonGlyph,
	MonitorOff,
	Bluetooth
} from "lucide-react";
import {
	CC_KEY,
	CC_PER_ROW,
	ccButtonInfo,
	parseCCButtons,
	type CCButtonId
} from "./controlCenter";
import {
	Cpu,
	MemoryStick,
	HardDrive,
	ArrowUpDown,
	BellRing,
	Play,
	Pause,
	RotateCcw,
	Type,
	X,
	ChevronLeft,
	ChevronRight,
	Inbox,
	Music,
	Send,
	Check,
	ExternalLink,
	Trash2,
	Power
} from "lucide-react";
import {
	LocalSendBar,
	LocalSendReceiveButton,
	useLocalSend,
	useLocalSendReceive,
	type LocalSendDevice
} from "./components/LocalSendBar";

/**
 * The notch has two kinds of content:
 * - Panels are tools the user chooses. A click opens the last-used panel by
 *   default, or a selected fixed panel when panel memory is turned off.
 * - Live activities (music, a set timer, a filled shelf) show a compact form in
 *   the pill or a bubble beside it, and opening one shows its own view, which
 *   stands alone (no panel arrows) and is never remembered as the last panel.
 *   Dragging files onto the notch also opens the shelf. Wheel/swipe switches
 *   between tool panels, including when a live activity occupies the pill.
 */
/**
 * What the notch shows while music plays and it isn't open on a page
 * (Settings > Notch > Music > While Music Plays): the full player, the full
 * player under the status row (clock and widgets), or the small pill with the
 * visualizer and the artwork, which opens the player when its artwork is
 * clicked.
 */
type MusicRest = "player" | "widgets" | "compact";
const readMusicRest = (value: unknown): MusicRest =>
	value === "widgets" || value === "compact" ? value : "player";

type NotchPanel = "calendar" | "command-center";
const NOTCH_PANELS: readonly NotchPanel[] = ["calendar", "command-center"];

/**
 * Every page the open notch can be left on and reopened at: the tool panels,
 * the scroll-menu pages (shelf, notes, Blitzit) and the control center's own
 * pages (tray, Wi-Fi, Bluetooth). Any page scrolling reaches can be the fixed
 * default, and their order is chosen in Settings > Notch > Pages.
 */
type NotchPage =
	| NotchPanel
	| "shelf"
	| "notes"
	| "blitzit"
	| "ghelper"
	| "tray"
	| "wifi"
	| "bluetooth"
	| "awake"
	| "weather";
const NOTCH_PAGES: readonly NotchPage[] = [
	...NOTCH_PANELS,
	"shelf",
	"notes",
	"blitzit",
	"ghelper",
	"tray",
	"wifi",
	"bluetooth",
	"awake",
	"weather"
];
/** Quick looks, never reopened as the last page (the notch opens on its usual one). */
const QUICK_LOOKS: readonly NotchPage[] = ["tray", "awake", "weather"];
const asNotchPage = (value: unknown): NotchPage | null =>
	NOTCH_PAGES.includes(value as NotchPage) ? (value as NotchPage) : null;

/** A pause this long between wheel events ends one scroll gesture. */
const WHEEL_GESTURE_GAP_MS = 220;
/** Wheel distance (px) one gesture needs before it turns a page. */
const WHEEL_PAGE_DISTANCE = 60;
/** How long the pointer can be off the notch before it closes. */
const NOTCH_LEAVE_GRACE_MS = 260;
/** After the notch opens, closes or changes page, how long before pointing at a bubble or widget counts. */
const POINT_SETTLE_MS = 700;
/** How long the pointer rests on the notch before it expands. */
const NOTCH_HOVER_INTENT_MS = 90;

// Pomodoro timer limit.
const MAX_TIMER_SECONDS = 180 * 60;

// Inline timer editing: digits fill from the right and the colon is inserted
// automatically ("130" -> 1:30, "2500" -> 25:00, "45" -> 0:45).
const timerDigitsToSeconds = (digits: string): number | null => {
	if (!digits) return null;
	const secs = parseInt(digits.slice(-2) || "0", 10);
	const mins = parseInt(digits.slice(0, -2) || "0", 10);
	const total = mins * 60 + secs;
	return total > 0 && total <= MAX_TIMER_SECONDS ? total : null;
};

const timerSecondsToDigits = (seconds: number): string => {
	const mins = Math.floor(seconds / 60);
	const secs = seconds % 60;
	return `${mins}${secs.toString().padStart(2, "0")}`.replace(/^0+(?=\d)/, "");
};

const formatTimerDigits = (digits: string): string => {
	if (!digits) return "0:00";
	const secs = digits.slice(-2).padStart(2, "0");
	const mins = parseInt(digits.slice(0, -2) || "0", 10);
	return `${mins}:${secs}`;
};

// Completion chime for the Pomodoro timer. Synthesized with the Web Audio API
// so no audio asset is needed; created on the Start click so the webview's
// autoplay policy lets it play when the timer ends.
let timerChimeCtx: AudioContext | null = null;

const getTimerChimeCtx = (): AudioContext | null => {
	try {
		if (!timerChimeCtx) timerChimeCtx = new AudioContext();
		if (timerChimeCtx.state === "suspended") timerChimeCtx.resume().catch(() => {});
		return timerChimeCtx;
	} catch {
		return null;
	}
};

const playTimerChime = () => {
	const ctx = getTimerChimeCtx();
	if (!ctx) return;
	const start = ctx.currentTime + 0.02;
	const master = ctx.createGain();
	master.gain.value = 0.45;
	master.connect(ctx.destination);

	// Soft rising bell arpeggio (A5–C#6–E6) with a quiet octave harmonic.
	const notes = [
		{ freq: 880.0, at: 0 },
		{ freq: 1108.73, at: 0.18 },
		{ freq: 1318.51, at: 0.36 }
	];
	notes.forEach(({ freq, at }) => {
		const osc = ctx.createOscillator();
		const harmonic = ctx.createOscillator();
		const gain = ctx.createGain();
		const harmonicGain = ctx.createGain();
		osc.type = "sine";
		osc.frequency.value = freq;
		harmonic.type = "sine";
		harmonic.frequency.value = freq * 2.01;
		harmonicGain.gain.value = 0.12;
		gain.gain.setValueAtTime(0.0001, start + at);
		gain.gain.exponentialRampToValueAtTime(0.32, start + at + 0.02);
		gain.gain.exponentialRampToValueAtTime(0.0001, start + at + 1.4);
		osc.connect(gain);
		harmonic.connect(harmonicGain);
		harmonicGain.connect(gain);
		gain.connect(master);
		osc.start(start + at);
		harmonic.start(start + at);
		osc.stop(start + at + 1.5);
		harmonic.stop(start + at + 1.5);
	});
};

// Simple SVG icons
function WifiIcon({ enabled, connected }: { enabled: boolean; connected: boolean }) {
	return (
		<svg
			width="18"
			height="18"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2.5"
			strokeLinecap="round"
			strokeLinejoin="round"
			opacity={!enabled ? 0.4 : connected ? 1 : 0.7}
		>
			<path d="M5 12.55a11 11 0 0 1 14.08 0" />
			<path d="M1.42 9a16 16 0 0 1 21.16 0" />
			<path d="M8.53 16.11a6 6 0 0 1 6.95 0" />
			<line x1="12" y1="20" x2="12.01" y2="20" />
		</svg>
	);
}

function TrayIcon() {
	return (
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2.5"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<rect x="3" y="3" width="6" height="6" rx="1" />
			<rect x="15" y="3" width="6" height="6" rx="1" />
			<rect x="15" y="15" width="6" height="6" rx="1" />
			<rect x="3" y="15" width="6" height="6" rx="1" />
		</svg>
	);
}

function BatteryIcon({
	charging,
	level,
	threshold = 20
}: {
	charging: boolean;
	level: number;
	threshold?: number;
}) {
	const percentage = Math.min(Math.max(level, 0), 100);

	return (
		<div
			style={{
				display: "flex",
				alignItems: "center",
				position: "relative",
				height: "14px",
				justifyContent: "center"
			}}
		>
			<svg width="20" height="10" viewBox="0 0 20 10" fill="none">
				{/* Battery Shell - Centered at 9px within 20px width, ignoring the tip's offset */}
				<rect
					x="2"
					y="0.75"
					width="14"
					height="8.5"
					rx="2.4"
					stroke="currentColor"
					strokeOpacity={0.35}
					strokeWidth="1.1"
				/>
				{/* Battery Tip */}
				<path
					d="M17.5 3.5V6.5"
					stroke="currentColor"
					strokeOpacity={0.35}
					strokeWidth="1.2"
					strokeLinecap="round"
				/>
				{/* Fill */}
				<rect
					x="3.8"
					y="2.5"
					width={Math.max(0.5, (percentage / 100) * 10.4)}
					height="5"
					rx="1"
					fill={charging ? "#32D74B" : percentage <= threshold ? "#FF453A" : "white"}
				/>
			</svg>
			{/* Charging Bolt - Centered on the battery body */}
			{charging && (
				<div
					style={{
						position: "absolute",
						top: "50%",
						left: "9px",
						transform: "translate(-50%, -50%)",
						color: "white",
						filter: "drop-shadow(0px 0px 1.5px rgba(0,0,0,0.8))"
					}}
				>
					<svg width="7" height="10" viewBox="0 0 8 12" fill="currentColor">
						<path d="M4.5 0L0 7H3.5L2.5 12L8 5H4.5L5.5 0H4.5Z" />
					</svg>
				</div>
			)}
		</div>
	);
}

function GreenDownArrowIcon() {
	return (
		<div
			style={{
				display: "inline-flex",
				alignItems: "center",
				justifyContent: "center",
				width: "18px",
				height: "18px",
				borderRadius: "50%",
				background: "rgba(50, 215, 75, 0.15)",
				border: "1px solid rgba(50, 215, 75, 0.35)",
				boxShadow: "0 0 8px rgba(50, 215, 75, 0.25)",
				flexShrink: 0,
				verticalAlign: "middle"
			}}
		>
			<svg
				width="10"
				height="10"
				viewBox="0 0 24 24"
				fill="none"
				stroke="#32D74B"
				strokeWidth="3"
				strokeLinecap="round"
				strokeLinejoin="round"
			>
				<line x1="12" y1="4" x2="12" y2="16"></line>
				<polyline points="18 10 12 16 6 10"></polyline>
				<line x1="6" y1="20" x2="18" y2="20"></line>
			</svg>
		</div>
	);
}

export const Visualizer = memo(function Visualizer({
	isPlaying,
	bars = 5,
	height = 20
}: {
	isPlaying: boolean;
	bars?: number;
	height?: number;
}) {
	const [audioData, setAudioData] = useState<number[]>(new Array(bars).fill(0.18));

	useEffect(() => {
		if (!isPlaying) {
			setAudioData(new Array(bars).fill(0.18));
			return;
		}

		const unlisten = listen<{ frequencies: number[] }>("audio-visualization", (event) => {
			// If we receive fewer frequencies than bars, repeat or interpolate
			// If more, slice
			let data = event.payload.frequencies;
			if (data.length > bars) data = data.slice(0, bars);
			while (data.length < bars) data.push(0.18);
			setAudioData(data);
		});

		return () => {
			unlisten.then((fn) => fn());
		};
	}, [isPlaying, bars]);

	return (
		<div
			className="visualizer-horizontal"
			style={{ height: `${height}px`, width: `${bars * 6}px` }}
		>
			{audioData.map((value, i) => (
				<motion.div
					key={i}
					className="bar-horizontal"
					animate={{
						scaleY: isPlaying ? Math.max(0.2, value) : 0.1,
						opacity: isPlaying ? 0.95 : 0.5
					}}
					transition={{
						type: "spring",
						stiffness: 600,
						damping: 30,
						mass: 0.5
					}}
				/>
			))}
		</div>
	);
});

// Number of week rows the current month occupies. Calendar mode sizes the
// notch to the month so five-row months stay compact and six-row months never
// clip the last row.
const calendarMonthRows = (() => {
	const now = new Date();
	const firstWeekday = new Date(now.getFullYear(), now.getMonth(), 1).getDay();
	const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
	return Math.ceil((firstWeekday + daysInMonth) / 7);
})();

// Odometer-style digit for the timer clock. When the value changes the old
// digit rolls up and out while the new one rolls in from below with a slight
// 3D tilt — no card chrome, just the numerals.
const RollDigit = memo(function RollDigit({
	value,
	compact = false
}: {
	value: string;
	compact?: boolean;
}) {
	return (
		<span className={`roll-digit ${compact ? "compact" : ""}`}>
			<AnimatePresence initial={false}>
				<motion.span
					key={value}
					className="roll-num"
					initial={{ y: "72%", rotateX: -50, opacity: 0 }}
					animate={{ y: "0%", rotateX: 0, opacity: 1 }}
					exit={{ y: "-72%", rotateX: 50, opacity: 0 }}
					transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
				>
					{value}
				</motion.span>
			</AnimatePresence>
		</span>
	);
});

interface MediaInfo {
	title: string;
	artist: string;
	is_playing: boolean;
	has_media: boolean;
	artwork?: string[];
	position_ms?: number;
	duration_ms?: number;
	seek_enabled?: boolean;
	position_updated_at?: number;
}

interface WifiStatus {
	enabled: boolean;
	connected: boolean;
	ssid: string | null;
}

// A shelf file's preview from the backend: a picture when one can be made,
// else the opening text of a document or text file, and whether it's a folder
// (for the placeholder icon).
interface ShelfPreview {
	thumb: string | null;
	text: string | null;
	folder: boolean;
}

interface ShelfItem {
	id: string;
	type: "file" | "text";
	name: string;
	path?: string;
	text?: string;
	timestamp: number;
}

type BloomMode =
	| "music"
	| "calendar"
	| "command-center"
	| "status"
	| "shelf"
	| "notes"
	| "blitzit"
	| "ghelper"
	| "tray"
	| "wifi"
	| "bluetooth"
	| "awake"
	| "weather";

// The shelf is a short-lived stash: one row, newest first, oldest evicted.
const SHELF_MAX_ITEMS = 10;

const MARQUEE_SPEED = 30; // px/s — constant for all titles
const MARQUEE_MIN_DURATION = 5; // floor so short titles don't flicker

const TitleMarquee = ({ title }: { title: string }) => {
	const textRef = useRef<HTMLSpanElement>(null);
	const containerRef = useRef<HTMLDivElement>(null);
	const [isOverflowing, setIsOverflowing] = useState(false);
	const [scrollDistance, setScrollDistance] = useState(0);
	const [scrollDuration, setScrollDuration] = useState(8);

	useEffect(() => {
		const check = () => {
			if (textRef.current && containerRef.current) {
				const textWidth = textRef.current.scrollWidth;
				const containerWidth = containerRef.current.clientWidth;
				const overflow = textWidth > containerWidth;
				setIsOverflowing(overflow);
				if (overflow) {
					const distance = textWidth - containerWidth;
					setScrollDistance(distance);
					setScrollDuration(Math.max(distance / MARQUEE_SPEED, MARQUEE_MIN_DURATION));
				}
			}
		};
		check();
		const observer = new ResizeObserver(check);
		if (containerRef.current) observer.observe(containerRef.current);
		return () => observer.disconnect();
	}, [title]);

	return (
		<div
			ref={containerRef}
			className="premium-title-wrap"
			style={{ width: "100%", overflow: "hidden" }}
		>
			<span
				ref={textRef}
				className={`premium-title ${isOverflowing ? "marquee" : ""}`}
				style={
					{
						"--scroll-distance": isOverflowing ? `-${scrollDistance}px` : undefined,
						"--scroll-duration": `${scrollDuration}s`
					} as React.CSSProperties
				}
			>
				{title}
			</span>
		</div>
	);
};

function App() {
	usePerfWatch("notch");
	useEffect(() => {
		return initTheme();
	}, []);

	const [time, setTime] = useState("");
	const [isHovered, setIsHovered] = useState(false);
	const isHoveredRef = useRef(isHovered);
	isHoveredRef.current = isHovered;
	// Expanded into a panel by a click. Hover alone only peeks.
	const [isOpen, setIsOpen] = useState(false);
	const isOpenRef = useRef(false);
	isOpenRef.current = isOpen;
	const [isReady, setIsReady] = useState(false);
	const [scale, setScale] = useState(() =>
		readScale("notch")
	);
	const [timeFormat24h, setTimeFormat24h] = useState(
		() => localStorage.getItem("bloom-time-format-24h") === "true"
	);

	const [batteryLevel, setBatteryLevel] = useState(100);
	const [isCharging, setIsCharging] = useState(false);
	const [showPowerPulse, setShowPowerPulse] = useState(false);
	const [showLowBatteryPulse, setShowLowBatteryPulse] = useState(false);
	const [lowBatteryThreshold, setLowBatteryThreshold] = useState(() =>
		parseInt(localStorage.getItem("bloom-low-battery-threshold") || "20")
	);
	const prevChargingRef = useRef<boolean | null>(null);
	const powerPulseTimeoutRef = useRef<any>(null);
	const lowBatteryPulseShownRef = useRef<boolean>(false);

	const [eventPeek, setEventPeek] = useState(false);
	const eventPeekTimeoutRef = useRef<any>(null);
	const updatePulseTimerRef = useRef<any>(null);
	const triggerEventPeek = useCallback((duration = 3000) => {
		setEventPeek(true);
		if (eventPeekTimeoutRef.current) clearTimeout(eventPeekTimeoutRef.current);
		eventPeekTimeoutRef.current = setTimeout(() => setEventPeek(false), duration);
	}, []);

	const [notchMode, setNotchMode] = useState(() => {
		const raw = localStorage.getItem("bloom-notch-mode") || "fixed";
		if (raw === "auto-hide") return "smart";
		return raw;
	});

	useEffect(() => {
		if (isReady && prevChargingRef.current !== null && prevChargingRef.current !== isCharging) {
			setShowPowerPulse(true);
			if (notchMode === "peek") triggerEventPeek(4000);
			if (powerPulseTimeoutRef.current) clearTimeout(powerPulseTimeoutRef.current);
			powerPulseTimeoutRef.current = setTimeout(() => {
				setShowPowerPulse(false);
			}, 4000);
		}
		prevChargingRef.current = isCharging;
	}, [isCharging, isReady, notchMode, triggerEventPeek]);

	useEffect(() => {
		// Trigger pulse when dropping below threshold while discharging
		if (
			isReady &&
			batteryLevel <= lowBatteryThreshold &&
			!isCharging &&
			!lowBatteryPulseShownRef.current
		) {
			setShowLowBatteryPulse(true);
			if (notchMode === "peek") triggerEventPeek(5000);
			lowBatteryPulseShownRef.current = true;
			setTimeout(() => setShowLowBatteryPulse(false), 5000);
		}

		// Reset the "shown" state if battery is charged or threshold is lowered
		if (isCharging || batteryLevel > lowBatteryThreshold) {
			lowBatteryPulseShownRef.current = false;
		}
	}, [batteryLevel, isCharging, lowBatteryThreshold, isReady, notchMode, triggerEventPeek]);

	// Weather state (managed by useWeather hook)

	// Media state
	const [isPlaying, setIsPlaying] = useState(false);
	const [mediaInfo, setMediaInfo] = useState<MediaInfo>({
		title: "",
		artist: "",
		is_playing: false,
		has_media: false
	});
	const [albumArtUrl, setAlbumArtUrl] = useState<string | null>(null);
	const [albumArtKey, setAlbumArtKey] = useState(0);
	const [volume, setVolume] = useState(0.5);
	const [isMuted, setIsMuted] = useState(false);
	// Sliders show 0 while muted, matching the overlay HUD.
	const displayVolume = isMuted ? 0 : volume;
	// Null until the first successful fetch so the pill can't flash a wrong
	// default on startup.
	const [wifiStatus, setWifiStatus] = useState<WifiStatus | null>(null);
	const wifiEnabled = wifiStatus?.enabled ?? false;
	const wifiConnected = wifiStatus?.connected ?? false;
	const [bluetoothEnabled, setBluetoothEnabled] = useState(true);
	// Names of connected Bluetooth devices, for the controls tile.
	const [btConnectedNames, setBtConnectedNames] = useState<string[]>([]);
	const [batterySaverEnabled, setBatterySaverEnabled] = useState(false);
	const [currentBrightness, setCurrentBrightness] = useState(50);

	// System metrics for status widgets
	const [cpuUsage, setCpuUsage] = useState(0);
	const [ramUsage, setRamUsage] = useState(0);
	const [diskSpace, setDiskSpace] = useState(0);
	const [netUpSpeed, setNetUpSpeed] = useState(0);
	const [netDownSpeed, setNetDownSpeed] = useState(0);
	const [statusWidgets, setStatusWidgets] = useState<WidgetConfig>({
		left: ["weather"],
		right: ["battery"]
	});

	const [windowLabel, setWindowLabel] = useState<string>("");
	useEffect(() => {
		setWindowLabel(getCurrentWebviewWindow().label);
	}, []);

	// Update state
	const [updateAvailable, setUpdateAvailable] = useState(false);
	const [showUpdateIndicator, setShowUpdateIndicator] = useState(
		() => localStorage.getItem("bloom-show-update-indicator") !== "false"
	);
	const [showUpdatePulse, setShowUpdatePulse] = useState(false);

	useEffect(() => {
		if (windowLabel !== "main") return;

		let unlisten: (() => void) | undefined;
		let disposed = false;

		listen<UpdateCheckResult>("update-available", (event) => {
			setUpdateAvailable(event.payload.available);
			if (!event.payload.available) {
				setShowUpdatePulse(false);
				if (updatePulseTimerRef.current) clearTimeout(updatePulseTimerRef.current);
				return;
			}
			setShowUpdatePulse(true);
			if (notchMode === "peek") triggerEventPeek(6000);
			if (updatePulseTimerRef.current) clearTimeout(updatePulseTimerRef.current);
			updatePulseTimerRef.current = setTimeout(() => {
				setShowUpdatePulse(false);
			}, 6000);
		}).then((fn) => {
			if (disposed) fn();
			else unlisten = fn;
		});

		invoke<UpdateCheckResult>("get_update_state")
			.then((state) => {
				// Only restore a badge; clearing is left to check results so a
				// late mount read cannot race an "update-available" event.
				if (state.available) setUpdateAvailable(true);
			})
			.catch((e) => console.error("Failed to read update state:", e));

		return () => {
			disposed = true;
			unlisten?.();
			if (updatePulseTimerRef.current) clearTimeout(updatePulseTimerRef.current);
		};
	}, [windowLabel, notchMode, triggerEventPeek]);

	const [isVisible, setIsVisible] = useState(true);
	const [isImpacted, setIsImpacted] = useState(false);
	const [isExpanded, setIsExpanded] = useState(false);
	const [startupAnimating, setStartupAnimating] = useState(false);

	const [dockMode, setDockMode] = useState(() => {
		const raw = localStorage.getItem("bloom-dock-mode") || "smart";
		if (raw === "auto-hide") return "smart";
		return raw;
	});
	const [dndActive, setDndActive] = useState(false);
	const [dockEnabled, setDockEnabled] = useState(
		() => localStorage.getItem("bloom-dock-enabled") !== "false"
	);
	const [isNotchHovered, setIsNotchHovered] = useState(false);

	const [isEdgeHovered, setIsEdgeHovered] = useState(false);
	const [isOverlapped, setIsOverlapped] = useState(false);
	const [interactionState, setInteractionState] = useState<"active" | "grace" | "none">("none");
	const bloomRef = useRef<HTMLDivElement>(null);
	const musicBubbleRef = useRef<HTMLButtonElement>(null);
	const shelfBubbleRef = useRef<HTMLButtonElement>(null);
	const btBubbleRef = useRef<HTMLButtonElement>(null);
	const trayBubbleRef = useRef<HTMLButtonElement>(null);
	// The shelf bubble's width: the tray bubble sits past it.
	const [shelfBubbleWidth, setShelfBubbleWidth] = useState(40);
	const [btBubbleWidth, setBtBubbleWidth] = useState(60);
	const reportNotchRect = useRef<() => void>(() => {});
	const dockEnabledInitial = useRef(true);
	const dockModeInitial = useRef(true);
	const notchModeInitial = useRef(true);

	const isAnyInteraction = isHovered || isNotchHovered || isEdgeHovered;
	const isHidden =
		!startupAnimating &&
		((notchMode === "smart" && isOverlapped && interactionState === "none") ||
			(notchMode === "peek" && interactionState === "none" && !eventPeek));

	useEffect(() => {
		if (isAnyInteraction) {
			setInteractionState("active");
		} else if (interactionState !== "none") {
			setInteractionState("grace");
			const timer = setTimeout(() => setInteractionState("none"), 800);
			return () => clearTimeout(timer);
		}
	}, [isAnyInteraction]);

	useEffect(() => {
		if (windowLabel === "main") {
			invoke("set_notch_hovered", { hovered: isNotchHovered }).catch(() => {});
		}
	}, [isNotchHovered, windowLabel]);

	// Bloom watches the pointer itself and closes the open notch once it has
	// been off it for a moment, even if the page missed it leaving.
	useEffect(() => {
		if (windowLabel === "main") {
			invoke("set_notch_open", { open: isOpen || isHovered }).catch(() => {});
		}
	}, [isOpen, isHovered, windowLabel]);

	// Tell the backend whether the notch is actually on screen so a hidden
	// notch (smart/peek mode) stays click-through instead of swallowing clicks
	// in its footprint.
	useEffect(() => {
		if (windowLabel === "main") {
			invoke("set_notch_visible", { visible: isVisible && !isHidden }).catch(() => {});
		}
	}, [isVisible, isHidden, windowLabel]);

	useEffect(() => {
		const updateRect = () => {
			if (bloomRef.current && windowLabel === "main") {
				// Activity bubbles sit beside the pill and must stay clickable too.
				const rects = [
					bloomRef.current,
					musicBubbleRef.current,
					shelfBubbleRef.current,
					btBubbleRef.current,
					trayBubbleRef.current
				]
					.filter((el): el is NonNullable<typeof el> => el !== null)
					.map((el) => el.getBoundingClientRect());
				const left = Math.min(...rects.map((r) => r.left));
				const top = Math.min(...rects.map((r) => r.top));
				const right = Math.max(...rects.map((r) => r.right));
				const bottom = Math.max(...rects.map((r) => r.bottom));
				invoke("update_notch_rect", {
					rect: {
						x: Math.round(left),
						y: Math.round(top),
						width: Math.round(right - left),
						height: Math.round(bottom - top)
					}
				}).catch(() => {});
			}
		};
		reportNotchRect.current = updateRect;

		updateRect();
		window.addEventListener("resize", updateRect);
		const observer = new ResizeObserver(updateRect);
		if (bloomRef.current) observer.observe(bloomRef.current);

		return () => {
			window.removeEventListener("resize", updateRect);
			observer.disconnect();
		};
	}, [isExpanded, isHidden, windowLabel, scale]);

	useEffect(() => {
		if (!windowLabel) return;

		// Only animate the main top-bar
		if (windowLabel !== "main") {
			setIsReady(true);
			setIsImpacted(true);
			setIsExpanded(true);
			return;
		}

		const proceedWithStartup = () => {
			const checkVisibility = async () => {
				try {
					const win = getCurrentWebviewWindow();
					const visible = await win.isVisible();
					if (visible) {
						void invoke("startup_mark", {
							what: "the notch is on screen (its entrance starts)"
						}).catch(() => {});
						setStartupAnimating(true);
						setIsReady(true);
						// The window is shown here; WebView2 may only create its
						// render child now, so refresh the drop targets.
						invoke("setup_shelf_drop").catch(() => {});
						setTimeout(() => {
							setIsImpacted(true);
							setIsExpanded(true);
						}, 240);
						setTimeout(() => setStartupAnimating(false), 1500);
						return true;
					}
				} catch (e) {}
				return false;
			};

			let done = false;
			const check = async () => {
				if (done) return;
				if (await checkVisibility()) {
					done = true;
					clearInterval(interval);
					window.removeEventListener("bloom-notch-shown", check);
				}
			};
			const interval = setInterval(check, 100);
			// Shown by this page itself (see syncWindows): no need to wait for
			// the next check.
			window.addEventListener("bloom-notch-shown", check);

			void check();
			return interval;
		};

		// Mirror Overlay.tsx's splash decision so we only wait when a splash will actually fire.
		// Overlay always emits splash-done, but on a normal relaunch it emits it near-instantly
		// (after one async getVersion() call) — before this listener would be registered.
		// By making the same decision here we avoid a race and avoid any unnecessary delay.
		const firstRun = localStorage.getItem("bloom-first-run") === null;
		const storedVersion = localStorage.getItem("bloom-app-version");

		const waitForSplash = () => {
			// The splash plays in the overlay, which is otherwise made a moment
			// after start: have it made now.
			invoke("ensure_window", { label: "overlay" }).catch(() => {});
			// Splash is definitely coming — register listener now (2800ms animation gives us plenty of time)
			let started = false;
			let interval: any;
			const unlistenSplash = listen("splash-done", () => {
				if (started) return;
				started = true;
				interval = proceedWithStartup();
				unlistenSplash.then((fn) => fn());
			});
			const safetyTimer = setTimeout(() => {
				if (started) return;
				started = true;
				interval = proceedWithStartup();
				unlistenSplash.then((fn) => fn());
			}, 6000);
			return () => {
				clearTimeout(safetyTimer);
				if (interval) clearInterval(interval);
				unlistenSplash.then((fn) => fn());
			};
		};

		if (firstRun || storedVersion === null) {
			// Splash is definitely showing — wait for it
			return waitForSplash();
		}

		// Has a version key — need async check to know if version changed
		let interval: any;
		getVersion()
			.then((currentVersion) => {
				if (storedVersion !== currentVersion) {
					// Version changed — splash is coming, wait for it
					// (splash takes 2800ms so there's plenty of time to register the listener)
					waitForSplash();
				} else {
					// Same version — no splash, start immediately
					interval = proceedWithStartup();
				}
			})
			.catch(() => {
				interval = proceedWithStartup();
			});
		return () => {
			if (interval) clearInterval(interval);
		};
	}, [windowLabel]);

	// Settings state
	const [settingsWeatherEnabled, setSettingsWeatherEnabled] = useState(
		() => localStorage.getItem("bloom-weather-enabled") !== "false"
	);
	const [settingsCalendarEnabled, setSettingsCalendarEnabled] = useState(
		() => localStorage.getItem("bloom-calendar-enabled") !== "false"
	);
	const [settingsTimerSoundEnabled, setSettingsTimerSoundEnabled] = useState(
		() => localStorage.getItem("bloom-timer-sound-enabled") !== "false"
	);
	const [settingsMusicModeEnabled, setSettingsMusicModeEnabled] = useState(
		() => localStorage.getItem("bloom-music-mode-enabled") !== "false"
	);
	const [rememberPanelEnabled, setRememberPanelEnabled] = useState(
		() => (localStorage.getItem("bloom-notch-remember-panel") ??
			localStorage.getItem("bloom-notch-click-to-open")) !== "false"
	);
	const rememberPanelEnabledRef = useRef(rememberPanelEnabled);
	rememberPanelEnabledRef.current = rememberPanelEnabled;
	// The page a click opens when panel memory is off (any page that scrolling
	// reaches), and the order scrolling goes through them (Settings > Notch >
	// Pages).
	const [defaultPanel, setDefaultPanel] = useState<NotchPageId>(() => {
		const saved = localStorage.getItem("bloom-notch-default-panel");
		return isNotchPageId(saved) ? saved : "calendar";
	});
	const [pageOrder, setPageOrder] = useState<NotchPageId[]>(() =>
		parsePageOrder(localStorage.getItem(PAGE_ORDER_KEY))
	);
	// The panel the open notch was last left on. Opening the notch returns to it,
	// across restarts too (bloom-notch-last-panel).
	const [lastPanel, setLastPanel] = useState<NotchPage | null>(() =>
		asNotchPage(localStorage.getItem("bloom-notch-last-panel"))
	);
	const [settingsMusicCompactNotch, setSettingsMusicCompactNotch] = useState(
		() => localStorage.getItem("bloom-music-compact-notch") !== "false"
	);
	// Off: the status widgets show whenever the notch is on screen, including
	// when a hidden notch is revealed from the top edge, without hovering it.
	const [widgetsOnHoverOnly, setWidgetsOnHoverOnly] = useState(
		() => localStorage.getItem("bloom-notch-widgets-on-hover") !== "false"
	);
	const [shelfPersist, setShelfPersist] = useState(
		() => localStorage.getItem("bloom-shelf-persist") === "true"
	);
	// LocalSend in the shelf (Settings > Notch > Shelf).
	const [shelfLocalSend, setShelfLocalSend] = useState(
		() => localStorage.getItem("bloom-shelf-localsend") !== "false"
	);
	// On: scrolling or swiping on the notch also reaches the shelf, which then
	// shows even when it is empty.
	const [shelfInScroll, setShelfInScroll] = useState(
		() => localStorage.getItem("bloom-notch-shelf-in-scroll") !== "false"
	);
	// The notch tray view's height, as the tray panel reports it.
	const [trayHeight, setTrayHeight] = useState(() => trayPanelHeight(5, 0, false));
	// Keep awake and the sleep timer (its status widget and page).
	const awake = useAwake(true);
	const [awakeHeight, setAwakeHeight] = useState(360);
	// The weather page (from the Weather status widget): its height, and
	// whether it opened with a click (the days ahead show at once).
	const [weatherHeight, setWeatherHeight] = useState(220);
	const [weatherClicked, setWeatherClicked] = useState(false);
	const weatherHoverRef = useRef(0);
	const [weatherOpensOn] = useStoredString("bloom-notch-weather-open", "hover");
	const awakeHoverRef = useRef(0);
	// Quick notes and to-dos, reached through the scroll menu.
	const [notes, setNotes] = useState<NoteItem[]>(() => parseNotes(localStorage.getItem(NOTES_KEY)));
	// The notes page's view (All, Notes, To-Do) and whether a note is open as
	// a full page, which the notch is sized around.
	const [notesLayout, setNotesLayout] = useState<NotesLayout>(initialNotesLayout);
	const [notesInScroll, setNotesInScroll] = useState(
		() => localStorage.getItem("bloom-notch-notes-in-scroll") !== "false"
	);
	// Blitzit's page in the scroll menu (Settings > Integrations).
	const [blitzitInScroll, setBlitzitInScroll] = useState(
		() => localStorage.getItem("bloom-notch-blitzit") !== "false"
	);
	const [blitzitHeight, setBlitzitHeight] = useState(() => blitzitPanelHeight(false, 0, true));
	// The control center's keyboard layout drop-down: where it opens (below
	// the button, in the control center's own units) and how tall it is.
	const [kbMenu, setKbMenu] = useState<{ top: number; height: number } | null>(null);
	// The Blitzit page as a list, or as the board (wider and taller).
	const [blitzitView, setBlitzitView] = useState<BlitzitView>("list");
	// G-Helper's page (Settings > Integrations > G-Helper): only on a PC with
	// G-Helper, while the integration is on.
	const [ghelperEnabled, setGhelperEnabled] = useState(
		() => localStorage.getItem("bloom-ghelper-enabled") !== "false"
	);
	const [ghelperInstalled, setGhelperInstalled] = useState(false);
	const [ghelperHeight, setGhelperHeight] = useState(() => ghelperPanelHeight(null, false));
	// The same function on every render, so the notes page isn't redrawn with
	// the rest of the notch.
	const saveNotes = useCallback((next: NoteItem[]) => {
		setNotes(next);
		const value = JSON.stringify(next);
		localStorage.setItem(NOTES_KEY, value);
		invoke("save_setting", { key: NOTES_KEY, value }).catch(console.error);
	}, []);
	// The control center's round buttons, chosen in Settings > Notch.
	const [ccButtons, setCcButtons] = useState<CCButtonId[]>(() =>
		parseCCButtons(localStorage.getItem(CC_KEY))
	);
	// On/off state of the Windows quick settings among them.
	const [quickState, setQuickState] = useState<Record<string, boolean | null>>({});
	const [settingsVisualizerEnabled, setSettingsVisualizerEnabled] = useState(
		() => localStorage.getItem("bloom-visualizer-enabled") !== "false"
	);
	const [settingsAlbumArtEnabled, setSettingsAlbumArtEnabled] = useState(
		() => localStorage.getItem("bloom-media-album-art-enabled") !== "false"
	);
	const [settingsAmbienceEnabled, setSettingsAmbienceEnabled] = useState(
		() => localStorage.getItem("bloom-media-ambience-enabled") !== "false"
	);
	const [settingsCompactGlowEnabled, setSettingsCompactGlowEnabled] = useState(
		() => localStorage.getItem("bloom-media-compact-glow-enabled") !== "false"
	);
	const [settingsCornersEnabled, setSettingsCornersEnabled] = useState(
		() => localStorage.getItem("bloom-corners-enabled") === "true"
	);
	// Connected Bluetooth devices and their batteries (Bloom's monitor), for
	// the battery bubble beside the notch (Settings > Notch > Bluetooth).
	const [btDevices, setBtDevices] = useState<BtDeviceInfo[]>([]);
	const [btBubbleEnabled, setBtBubbleEnabled] = useState(
		() => localStorage.getItem("bloom-bt-bubble") !== "false"
	);
	const [btLowLevel, setBtLowLevel] = useState(
		() => Number(localStorage.getItem("bloom-bt-low-battery") ?? "20") || 20
	);
	useEffect(() => {
		const unlisten = listen<BtDeviceInfo[]>("bluetooth-devices", (e) => setBtDevices(e.payload));
		invoke("bluetooth_battery_refresh").catch(() => {});
		return () => {
			unlisten.then((f) => f());
		};
	}, []);
	const [musicRest, setMusicRest] = useState<MusicRest>(() =>
		readMusicRest(localStorage.getItem("bloom-music-rest"))
	);
	const [mediaLayout, setMediaLayout] = useState<"classic" | "compact">(
		() => (localStorage.getItem("bloom-media-layout") as "classic" | "compact") || "classic"
	);
	const [compactVolumeExpanded, setCompactVolumeExpanded] = useState(false);

	// Weather hook
	const {
		temperature,
		weatherCondition,
		weatherIcon: WeatherIcon,
		cityName,
		tempUnit,
		forecast: weatherForecast
	} = useWeather(settingsWeatherEnabled);

	useEffect(() => {
		if (!windowLabel) return;

		if (windowLabel === "main") {
			void invoke("startup_mark", { what: "the notch's page is running" }).catch(() => {});
		}
		invoke("load_settings")
			.then(async (settings: any) => {
				if (await reloadIfMirrorWasStale(settings)) return;
				if (windowLabel === "main") {
					void invoke("startup_mark", { what: "the notch's page has read the settings" }).catch(
						() => {}
					);
				}
				const getVal = (key: string, fallback: string | null = null) => {
					const val = settings[key];
					if (val !== undefined && val !== null) return String(val);
					const local = localStorage.getItem(key);
					if (local !== null) return local;
					return fallback;
				};

				setSettingsWeatherEnabled(getVal("bloom-weather-enabled", "true") !== "false");
				setSettingsCalendarEnabled(getVal("bloom-calendar-enabled", "true") !== "false");
				setSettingsTimerSoundEnabled(getVal("bloom-timer-sound-enabled", "true") !== "false");
				setSettingsMusicModeEnabled(getVal("bloom-music-mode-enabled", "true") !== "false");
				setRememberPanelEnabled(
					(getVal("bloom-notch-remember-panel") ?? getVal("bloom-notch-click-to-open", "true")) !== "false"
				);
				{
					const saved = getVal("bloom-notch-default-panel");
					setDefaultPanel(isNotchPageId(saved) ? saved : "calendar");
				}
				setPageOrder(parsePageOrder(getVal(PAGE_ORDER_KEY)));
				setShelfPersist(getVal("bloom-shelf-persist", "false") === "true");
				setShelfLocalSend(getVal("bloom-shelf-localsend", "true") !== "false");
				setShelfInScroll(getVal("bloom-notch-shelf-in-scroll", "true") !== "false");
				setCcButtons(parseCCButtons(getVal(CC_KEY)));
				setNotes(parseNotes(getVal(NOTES_KEY)));
				setNotesInScroll(getVal("bloom-notch-notes-in-scroll", "true") !== "false");
				setBlitzitInScroll(getVal("bloom-notch-blitzit", "true") !== "false");
				setGhelperEnabled(getVal("bloom-ghelper-enabled", "true") !== "false");
				setSettingsMusicCompactNotch(getVal("bloom-music-compact-notch", "true") !== "false");
				setMusicRest(readMusicRest(getVal("bloom-music-rest")));
				setWidgetsOnHoverOnly(getVal("bloom-notch-widgets-on-hover", "true") !== "false");
				setLastPanel(asNotchPage(getVal("bloom-notch-last-panel")));
				const viz =
					getVal("bloom-media-visualizer-enabled") ?? getVal("bloom-visualizer-enabled", "true");
				setSettingsVisualizerEnabled(viz !== "false");
				setSettingsAlbumArtEnabled(getVal("bloom-media-album-art-enabled", "true") !== "false");
				setSettingsAmbienceEnabled(getVal("bloom-media-ambience-enabled", "true") !== "false");
				setSettingsCompactGlowEnabled(
					getVal("bloom-media-compact-glow-enabled", "true") !== "false"
				);
				setSettingsCornersEnabled(getVal("bloom-corners-enabled", "false") === "true");
				setTimeFormat24h(getVal("bloom-time-format-24h") === "true");

				const thresholdStr = getVal("bloom-low-battery-threshold", "20");
				if (thresholdStr) setLowBatteryThreshold(parseInt(thresholdStr as string));

				const nMode = getVal("bloom-notch-mode", "fixed");
				if (nMode) {
					const mapped = nMode === "auto-hide" ? "smart" : nMode;
					setNotchMode(mapped);
				}

				if (windowLabel === "main") {
					const firstRun = localStorage.getItem("bloom-first-run") === null;
					if (firstRun) {
						invoke<boolean>("startup_enabled")
							.then((enabled) => {
								if (!enabled) void invoke("startup_set", { enabled: true }).catch(() => {});
							})
							.catch(() => {});
						localStorage.setItem("bloom-first-run", "done");
					}
					// "Only Empty and Full Icons" could be left on from an earlier
					// build, which shows the full bin for any amount. Switched off
					// once so the bars follow the bin's size; it can be turned on
					// again in Settings.
					if (getVal("bloom-dock-bin-levels") !== "5") {
						localStorage.setItem("bloom-dock-bin-only-empty-full", "false");
						localStorage.setItem("bloom-dock-bin-levels", "5");
						void invoke("save_setting", { key: "bloom-dock-bin-only-empty-full", value: "false" })
							.then(() => invoke("save_setting", { key: "bloom-dock-bin-levels", value: "5" }))
							.catch(() => {});
					}
					const rawDockMode = getVal("bloom-dock-mode", "smart") as string;
					const dockMode = rawDockMode === "auto-hide" ? "smart" : rawDockMode;
					const syncWindows = async () => {
						const dockEnabled = getVal("bloom-dock-enabled", "true") === "true";
						// The notch and the dock come up side by side: the notch
						// doesn't wait while the dock waits for its page.
						const dock = dockEnabled
							? invoke("init_dock", { mode: dockMode })
							: invoke("toggle_dock", { enable: false });
						const notch = invoke("change_notch_mode", { mode: nMode }).then(() => {
							// The notch is on screen now: start its entrance at once.
							window.dispatchEvent(new Event("bloom-notch-shown"));
						});
						await Promise.allSettled([dock, notch]);
						await invoke("sync_appbar");
					};

					const dockEnabled = getVal("bloom-dock-enabled", "true") === "true";
					const runDockInit = () => {
						// 1. Show the notch and dock straight away, as Windows shows
						// its taskbar.
						void syncWindows();
						// 2. Safety-net dock retry
						if (dockEnabled) {
							setTimeout(() => invoke("init_dock", { mode: dockMode }).catch(() => {}), 1500);
						}
						// 3. Layout corrections
						setTimeout(() => invoke("sync_appbar"), 1000);
						setTimeout(() => invoke("sync_appbar"), 2500);
						setTimeout(() => invoke("sync_appbar"), 5000);
					};

					// Mirror Overlay.tsx's splash decision for dock init too — only wait when
					// a splash is actually coming, otherwise init immediately.
					const runDockInitAfterSplash = () => {
						let dockStarted = false;
						const unlistenDock = listen("splash-done", () => {
							if (dockStarted) return;
							dockStarted = true;
							runDockInit();
							unlistenDock.then((fn) => fn());
						});
						setTimeout(() => {
							if (dockStarted) return;
							dockStarted = true;
							runDockInit();
							unlistenDock.then((fn) => fn());
						}, 6000);
					};

					const storedVersion = localStorage.getItem("bloom-app-version");
					if (firstRun || storedVersion === null) {
						runDockInitAfterSplash();
					} else {
						getVersion()
							.then((currentVersion) => {
								if (storedVersion !== currentVersion) {
									runDockInitAfterSplash();
								} else {
									runDockInit();
								}
							})
							.catch(() => runDockInit());
					}
				}

				setScale(readScale("notch", getVal));

				const widgetsVal = getVal("bloom-status-widgets");
				let loadedWidgets: WidgetConfig | null = null;
				if (widgetsVal) {
					try {
						const parsed = JSON.parse(widgetsVal);
						if (parsed && Array.isArray(parsed.left) && Array.isArray(parsed.right)) {
							loadedWidgets = knownWidgets(parsed);
						}
					} catch {}
				}
				// The tray's own old settings become its place in the list, once.
				const migratedWidgets = migrateTrayWidget(
					loadedWidgets ?? { left: ["weather"], right: ["battery"] },
					(key) => getVal(key)
				);
				if (migratedWidgets) {
					setStatusWidgets(migratedWidgets);
					const value = JSON.stringify(migratedWidgets);
					localStorage.setItem("bloom-status-widgets", value);
					localStorage.setItem(TRAY_WIDGET_MIGRATED, "true");
					invoke("save_setting", { key: "bloom-status-widgets", value }).catch(() => {});
					invoke("save_setting", { key: TRAY_WIDGET_MIGRATED, value: "true" }).catch(() => {});
				} else if (loadedWidgets) {
					setStatusWidgets(loadedWidgets);
				}
			})
			.catch(console.error);
	}, [windowLabel]); // eslint-disable-line react-hooks/exhaustive-deps

	useEffect(() => {
		// Disable context menu globally
		const preventContext = (e: MouseEvent) => e.preventDefault();
		document.addEventListener("contextmenu", preventContext);

		const unlistenVisibility = listen<boolean>("visibility-change", (event) => {
			setIsVisible(event.payload);
		});

		const unlistenNotchOverlap = listen<boolean>("notch-overlap", (event) => {
			setIsOverlapped(event.payload);
		});

		const unlistenNotchEdgeHover = listen<boolean>("notch-edge-hover", (event) => {
			setIsEdgeHovered(event.payload);
		});

		// The backend emits this when the window flips to click-through while
		// the webview still thinks the pointer is inside the notch (it cannot
		// receive the mouseleave once the window is click-through).
		const unlistenNotchPointerLeft = listen("notch-pointer-left", () => {
			releaseNotchHoverSoon();
		});

		return () => {
			unlistenVisibility.then((f) => f());
			unlistenNotchOverlap.then((f) => f());
			unlistenNotchEdgeHover.then((f) => f());
			unlistenNotchPointerLeft.then((f) => f());
			document.removeEventListener("contextmenu", preventContext);
		};
	}, [windowLabel]);

	// Settings sync — consolidated dispatch for all settings events
	useSettingsSync(
		{
			"bloom-weather-enabled": setSettingsWeatherEnabled,
			"bloom-calendar-enabled": setSettingsCalendarEnabled,
			"bloom-timer-sound-enabled": setSettingsTimerSoundEnabled,
			"bloom-music-mode-enabled": setSettingsMusicModeEnabled,
			"bloom-notch-remember-panel": setRememberPanelEnabled,
			"bloom-notch-default-panel": (v: unknown) =>
				setDefaultPanel(isNotchPageId(v) ? v : "calendar"),
			[PAGE_ORDER_KEY]: (v: unknown) => setPageOrder(parsePageOrder(v)),
			"bloom-shelf-persist": setShelfPersist,
			"bloom-shelf-localsend": setShelfLocalSend,
			"bloom-notch-shelf-in-scroll": setShelfInScroll,
			[CC_KEY]: (v: unknown) => setCcButtons(parseCCButtons(v)),
			// Bloom's own saves come back here too: the same notes keep the list
			// they are, so nothing is redrawn for them.
			[NOTES_KEY]: (v: unknown) =>
				setNotes((prev) => {
					const next = parseNotes(v);
					return JSON.stringify(next) === JSON.stringify(prev) ? prev : next;
				}),
			"bloom-notch-notes-in-scroll": setNotesInScroll,
			"bloom-notch-blitzit": (v: unknown) => setBlitzitInScroll(v !== false && v !== "false"),
			"bloom-ghelper-enabled": (v: unknown) => setGhelperEnabled(v !== false && v !== "false"),
			"bloom-music-compact-notch": setSettingsMusicCompactNotch,
			"bloom-music-rest": (v: unknown) => setMusicRest(readMusicRest(v)),
			"bloom-bt-bubble": (v: unknown) => {
				const on = v !== false && v !== "false";
				setBtBubbleEnabled(on);
				if (on) invoke("bluetooth_battery_refresh").catch(() => {});
			},
			"bloom-bt-low-battery": (v: unknown) => setBtLowLevel(Number(v) || 20),
			"bloom-notch-widgets-on-hover": setWidgetsOnHoverOnly,
			"bloom-notch-last-panel": (v: unknown) => setLastPanel(asNotchPage(v)),
			"bloom-media-visualizer-enabled": setSettingsVisualizerEnabled,
			"bloom-visualizer-enabled": setSettingsVisualizerEnabled,
			"bloom-media-album-art-enabled": setSettingsAlbumArtEnabled,
			"bloom-media-ambience-enabled": setSettingsAmbienceEnabled,
			"bloom-media-compact-glow-enabled": setSettingsCompactGlowEnabled,
			"bloom-media-layout": setMediaLayout,
			"bloom-corners-enabled": setSettingsCornersEnabled,
			...scaleSyncHandlers("notch", setScale),
			"bloom-low-battery-threshold": setLowBatteryThreshold,
			"bloom-dock-enabled": setDockEnabled,
			"bloom-dock-mode": setDockMode,
			"bloom-notch-mode": setNotchMode,
			"bloom-status-widgets": (value) => {
				try {
					const parsed = JSON.parse(value);
					if (parsed && Array.isArray(parsed.left) && Array.isArray(parsed.right)) {
						setStatusWidgets(knownWidgets(parsed));
					}
				} catch {}
			},
			"bloom-show-update-indicator": (value) => setShowUpdateIndicator(String(value) === "true"),
			"bloom-time-format-24h": setTimeFormat24h
		},
		[windowLabel]
	);

	// Side effects: dock-enabled (skip first render — startup code handles initial state)
	useEffect(() => {
		if (windowLabel !== "main") return;
		if (dockEnabledInitial.current) {
			dockEnabledInitial.current = false;
			return;
		}
		if (dockEnabled) {
			invoke("init_dock", { mode: localStorage.getItem("bloom-dock-mode") || "smart" });
		} else {
			invoke("toggle_dock", { enable: false });
		}
		setTimeout(() => invoke("sync_appbar"), 200);
	}, [dockEnabled, windowLabel]);

	// Side effects: dock-mode (skip first render)
	useEffect(() => {
		if (windowLabel !== "main") return;
		if (dockModeInitial.current) {
			dockModeInitial.current = false;
			return;
		}
		invoke("change_dock_mode", { mode: dockMode });
		setTimeout(() => invoke("sync_appbar"), 200);
	}, [dockMode, windowLabel]);

	// Side effects: notch-mode (skip first render)
	useEffect(() => {
		if (windowLabel !== "main") return;
		if (notchModeInitial.current) {
			notchModeInitial.current = false;
			return;
		}
		invoke("change_notch_mode", { mode: notchMode });
	}, [notchMode, windowLabel]);

	// Bloom mode state: 'music', 'calendar', 'command-center', 'shelf', or 'status'
	const [bloomMode, setBloomMode] = useState<BloomMode>("status");
	// The keyboard drop-down closes with the control center.
	useEffect(() => {
		if (bloomMode !== "command-center") setKbMenu(null);
	}, [bloomMode]);
	// The notch's window is only as tall as the notch's pages; an open note
	// is taller, so the window grows first, and goes back once the notch has
	// shrunk again.
	const noteOpen =
		(bloomMode === "notes" && notesLayout.editorOpen) ||
		(bloomMode === "blitzit" && blitzitView === "board");
	useEffect(() => {
		if (noteOpen) {
			invoke("set_notch_tall", { tall: true }).catch(() => {});
			return;
		}
		const timer = window.setTimeout(
			() => invoke("set_notch_tall", { tall: false }).catch(() => {}),
			600
		);
		return () => window.clearTimeout(timer);
	}, [noteOpen]);

	// Shelf: files and selected text stashed in the notch via drag-and-drop.
	// Files are stored as plain paths (references, never copies). Session-scoped
	// by default; the bloom-shelf-persist setting keeps items across restarts.
	const [shelfItems, setShelfItems] = useState<ShelfItem[]>(() => {
		if (localStorage.getItem("bloom-shelf-persist") !== "true") return [];
		try {
			const saved = localStorage.getItem("bloom-shelf-items");
			const parsed = saved ? JSON.parse(saved) : [];
			if (!Array.isArray(parsed)) return [];
			return parsed
				.filter((i): i is ShelfItem => {
					if (typeof i?.id !== "string" || typeof i?.name !== "string") return false;
					// Items stored before text support have no `type`; treat as files.
					if (i.type === "text") return typeof i.text === "string";
					return typeof i.path === "string";
				})
				.map((i) => ({ ...i, type: i.type === "text" ? "text" : "file" }));
		} catch {
			return [];
		}
	});
	useEffect(() => {
		try {
			if (shelfPersist) {
				localStorage.setItem("bloom-shelf-items", JSON.stringify(shelfItems));
			} else {
				localStorage.removeItem("bloom-shelf-items");
			}
		} catch {
			/* storage full or unavailable — shelf just won't persist */
		}
	}, [shelfItems, shelfPersist]);

	// Drop file references whose files are gone (moved/deleted/drive unplugged)
	// once at startup, so a persisted shelf does not accumulate dead entries.
	// Text items are always kept.
	const shelfPrunedRef = useRef(false);
	useEffect(() => {
		if (shelfPrunedRef.current) return;
		shelfPrunedRef.current = true;
		const filePaths = shelfItems
			.filter((i) => i.type === "file" && i.path)
			.map((i) => i.path as string);
		if (filePaths.length === 0) return;
		invoke<string[]>("shelf_prune", { paths: filePaths })
			.then((existing) => {
				const alive = new Set(existing);
				setShelfItems((prev) => {
					const kept = prev.filter(
						(i) => i.type !== "file" || (i.path !== undefined && alive.has(i.path))
					);
					return kept.length === prev.length ? prev : kept;
				});
			})
			.catch(() => {});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	// Previews are generated lazily per path and cached. Images, PDFs, Office
	// files with a saved thumbnail, and anything Windows can thumbnail (videos,
	// folders...) show a picture; documents and text files show their opening
	// text; the rest fall back to an icon for their type. Text items render
	// their content.
	const [shelfThumbs, setShelfThumbs] = useState<Record<string, ShelfPreview>>({});
	const shelfThumbPending = useRef<Set<string>>(new Set());
	useEffect(() => {
		for (const item of shelfItems) {
			if (item.type !== "file" || !item.path) continue;
			const path = item.path;
			if (shelfThumbs[path] !== undefined || shelfThumbPending.current.has(path)) continue;
			shelfThumbPending.current.add(path);
			// The item may be removed while this is in flight; don't resurrect
			// a stale cache entry.
			const storeThumb = (preview: ShelfPreview) =>
				setShelfThumbs((prev) => {
					if (!shelfItemsRef.current.some((i) => i.path === path)) return prev;
					return { ...prev, [path]: preview };
				});
			invoke<ShelfPreview>("shelf_thumbnail", { path })
				.then(storeThumb)
				.catch(() => storeThumb({ thumb: null, text: null, folder: false }))
				.finally(() => shelfThumbPending.current.delete(path));
		}
	}, [shelfItems, shelfThumbs]);

	// Drop cached thumbnails for items that left the shelf so the cache cannot
	// grow without bound over a long session (each entry is a data URI).
	useEffect(() => {
		const current = new Set(shelfItems.filter((i) => i.path).map((i) => i.path as string));
		setShelfThumbs((prev) => {
			const keys = Object.keys(prev);
			if (keys.every((k) => current.has(k))) return prev;
			const next: Record<string, ShelfPreview> = {};
			for (const k of keys) {
				if (current.has(k)) next[k] = prev[k];
			}
			return next;
		});
	}, [shelfItems]);

	// Native drag preview for items without a thumbnail.
	const [shelfDragIcon, setShelfDragIcon] = useState<string | null>(null);
	useEffect(() => {
		invoke<string | null>("shelf_drag_icon")
			.then(setShelfDragIcon)
			.catch(() => {});
	}, []);

	// Picking a file back up is a drag-out gesture: press, move past a small
	// threshold, and the OS takes over the drag. A press without movement is a
	// plain click that opens the file (or copies text items).
	const shelfPointerRef = useRef<{ id: string; x: number; y: number; dragging: boolean } | null>(
		null
	);
	// Several items picked out at once (Ctrl+click, Shift+click for a range,
	// or a tile's tick): dragging one of them drags them all; the row below
	// acts on them. Once any is picked, a plain click picks too, until the
	// selection is cleared.
	const [shelfSelected, setShelfSelected] = useState<Set<string>>(() => new Set());
	const shelfAnchorRef = useRef<string | null>(null);
	const selectShelf = (item: ShelfItem, e: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }) => {
		const ids = shelfItemsRef.current.map((i) => i.id);
		setShelfSelected((current) => {
			const next = new Set(current);
			const anchor = shelfAnchorRef.current;
			if (e.shiftKey && anchor && ids.includes(anchor)) {
				const [a, b] = [ids.indexOf(anchor), ids.indexOf(item.id)].sort((x, y) => x - y);
				for (const id of ids.slice(a, b + 1)) next.add(id);
			} else if (next.has(item.id)) next.delete(item.id);
			else next.add(item.id);
			return next;
		});
		if (!e.shiftKey) shelfAnchorRef.current = item.id;
	};
	const clearShelfSelection = () => {
		setShelfSelected(new Set());
		shelfAnchorRef.current = null;
	};
	// Timestamp of the last drop onto the notch. A drop recorded during our
	// own drag-out means the item came back to the notch (pointer still over
	// it), which decides whether the drag cleanup clears the hover flags.
	const shelfSelfDropAtRef = useRef(0);
	// True while our own drag-out is running, so the drag-enter we receive when
	// it starts over the notch does not flash the hover outline or re-open it.
	const shelfSelfDragRef = useRef(false);
	const handleShelfPointerDown = (e: React.PointerEvent<HTMLDivElement>, item: ShelfItem) => {
		if (e.button !== 0) return;
		// Text items have no native drag-out; a click copies them.
		if (item.type !== "file" || !item.path) return;
		// The remove button must keep receiving its own click; capturing the
		// pointer on the tile would retarget it.
		if ((e.target as HTMLElement).closest(".shelf-tile-remove")) return;
		e.stopPropagation();
		e.currentTarget.setPointerCapture(e.pointerId);
		shelfPointerRef.current = { id: item.id, x: e.clientX, y: e.clientY, dragging: false };
	};
	const handleShelfPointerMove = (e: React.PointerEvent<HTMLDivElement>, item: ShelfItem) => {
		const st = shelfPointerRef.current;
		if (!st || st.id !== item.id || st.dragging) return;
		if (Math.hypot(e.clientX - st.x, e.clientY - st.y) < 6) return;
		if (!item.path) return;
		const path = item.path;
		const icon = shelfThumbs[path]?.thumb ?? shelfDragIcon;
		if (!icon) return;
		// A picked item takes every picked file with it; another just itself.
		const paths = shelfSelected.has(item.id)
			? shelfItems
					.filter((i) => shelfSelected.has(i.id) && i.type === "file" && i.path)
					.map((i) => i.path as string)
			: [path];
		st.dragging = true;
		// Picking an item up is a deliberate act; don't let the post-drop
		// auto-close fire mid-drag.
		clearShelfCollapse();
		shelfSelfDragRef.current = true;
		const dragStartedAt = Date.now();
		startDrag({ item: paths, icon })
			.catch((err) => console.error("[shelf] drag out failed:", paths, err))
			.finally(() => {
				shelfSelfDragRef.current = false;
				// A drop recorded during this drag means it landed back on the
				// notch, so the pointer is still over it. Otherwise the native
				// drag owned the pointer and the webview never saw it leave —
				// release the hover state (flags AND the resting mode) or the
				// shelf panel stays expanded. The command also makes the
				// backend re-evaluate its edge-hover state immediately.
				const droppedOnSelf = shelfSelfDropAtRef.current >= dragStartedAt;
				if (!droppedOnSelf) {
					releaseNotchHover();
					invoke("set_notch_hovered", { hovered: false }).catch(() => {});
				}
			});
	};
	const handleShelfTileClick = (e: React.MouseEvent<HTMLDivElement>, item: ShelfItem) => {
		e.stopPropagation();
		const st = shelfPointerRef.current;
		shelfPointerRef.current = null;
		// Only this tile's own drag suppresses the click; a stale flag from a
		// previous tile's drag-out must not swallow it.
		if (st && st.id === item.id && st.dragging) return;
		if (sendMode) {
			togglePicked(item.id);
			return;
		}
		// A click picks the item or lets it go (Shift: a range); a double click
		// opens it (its two clicks pick and let go again, so nothing changes).
		selectShelf(item, e);
	};
	const handleShelfTileDoubleClick = (e: React.MouseEvent<HTMLDivElement>, item: ShelfItem) => {
		e.stopPropagation();
		if (sendMode) return;
		openShelfItem(item);
	};

	// Wheel scrolling for the shelf strip: ease towards a target instead of
	// jumping, so wheel and trackpad input both feel fluid.
	const shelfScrollTargetRef = useRef<number | null>(null);
	const shelfGridRef = useRef<HTMLDivElement>(null);
	// Whether the shelf row overflows, so it gets room for its scrollbar.
	const [shelfOverflowing, setShelfOverflowing] = useState(false);
	// Measured against the open shelf's width (380px minus its 14px side
	// padding) rather than the live one, which is still growing while the
	// notch animates open. A removed tile stays in the row until its exit
	// animation ends, so the row is measured again then.
	const measureShelfOverflow = useCallback(() => {
		const el = shelfGridRef.current;
		setShelfOverflowing(!!el && el.scrollWidth > 380 - 28 + 1);
	}, []);
	useLayoutEffect(measureShelfOverflow, [shelfItems, bloomMode, measureShelfOverflow]);
	const shelfScrollRafRef = useRef<number | null>(null);
	// The wheel scrolls the row from anywhere over the shelf view, not just
	// over the tiles. Mice that report lines instead of pixels are scaled up.
	const handleShelfWheel = (e: React.WheelEvent<HTMLDivElement>) => {
		const el = shelfGridRef.current;
		if (!el) return;
		const max = el.scrollWidth - el.clientWidth;
		if (max <= 0) return;
		const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? el.clientWidth : 1;
		const base = shelfScrollTargetRef.current ?? el.scrollLeft;
		shelfScrollTargetRef.current = Math.max(0, Math.min(max, base + (e.deltaY + e.deltaX) * unit));
		if (shelfScrollRafRef.current !== null) return;
		const step = () => {
			const target = shelfScrollTargetRef.current;
			if (target === null) {
				shelfScrollRafRef.current = null;
				return;
			}
			const diff = target - el.scrollLeft;
			if (Math.abs(diff) < 0.5) {
				el.scrollLeft = target;
				shelfScrollTargetRef.current = null;
				shelfScrollRafRef.current = null;
				return;
			}
			const before = el.scrollLeft;
			el.scrollLeft += diff * 0.22;
			// At fractional display scales a small step can round back to the
			// same position; finish the move instead of stalling short of it.
			if (el.scrollLeft === before) {
				el.scrollLeft = target;
				shelfScrollTargetRef.current = null;
				shelfScrollRafRef.current = null;
				return;
			}
			shelfScrollRafRef.current = requestAnimationFrame(step);
		};
		shelfScrollRafRef.current = requestAnimationFrame(step);
	};

	// The shelf closes itself shortly after a drop so the notch does not stay
	// expanded. Hovering it cancels the timer; leaving collapses it.
	const shelfCollapseTimer = useRef<number | null>(null);
	// What the collapsed notch shows (see collapsedMode). Refs let the drop
	// listener and the backend pointer-left event, both mounted once, act on
	// the current state.
	const restingModeRef = useRef<BloomMode>("status");
	const bloomModeRef = useRef<BloomMode>("status");
	const rememberPanelRef = useRef<(panel: NotchPage) => void>(() => {});
	const notchPinnedRef = useRef(false);
	const releaseDeferredRef = useRef(false);

	// Leaving the notch closes it after a short grace, so brushing past its
	// edge, or overshooting it on the way to a control, doesn't snap it shut.
	// Coming back in time cancels the close.
	const releaseTimerRef = useRef<number | null>(null);
	// A quick look's pointer is on the notch (see the quick look's check).
	const peekPointerOnRef = useRef(false);
	// Passing over the notch on the way to something else (a browser tab at the
	// top of the screen) doesn't expand it; resting on it for a moment does.
	const hoverIntentRef = useRef<number | null>(null);
	const cancelHoverIntent = () => {
		if (hoverIntentRef.current !== null) {
			window.clearTimeout(hoverIntentRef.current);
			hoverIntentRef.current = null;
		}
	};
	const cancelNotchRelease = () => {
		if (releaseTimerRef.current !== null) {
			window.clearTimeout(releaseTimerRef.current);
			releaseTimerRef.current = null;
		}
	};
	const releaseNotchHoverSoon = () => {
		cancelNotchRelease();
		releaseTimerRef.current = window.setTimeout(() => {
			releaseTimerRef.current = null;
			releaseNotchHover();
		}, NOTCH_LEAVE_GRACE_MS);
	};

	// Shared hover-release, called on DOM hover end and when the backend
	// reports the pointer left the (now click-through) notch window. Closes an
	// open notch, remembering its panel, and returns to the resting mode.
	const releaseNotchHover = () => {
		// A view being typed into (a Wi-Fi password) keeps the notch open; the
		// release happens once it lets go, if the pointer is still away.
		if (notchPinnedRef.current) {
			releaseDeferredRef.current = true;
			return;
		}
		// A quick look with the pointer on the notch (Windows says so) stays:
		// one opened under a still pointer gets no hover events.
		if (peekPointerOnRef.current) return;
		setIsHovered(false);
		setIsNotchHovered(false);
		if (isOpenRef.current) {
			const page = asNotchPage(bloomModeRef.current);
			if (page && rememberPanelEnabledRef.current) rememberPanelRef.current(page);
			setIsOpen(false);
		}
		setBloomMode((prev) =>
			prev === "music" ||
			prev === "command-center" ||
			prev === "calendar" ||
			prev === "status" ||
			prev === "shelf" ||
			prev === "notes" ||
			prev === "blitzit" ||
			prev === "ghelper" ||
			prev === "tray" ||
			prev === "wifi" ||
			prev === "bluetooth" ||
			prev === "awake" ||
			prev === "weather"
				? restingModeRef.current
				: prev
		);
	};

	const clearShelfCollapse = () => {
		if (shelfCollapseTimer.current !== null) {
			window.clearTimeout(shelfCollapseTimer.current);
			shelfCollapseTimer.current = null;
		}
	};

	const collapseShelfSoon = (delay = 1800) => {
		clearShelfCollapse();
		shelfCollapseTimer.current = window.setTimeout(() => {
			shelfCollapseTimer.current = null;
			if (bloomModeRef.current !== "shelf") return;
			setIsOpen(false);
			setBloomMode(restingModeRef.current);
		}, delay);
	};

	const removeShelfItem = (id: string) => {
		const next = shelfItems.filter((i) => i.id !== id);
		setShelfItems(next);
		// Reached from the scroll menu, the open shelf stays up when emptied.
		if (next.length === 0 && bloomMode === "shelf" && !(shelfInScroll && isOpen)) {
			// Nothing left to show: an open notch moves to the remembered panel,
			// a closed one to its resting mode, instead of an empty shelf.
			clearShelfCollapse();
			setBloomMode(isOpen ? openingPanel() : restingModeRef.current);
		}
	};

	// A full shelf never evicts silently: whatever fits is added and the rest
	// is reported. Reads through a ref so the drop listener (mounted once) sees
	// the current list.
	const shelfItemsRef = useRef<ShelfItem[]>(shelfItems);
	shelfItemsRef.current = shelfItems;

	// LocalSend from the shelf: its button turns picking on, a click on a tile
	// then picks it (dragging works as always), and nearby devices are looked
	// for only while picking in the open shelf. A send goes on when the notch
	// closes; picking ends then.
	const [sendMode, setSendMode] = useState(false);
	const [picked, setPicked] = useState<Set<string>>(() => new Set());
	const localSend = useLocalSend(sendMode && isOpen && bloomMode === "shelf");
	// Receiving into the shelf, while turned on with its button.
	const localSendReceive = useLocalSendReceive();
	const sendBusy =
		localSend.progress?.state === "waiting" || localSend.progress?.state === "sending";
	const endSending = () => {
		setSendMode(false);
		setPicked(new Set());
		localSend.clearProgress();
	};
	const closeSendMode = () => {
		if (!sendBusy) endSending();
	};
	const togglePicked = (id: string) =>
		setPicked((current) => {
			const next = new Set(current);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	// Picked items that left the shelf are no longer picked.
	useEffect(() => {
		setPicked((current) => {
			const ids = new Set(shelfItems.map((i) => i.id));
			const next = new Set([...current].filter((id) => ids.has(id)));
			return next.size === current.size ? current : next;
		});
	}, [shelfItems]);
	useEffect(() => {
		if (!isOpen && !sendBusy) endSending();
		if (!isOpen) clearShelfSelection();
		// Only when the notch opens or closes.
	}, [isOpen]);
	// Picked-out items that left the shelf are no longer picked out.
	useEffect(() => {
		setShelfSelected((current) => {
			const ids = new Set(shelfItems.map((i) => i.id));
			const next = new Set([...current].filter((id) => ids.has(id)));
			return next.size === current.size ? current : next;
		});
	}, [shelfItems]);
	// The picked-out items: opened, removed, sent.
	const shelfPicked = shelfItems.filter((i) => shelfSelected.has(i.id));
	const removeShelfSelected = () => {
		const next = shelfItems.filter((i) => !shelfSelected.has(i.id));
		clearShelfSelection();
		setShelfItems(next);
		if (next.length === 0 && bloomMode === "shelf" && !(shelfInScroll && isOpen)) {
			clearShelfCollapse();
			setBloomMode(isOpen ? openingPanel() : restingModeRef.current);
		}
	};
	// Keys, while the open shelf has the keyboard: Ctrl+A picks all, Delete
	// removes the picked, Esc clears them.
	useEffect(() => {
		if (!isOpen || bloomMode !== "shelf" || sendMode) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
				e.preventDefault();
				setShelfSelected(new Set(shelfItemsRef.current.map((i) => i.id)));
			} else if (e.key === "Delete" && shelfSelected.size > 0) {
				e.preventDefault();
				removeShelfSelected();
			} else if (e.key === "Escape" && shelfSelected.size > 0) {
				e.preventDefault();
				e.stopPropagation();
				clearShelfSelection();
			}
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [isOpen, bloomMode, sendMode, shelfSelected, shelfItems]);
	const sendTo = (device: LocalSendDevice) => {
		const items = shelfItems
			.filter((i) => picked.has(i.id))
			.map((i) => (i.type === "text" ? { text: i.text } : { path: i.path }));
		if (items.length === 0) return;
		void localSend.send(device, items).then((ok) => {
			if (ok) window.setTimeout(endSending, 2500);
		});
	};
	// Tiles that were just added get an entrance animation; ones restored when
	// the panel reopens do not (the panel itself already fades in).
	const shelfNewIdsRef = useRef<Set<string>>(new Set());
	const markShelfNew = (ids: string[]) => {
		for (const id of ids) shelfNewIdsRef.current.add(id);
		window.setTimeout(() => {
			for (const id of ids) shelfNewIdsRef.current.delete(id);
		}, 900);
	};
	const [shelfNotice, setShelfNotice] = useState<string | null>(null);
	const shelfNoticeTimer = useRef<number | null>(null);
	const showShelfNotice = (message: string) => {
		setShelfNotice(message);
		if (shelfNoticeTimer.current !== null) window.clearTimeout(shelfNoticeTimer.current);
		shelfNoticeTimer.current = window.setTimeout(() => {
			shelfNoticeTimer.current = null;
			setShelfNotice(null);
		}, 2600);
	};

	const addShelfItems = (paths: string[]) => {
		if (paths.length === 0) return;
		const prev = shelfItemsRef.current;
		const existing = new Set(prev.filter((i) => i.path).map((i) => i.path));
		const fresh: ShelfItem[] = [];
		for (const p of paths) {
			if (existing.has(p)) continue;
			existing.add(p);
			fresh.push({
				id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
				type: "file",
				name: p.split("\\").pop()?.split("/").pop() || p,
				path: p,
				timestamp: Date.now()
			});
		}
		if (fresh.length === 0) return;

		const room = Math.max(0, SHELF_MAX_ITEMS - prev.length);
		if (room === 0) {
			showShelfNotice(`Shelf is full (${SHELF_MAX_ITEMS}) — remove an item first`);
			return;
		}
		if (fresh.length > room) {
			showShelfNotice(`Shelf is full — added ${room} of ${fresh.length} items`);
		}
		const added = fresh.slice(0, room);
		markShelfNew(added.map((i) => i.id));
		setShelfItems([...added, ...prev]);
	};

	// Files and text another device sent with LocalSend come into the shelf.
	const receivedRef = useRef<(paths: string[], texts: string[], from: string) => void>(() => {});
	receivedRef.current = (paths, texts, from) => {
		addShelfItems(paths);
		for (const text of texts) addShelfText(text);
		const count = paths.length + texts.length;
		if (count > 0) showShelfNotice(`Received ${count === 1 ? "1 item" : `${count} items`} from ${from}`);
	};
	useEffect(() => {
		const unlisten = listen<{ paths: string[]; texts: string[]; from: string }>(
			"localsend-received",
			(e) => receivedRef.current(e.payload.paths, e.payload.texts, e.payload.from)
		);
		return () => {
			void unlisten.then((fn) => fn());
		};
	}, []);

	const addShelfText = (text: string) => {
		const prev = shelfItemsRef.current;
		if (prev.some((i) => i.type === "text" && i.text === text)) return;
		if (prev.length >= SHELF_MAX_ITEMS) {
			showShelfNotice(`Shelf is full (${SHELF_MAX_ITEMS}) — remove an item first`);
			return;
		}
		const item: ShelfItem = {
			id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
			type: "text",
			name: text.trim().replace(/\s+/g, " ").slice(0, 48),
			text,
			timestamp: Date.now()
		};
		markShelfNew([item.id]);
		setShelfItems([item, ...prev]);
	};

	// Files open in their default app; text items are copied to the clipboard
	// so they can be pasted anywhere. A file that no longer exists is reported
	// and dropped from the shelf.
	const openShelfItem = (item: ShelfItem) => {
		if (item.type === "text") {
			if (!item.text) return;
			writeText(item.text)
				.then(() => showShelfNotice("Copied to clipboard"))
				.catch((e) => console.error("[shelf] copy failed:", e));
			return;
		}
		if (item.path) {
			const path = item.path;
			invoke("shelf_open", { path }).catch(async (e) => {
				console.error("[shelf] open failed:", path, e);
				// Only a confirmed-missing file leaves the shelf; a transient
				// failure (e.g. no association) must not remove it.
				const alive = await invoke<string[]>("shelf_prune", { paths: [path] }).catch(() => null);
				if (alive && alive.length === 0) {
					showShelfNotice("File no longer exists — removed from shelf");
					removeShelfItem(item.id);
				} else {
					showShelfNotice("Couldn't open the file");
				}
			});
		}
	};

	// Shelf drag-and-drop plumbing. The backend registers its own OLE drop
	// target (src-tauri/src/shelf.rs) because wry's target can go stale when
	// WebView2 recreates its render child; it emits the shelf-drag-* events
	// below. Drag-enter switches to the shelf panel (restoring the previous
	// mode on cancel); drop stashes the real file paths.
	const [isDragHovering, setIsDragHovering] = useState(false);
	const shelfPrevModeRef = useRef<BloomMode>("status");
	const shelfPrevOpenRef = useRef(false);
	const shelfDragActiveRef = useRef(false);
	useEffect(() => {
		let unlisteners: (() => void)[] = [];
		let cancelled = false;

		const enter = (event: { payload: { paths?: string[]; text?: string } }) => {
			// Our own drag-out starts with the cursor over the notch; ignore
			// the enter it causes instead of flashing the hover state.
			if (shelfSelfDragRef.current) return;
			console.info("[shelf] drag-enter:", event.payload.paths ?? event.payload.text);
			setIsDragHovering(true);
			const prev = bloomModeRef.current;
			if (prev === "shelf") return;
			shelfPrevModeRef.current = prev;
			shelfPrevOpenRef.current = isOpenRef.current;
			shelfDragActiveRef.current = true;
			setIsOpen(true);
			setBloomMode("shelf");
		};
		const leave = () => {
			setIsDragHovering(false);
			if (shelfDragActiveRef.current) {
				shelfDragActiveRef.current = false;
				if (bloomModeRef.current === "shelf") {
					setIsOpen(shelfPrevOpenRef.current);
					setBloomMode(shelfPrevModeRef.current);
				}
			}
		};
		const drop = (event: { payload: { paths?: string[]; text?: string } }) => {
			setIsDragHovering(false);
			shelfDragActiveRef.current = false;
			shelfSelfDropAtRef.current = Date.now();
			const paths = event.payload.paths ?? [];
			const text = event.payload.text;
			console.info("[shelf] drop:", paths.length > 0 ? paths : text);
			if (paths.length === 0 && !text) return;
			if (paths.length > 0) addShelfItems(paths);
			if (text) addShelfText(text);
			setIsOpen(true);
			setBloomMode("shelf");
			collapseShelfSoon();
		};

		Promise.all([
			listen<{ paths?: string[]; text?: string }>("shelf-drag-enter", enter),
			listen("shelf-drag-leave", leave),
			listen<{ paths?: string[]; text?: string }>("shelf-drag-drop", drop)
		])
			.then((fns) => {
				if (cancelled) {
					fns.forEach((fn) => fn());
				} else {
					unlisteners = fns;
				}
			})
			.catch((e) => console.error("[shelf] drag-drop listener failed:", e));

		invoke("setup_shelf_drop").catch((e) => console.error("[shelf] drop target setup failed:", e));

		return () => {
			cancelled = true;
			unlisteners.forEach((fn) => fn());
		};
	}, []);

	// Window height is now kept constant to prevent rendering layout lag and sharp corners

	// One page per scroll gesture, like the notch on a Mac: a mouse wheel
	// click turns a page at once, a trackpad swipe once it has moved far
	// enough, and the rest of the gesture (trackpad momentum, a fast spin of
	// the wheel) is ignored until the wheel pauses.
	const wheelGestureRef = useRef({ last: 0, distance: 0, turned: false });
	const handleWheel = (e: React.WheelEvent) => {
		const target = e.target as HTMLElement;
		if (
			target.closest(".calendar-grid") ||
			target.closest(".timer-column") ||
			target.closest(".qp-list")
		) {
			return;
		}
		// A notes list long enough to scroll keeps the wheel to itself: it
		// scrolls, and reaching its top or bottom doesn't turn the page. The
		// rest of the notes page (the "Add a to-do" row, the header) still
		// turns pages, as do the arrows. A list that fits turns pages too.
		// A menu open in the notes page keeps the wheel to itself, long or not.
		if (target.closest(".notes-menu-list")) {
			wheelGestureRef.current.last = performance.now();
			wheelGestureRef.current.turned = true;
			return;
		}
		const notesList = target.closest(".notes-list, .weather-scroll, .awake-scroll") as HTMLElement | null;
		const scrollable =
			notesList &&
			(notesList.scrollHeight - notesList.clientHeight > 1 || notesList.scrollWidth - notesList.clientWidth > 1);
		if (notesList && scrollable) {
			// The rest of this gesture (a trackpad's momentum carrying on as
			// the pointer leaves the list) doesn't turn the page either; a
			// new one, after a pause, does.
			wheelGestureRef.current.last = performance.now();
			wheelGestureRef.current.turned = true;
			return;
		}
		// Over the shelf the wheel scrolls its row first; once the row is at its
		// end (or fits), it moves on through the scroll menu like any panel.
		if (target.closest(".shelf-content")) {
			if (!shelfInScroll) return;
			const row = shelfGridRef.current;
			const max = row ? row.scrollWidth - row.clientWidth : 0;
			const step = e.deltaY + e.deltaX;
			if (row && max > 0 && ((step > 0 && row.scrollLeft < max - 1) || (step < 0 && row.scrollLeft > 1))) {
				return;
			}
		}

		const gesture = wheelGestureRef.current;
		const now = performance.now();
		if (now - gesture.last > WHEEL_GESTURE_GAP_MS) {
			gesture.distance = 0;
			gesture.turned = false;
		}
		gesture.last = now;
		if (gesture.turned) return;

		// Horizontal trackpad swipes count too; lines and pages become pixels.
		const raw = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
		const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
		gesture.distance += raw * unit;
		if (Math.abs(gesture.distance) < WHEEL_PAGE_DISTANCE) return;

		const direction = gesture.distance > 0 ? 1 : -1;
		gesture.distance = 0;
		if (cycleBloomMode(direction)) gesture.turned = true;
	};

	// What the wheel, swipe and arrows step through: the pages that are on, in
	// the order chosen in Settings > Notch > Pages.
	const scrollModes = (): BloomMode[] => pageOrder.filter((page) => pageAvailable(page));

	// Wheel and swipe navigate panels, even from a collapsed live activity.
	// Music remains an entry point through its activity affordance.
	const cycleBloomMode = (direction: 1 | -1) => {
		const modes = scrollModes();
		const currentIndex = modes.indexOf(bloomMode);
		const nextMode = currentIndex === -1
			? openingPanel()
			: modes[(currentIndex + direction + modes.length) % modes.length];
		if (nextMode === "shelf") clearShelfCollapse();
		setIsOpen(true);
		setBloomMode(nextMode);
		return true;
	};

	// Arrows and wheel both stay within the scroll menu once it is open.
	const cyclePanel = (direction: 1 | -1) => {
		const modes = scrollModes();
		const index = modes.indexOf(bloomMode);
		if (index === -1 || modes.length < 2) return;
		const nextMode = modes[(index + direction + modes.length) % modes.length];
		if (nextMode === "shelf") clearShelfCollapse();
		setBloomMode(nextMode);
	};

	// Timer state
	const [timerSeconds, setTimerSeconds] = useState(0);
	const [isTimerRunning, setIsTimerRunning] = useState(false);
	const [isTimerFinished, setIsTimerFinished] = useState(false);
	const [isEditingTimer, setIsEditingTimer] = useState(false);
	const [timerEditDigits, setTimerEditDigits] = useState("");
	const [lastDurationSeconds, setLastDurationSeconds] = useState(() => {
		const stored = parseInt(localStorage.getItem("bloom-timer-last-duration") || "", 10);
		return Number.isFinite(stored) && stored > 0 ? stored : 25 * 60;
	});
	const timerInputRef = useRef<HTMLInputElement>(null);
	const timerEditActiveRef = useRef(false);
	const timerIntervalRef = useRef<any>(null);
	const prevTimerFinishedRef = useRef(false);

	const formatTimerTime = (totalSeconds: number) => {
		const mins = Math.floor(Math.abs(totalSeconds) / 60);
		const secs = Math.abs(totalSeconds) % 60;
		return `${mins}:${secs.toString().padStart(2, "0")}`;
	};

	const startTimer = (seconds: number) => {
		// Unlock audio here (user gesture) so the completion chime can play later.
		getTimerChimeCtx();
		timerEditActiveRef.current = false;
		setIsEditingTimer(false);
		setTimerSeconds(seconds);
		setLastDurationSeconds(seconds);
		localStorage.setItem("bloom-timer-last-duration", String(seconds));
		setIsTimerRunning(true);
		setIsTimerFinished(false);
	};

	const resetTimer = () => {
		timerEditActiveRef.current = false;
		setIsEditingTimer(false);
		setIsTimerRunning(false);
		setTimerSeconds(0);
		setIsTimerFinished(false);
	};

	// Idle/finished play restarts the last duration; paused play resumes.
	const handlePrimaryTimerAction = () => {
		if (isEditingTimer) {
			commitTimerEdit(true);
		} else if (isTimerRunning) {
			setIsTimerRunning(false);
		} else if (timerSeconds > 0) {
			getTimerChimeCtx();
			setIsTimerRunning(true);
		} else {
			startTimer(lastDurationSeconds);
		}
	};

	// Clicking the big time turns it into a masked editor. Digits fill from the
	// right, so the colon never has to be typed.
	const beginTimerEdit = () => {
		if (isTimerRunning || isEditingTimer) return;
		if (isTimerFinished) resetTimer();
		const base = timerSeconds > 0 ? timerSeconds : lastDurationSeconds;
		setTimerEditDigits(timerSecondsToDigits(base));
		timerEditActiveRef.current = true;
		setIsEditingTimer(true);
	};

	const commitTimerEdit = (start: boolean) => {
		if (!timerEditActiveRef.current) return;
		timerEditActiveRef.current = false;
		setIsEditingTimer(false);
		const total = timerDigitsToSeconds(timerEditDigits);
		if (total === null) return;
		const base = timerSeconds > 0 ? timerSeconds : lastDurationSeconds;
		// A tap that changes nothing (e.g. paused timer) must not reset the state.
		if (!start && total === base) return;
		localStorage.setItem("bloom-timer-last-duration", String(total));
		setLastDurationSeconds(total);
		setTimerSeconds(start ? total : 0);
		setIsTimerRunning(start);
		setIsTimerFinished(false);
		if (start) getTimerChimeCtx();
	};

	useEffect(() => {
		if (isEditingTimer) {
			timerInputRef.current?.focus();
			timerInputRef.current?.select();
		}
	}, [isEditingTimer]);

	const timerEditValid = timerDigitsToSeconds(timerEditDigits) !== null;

	const timerState: "idle" | "running" | "paused" | "finished" = isEditingTimer
		? "idle"
		: isTimerFinished
			? "finished"
			: isTimerRunning
				? "running"
				: timerSeconds > 0
					? "paused"
					: "idle";
	const timerDisplaySeconds =
		timerSeconds > 0 || isTimerFinished ? timerSeconds : lastDurationSeconds;
	const primaryTimerLabel = isTimerRunning
		? "Pause"
		: timerSeconds > 0
			? "Resume"
			: isTimerFinished
				? "Restart"
				: "Start";
	const timerEndTime =
		timerSeconds > 0 && !isTimerFinished
			? new Date(Date.now() + timerSeconds * 1000).toLocaleTimeString([], {
					hour: "2-digit",
					minute: "2-digit",
					hour12: !timeFormat24h
				})
			: null;

	// Split the display time into individual flip-clock digits. Keys are counted
	// from the right so existing digits keep their identity when minutes grow
	// from two digits to three. While editing, the same clock renders the digits
	// being typed so the layout never changes.
	const clockText = isEditingTimer
		? formatTimerDigits(timerEditDigits)
		: formatTimerTime(timerDisplaySeconds);
	const [clockMinutesText, clockSecondsText] = clockText.split(":");
	const clockMinutesPadded = clockMinutesText.padStart(2, "0");
	const clockCompact = clockMinutesPadded.length > 2;
	const minuteDigitItems = clockMinutesPadded
		.split("")
		.map((digit, i, arr) => ({ digit, key: `m${arr.length - i}` }));
	const secondDigitItems = clockSecondsText
		.split("")
		.map((digit, i, arr) => ({ digit, key: `s${arr.length - i}` }));

	useEffect(() => {
		if (isTimerRunning && timerSeconds > 0) {
			timerIntervalRef.current = setInterval(() => {
				setTimerSeconds((s) => s - 1);
			}, 1000);
		} else if (isTimerRunning && timerSeconds === 0) {
			setIsTimerRunning(false);
			setIsTimerFinished(true);
		}
		return () => {
			if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
		};
	}, [isTimerRunning, timerSeconds === 0]);

	// Completion moment: chime once and reveal the notch in peek mode.
	useEffect(() => {
		if (isTimerFinished && !prevTimerFinishedRef.current) {
			if (settingsTimerSoundEnabled) playTimerChime();
			if (notchMode === "peek") triggerEventPeek(6000);
		}
		prevTimerFinishedRef.current = isTimerFinished;
	}, [isTimerFinished, settingsTimerSoundEnabled, notchMode, triggerEventPeek]);

	const lastTrackRef = useRef<string | null>(null);
	const lastPlayingRef = useRef<boolean>(false);
	const [musicActivityVisible, setMusicActivityVisible] = useState(false);

	// Keep a paused media session visible briefly so it can be resumed, then
	// clear its compact activity even if Windows retains the media session.
	useEffect(() => {
		if (!settingsMusicModeEnabled || !mediaInfo.has_media) {
			setMusicActivityVisible(false);
			return;
		}
		setMusicActivityVisible(true);
		if (isPlaying) return;
		const timeout = window.setTimeout(() => setMusicActivityVisible(false), 5000);
		return () => window.clearTimeout(timeout);
	}, [settingsMusicModeEnabled, mediaInfo.has_media, isPlaying]);

	// Like the Dynamic Island, the collapsed notch shows one live activity at a
	// time. Music fades a few seconds after playback stops. A set timer
	// (running, paused or just finished) takes the pill, and music then moves to
	// its own bubble beside it.
	const timerActive = timerSeconds > 0 || isTimerFinished;
	const musicActivity =
		settingsMusicModeEnabled &&
		(settingsMusicCompactNotch || musicRest !== "compact") &&
		mediaInfo.has_media &&
		musicActivityVisible;
	const collapsedMode = musicActivity && !timerActive ? "music" : "status";
	const showMusicBubble = musicActivity && timerActive && !isOpen && isVisible && !isHidden;
	// The battery bubble: while a Bluetooth device is connected.
	const btConnected = btDevices.filter((d) => d.connected);
	const showBtBubble = btBubbleEnabled && btConnected.length > 0 && !isOpen && isVisible && !isHidden;
	const showShelfBubble =
		shelfItems.length > 0 && !isOpen && isVisible && !isHidden;
	// The tray as a bubble beside the pill, as the shelf's (on by default).
	// The tray is a status widget (Settings > Notch > Status Widgets): placed
	// in the left or right group, it sits on that side.
	const trayBubbleEnabled = statusWidgets.left.includes("tray") || statusWidgets.right.includes("tray");
	// Which side of the pill: left past the shelf's bubble, right past the
	// music and Bluetooth bubbles.
	const trayBubbleRight = statusWidgets.right.includes("tray");
	const showTrayBubble = trayBubbleEnabled && !isOpen && isVisible && !isHidden;
	// Its style: a small notch of its own beside the pill ("separate"), or part
	// of the notch ("attached"): the pill's own surface reaches over it, so the
	// two are one notch with one background, and the pill's content stays put.
	const [trayStyleSetting] = useStoredString("bloom-notch-tray-style", "separate");
	const trayAttached = trayStyleSetting === "attached";
	const [trayBubbleWidth, setTrayBubbleWidth] = useState(36);
	// Attached: flush against the pill's side, as tall as the pill, moving with
	// its width (the same spring).
	const trayAttachedPlace = () => ({
		height: getDynamicHeight(),
		...(trayBubbleRight ? { marginLeft: getDynamicWidth() / 2 } : { marginRight: getDynamicWidth() / 2 })
	});
	// Its distance from the pill's centre, past the bubbles on its side.
	const trayBubbleOffset = () =>
		trayBubbleRight
			? {
					marginLeft:
						getDynamicWidth() / 2 +
						8 +
						(showMusicBubble ? 42 : 0) +
						(showBtBubble ? btBubbleWidth + 6 : 0)
				}
			: { marginRight: getDynamicWidth() / 2 + 8 + (showShelfBubble ? shelfBubbleWidth + 6 : 0) };
	useLayoutEffect(() => {
		const width = shelfBubbleRef.current?.offsetWidth;
		if (width && width !== shelfBubbleWidth) setShelfBubbleWidth(width);
		const bt = btBubbleRef.current?.offsetWidth;
		if (bt && bt !== btBubbleWidth) setBtBubbleWidth(bt);
		const tray = trayBubbleRef.current?.offsetWidth;
		if (tray && tray !== trayBubbleWidth) setTrayBubbleWidth(tray);
	});
	restingModeRef.current = collapsedMode;
	bloomModeRef.current = bloomMode;

	// A page that still exists: a scroll-menu page only while it is in the
	// scroll menu, the calendar only while it is turned on.
	const pageAvailable = (page: NotchPage) => {
		if (page === "calendar") return settingsCalendarEnabled;
		if (page === "shelf") return shelfInScroll;
		if (page === "notes") return notesInScroll;
		if (page === "blitzit") return blitzitInScroll;
		if (page === "ghelper") return ghelperEnabled && ghelperInstalled;
		return true;
	};

	// A click opens the page the notch was last left on when memory is
	// enabled, otherwise the selected default. The controls panel is always
	// available as a fallback.
	const openingPanel = (): NotchPage => {
		if (rememberPanelEnabled && lastPanel && pageAvailable(lastPanel)) return lastPanel;
		return pageAvailable(defaultPanel) ? defaultPanel : "command-center";
	};

	// Expands the notch into a page, or into an activity's own view.
	const openNotch = (view: NotchPage | "music") => {
		setIsOpen(true);
		setBloomMode(view);
	};
	// The tray status widget opens the tray once the pointer rests on it, or
	// only when clicked (Settings > Notch > Widgets), and can show how many
	// icons the tray holds.
	const trayHoverRef = useRef(0);
	const [trayOpensOn] = useStoredString("bloom-notch-tray-open", "hover");
	// The shelf's bubble: opens the shelf only on a click, or, as the tray's,
	// also when pointed at for a moment (a quick look that widens the notch
	// over the bubble). Either way it closes when the pointer leaves.
	const [shelfOpensOn] = useStoredString("bloom-notch-shelf-open", "click");
	const shelfHoverRef = useRef(0);
	const [trayCountShown] = useStoredFlag("bloom-notch-tray-count", true);
	const notchTray = useTray(trayBubbleEnabled && trayCountShown);

	// A quick look: a page opened from a bubble or a status widget (the
	// tray) is shown while the pointer is on the notch and closes as it
	// leaves, and isn't remembered, so the notch opens on its usual page
	// next time. Opened from a bubble beside the pill, the notch opens at
	// least wide enough to cover where the bubble was, so the pointer
	// resting there stays on it.
	const [peek, setPeek] = useState<{ page: NotchPage; width: number } | null>(null);
	const peekRef = useRef(peek);
	peekRef.current = peek;
	const openPeek = (page: NotchPage, from?: HTMLElement | null) => {
		let width = 0;
		if (from) {
			const r = from.getBoundingClientRect();
			const middle = window.innerWidth / 2;
			const reach = Math.max(Math.abs(r.left - middle), Math.abs(r.right - middle));
			width = Math.ceil((2 * reach) / (scale || 1)) + 16;
		}
		setPeek({ page, width });
		setIsHovered(true);
		openNotch(page);
	};
	useEffect(() => {
		if (peek && (!isOpen || bloomMode !== peek.page)) setPeek(null);
	}, [isOpen, bloomMode]);
	// Pointing at a bubble or a status widget opens its quick look only when
	// the pointer moves onto it, and not for a moment after the notch opens,
	// closes or changes page: then something has come under a still pointer
	// (the Awake widget where the shelf's bubble was), which isn't pointing.
	const modeChangedAtRef = useRef(0);
	useEffect(() => {
		modeChangedAtRef.current = Date.now();
	}, [bloomMode, isOpen]);
	const pointToOpen = (
		timer: React.MutableRefObject<number>,
		page: NotchPage,
		delay: number,
		enabled = true
	) => ({
		onMouseMove: (e: React.MouseEvent<HTMLElement>) => {
			if (!enabled || timer.current || bloomModeRef.current === page) return;
			if (Date.now() - modeChangedAtRef.current < POINT_SETTLE_MS) return;
			const el = e.currentTarget;
			timer.current = window.setTimeout(() => {
				timer.current = 0;
				openPeek(page, el.classList.contains("activity-bubble") ? el : null);
			}, delay);
		},
		onMouseLeave: () => {
			window.clearTimeout(timer.current);
			timer.current = 0;
		}
	});
	// While a quick look is open, where the pointer is (asked of Windows a few
	// times a second) decides: on the notch it stays, off it it closes.
	useEffect(() => {
		if (!peek) {
			peekPointerOnRef.current = false;
			return;
		}
		let alive = true;
		const check = () =>
			void invoke<[number, number] | null>("pointer_in_window")
				.then((p) => {
					const el = bloomRef.current;
					if (!alive || !p || !el) return;
					const r = el.getBoundingClientRect();
					const on = p[0] >= r.left - 4 && p[0] <= r.right + 4 && p[1] >= r.top - 4 && p[1] <= r.bottom + 4;
					peekPointerOnRef.current = on;
					if (on) cancelNotchRelease();
					else if (releaseTimerRef.current === null) releaseNotchHoverSoon();
				})
				.catch(() => {});
		const first = window.setTimeout(check, 150);
		const timer = window.setInterval(check, 250);
		return () => {
			alive = false;
			window.clearTimeout(first);
			window.clearInterval(timer);
			peekPointerOnRef.current = false;
		};
	}, [peek]);

	const lastPanelRef = useRef(lastPanel);
	lastPanelRef.current = lastPanel;
	const rememberPanel = (page: NotchPage) => {
		// Quick looks (the tray, Awake) are never the page it reopens on.
		if (QUICK_LOOKS.includes(page)) return;
		if (page === lastPanelRef.current) return;
		lastPanelRef.current = page;
		setLastPanel(page);
		localStorage.setItem("bloom-notch-last-panel", page);
		invoke("save_setting", { key: "bloom-notch-last-panel", value: page }).catch(console.error);
	};
	rememberPanelRef.current = rememberPanel;

	// The page is remembered the moment it is shown, not only when the notch
	// closes by the pointer leaving: closing any other way (a click elsewhere,
	// the notch hiding, Bloom restarting) used to lose it. Activity views
	// (music, a shelf opened by a drop) are never remembered.
	useEffect(() => {
		if (!isOpen || !rememberPanelEnabled) return;
		const page = asNotchPage(bloomMode);
		if (!page || !pageAvailable(page)) return;
		// A quick look (the tray, Awake) isn't remembered.
		if (peekRef.current?.page === page || QUICK_LOOKS.includes(page)) return;
		rememberPanel(page);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [bloomMode, isOpen, rememberPanelEnabled]);

	// Called by views that take typed input; see releaseNotchHover.
	const setNotchPinned = useCallback((pinned: boolean) => {
		notchPinnedRef.current = pinned;
		if (!pinned && releaseDeferredRef.current) {
			releaseDeferredRef.current = false;
			releaseNotchHover();
		}
		// releaseNotchHover only touches refs and state setters.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	// In peek mode, briefly show the notch when a new track starts or playback
	// resumes. The notch itself never switches views for media; the collapsed
	// pill follows the live-activity rule below.
	useEffect(() => {
		const isNewTrackWhilePlaying = mediaInfo.title !== lastTrackRef.current && isPlaying;
		const justStartedPlaying = isPlaying && !lastPlayingRef.current;

		// Peek notch on media events (play start or track change)
		if (notchMode === "peek" && (isNewTrackWhilePlaying || justStartedPlaying)) {
			triggerEventPeek(3000);
		}

		lastTrackRef.current = mediaInfo.title;
		lastPlayingRef.current = isPlaying;
	}, [isPlaying, mediaInfo.title, notchMode, triggerEventPeek]);

	// Reset bloom mode when calendar setting is disabled
	useEffect(() => {
		if (!settingsCalendarEnabled && bloomMode === "calendar") {
			setBloomMode(isOpen ? openingPanel() : collapsedMode);
		}
	}, [settingsCalendarEnabled, bloomMode, isOpen]);

	// Leave the music view when music is turned off or the player ends its media
	// session: an open notch falls back to the remembered panel.
	useEffect(() => {
		if (bloomMode === "music" && !(settingsMusicModeEnabled && mediaInfo.has_media)) {
			setBloomMode(isOpen ? openingPanel() : collapsedMode);
		}
	}, [settingsMusicModeEnabled, mediaInfo.has_media, bloomMode, isOpen]);

	// The collapsed notch always shows its current live activity: music while a
	// session exists, the timer (with music in its bubble) once one is set, and
	// the clock otherwise. An open notch is left alone.
	useEffect(() => {
		if (isOpen) return;
		if ((bloomMode === "status" || bloomMode === "music") && bloomMode !== collapsedMode) {
			setBloomMode(collapsedMode);
		}
	}, [collapsedMode, bloomMode, isOpen]);

	// Update time
	useEffect(() => {
		const updateTime = () => {
			const now = new Date();
			setTime(
				now.toLocaleTimeString([], {
					hour: "2-digit",
					minute: "2-digit",
					hour12: !timeFormat24h
				})
			);
		};

		updateTime();
		const interval = setInterval(updateTime, 1000);

		return () => {
			clearInterval(interval);
		};
	}, [timeFormat24h]);

	// Battery API
	useEffect(() => {
		let battery: any = null;

		const initBattery = async () => {
			try {
				battery = await (navigator as any).getBattery();

				const updateBattery = () => {
					setBatteryLevel(Math.round(battery.level * 100));
					setIsCharging(battery.charging);
				};

				updateBattery();

				battery.addEventListener("levelchange", updateBattery);
				battery.addEventListener("chargingchange", updateBattery);

				return () => {
					battery.removeEventListener("levelchange", updateBattery);
					battery.removeEventListener("chargingchange", updateBattery);
				};
			} catch (e) {
				// Battery API not supported
			}
		};

		initBattery();
	}, []);

	// Listen for Volume Changes
	useEffect(() => {
		const unlisten = listen<{ volume: number; is_muted: boolean }>("volume-change", (event) => {
			setVolume(event.payload.volume);
			setIsMuted(event.payload.is_muted);
		});
		return () => {
			unlisten.then((fn) => fn());
		};
	}, []);

	// Wi-Fi is a three-state control: Off, on-but-not-connected, Connected.
	// The radio state alone can't tell those apart, so get_wifi_status returns
	// both flags, plus the connected network's name. Returns false so the startup loader knows to retry.
	const refreshWifiStatus = useCallback(async (): Promise<boolean> => {
		try {
			setWifiStatus(await invoke<WifiStatus>("get_wifi_status"));
			return true;
		} catch {
			return false;
		}
	}, []);

	// Seed the Wi-Fi pill at startup. The first call can fail while the WLAN
	// service is still coming up, so retry instead of leaving the pill stuck on
	// its default.
	useEffect(() => {
		let cancelled = false;
		let retryTimer: ReturnType<typeof setTimeout> | undefined;
		const initializeWifiStatus = async (attempt: number) => {
			const loaded = await refreshWifiStatus();
			if (!loaded && !cancelled && attempt < 3) {
				retryTimer = setTimeout(() => void initializeWifiStatus(attempt + 1), (attempt + 1) * 1000);
			}
		};
		void initializeWifiStatus(0);
		return () => {
			cancelled = true;
			if (retryTimer) clearTimeout(retryTimer);
		};
	}, [refreshWifiStatus]);

	// Connected Bluetooth devices for the tile, refreshed whenever the backend
	// reports a device connecting, disconnecting, pairing or being removed.
	useEffect(() => {
		if (!bluetoothEnabled) {
			setBtConnectedNames([]);
			return;
		}
		const refresh = () =>
			invoke<{ name: string; connected: boolean }[]>("bluetooth_list_devices")
				.then((devices) =>
					setBtConnectedNames(devices.filter((d) => d.connected).map((d) => d.name))
				)
				.catch(() => {});
		let debounce: ReturnType<typeof setTimeout> | undefined;
		void refresh();
		const unlisten = listen("bluetooth-changed", () => {
			clearTimeout(debounce);
			debounce = setTimeout(() => void refresh(), 400);
		});
		return () => {
			clearTimeout(debounce);
			unlisten.then((f) => f());
		};
	}, [bluetoothEnabled]);

	// Whether G-Helper is on this PC, for its page in the scroll menu.
	useEffect(() => {
		if (windowLabel !== "main" || !ghelperEnabled) return;
		const check = () =>
			void invoke<{ installed: boolean }>("ghelper_state", { sensors: false })
				.then((state) => setGhelperInstalled(state.installed))
				.catch(() => {});
		check();
		const unlisten = listen("ghelper-changed", check);
		return () => {
			unlisten.then((f) => f());
		};
	}, [windowLabel, ghelperEnabled]);

	// The backend reports connection changes and finished scans as they
	// happen, so the pill follows without waiting for the next poll.
	useEffect(() => {
		let debounce: ReturnType<typeof setTimeout> | undefined;
		const unlisten = listen("wifi-changed", () => {
			clearTimeout(debounce);
			debounce = setTimeout(() => void refreshWifiStatus(), 300);
		});
		return () => {
			clearTimeout(debounce);
			unlisten.then((f) => f());
		};
	}, [refreshWifiStatus]);

	// Load bluetooth/volume/brightness state on mount
	useEffect(() => {
		invoke<boolean>("get_bluetooth_state")
			.then(setBluetoothEnabled)
			.catch(() => {});
		invoke<boolean>("get_battery_saver_state")
			.then(setBatterySaverEnabled)
			.catch(() => {});
		invoke<{ volume: number; is_muted: boolean }>("get_volume_state")
			.then((state) => {
				setVolume(state.volume);
				setIsMuted(state.is_muted);
			})
			.catch(() => {});
		invoke<number>("get_brightness")
			.then(setCurrentBrightness)
			.catch(() => {});

		// Poll battery saver state every 5s (since we can't listen for changes)
		const interval = setInterval(() => {
			invoke<boolean>("get_battery_saver_state")
				.then(setBatterySaverEnabled)
				.catch(() => {});
		}, 5000);
		return () => clearInterval(interval);
	}, []);

	// Refresh Wi-Fi status while the command center is open so changes made
	// outside Bloom (keyboard toggle, Windows quick settings) show up.
	useEffect(() => {
		if (bloomMode !== "command-center") return;
		void refreshWifiStatus();
		const interval = setInterval(() => void refreshWifiStatus(), 5000);
		return () => clearInterval(interval);
	}, [bloomMode, refreshWifiStatus]);

	// Poll system metrics for status widgets: only the ones placed in the
	// notch, and none when no metric widget is placed.
	const metricWidgets = [...statusWidgets.left, ...statusWidgets.right]
		.filter((id) => id === "cpu" || id === "ram" || id === "disk" || id === "net")
		.sort()
		.join(",");
	useEffect(() => {
		if (!metricWidgets) return;
		const shown = new Set(metricWidgets.split(","));
		const fetchMetrics = () => {
			if (shown.has("cpu"))
				invoke<number>("get_cpu_usage")
					.then(setCpuUsage)
					.catch((e) => console.warn("CPU:", e));
			if (shown.has("ram"))
				invoke<number>("get_ram_usage")
					.then(setRamUsage)
					.catch((e) => console.warn("RAM:", e));
			if (shown.has("disk"))
				invoke<number>("get_disk_space")
					.then(setDiskSpace)
					.catch((e) => console.warn("Disk:", e));
			if (shown.has("net"))
				invoke<[number, number]>("get_network_speed")
					.then(([up, down]) => {
						setNetUpSpeed(up);
						setNetDownSpeed(down);
					})
					.catch(() => {});
		};
		fetchMetrics();
		const interval = setInterval(fetchMetrics, 3000);
		return () => clearInterval(interval);
	}, [metricWidgets]);

	// Listen for brightness changes
	useEffect(() => {
		const unlisten = listen<{ brightness: number }>("brightness-change", (event) => {
			setCurrentBrightness(event.payload.brightness);
		});
		return () => {
			unlisten.then((fn) => fn());
		};
	}, []);

	// Native Windows Media Controls - Listen for updates from background worker
	useEffect(() => {
		const unlisten = listen<MediaInfo>("media-update", (event) => {
			const info = event.payload;
			if (!info) return;

			setMediaInfo((prev) => {
				// Find if artwork changed by checking the first element
				const prevArt = prev.artwork?.[0];
				const nextArt = info.artwork?.[0];
				const artChanged = prevArt !== nextArt;

				if (
					prev.title === info.title &&
					prev.artist === info.artist &&
					prev.is_playing === info.is_playing &&
					prev.has_media === info.has_media &&
					!artChanged &&
					prev.position_ms === info.position_ms &&
					prev.duration_ms === info.duration_ms
				) {
					return prev;
				}

				// Update playing state separately for the hook triggers
				setIsPlaying(info.is_playing);

				if (info.artwork && info.artwork.length > 0) {
					const newArt = info.artwork[0];
					setAlbumArtUrl((prev) => {
						if (prev !== newArt) {
							setAlbumArtKey((k) => k + 1);
							return newArt;
						}
						return prev;
					});
				} else {
					setAlbumArtUrl(null);
				}

				return info;
			});
		});

		return () => {
			unlisten.then((fn) => fn());
		};
	}, []);

	// Media controls via Tauri commands
	/* Unused saveAndBroadcast removed to fix TS build error */
	const togglePlayPause = useCallback(async () => {
		try {
			await invoke("media_play_pause");
			setIsPlaying(!isPlaying);
		} catch (e) {
			console.error("Failed to toggle play/pause:", e);
		}
	}, [isPlaying]);

	const skipNext = useCallback(async () => {
		try {
			await invoke("media_next");
		} catch (e) {
			console.error("Failed to skip next:", e);
		}
	}, []);

	const skipPrevious = useCallback(async () => {
		try {
			await invoke("media_previous");
		} catch (e) {
			console.error("Failed to skip previous:", e);
		}
	}, []);

	// Slide-push animation for prev/next buttons
	const prevFront = useAnimation();
	const prevBack = useAnimation();
	const nextFront = useAnimation();
	const nextBack = useAnimation();

	const animatePrev = useCallback(async () => {
		prevFront.set({ x: 0 });
		prevBack.set({ x: 30 });
		prevFront.start({ x: -30, transition: { duration: 0.18, ease: [0.4, 0, 0.2, 1] } });
		await prevBack.start({ x: 0, transition: { duration: 0.18, ease: [0.4, 0, 0.2, 1] } });
		skipPrevious();
	}, [skipPrevious, prevFront, prevBack]);

	const animateNext = useCallback(async () => {
		nextFront.set({ x: 0 });
		nextBack.set({ x: -30 });
		nextFront.start({ x: 30, transition: { duration: 0.18, ease: [0.4, 0, 0.2, 1] } });
		await nextBack.start({ x: 0, transition: { duration: 0.18, ease: [0.4, 0, 0.2, 1] } });
		skipNext();
	}, [skipNext, nextFront, nextBack]);

	const sendVolume = useTrailingThrottle((newVol: number) => {
		invoke("set_volume", { volume: newVol }).catch(() => {});
	}, 50);

	const handleVolumeChange = useCallback(
		(newVol: number) => {
			setVolume(newVol);
			// set_volume unmutes for any non-zero level.
			setIsMuted(newVol === 0);
			sendVolume(newVol);
		},
		[sendVolume]
	);

	// WiFi toggle
	const toggleWifi = useCallback(async () => {
		const previous = wifiStatus;
		const newState = !(previous?.enabled ?? false);
		setWifiStatus({
			enabled: newState,
			connected: newState ? (previous?.connected ?? false) : false,
			ssid: newState ? (previous?.ssid ?? null) : null
		});
		try {
			await invoke("set_wifi_state", { enabled: newState });
			// The radio and association take a moment to settle.
			setTimeout(() => void refreshWifiStatus(), 800);
		} catch (e) {
			setWifiStatus(previous);
			console.error("Failed to toggle WiFi:", e);
		}
	}, [wifiStatus, refreshWifiStatus]);

	// Bluetooth toggle
	const toggleBluetooth = useCallback(async () => {
		const newState = !bluetoothEnabled;
		setBluetoothEnabled(newState);
		try {
			await invoke("set_bluetooth_state", { enabled: newState });
		} catch (e) {
			setBluetoothEnabled(!newState);
			console.error("Failed to toggle Bluetooth:", e);
		}
	}, [bluetoothEnabled]);

	// Battery Saver - opens settings (no public API to toggle without admin)
	const openBatterySaverSettings = useCallback(async () => {
		try {
			await invoke("open_battery_saver_settings");
		} catch (e) {
			console.error("Failed to open Battery Saver settings:", e);
		}
	}, []);

	// Brightness change with throttling
	const sendBrightness = useTrailingThrottle((newVal: number) => {
		invoke("set_brightness", { brightness: newVal }).catch(() => {});
	}, 50);

	const handleBrightnessChange = useCallback(
		(newVal: number) => {
			setCurrentBrightness(newVal);
			sendBrightness(newVal);
		},
		[sendBrightness]
	);

	// Open system tray (unhide taskbar and invoke Win+B)
	const openSettingsWindow = useCallback(async () => {
		try {
			await invoke("open_settings_window");
		} catch (e) {
			console.error("Failed to open settings window:", e);
		}
	}, []);

	// The Wi-Fi tile's view: the networks around in the notch when Windows
	// lists them to Bloom, else Windows' own list (Windows keeps the list
	// behind location access since 24H2, and Bloom doesn't ask for it).
	const openWifiView = useCallback(() => {
		void invoke<boolean>("wifi_lists_nearby")
			.catch(() => true)
			.then((inNotch) => {
				if (inNotch) setBloomMode("wifi");
				else void invoke("open_wifi_settings");
			});
	}, []);

	// Right-click opens the tile's own view, the same as its › button.
	const handleWifiRightClick = useCallback(
		(e: React.MouseEvent) => {
			e.preventDefault();
			e.stopPropagation();
			openWifiView();
		},
		[openWifiView]
	);

	const toggleDockModeSetting = useCallback(
		async (e: React.MouseEvent) => {
			e.stopPropagation();
			const nextMode = dockMode === "fixed" ? "smart" : dockMode === "smart" ? "peek" : "fixed";
			setDockMode(nextMode);
			localStorage.setItem("bloom-dock-mode", nextMode);
			invoke("save_setting", { key: "bloom-dock-mode", value: nextMode }).catch(console.error);
			try {
				await invoke("change_dock_mode", { mode: nextMode });
			} catch (err) {
				console.error("Failed to change dock mode:", err);
			}
		},
		[dockMode]
	);

	const toggleNotchModeSetting = useCallback(
		async (e: React.MouseEvent) => {
			e.stopPropagation();
			const nextMode = notchMode === "fixed" ? "smart" : notchMode === "smart" ? "peek" : "fixed";
			setNotchMode(nextMode);
			localStorage.setItem("bloom-notch-mode", nextMode);
			invoke("save_setting", { key: "bloom-notch-mode", value: nextMode }).catch(console.error);
			try {
				await invoke("change_notch_mode", { mode: nextMode });
			} catch (err) {
				console.error("Failed to change notch mode:", err);
			}
		},
		[notchMode]
	);

	const handleBluetoothRightClick = useCallback((e: React.MouseEvent) => {
		e.preventDefault();
		e.stopPropagation();
		setBloomMode("bluetooth");
	}, []);

	const toggleCalendarMode = (e: React.MouseEvent) => {
		e.stopPropagation();
		if (isTimerFinished) {
			resetTimer();
			return;
		}
		// The time is part of the notch: a click opens it like anywhere else.
		// Once open, it is a shortcut to the calendar.
		if (!isOpen) {
			openNotch(openingPanel());
		} else if (settingsCalendarEnabled) {
			setBloomMode("calendar");
		}
	};

	// Render a status widget by ID
	// The status row's two widget groups get the same width: the wider one's
	// natural width (its widgets with the row's 10 px gap). The narrower one
	// spreads its widgets over that width, so both sides match and the space
	// from each side's inner widget to the clock is the same. The widths are
	// watched, as the row mounts and changes on its own after the notch renders.
	const sideRowEls = useRef<{ left: HTMLDivElement | null; right: HTMLDivElement | null }>({
		left: null,
		right: null
	});
	const [sideNatural, setSideNatural] = useState({ left: 0, right: 0 });
	const sideRowRefs = useMemo(() => {
		const natural = (row: HTMLDivElement | null) => {
			if (!row) return 0;
			const shown = (Array.from(row.children) as HTMLElement[]).filter((k) => k.offsetWidth > 0);
			if (shown.length === 0) return 0;
			// In the row's own pixels, though the notch may be drawn scaled.
			const zoom = row.offsetWidth ? row.getBoundingClientRect().width / row.offsetWidth : 1;
			const width = shown.reduce((sum, k) => sum + k.getBoundingClientRect().width, 0) / (zoom || 1);
			return Math.ceil(width + 10 * (shown.length - 1));
		};
		const measure = () => {
			const next = { left: natural(sideRowEls.current.left), right: natural(sideRowEls.current.right) };
			setSideNatural((prev) => (prev.left === next.left && prev.right === next.right ? prev : next));
		};
		if (typeof ResizeObserver === "undefined") return { left: () => {}, right: () => {} };
		const resize = new ResizeObserver(measure);
		const observeAll = () => {
			resize.disconnect();
			for (const row of [sideRowEls.current.left, sideRowEls.current.right]) {
				if (!row) continue;
				for (const child of Array.from(row.children)) resize.observe(child);
			}
		};
		const children = new MutationObserver(() => {
			observeAll();
			measure();
		});
		const attach = (side: "left" | "right") => (el: HTMLDivElement | null) => {
			sideRowEls.current[side] = el;
			children.disconnect();
			for (const row of [sideRowEls.current.left, sideRowEls.current.right]) {
				if (row) children.observe(row, { childList: true });
			}
			observeAll();
			measure();
		};
		return { left: attach("left"), right: attach("right") };
	}, []);
	const matchedSideWidth = sideNatural.left && sideNatural.right ? Math.max(sideNatural.left, sideNatural.right) : 0;

	// The tray as an item of the status row (the tray widget's "part of the
	// notch" style): opens as a quick look, as the bubble does.
	const renderRowTray = () => (
		<div
			className="passive-feature passive-feature--tray"
			key="tray"
			title={trayOpensOn === "click" ? "System tray: click to open" : "System tray: point at it or click to open"}
			{...pointToOpen(trayHoverRef, "tray", 280, trayOpensOn !== "click")}
			onClick={(e) => {
				e.stopPropagation();
				window.clearTimeout(trayHoverRef.current);
				trayHoverRef.current = 0;
				openPeek("tray");
			}}
		>
			<TrayGlyph size={14} />
			{trayCountShown && notchTray && notchTray.shown.length > 0 && (
				<span className="label">{notchTray.shown.length}</span>
			)}
		</div>
	);

	const renderStatusWidget = (id: string) => {
		switch (id) {
			case "tray":
				return renderRowTray();
			case "weather":
				if (!settingsWeatherEnabled || temperature === null) return null;
				return (
					<div
						className="passive-feature passive-feature--target"
						key="weather"
						title={`${cityName ? `${weatherCondition} — ${cityName}` : weatherCondition}\n${
							weatherOpensOn === "click" ? "Click for the forecast" : "Point at it for today, click for the days ahead"
						}`}
						{...pointToOpen(weatherHoverRef, "weather", 320, weatherOpensOn !== "click")}
						onMouseEnter={() => setWeatherClicked(false)}
						onClick={(e) => {
							e.stopPropagation();
							window.clearTimeout(weatherHoverRef.current);
							weatherHoverRef.current = 0;
							setWeatherClicked(true);
							if (bloomModeRef.current !== "weather") openPeek("weather");
						}}
					>
						<WeatherIcon size={12} strokeWidth={2.2} />
						<span className="label">
							{temperature}°{tempUnit === "fahrenheit" ? "F" : "C"}
						</span>
					</div>
				);
			case "battery":
				return (
					<div className="passive-feature" key="battery">
						<BatteryIcon
							charging={isCharging}
							level={batteryLevel}
							threshold={lowBatteryThreshold}
						/>
						<span className="label">{batteryLevel}%</span>
					</div>
				);
			case "cpu":
				return (
					<div className="passive-feature" key="cpu" title="CPU Usage">
						<Cpu size={12} strokeWidth={2} />
						<span className="label">{cpuUsage}%</span>
					</div>
				);
			case "ram":
				return (
					<div className="passive-feature" key="ram" title="RAM Usage">
						<MemoryStick size={12} strokeWidth={2} />
						<span className="label">{Math.round(ramUsage)}%</span>
					</div>
				);
			case "disk":
				return (
					<div className="passive-feature" key="disk" title="Free Disk Space">
						<HardDrive size={12} strokeWidth={2} />
						<span className="label">{diskSpace}GB</span>
					</div>
				);
			case "awake": {
				// Keep awake (a cup, accent while on) and the sleep timer (a moon):
				// a click turns keep awake on as last set, or off; pointing at it
				// for a moment opens its page.
				const keep = awake.state.keep;
				const timer = shownTimer(awake.state);
				const left = keep
					? keep.until === null
						? "∞"
						: shortLeft(keep.until - awake.now)
					: timer
						? shortLeft(timer.at - awake.now)
						: null;
				return (
					<div
						className={`passive-feature passive-feature--awake${keep ? " is-on" : ""}${timer && !keep ? " is-timer" : ""}`}
						key="awake"
						title={
							"Power Timer\n" +
							(keep ? "Keeping the PC awake: click to stop" : "Click to keep the PC awake") +
							(timer ? `\nTimer: ${timeLeft(timer.at - awake.now)} left` : "") +
							"\nPoint at it for times, the timer and presets"
						}
						{...pointToOpen(awakeHoverRef, "awake", 320)}
						onClick={(e) => {
							e.stopPropagation();
							window.clearTimeout(awakeHoverRef.current);
							awakeHoverRef.current = 0;
							awake.toggle();
						}}
					>
						<Power size={13} strokeWidth={2.5} />
						{left && <span className="label">{left}</span>}
					</div>
				);
			}
			case "net":
				return (
					<div className="passive-feature" key="net" title="Network Speed">
						<ArrowUpDown size={12} strokeWidth={2} />
						<span className="label">
							↑{formatBytes(netUpSpeed)} ↓{formatBytes(netDownSpeed)}
						</span>
					</div>
				);
			default:
				return null;
		}
	};

	const formatBytes = (bytes: number) => {
		if (bytes < 1024) return `${bytes}B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`;
		return `${(bytes / (1024 * 1024)).toFixed(1)}M`;
	};

	// Music mode shows any time we have media info (playing or paused) and music mode setting is enabled
	const isMusicMode = mediaInfo.has_media && bloomMode === "music" && settingsMusicModeEnabled;
	// While music plays the notch at rest is the full player (hovering shows
	// the same), or the player under the status row; "Compact" keeps the small
	// pill, whose artwork opens the player.
	const musicAtRest = isMusicMode && !isOpen && musicRest !== "compact";
	const showMusicPlayer = isMusicMode && (isOpen || musicAtRest);
	const musicBelowWidgets = showMusicPlayer && musicRest === "widgets";
	// A media session remains reachable on hover after its activity fades, or
	// whenever the compact music display is disabled.
	const showMusicOnStatusHover =
		!isOpen && isHovered && bloomMode === "status" && settingsMusicModeEnabled &&
		mediaInfo.has_media && (!musicActivityVisible || !settingsMusicCompactNotch);
	const showCompactMusicIcons = (isMusicMode && !musicBelowWidgets) || showMusicOnStatusHover;
	// Status widgets: on hover, or always when "Only Show Widgets on Hover" is
	// off. A battery or update pulse still takes the collapsed notch while it runs.
	const showStatusWidgets =
		musicBelowWidgets ||
		isHovered ||
		(!widgetsOnHoverOnly && !(showPowerPulse || showLowBatteryPulse || showUpdatePulse));
	// The tray as part of the notch: while the status row shows, it is one of
	// the row's items at its side's end (spaced with the widgets, the notch one
	// widget wider). Otherwise (music, a battery or update pulse, widgets only
	// on hover) it sits past the pill's end, and the notch grows by its width
	// on both ends, so it stays symmetric about the clock either way.
	const trayInRow =
		trayAttached &&
		showTrayBubble &&
		isExpanded &&
		!(showMusicPlayer && !musicBelowWidgets) &&
		!((showPowerPulse || showLowBatteryPulse || showUpdatePulse) && !isHovered) &&
		!showCompactMusicIcons &&
		showStatusWidgets;
	// The widgets that show something: the weather only once there is a
	// reading (a city is picked), so it never leaves an empty space; the tray
	// in the open notch's row always (on every page), and at rest in the row
	// when it is part of the notch (as its own bubble, beside the pill instead).
	const widgetShows = (id: string) =>
		id === "tray"
			? isOpen || trayInRow
			: id !== "weather" || (settingsWeatherEnabled && temperature !== null);
	const shownWidgets = {
		left: statusWidgets.left.filter(widgetShows),
		right: statusWidgets.right.filter(widgetShows)
	};
	const trayReach = trayAttached && showTrayBubble && !trayInRow ? trayBubbleWidth : 0;
	const trayAttachedLeft = trayReach;
	const trayAttachedRight = trayReach;

	// The dock's widgets hide what the notch already shows (their "smart" rule
	// for the desktop): whether the notch is on screen, and what it shows at
	// rest (its clock always; its status widgets unless they wait for a hover).
	const notchShowsKey = JSON.stringify({
		shown: isReady && isVisible && !isHidden,
		kinds: ["clock", ...(widgetsOnHoverOnly ? [] : [...shownWidgets.left, ...shownWidgets.right])]
	});
	useEffect(() => {
		const say = () => void emitTo("dock", "notch-shows", JSON.parse(notchShowsKey)).catch(() => {});
		say();
		// Again now and then, for a dock page that loaded after.
		const timer = window.setInterval(say, 5000);
		return () => window.clearInterval(timer);
	}, [notchShowsKey]);

	// The 24-hour clock is ~16px narrower than the 12-hour one.
	const clock24hTrim = timeFormat24h ? 16 : 0;

	// Calculate width dynamically based on enabled features
	const getDynamicWidth = () => {
		if (isCalendarMode) return 480;
		if (bloomMode === "notes" && notesLayout.editorOpen) return notesEditorSize(scale).width;
		if (bloomMode === "blitzit" && blitzitView === "board") return blitzitBoardSize(scale).width;
		if (bloomMode === "ghelper") return 400;
		// A shelf opened as a quick look reaches over its bubble beside the pill.
		if (bloomMode === "shelf") return Math.max(380, peek?.page === "shelf" ? peek.width : 0);
		if (bloomMode === "notes" || bloomMode === "blitzit") return 380;
		if (bloomMode === "command-center" && isOpen) return 350;
		if (bloomMode === "wifi" || bloomMode === "bluetooth") return 350;
		if (bloomMode === "awake") return 380;
		if (bloomMode === "weather") return 380;
		if (bloomMode === "tray") return Math.max(350, peek?.page === "tray" ? peek.width : 0);
		if (showMusicPlayer) {
			const player = mediaLayout === "compact" ? 300 : 340;
			if (!musicBelowWidgets) return player;
			const totalWidgets = shownWidgets.left.length + shownWidgets.right.length;
			return Math.max(player, Math.min(200 + totalWidgets * 50, 380) - clock24hTrim);
		}
		if (showMusicOnStatusHover) {
			return 170 + (settingsVisualizerEnabled ? 30 : 0);
		}
		if (bloomMode === "status" && showStatusWidgets) {
			const totalWidgets = shownWidgets.left.length + shownWidgets.right.length;
			return Math.min(200 + totalWidgets * 50, 380) - clock24hTrim;
		}
		if (isMusicMode && isOpen) return mediaLayout === "compact" ? 300 : 340;
		if ((showPowerPulse || showLowBatteryPulse || showUpdatePulse) && !isHovered) return 200;

		let w = 140 - clock24hTrim;
		if (isMusicMode) {
			if (settingsVisualizerEnabled && isPlaying) w += 30;
			if (settingsAlbumArtEnabled) w += 30;
		}

		return w;
	};

	// One row of round buttons is part of the control center's base height;
	// each extra row adds a button and the gap above it, and an empty row
	// gives its room back.
	const ccRowCount = Math.ceil(ccButtons.length / CC_PER_ROW);
	const ccPanelHeight = 230 + (ccRowCount === 0 ? -42 : (ccRowCount - 1) * 42);

	const getDynamicHeight = () => {
		if (!isExpanded || !isVisible || isHidden) {
			return isImpacted ? 28.9 : 44.2;
		}
		// Sized to the calendar's week-row count plus the timer's fixed content.
		if (bloomMode === "calendar") return calendarMonthRows >= 6 ? 305 : 273;
		// Shelf expands on mode alone (no hover needed: there is no cursor
		// hover during an OS drag) and is sized to exactly one row of tiles,
		// plus room for the scrollbar once the tiles overflow it.
		if (bloomMode === "shelf") {
			// The LocalSend row below the tiles: its buttons, or the picker.
			if (shelfItems.length === 0) return 130 + (shelfLocalSend ? 28 : 0);
			// The row below the tiles: LocalSend's, or what to do with the
			// picked-out items.
			const actions = shelfLocalSend || shelfSelected.size > 0 ? (sendMode ? 46 : 28) : 0;
			return (shelfOverflowing ? 190 : 176) + actions;
		}
		if (bloomMode === "notes") return 36 + notesPanelHeight(notes, notesLayout, scale);
		if (bloomMode === "blitzit") return 36 + blitzitHeight;
		if (bloomMode === "ghelper") return 36 + ghelperHeight;
		const ccHeight = ccPanelHeight;
		if (bloomMode === "command-center") {
			if (!isOpen) return 36;
			// The keyboard drop-down makes room for itself below its button.
			return kbMenu ? Math.max(ccHeight, 36 + kbMenu.top + kbMenu.height + 12) : ccHeight;
		}
		if (bloomMode === "wifi" || bloomMode === "bluetooth") return 300;
		// Never shorter than the control center it opens from, so the pointer
		// that clicked the tray button is still inside the notch.
		if (bloomMode === "tray") return Math.max(36 + trayHeight, ccHeight);
		if (bloomMode === "awake") return 36 + awakeHeight;
		if (bloomMode === "weather") return 36 + weatherHeight;
		if (bloomMode === "status") return 36;
		if (showMusicPlayer) {
			const hasProgressBar = (mediaInfo.duration_ms ?? 0) > 0;
			let h = mediaLayout === "compact" ? (hasProgressBar ? 132 : 116) : 120;
			if (mediaLayout === "compact") {
				if (compactVolumeExpanded) h += 36;
			}
			// The status row (36 px) sits above it.
			return musicBelowWidgets ? 36 + h : h;
		}
		return 36;
	};

	const isCalendarMode = bloomMode === "calendar";
	// Arrows switch between the two tool panels; wheel/swipe can also open one
	// directly from the collapsed pill or a live activity.
	const showPanelArrows =
		isOpen && scrollModes().includes(bloomMode) && scrollModes().length > 1;

	// Close compact media player expansions when notch is unhovered or mode changes
	useEffect(() => {
		if (mediaLayout === "compact") {
			setCompactVolumeExpanded(false);
		}
	}, [isHovered, mediaLayout, bloomMode]);

	const ccOpen = bloomMode === "command-center" && isOpen;
	const ccToggleIds = ccButtons.filter((id) => ccButtonInfo(id).toggle);
	const ccToggleKey = ccToggleIds.join(",");

	const refreshQuickState = useCallback(() => {
		if (!ccToggleKey) return;
		invoke<Record<string, boolean | null>>("quick_settings_state", { ids: ccToggleKey.split(",") })
			.then((state) =>
				setQuickState({
					"night-light": state.night_light ?? null,
					airplane: state.airplane ?? null,
					hotspot: state.hotspot ?? null,
					"rotation-lock": state.rotation_lock ?? null,
					"live-captions": state.live_captions ?? null
				})
			)
			.catch(console.error);
	}, [ccToggleKey]);

	// Windows can change these on its own, so poll while the panel is open.
	useEffect(() => {
		if (!ccOpen || !ccToggleKey) return;
		refreshQuickState();
		const timer = window.setInterval(refreshQuickState, 2000);
		return () => window.clearInterval(timer);
	}, [ccOpen, ccToggleKey, refreshQuickState]);

	const runQuickSetting = (id: CCButtonId) => {
		invoke("quick_setting_action", { id })
			.catch(console.error)
			.finally(() => {
				window.setTimeout(refreshQuickState, 300);
				window.setTimeout(refreshQuickState, 1500);
			});
	};

	const QUICK_GLYPHS: Partial<Record<CCButtonId, typeof SunMoonGlyph>> = {
		"night-light": SunMoonGlyph,
		airplane: PlaneGlyph,
		hotspot: RadioTowerGlyph,
		"rotation-lock": RotateCcwSquareGlyph,
		"live-captions": CaptionsGlyph,
		project: MonitorUpGlyph,
		cast: CastGlyph,
		"keyboard-layout": KeyboardGlyph,
		accessibility: PersonStandingGlyph,
		"nearby-sharing": Share2Glyph,
		vpn: ShieldGlyph,
		"color-filters": ContrastGlyph
	};

	const renderCCButton = (id: CCButtonId) => {
		switch (id) {
			case "dnd":
				return (
					<button
						key={id}
						className={`cc-circular-btn ${dndActive ? "active" : ""}`}
						onClick={(e) => {
							e.stopPropagation();
							setDndActive((prev) => !prev);
						}}
						title={`Focus / DND: ${dndActive ? "On" : "Off"}`}
					>
						<MoonIcon />
					</button>
				);
			case "energy-saver":
				return (
					<button
						key={id}
						className={`cc-circular-btn ${batterySaverEnabled ? "active" : ""}`}
						onClick={(e) => {
							e.stopPropagation();
							openBatterySaverSettings();
						}}
						title={`Energy Saver: ${batterySaverEnabled ? "On" : "Off"} — Click to open Settings`}
					>
						<BatterySaverIcon />
					</button>
				);
			case "tray":
				return (
					<button
						key={id}
						className="cc-circular-btn"
						onClick={(e) => {
							e.stopPropagation();
							// The tray opens inside the notch; Windows' own tray is one
							// click away from there.
							setBloomMode("tray");
						}}
						title="System Tray"
					>
						<TrayIcon />
					</button>
				);
			case "notifications":
				return (
					<button
						key={id}
						className="cc-circular-btn"
						onClick={(e) => {
							e.stopPropagation();
							invoke("open_notification_center");
						}}
						title="Notification Center"
					>
						<BellIcon />
					</button>
				);
			case "bloom-settings":
				return (
					<button
						key={id}
						className="cc-circular-btn"
						onClick={(e) => {
							e.stopPropagation();
							openSettingsWindow();
						}}
						title="Bloom Settings"
					>
						<SettingsIcon />
					</button>
				);
			case "screen-off":
				return (
					<button
						key={id}
						className="cc-circular-btn"
						onClick={(e) => {
							e.stopPropagation();
							invoke("screen_off_now").catch(console.error);
						}}
						title="Screen Off"
					>
						<MonitorOff size={18} strokeWidth={2.5} />
					</button>
				);
			case "restart-bloom":
				return (
					<button
						key={id}
						className="cc-circular-btn"
						onClick={(e) => {
							e.stopPropagation();
							invoke("restart_bloom");
						}}
						title="Restart Bloom"
					>
						<ReloadIcon />
					</button>
				);
			default: {
				const info = ccButtonInfo(id);
				const Glyph = QUICK_GLYPHS[id] ?? SunMoonGlyph;
				const state = info.toggle ? quickState[id] : undefined;
				return (
					<button
						key={id}
						className={`cc-circular-btn ${state || (id === "keyboard-layout" && kbMenu) ? "active" : ""}`}
						onClick={(e) => {
							e.stopPropagation();
							if (id === "keyboard-layout") {
								const button = e.currentTarget;
								setKbMenu((open) =>
									open ? null : { top: button.offsetTop + button.offsetHeight + 8, height: 120 }
								);
								return;
							}
							runQuickSetting(id);
						}}
						title={
							info.toggle && state !== undefined && state !== null
								? `${info.label}: ${state ? "On" : "Off"}`
								: info.label
						}
					>
						<Glyph size={18} strokeWidth={2.5} />
					</button>
				);
			}
		}
	};

	// The full music player: the expanded music view, also shown at rest
	// while music plays ("While Music Plays" in Settings > Notch), and under
	// the status row when it is put there.
	const musicPlayerContent = (
		<>
			{mediaLayout === "compact" ? (
				<CompactMediaPlayer
					mediaInfo={mediaInfo}
					albumArtUrl={albumArtUrl}
					albumArtKey={albumArtKey}
					isPlaying={isPlaying}
					volume={displayVolume}
					volumeExpanded={compactVolumeExpanded}
					onVolumeExpandedChange={setCompactVolumeExpanded}
					onTogglePlayPause={togglePlayPause}
					onVolumeChange={handleVolumeChange}
					prevFront={prevFront}
					prevBack={prevBack}
					nextFront={nextFront}
					nextBack={nextBack}
					onAnimatePrev={animatePrev}
					onAnimateNext={animateNext}
					onLayoutChange={(layout) => {
						setMediaLayout(layout);
						localStorage.setItem("bloom-media-layout", layout);
						invoke("save_setting", {
							key: "bloom-media-layout",
							value: layout
						}).catch(console.error);
						window.dispatchEvent(
							new CustomEvent("settings-changed", {
								detail: { key: "media-layout", value: layout }
							})
						);
					}}
				/>
			) : (
				<div className="compact-premium-layout">
					<div className="album-art-section">
						<motion.div
							className="premium-album-art"
							whileHover={{ scale: 1.05 }}
							whileTap={{ scale: 0.95 }}
							onClick={(e) => {
								e.stopPropagation();
								setMediaLayout("compact");
								localStorage.setItem("bloom-media-layout", "compact");
								invoke("save_setting", {
									key: "bloom-media-layout",
									value: "compact"
								}).catch(console.error);
								window.dispatchEvent(
									new CustomEvent("settings-changed", {
										detail: { key: "media-layout", value: "compact" }
									})
								);
							}}
							style={{ cursor: "pointer" }}
						>
							<AnimatePresence mode="wait" initial={false}>
								{albumArtUrl ? (
									<motion.img
										key={`art-${albumArtKey}`}
										src={albumArtUrl}
										alt="Art"
										initial={{ rotateY: 90, opacity: 0 }}
										animate={{ rotateY: 0, opacity: 1 }}
										exit={{ rotateY: -90, opacity: 0 }}
										transition={{ duration: 0.3, ease: "easeInOut" }}
										style={{ width: "100%", height: "100%", objectFit: "cover" }}
									/>
								) : (
									<motion.div
										key="placeholder"
										className="art-placeholder-mini"
										initial={{ rotateY: 90, opacity: 0 }}
										animate={{ rotateY: 0, opacity: 1 }}
										exit={{ rotateY: -90, opacity: 0 }}
										transition={{ duration: 0.3, ease: "easeInOut" }}
									>
										<MusicNoteIcon size={32} className="music-placeholder-svg" />
									</motion.div>
								)}
							</AnimatePresence>
						</motion.div>
					</div>

					<div className="metadata-controls-section-middle">
						<div className="track-header-row">
							<div className="track-info-middle">
								<TitleMarquee title={mediaInfo.title} />
								<span className="premium-artist">{mediaInfo.artist}</span>
							</div>
							<div className="header-visualizer-wrap">
								<div className="header-visualizer">
									<Visualizer isPlaying={isPlaying} bars={5} height={18} />
								</div>
								<motion.button
									className="classic-audio-output-btn"
									onClick={(e) => {
										e.stopPropagation();
										invoke("open_sound_settings").catch(() => {});
									}}
									whileTap={{ scale: 0.9 }}
									title="Audio Output"
								>
									<HeadphonesIcon size={20} style={{ opacity: 0.5 }} />
								</motion.button>
							</div>
						</div>

						<div className="controls-row-sleek">
							<motion.button
								className="sleek-btn previous-btn"
								onClick={(e) => {
									e.stopPropagation();
									animatePrev();
								}}
								whileHover={{ scale: 1.2 }}
								whileTap={{ scale: 0.9 }}
								transition={{ type: "spring", stiffness: 400, damping: 25 }}
							>
								<div
									style={{
										position: "relative",
										width: 32,
										height: 16,
										overflow: "hidden"
									}}
								>
									<motion.div
										animate={prevBack}
										style={{
											position: "absolute",
											inset: 0,
											display: "flex",
											alignItems: "center",
											justifyContent: "center"
										}}
									>
										<SkipBackIcon size={32} />
									</motion.div>
									<motion.div
										animate={prevFront}
										style={{
											position: "absolute",
											inset: 0,
											display: "flex",
											alignItems: "center",
											justifyContent: "center"
										}}
									>
										<SkipBackIcon size={32} />
									</motion.div>
								</div>
							</motion.button>

							<motion.button
								className="sleek-btn play-pause-btn-floating"
								onClick={(e) => {
									e.stopPropagation();
									togglePlayPause();
								}}
								whileHover={{ scale: 1.2 }}
								whileTap={{ scale: 0.95 }}
								transition={{ type: "spring", stiffness: 400, damping: 25 }}
							>
								<AnimatePresence mode="wait" initial={false}>
									<motion.div
										key={isPlaying ? "pause" : "play"}
										initial={{ opacity: 0, scale: 0.8 }}
										animate={{ opacity: 1, scale: 1 }}
										exit={{ opacity: 0, scale: 0.8 }}
										transition={{ duration: 0.15 }}
										style={{
											display: "flex",
											alignItems: "center",
											justifyContent: "center"
										}}
									>
										{isPlaying ? <PauseIcon size={26} /> : <PlayIcon size={26} />}
									</motion.div>
								</AnimatePresence>
							</motion.button>

							<motion.button
								className="sleek-btn next-btn"
								onClick={(e) => {
									e.stopPropagation();
									animateNext();
								}}
								whileHover={{ scale: 1.2 }}
								whileTap={{ scale: 0.9 }}
								transition={{ type: "spring", stiffness: 400, damping: 25 }}
							>
								<div
									style={{
										position: "relative",
										width: 32,
										height: 16,
										overflow: "hidden"
									}}
								>
									<motion.div
										animate={nextBack}
										style={{
											position: "absolute",
											inset: 0,
											display: "flex",
											alignItems: "center",
											justifyContent: "center"
										}}
									>
										<SkipForwardIcon size={32} />
									</motion.div>
									<motion.div
										animate={nextFront}
										style={{
											position: "absolute",
											inset: 0,
											display: "flex",
											alignItems: "center",
											justifyContent: "center"
										}}
									>
										<SkipForwardIcon size={32} />
									</motion.div>
								</div>
							</motion.button>
						</div>

						<div className="volume-slider-container">
							<VolumeLowIcon size={12} style={{ opacity: 0.5 }} />
							<div className="slider-track-premium">
								<input
									type="range"
									min="0"
									max="1"
									step="0.01"
									value={displayVolume}
									onChange={(e) => handleVolumeChange(parseFloat(e.target.value))}
									onPointerDown={(e) => e.stopPropagation()}
									onClick={(e) => e.stopPropagation()}
									className="premium-slider"
								/>
								<div
									className="slider-progress-fill"
									style={{ width: `${displayVolume * 100}%` }}
								/>
							</div>
							<VolumeHighIcon size={14} style={{ opacity: 0.5 }} />
						</div>
					</div>
				</div>
			)}
		</>
	);

	return (
		<div className="screen" style={{ overflow: "hidden" }}>
			{/* Screen Corners (Top) */}
			<AnimatePresence>
				{isVisible && settingsCornersEnabled && (
					<>
						<motion.div
							className="screen-corner top-left"
							initial={{ opacity: 0 }}
							animate={{ opacity: 1, filter: "blur(0px)" }}
							exit={{ opacity: 0, filter: "blur(10px)" }}
						/>
						<motion.div
							className="screen-corner top-right"
							initial={{ opacity: 0 }}
							animate={{ opacity: 1, filter: "blur(0px)" }}
							exit={{ opacity: 0, filter: "blur(10px)" }}
						/>
					</>
				)}
			</AnimatePresence>

			<div
				style={{
					zoom: scale,
					width: "100%",
					display: "flex",
					justifyContent: "center",
					position: "relative"
				}}
			>
				<motion.div
					ref={bloomRef}
					className={`bloom ${isHovered ? "expanded" : ""} ${isImpacted ? "is-impacted" : ""} ${isDragHovering ? "drag-hover" : ""}`}
					onMouseEnter={() => setIsNotchHovered(true)}
					onMouseLeave={() => setIsNotchHovered(false)}
					onWheel={handleWheel}
					initial={{
						y: 250,
						width: 30.6,
						height: 44.2,
						borderTopLeftRadius: 18,
						borderTopRightRadius: 18,
						borderBottomLeftRadius: 18,
						borderBottomRightRadius: 18,
						scaleX: 1,
						scaleY: 1,
						opacity: 0
					}}
					animate={{
						y: !isReady ? 250 : isVisible ? (isHidden ? -100 : 0) : -150,
						width: !isReady
							? 34
							: isExpanded && isVisible && !isHidden
								? getDynamicWidth()
								: isImpacted
									? 39.1
									: 30.6,
						height: !isReady ? 34 : getDynamicHeight(),
						opacity: isVisible ? 1 : 0,
						scaleX: 1,
						scaleY: 1,
						borderTopLeftRadius: isImpacted ? 0 : 18,
						borderTopRightRadius: isImpacted ? 0 : 18,
						borderBottomLeftRadius: isCalendarMode ? 28 : 18,
						borderBottomRightRadius: isCalendarMode ? 28 : 18,
						filter: isVisible ? "blur(0px)" : "blur(8px)",
						pointerEvents: isVisible ? "auto" : "none"
					}}
					onClick={(e) => {
						e.stopPropagation();
						// The resting music player is already the view: a click on it
						// (between its buttons) doesn't swap it for a page.
						if (!isOpen && !musicAtRest) openNotch(openingPanel());
					}}
					onHoverStart={() => {
						cancelNotchRelease();
						releaseDeferredRef.current = false;
						cancelHoverIntent();
						// Back within the leave grace: still expanded, nothing to wait for.
						if (isHoveredRef.current) return;
						hoverIntentRef.current = window.setTimeout(() => {
							hoverIntentRef.current = null;
							setIsHovered(true);
							// Hovering the shelf cancels its post-drop auto-close.
							if (bloomModeRef.current === "shelf") clearShelfCollapse();
						}, NOTCH_HOVER_INTENT_MS);
					}}
					onHoverEnd={() => {
						cancelHoverIntent();
						releaseNotchHoverSoon();
					}}
					style={
						{
							originY: 0,
							"--tray-reach-start": `${trayAttachedLeft}px`,
							"--tray-reach-end": `${trayAttachedRight}px`
						} as React.CSSProperties
					}
					transition={{
						width: { type: "spring", stiffness: 400, damping: 31 },
						height: { type: "spring", stiffness: 450, damping: 29 },
						y: { type: "spring", stiffness: 550, damping: 45, mass: 0.8, restDelta: 0.001 },
						opacity: { duration: 0.2 },
						borderTopLeftRadius: { type: "spring", stiffness: 1000, damping: 40 },
						borderTopRightRadius: { type: "spring", stiffness: 1000, damping: 40 },
						borderBottomLeftRadius: { type: "spring", stiffness: 1000, damping: 40 },
						borderBottomRightRadius: { type: "spring", stiffness: 1000, damping: 40 },
						default: { type: "spring", stiffness: 500, damping: 30, mass: 1 }
					}}
				>
					<EdgeSurface edge="top" flares={isImpacted} />
					<AnimatePresence>
						{showMusicPlayer && settingsAmbienceEnabled && albumArtUrl && !isCalendarMode && (
							<motion.div
								className="notch-ambient-glow"
								initial={{ opacity: 0 }}
								animate={{ opacity: 1 }}
								exit={{ opacity: 0 }}
								transition={{ duration: 0.15 }}
							>
								<AnimatePresence mode="wait">
									<motion.img
										key={albumArtUrl}
										src={albumArtUrl}
										alt=""
										draggable={false}
										initial={{ opacity: 0, scale: 1.1 }}
										animate={{ opacity: 1, scale: 1.8 }}
										exit={{ opacity: 0 }}
										transition={{ duration: 0.3 }}
									/>
								</AnimatePresence>
							</motion.div>
						)}
					</AnimatePresence>
					<AnimatePresence mode="wait">
						{isExpanded && (
							<motion.div
								key="bloom-content"
								initial={{ opacity: 0 }}
								animate={{ opacity: 1 }}
								exit={{ opacity: 0 }}
								transition={{ duration: 0.1 }}
								style={{
									width: "100%",
									height: "100%",
									display: "flex",
									flexDirection: "column",
									alignItems: "center",
									position: "relative",
									borderRadius: "inherit"
								}}
							>
								{/* Faster Waiting Transition Area */}
								<AnimatePresence mode="wait">
									{showMusicPlayer && !musicBelowWidgets ? (
										<motion.div
											key="expanded-music"
											className="expanded-music-container"
											initial={{ opacity: 0, scale: 0.98 }}
											animate={{ opacity: 1, scale: 1 }}
											exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.1 } }}
											transition={{ type: "spring", stiffness: 500, damping: 30 }}
										>
											{musicPlayerContent}
										</motion.div>
									) : (
										<motion.div
											key="standard-view-group"
											initial={{ opacity: 0, y: -5 }}
											animate={{ opacity: 1, y: 0 }}
											exit={{ opacity: 0, y: 5, transition: { duration: 0.1 } }}
											transition={{ duration: 0.2 }}
											style={{ width: "100%" }}
										>
											<div className="main-row">
												<AnimatePresence mode="wait">
													{(showPowerPulse || showLowBatteryPulse || showUpdatePulse) &&
													!isHovered ? (
														showUpdatePulse ? (
															<motion.div
																key="update-pulse-view"
																initial={{ opacity: 0, scale: 0.95, filter: "blur(4px)" }}
																animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
																exit={{ opacity: 0, scale: 1.05, filter: "blur(4px)" }}
																className="power-pulse-content"
															>
																<GreenDownArrowIcon />
																<span className="label" style={{ color: "#32D74B" }}>
																	Update Available
																</span>
															</motion.div>
														) : (
															<motion.div
																key="pulse-view"
																initial={{ opacity: 0, scale: 0.95, filter: "blur(4px)" }}
																animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
																exit={{ opacity: 0, scale: 1.05, filter: "blur(4px)" }}
																className="power-pulse-content"
															>
																{updateAvailable && <GreenDownArrowIcon />}
																<BatteryIcon
																	charging={isCharging}
																	level={batteryLevel}
																	threshold={lowBatteryThreshold}
																/>
																<span
																	className="label"
																	style={{ color: showLowBatteryPulse ? "#FF453A" : "inherit" }}
																>
																	{showLowBatteryPulse
																		? "Low Battery"
																		: isCharging
																			? "Charging"
																			: "On Battery"}{" "}
																	• {batteryLevel}%
																</span>
															</motion.div>
														)
													) : (
														<motion.div
															key="standard-view"
															className="main-row-inner"
															initial={{ opacity: 0 }}
															animate={{ opacity: 1 }}
															exit={{ opacity: 0 }}
														>
															{/* Left: music on hover while a paused session remains, otherwise status widgets */}
															<div className="side-content left">
																{showCompactMusicIcons && settingsVisualizerEnabled ? (
																	<AnimatePresence>
																		{settingsVisualizerEnabled && (
																			<motion.div
																				key="visualizer"
																				initial={{ scale: 0.8, opacity: 0 }}
																				animate={{ scale: 1, opacity: 1 }}
																				exit={{ scale: 0.8, opacity: 0 }}
																			>
																				<Visualizer isPlaying={isPlaying} />
																			</motion.div>
																		)}
																	</AnimatePresence>
																) : !showCompactMusicIcons &&
																  showStatusWidgets &&
																  shownWidgets.left.length > 0 ? (
																	<motion.div
																		key="left-widgets"
																		className="passive-features-group"
																		initial={{ opacity: 0 }}
																		animate={{ opacity: 1 }}
																		exit={{ opacity: 0 }}
																		transition={{ duration: 0.2 }}
																	>
																		<div
																			className={`passive-features-row${matchedSideWidth ? " is-matched" : ""}`}
																			ref={sideRowRefs.left}
																			style={matchedSideWidth ? { width: matchedSideWidth } : undefined}
																		>
																			{shownWidgets.left.map(renderStatusWidget)}
																		</div>
																	</motion.div>
																) : null}
															</div>

															{/* Center - Time (always visible) */}
															<div className="time-center">
																<AnimatePresence>
																	{showPanelArrows && (
																		<motion.button
																			key="panel-prev"
																			type="button"
																			className="panel-arrow prev"
																			aria-label="Previous panel"
																			initial={{ opacity: 0, x: 4 }}
																			animate={{ opacity: 1, x: 0 }}
																			exit={{ opacity: 0, x: 4 }}
																			transition={{ duration: 0.15 }}
																			onClick={(e) => {
																				e.stopPropagation();
																				cyclePanel(-1);
																			}}
																		>
																			<ChevronLeft size={12} strokeWidth={2.5} />
																		</motion.button>
																	)}
																</AnimatePresence>
																<div className="time-flip-container" onClick={toggleCalendarMode}>
																	<AnimatePresence initial={false}>
																		{timerSeconds > 0 || isTimerFinished ? (
																			<motion.span
																				key="timer"
																				className={`time compact-timer ${isTimerFinished ? "timer-finished" : ""}`}
																				initial={{ rotateX: -90, opacity: 0 }}
																				animate={{ rotateX: 0, opacity: 1 }}
																				exit={{ rotateX: 90, opacity: 0 }}
																				transition={{ type: "spring", stiffness: 600, damping: 30 }}
																			>
																				{isTimerFinished && (
																					<BellRing
																						size={13}
																						strokeWidth={2.5}
																						className="timer-bell"
																					/>
																				)}
																				{formatTimerTime(timerSeconds)}
																			</motion.span>
																		) : (
																			<motion.span
																				key="clock"
																				className="time"
																				initial={{ rotateX: -90, opacity: 0 }}
																				animate={{ rotateX: 0, opacity: 1 }}
																				exit={{ rotateX: 90, opacity: 0 }}
																				transition={{ type: "spring", stiffness: 600, damping: 30 }}
																			>
																				{time}
																			</motion.span>
																		)}
																	</AnimatePresence>
																</div>
																<AnimatePresence>
																	{showPanelArrows && (
																		<motion.button
																			key="panel-next"
																			type="button"
																			className="panel-arrow next"
																			aria-label="Next panel"
																			initial={{ opacity: 0, x: -4 }}
																			animate={{ opacity: 1, x: 0 }}
																			exit={{ opacity: 0, x: -4 }}
																			transition={{ duration: 0.15 }}
																			onClick={(e) => {
																				e.stopPropagation();
																				cyclePanel(1);
																			}}
																		>
																			<ChevronRight size={12} strokeWidth={2.5} />
																		</motion.button>
																	)}
																</AnimatePresence>
																{updateAvailable && showUpdateIndicator && (
																	<div className="update-dot" />
																)}
															</div>

															{/* Right: album art on a retained music session, otherwise status widgets */}
															<div className="side-content right">
																{showCompactMusicIcons && (settingsAlbumArtEnabled || showMusicOnStatusHover) ? (
																	<AnimatePresence mode="wait">
																		<motion.div
																			key="album-art"
																			className="album-art-glow-wrapper"
																			initial={{ opacity: 0, scale: 0.8 }}
																			animate={{ opacity: 1, scale: 1 }}
																			exit={{ opacity: 0, y: -20, scale: 0.8, filter: "blur(8px)" }}
																			transition={{ duration: 0.12 }}
																		>
																			{settingsAlbumArtEnabled && albumArtUrl && settingsCompactGlowEnabled && (
																				<img
																					src={albumArtUrl}
																					alt=""
																					className="album-art-glow-bg"
																					draggable={false}
																				/>
																			)}
																			<button
																				className={`album-art album-art-activity${!isPlaying ? " paused" : ""}`}
																				aria-label="Open music"
																				onClick={(e) => {
																					e.stopPropagation();
																					openNotch("music");
																				}}
																				onContextMenu={(e) => {
																					e.preventDefault();
																					e.stopPropagation();
																					skipPrevious();
																				}}
																			>
																				<div className="album-art-inner">
																					<AnimatePresence mode="wait" initial={false}>
																						{settingsAlbumArtEnabled && albumArtUrl ? (
																							<motion.img
																								key={`compact-art-${albumArtKey}`}
																								src={albumArtUrl}
																								alt="Art"
																								draggable={false}
																								initial={{ rotateY: 90, opacity: 0 }}
																								animate={{ rotateY: 0, opacity: 1 }}
																								exit={{ rotateY: -90, opacity: 0 }}
																								transition={{ duration: 0.25, ease: "easeInOut" }}
																								style={{
																									width: "100%",
																									height: "100%",
																									objectFit: "cover"
																								}}
																							/>
																						) : (
																							<motion.div
																								key="compact-placeholder"
																								className="album-art-placeholder"
																								initial={{ rotateY: 90, opacity: 0 }}
																								animate={{ rotateY: 0, opacity: 1 }}
																								exit={{ rotateY: -90, opacity: 0 }}
																								transition={{ duration: 0.25, ease: "easeInOut" }}
																							>
																								<MusicNoteIcon className="music-placeholder-svg-small" />
																							</motion.div>
																						)}
																					</AnimatePresence>
																				</div>
																			</button>
																		</motion.div>
																	</AnimatePresence>
																) : !showCompactMusicIcons &&
																  showStatusWidgets &&
																  shownWidgets.right.length > 0 ? (
																	<motion.div
																		key="right-widgets"
																		className="passive-features-group"
																		initial={{ opacity: 0 }}
																		animate={{ opacity: 1 }}
																		exit={{ opacity: 0 }}
																		transition={{ duration: 0.2 }}
																	>
																		<div
																			className={`passive-features-row${matchedSideWidth ? " is-matched" : ""}`}
																			ref={sideRowRefs.right}
																			style={matchedSideWidth ? { width: matchedSideWidth } : undefined}
																		>
																			{shownWidgets.right.map(renderStatusWidget)}
																		</div>
																	</motion.div>
																) : null}
															</div>
														</motion.div>
													)}
												</AnimatePresence>
											</div>
										</motion.div>
									)}
								</AnimatePresence>
								{/* "Under the Widgets": the player hangs below the status row. */}
								<AnimatePresence>
									{showMusicPlayer && musicBelowWidgets && (
										<motion.div
											key="music-below-widgets"
											className="expanded-music-container music-below-widgets"
											initial={{ opacity: 0, y: -6 }}
											animate={{ opacity: 1, y: 0 }}
											exit={{ opacity: 0, y: -6, transition: { duration: 0.1 } }}
											transition={{ type: "spring", stiffness: 500, damping: 30 }}
										>
											{musicPlayerContent}
										</motion.div>
									)}
								</AnimatePresence>

								{/* Wi-Fi networks, opened from the controls panel's Wi-Fi tile */}
								<AnimatePresence>
									{bloomMode === "wifi" && (
										<motion.div
											key="wifi-view"
											initial={{ opacity: 0 }}
											animate={{ opacity: 1 }}
											exit={{ opacity: 0, filter: "blur(4px)", transition: { duration: 0.1 } }}
											transition={{ type: "spring", stiffness: 400, damping: 30 }}
										>
											<WifiPanel
												enabled={wifiEnabled}
												onToggle={toggleWifi}
												onBack={() => setBloomMode("command-center")}
												onPinChange={setNotchPinned}
											/>
										</motion.div>
									)}
								</AnimatePresence>

								{/* Keep awake and the sleep timer, opened from the Awake status widget */}
								<AnimatePresence>
									{bloomMode === "awake" && (
										<motion.div
											key="awake-view"
											className="notch-awake-view"
											initial={{ opacity: 0 }}
											animate={{ opacity: 1 }}
											exit={{ opacity: 0, filter: "blur(4px)", transition: { duration: 0.1 } }}
											transition={{ type: "spring", stiffness: 400, damping: 30 }}
										>
											<AwakePanel awake={awake} onHeightChange={setAwakeHeight} onTyping={setNotchPinned} />
										</motion.div>
									)}
								</AnimatePresence>

								{/* The weather: now, today hour by hour, the days ahead */}
								<AnimatePresence>
									{bloomMode === "weather" && (
										<motion.div
											key="weather-view"
											initial={{ opacity: 0 }}
											animate={{ opacity: 1 }}
											exit={{ opacity: 0, filter: "blur(4px)", transition: { duration: 0.1 } }}
											transition={{ type: "spring", stiffness: 400, damping: 30 }}
										>
											<WeatherPanel
												forecast={weatherForecast}
												temperature={temperature}
												condition={weatherCondition}
												city={cityName}
												unit={tempUnit}
												daysOpen={weatherClicked || weatherOpensOn === "click"}
												onHeightChange={setWeatherHeight}
											/>
										</motion.div>
									)}
								</AnimatePresence>

								{/* System tray, opened from the controls panel's tray button */}
								<AnimatePresence>
									{bloomMode === "tray" && (
										<motion.div
											key="tray-view"
											initial={{ opacity: 0 }}
											animate={{ opacity: 1 }}
											exit={{ opacity: 0, filter: "blur(4px)", transition: { duration: 0.1 } }}
											transition={{ type: "spring", stiffness: 400, damping: 30 }}
										>
											<TrayPanel
												onBack={() => setBloomMode("command-center")}
												onHeightChange={setTrayHeight}
												onPinChange={setNotchPinned}
											/>
										</motion.div>
									)}
								</AnimatePresence>

								{/* Bluetooth devices, opened from the controls panel's Bluetooth tile */}
								<AnimatePresence>
									{bloomMode === "bluetooth" && (
										<motion.div
											key="bluetooth-view"
											initial={{ opacity: 0 }}
											animate={{ opacity: 1 }}
											exit={{ opacity: 0, filter: "blur(4px)", transition: { duration: 0.1 } }}
											transition={{ type: "spring", stiffness: 400, damping: 30 }}
										>
											<BluetoothPanel
												enabled={bluetoothEnabled}
												onToggle={toggleBluetooth}
												onBack={() => setBloomMode("command-center")}
												onPinChange={setNotchPinned}
											/>
										</motion.div>
									)}
								</AnimatePresence>

								{/* Command Center Panel */}
								<AnimatePresence>
									{bloomMode === "command-center" && (
										<motion.div
											className="command-center-content-minimal"
											// With the keyboard drop-down open, the notch grows for it
											// alone: the control center keeps its own layout.
											style={kbMenu ? { height: ccPanelHeight - 36, overflow: "visible" } : undefined}
											onClick={(e) => e.stopPropagation()}
											initial={{ opacity: 0 }}
											animate={{ opacity: 1 }}
											exit={{ opacity: 0, filter: "blur(4px)", transition: { duration: 0.1 } }}
											transition={{ type: "spring", stiffness: 400, damping: 30 }}
										>
											{/* Pills Grid */}
											<div className="cc-pills-grid">
												{/* Wi-Fi Pill */}
												<div
													className={`cc-pill-tile ${wifiEnabled ? "active" : ""}`}
													onClick={(e) => {
														e.stopPropagation();
														toggleWifi();
													}}
													onContextMenu={handleWifiRightClick}
													title="Left-click to toggle, Right-click for networks"
												>
													<div className="cc-pill-icon-wrapper">
														<WifiIcon enabled={wifiEnabled} connected={wifiConnected} />
													</div>
													<div className="cc-pill-info">
														<span className="cc-pill-title">Wi-Fi</span>
														<span className="cc-pill-status">
															{wifiStatus === null
																? "…"
																: !wifiEnabled
																	? "Off"
																	: wifiConnected
																		? (wifiStatus?.ssid ?? "Connected")
																		: "Not connected"}
														</span>
													</div>
													<button
														className="cc-pill-more"
														aria-label="Wi-Fi networks"
														title="Wi-Fi networks"
														onClick={(e) => {
															e.stopPropagation();
															openWifiView();
														}}
													>
														<ChevronRight />
													</button>
												</div>

												{/* Dock Mode Pill */}
												<div
													className={`cc-pill-tile ${dockMode === "fixed" ? "active" : ""}`}
													onClick={toggleDockModeSetting}
													title="Cycle dock mode: Fixed / Smart / Peek"
												>
													<div className="cc-pill-icon-wrapper">
														<DockIcon />
													</div>
													<div className="cc-pill-info">
														<span className="cc-pill-title">Dock Mode</span>
														<span className="cc-pill-status">
															{dockMode === "fixed"
																? "Fixed"
																: dockMode === "smart"
																	? "Smart"
																	: "Peek"}
														</span>
													</div>
												</div>

												{/* Bluetooth Pill */}
												<div
													className={`cc-pill-tile ${bluetoothEnabled ? "active" : ""}`}
													onClick={(e) => {
														e.stopPropagation();
														toggleBluetooth();
													}}
													onContextMenu={handleBluetoothRightClick}
													title="Left-click to toggle, Right-click for devices"
												>
													<div className="cc-pill-icon-wrapper">
														<BluetoothIcon />
													</div>
													<div className="cc-pill-info">
														<span className="cc-pill-title">Bluetooth</span>
														<span className="cc-pill-status">
															{!bluetoothEnabled
																? "Off"
																: btConnectedNames.length === 1
																	? btConnectedNames[0]
																	: btConnectedNames.length > 1
																		? `${btConnectedNames.length} connected`
																		: "On"}
														</span>
													</div>
													<button
														className="cc-pill-more"
														aria-label="Bluetooth devices"
														title="Bluetooth devices"
														onClick={(e) => {
															e.stopPropagation();
															setBloomMode("bluetooth");
														}}
													>
														<ChevronRight />
													</button>
												</div>

												{/* Notch Mode Pill */}
												<div
													className={`cc-pill-tile ${notchMode === "fixed" ? "active" : ""}`}
													onClick={toggleNotchModeSetting}
													title="Cycle notch mode: Fixed / Smart / Peek"
												>
													<div className="cc-pill-icon-wrapper">
														<NotchIcon />
													</div>
													<div className="cc-pill-info">
														<span className="cc-pill-title">Notch Mode</span>
														<span className="cc-pill-status">
															{notchMode === "fixed"
																? "Fixed"
																: notchMode === "smart"
																	? "Smart"
																	: "Peek"}
														</span>
													</div>
												</div>
											</div>

											{/* Circular Actions Row: the buttons chosen in Settings > Notch */}
											{ccButtons.length > 0 && (
												<div
													className="cc-circular-actions-row cc-circular-actions-grid"
													style={{
														gridTemplateColumns: `repeat(${Math.min(ccButtons.length, CC_PER_ROW)}, 32px)`
													}}
												>
													{ccButtons.map(renderCCButton)}
												</div>
											)}
											{kbMenu && (
												<KeyboardLayoutMenu
													top={kbMenu.top}
													// The notch's window is 420 tall at most.
													maxHeight={Math.max(120, 420 - 36 - kbMenu.top - 12)}
													onHeight={(height) =>
														setKbMenu((open) => (open && open.height !== height ? { ...open, height } : open))
													}
													onClose={() => setKbMenu(null)}
												/>
											)}

											{/* Classic Sliders Area */}
											<div className="cc-classic-sliders-area">
												{/* Volume Slider */}
												<div className="cc-classic-slider-row">
													<div className="cc-classic-slider-label">
														<VolumeLowIcon style={{ opacity: 0.5 }} />
														<span>Volume</span>
													</div>
													<div className="cc-classic-slider-track">
														<input
															type="range"
															min="0"
															max="1"
															step="0.01"
															value={displayVolume}
															onChange={(e) => handleVolumeChange(parseFloat(e.target.value))}
															onPointerDown={(e) => e.stopPropagation()}
															onClick={(e) => e.stopPropagation()}
															className="cc-classic-input"
														/>
														<div
															className="cc-classic-fill"
															style={{ width: `${displayVolume * 100}%` }}
														/>
													</div>
													<span className="cc-classic-percentage">
														{Math.round(displayVolume * 100)}%
													</span>
												</div>

												{/* Brightness Slider */}
												<div className="cc-classic-slider-row">
													<div className="cc-classic-slider-label">
														<BrightnessLowIcon />
														<span>Brightness</span>
													</div>
													<div className="cc-classic-slider-track">
														<input
															type="range"
															min="0"
															max="100"
															step="1"
															value={currentBrightness}
															onChange={(e) => handleBrightnessChange(parseInt(e.target.value))}
															onPointerDown={(e) => e.stopPropagation()}
															onClick={(e) => e.stopPropagation()}
															className="cc-classic-input"
														/>
														<div
															className="cc-classic-fill"
															style={{ width: `${currentBrightness}%` }}
														/>
													</div>
													<span className="cc-classic-percentage">{currentBrightness}%</span>
												</div>
											</div>
										</motion.div>
									)}
								</AnimatePresence>

								{/* Calendar & Timer Split View */}
								<AnimatePresence>
									{settingsCalendarEnabled && isCalendarMode && (
										<motion.div
											className="calendar-timer-content split-view"
											onClick={(e) =>
												e.stopPropagation()
											} /* Block mode switches when clicking inside */
											initial={{ opacity: 0 }}
											animate={{ opacity: 1 }}
											exit={{ opacity: 0, filter: "blur(4px)", transition: { duration: 0.1 } }}
											transition={{ type: "spring", stiffness: 400, damping: 30 }}
										>
											<div className="calendar-column">
												<Calendar />
											</div>

											<div className="timer-column">
												<div className={`timer-section-new state-${timerState}`}>
													<div className="timer-main">
														<div className="timer-status">
															{isEditingTimer
																? "Set duration"
																: isTimerFinished
																	? "Time's up"
																	: timerEndTime
																		? `${timerState === "paused" ? "Paused · " : ""}ends ${timerEndTime}`
																		: "Click to edit"}
														</div>

														<div className={`timer-clock-row ${isEditingTimer ? "editing" : ""}`}>
															<div
																className={`timer-clock ${isEditingTimer && !timerEditValid ? "invalid" : ""}`}
																onClick={beginTimerEdit}
																title={isTimerRunning ? undefined : "Click to set a duration"}
															>
																{minuteDigitItems.map(({ digit, key }) => (
																	<RollDigit key={key} value={digit} compact={clockCompact} />
																))}
																<span className="timer-colon">:</span>
																{secondDigitItems.map(({ digit, key }) => (
																	<RollDigit key={key} value={digit} compact={clockCompact} />
																))}
															</div>
															<span className="timer-edit-underline" aria-hidden="true" />
															{isEditingTimer && (
																<input
																	ref={timerInputRef}
																	className="timer-edit-input"
																	type="text"
																	inputMode="numeric"
																	aria-label="Set timer duration"
																	value={formatTimerDigits(timerEditDigits)}
																	onChange={(e) =>
																		setTimerEditDigits(
																			e.target.value.replace(/\D/g, "").slice(0, 5)
																		)
																	}
																	onKeyDown={(e) => {
																		if (e.key === "Enter") commitTimerEdit(true);
																	}}
																	onBlur={() => commitTimerEdit(false)}
																	onWheel={(e) => e.stopPropagation()}
																/>
															)}
														</div>
													</div>

													<div className="timer-controls-row">
														<span className="timer-controls-spacer" aria-hidden="true" />
														<button
															onClick={handlePrimaryTimerAction}
															onMouseDown={(e) => e.preventDefault()}
															className="timer-btn-play"
															title={primaryTimerLabel}
														>
															{isTimerRunning ? (
																<Pause size={14} strokeWidth={2} fill="currentColor" />
															) : (
																<Play size={14} strokeWidth={2} fill="currentColor" />
															)}
															<span>{primaryTimerLabel}</span>
														</button>
														<button
															onClick={resetTimer}
															className="timer-btn-reset"
															disabled={timerSeconds === 0 && !isTimerFinished}
															title="Reset"
														>
															<RotateCcw size={14} strokeWidth={2.5} />
														</button>
													</div>

													<div className="timer-preset-group">
														{[5, 15, 25, 50].map((mins) => (
															<button
																key={mins}
																onClick={() => startTimer(mins * 60)}
																className={`timer-preset-segment ${lastDurationSeconds === mins * 60 && !isTimerFinished ? "active" : ""}`}
															>
																{mins}m
															</button>
														))}
													</div>
												</div>
											</div>
										</motion.div>
									)}
								</AnimatePresence>

								{/* Blitzit: add tasks, start Blitz mode */}
								<AnimatePresence>
									{bloomMode === "blitzit" && (
										<motion.div
											key="blitzit-view"
											initial={{ opacity: 0 }}
											animate={{ opacity: 1 }}
											exit={{ opacity: 0, filter: "blur(4px)", transition: { duration: 0.1 } }}
											transition={{ type: "spring", stiffness: 400, damping: 30 }}
										>
											<BlitzitPanel
												onPinChange={setNotchPinned}
												onHeightChange={setBlitzitHeight}
												onViewChange={setBlitzitView}
												scale={scale}
												onOpenSettings={() =>
													void invoke("open_settings_tab", { tab: "integration-blitzit" })
												}
											/>
										</motion.div>
									)}
								</AnimatePresence>

								{/* G-Helper: modes, GPU, screen, charge limit */}
								<AnimatePresence>
									{bloomMode === "ghelper" && (
										<motion.div
											key="ghelper-view"
											initial={{ opacity: 0 }}
											animate={{ opacity: 1 }}
											exit={{ opacity: 0, filter: "blur(4px)", transition: { duration: 0.1 } }}
											transition={{ type: "spring", stiffness: 400, damping: 30 }}
										>
											<PanelBoundary page="G-Helper">
												<GHelperPanel
													onHeightChange={setGhelperHeight}
													onOpenSettings={() =>
														void invoke("open_settings_tab", { tab: "integrations/ghelper" })
													}
												/>
											</PanelBoundary>
										</motion.div>
									)}
								</AnimatePresence>

								{/* Notes and to-dos */}
								<AnimatePresence>
									{bloomMode === "notes" && (
										<motion.div
											key="notes-view"
											initial={{ opacity: 0 }}
											animate={{ opacity: 1 }}
											exit={{ opacity: 0, filter: "blur(4px)", transition: { duration: 0.1 } }}
											transition={{ type: "spring", stiffness: 400, damping: 30 }}
										>
											<PanelBoundary page="Notes">
												<NotesPanel
													items={notes}
													onChange={saveNotes}
													onPinChange={setNotchPinned}
													onLayoutChange={setNotesLayout}
													active={isOpen}
												/>
											</PanelBoundary>
										</motion.div>
									)}
								</AnimatePresence>

								{/* Shelf Panel */}
								<AnimatePresence>
									{bloomMode === "shelf" && (
										<motion.div
											className={`shelf-content${shelfLocalSend ? " has-actions" : ""}`}
											onClick={(e) => e.stopPropagation()}
											onWheel={handleShelfWheel}
											initial={{ opacity: 0 }}
											animate={{ opacity: 1 }}
											exit={{ opacity: 0, filter: "blur(4px)", transition: { duration: 0.1 } }}
											transition={{ type: "spring", stiffness: 400, damping: 30 }}
										>
											{shelfNotice && <div className="shelf-notice">{shelfNotice}</div>}
											{shelfItems.length === 0 ? (
												<div className="shelf-empty">
													<span>Drop files or selected text here</span>
												</div>
											) : (
												<div
													className={`shelf-items-grid ${shelfOverflowing ? "overflowing" : ""}`}
													ref={shelfGridRef}
												>
													<AnimatePresence mode="popLayout" onExitComplete={measureShelfOverflow}>
														{shelfItems.map((item) => {
															const preview = item.path ? shelfThumbs[item.path] : undefined;
															const thumb = preview?.thumb;
															return (
																<motion.div
																	key={item.id}
																	layout
																	initial={
																		shelfNewIdsRef.current.has(item.id)
																			? { opacity: 0, scale: 0.82 }
																			: false
																	}
																	animate={{ opacity: 1, scale: 1 }}
																	exit={{
																		opacity: 0,
																		scale: 0.82,
																		transition: { duration: 0.16, ease: "easeOut" }
																	}}
																	transition={{
																		type: "spring",
																		stiffness: 520,
																		damping: 38,
																		mass: 0.7
																	}}
																	className={`shelf-tile ${item.type === "text" || (!thumb && preview?.text) ? "is-text" : ""}${sendMode ? " is-picking" : ""}${picked.has(item.id) ? " is-picked" : ""}${!sendMode && shelfSelected.has(item.id) ? " is-selected" : ""}${!sendMode && shelfSelected.size > 0 ? " is-selecting" : ""}`}
																	title={`${
																		item.type === "text" ? item.text?.slice(0, 1000) : item.path
																	}\n\nClick to select, double-click to ${item.type === "text" ? "copy" : "open"}`}
																	onPointerDown={(e) => handleShelfPointerDown(e, item)}
																	onPointerMove={(e) => handleShelfPointerMove(e, item)}
																	onClick={(e) => handleShelfTileClick(e, item)}
																	onDoubleClick={(e) => handleShelfTileDoubleClick(e, item)}
																>
																	<div className="shelf-tile-preview">
																		{item.type === "text" ? (
																			<div className="shelf-tile-text">
																				<Type
																					size={11}
																					strokeWidth={2}
																					className="shelf-tile-text-icon"
																				/>
																				<span className="shelf-tile-text-body">{item.text}</span>
																			</div>
																		) : !thumb && preview?.text ? (
																			// A document or text file: its opening text,
																			// marked with its type's icon.
																			<div className="shelf-tile-text">
																				<ShelfTypeIcon
																					name={item.name}
																					folder={false}
																					size={11}
																					className="shelf-tile-text-icon"
																				/>
																				<span className="shelf-tile-text-body">{preview.text}</span>
																			</div>
																		) : (
																			<>
																				<div className="shelf-tile-placeholder">
																					{preview && !thumb ? (
																						<ShelfTypeIcon
																							name={item.name}
																							folder={preview.folder}
																						/>
																					) : null}
																				</div>
																				{thumb ? (
																					<img src={thumb} alt="" draggable={false} />
																				) : null}
																			</>
																		)}
																	</div>
																	<span className="shelf-tile-name">
																		{item.type === "text"
																			? `Text · ${item.text?.length ?? 0} chars`
																			: item.name}
																	</span>
																	{sendMode && (
																		<span className="shelf-tile-pick" aria-hidden="true">
																			{picked.has(item.id) && <Check size={11} strokeWidth={3} />}
																		</span>
																	)}
																	{!sendMode && (
																		<button
																			type="button"
																			className="shelf-tile-check"
																			title={shelfSelected.has(item.id) ? "Unselect" : "Select (or click the file; Shift+click for a range)"}
																			onPointerDown={(e) => e.stopPropagation()}
																			onClick={(e) => {
																				e.stopPropagation();
																				selectShelf(item, e);
																			}}
																		>
																			{shelfSelected.has(item.id) && <Check size={10} strokeWidth={3.2} />}
																		</button>
																	)}
																	<button
																		className="shelf-tile-remove"
																		title="Remove from shelf"
																		onClick={(e) => {
																			e.stopPropagation();
																			removeShelfItem(item.id);
																		}}
																	>
																		<X size={11} strokeWidth={2.5} />
																	</button>
																</motion.div>
															);
														})}
													</AnimatePresence>
												</div>
											)}
											{!sendMode && shelfSelected.size > 0 ? (
												<div className="shelf-actions shelf-select-bar">
													<span className="shelf-select-count">{shelfSelected.size} selected</span>
													<div className="shelf-select-buttons">
														{shelfSelected.size < shelfItems.length && (
															<button
																type="button"
																className="shelf-action"
																onClick={(e) => {
																	e.stopPropagation();
																	setShelfSelected(new Set(shelfItems.map((i) => i.id)));
																}}
															>
																All
															</button>
														)}
														<button
															type="button"
															className="shelf-action"
															title="Open the selected files (text is copied)"
															onClick={(e) => {
																e.stopPropagation();
																shelfPicked.forEach(openShelfItem);
															}}
														>
															<ExternalLink size={11} strokeWidth={2.4} />
															Open
														</button>
														{shelfLocalSend && (
															<button
																type="button"
																className="shelf-action"
																title="Send the selected with LocalSend"
																onClick={(e) => {
																	e.stopPropagation();
																	setPicked(new Set(shelfSelected));
																	clearShelfSelection();
																	setSendMode(true);
																}}
															>
																<Send size={11} strokeWidth={2.4} />
																Send
															</button>
														)}
														<button
															type="button"
															className="shelf-action shelf-action--danger"
															title="Remove the selected from the shelf (Delete)"
															onClick={(e) => {
																e.stopPropagation();
																removeShelfSelected();
															}}
														>
															<Trash2 size={11} strokeWidth={2.4} />
															Remove
														</button>
														<button
															type="button"
															className="shelf-action shelf-action--icon"
															title="Clear the selection (Esc)"
															onClick={(e) => {
																e.stopPropagation();
																clearShelfSelection();
															}}
														>
															<X size={11} strokeWidth={2.6} />
														</button>
													</div>
												</div>
											) : shelfLocalSend &&
												(sendMode && shelfItems.length > 0 ? (
													<LocalSendBar
														picked={picked.size}
														devices={localSend.devices}
														looking={localSend.looking}
														progress={localSend.progress}
														error={localSend.error}
														onSend={sendTo}
														onRetry={localSend.find}
														onCancel={localSend.cancel}
														onClose={closeSendMode}
													/>
												) : (
													<div className="shelf-actions">
														<LocalSendReceiveButton receive={localSendReceive} />
														{shelfItems.length > 0 && (
															<button
																type="button"
																className="shelf-action"
																title="Send files from the shelf to a nearby device with LocalSend"
																onClick={(e) => {
																	e.stopPropagation();
																	setSendMode(true);
																}}
															>
																<Send size={11} strokeWidth={2.4} />
																Send
															</button>
														)}
													</div>
												))}
										</motion.div>
									)}
								</AnimatePresence>
							</motion.div>
						)}
					</AnimatePresence>
				</motion.div>
				{/* The shelf's items, as a bubble on the left of the collapsed pill */}
				<AnimatePresence onExitComplete={() => reportNotchRect.current()}>
					{showShelfBubble && (
						<motion.button
							key="shelf-bubble"
							ref={shelfBubbleRef}
							type="button"
							className={`activity-bubble shelf-bubble ${isHovered ? "expanded" : ""}`}
							aria-label={`Open shelf: ${shelfItems.length} item${shelfItems.length === 1 ? "" : "s"}`}
							// Anchored at the pill's centre, offset past its left edge.
							style={{ right: "50%" }}
							initial={{ opacity: 0, scale: 0.4, x: 28, marginRight: getDynamicWidth() / 2 + 8 + trayAttachedLeft }}
							animate={{ opacity: 1, scale: 1, x: 0, marginRight: getDynamicWidth() / 2 + 8 + trayAttachedLeft }}
							exit={{ opacity: 0, scale: 0.4, x: 28 }}
							transition={{
								type: "spring",
								stiffness: 400,
								damping: 31,
								opacity: { duration: 0.15 }
							}}
							onAnimationComplete={() => reportNotchRect.current()}
							title={shelfOpensOn === "hover" ? "Shelf: point at it or click to open" : "Shelf: click to open"}
							{...pointToOpen(shelfHoverRef, "shelf", 280, shelfOpensOn === "hover")}
							onClick={(e) => {
								e.stopPropagation();
								window.clearTimeout(shelfHoverRef.current);
								shelfHoverRef.current = 0;
								if (shelfOpensOn === "hover") {
									// As the tray: a quick look that closes when the pointer leaves.
									openPeek("shelf", e.currentTarget);
									return;
								}
								setIsHovered(true);
								openNotch("shelf");
							}}
						>
							<Inbox size={12} strokeWidth={2.4} />
							<span>{shelfItems.length}</span>
						</motion.button>
					)}
				</AnimatePresence>
				{/* The tray, as a bubble beside the collapsed pill: on the left past the
				    shelf's, or on the right past the music and Bluetooth bubbles */}
				<AnimatePresence onExitComplete={() => reportNotchRect.current()}>
					{showTrayBubble && !trayInRow && (
						<motion.button
							key="tray-bubble"
							ref={trayBubbleRef}
							type="button"
							className={`activity-bubble tray-bubble ${
								trayAttached ? `is-attached ${trayBubbleRight ? "is-end" : "is-start"}` : isImpacted ? "is-edge" : ""
							} ${isHovered ? "expanded" : ""}`}
							aria-label="System tray"
							title={trayOpensOn === "click" ? "System tray: click to open" : "System tray: point at it or click to open"}
							style={trayBubbleRight ? { left: "50%" } : { right: "50%" }}
							initial={
								trayAttached
									? { opacity: 0, ...trayAttachedPlace() }
									: { opacity: 0, scale: 0.4, x: trayBubbleRight ? -28 : 28, ...trayBubbleOffset() }
							}
							animate={
								trayAttached
									? { opacity: 1, ...trayAttachedPlace() }
									: { opacity: 1, scale: 1, x: 0, ...trayBubbleOffset() }
							}
							exit={trayAttached ? { opacity: 0 } : { opacity: 0, scale: 0.4, x: trayBubbleRight ? -28 : 28 }}
							transition={{
								type: "spring",
								stiffness: 400,
								damping: 31,
								opacity: { duration: 0.15 }
							}}
							onAnimationComplete={() => reportNotchRect.current()}
							{...pointToOpen(trayHoverRef, "tray", 280, trayOpensOn !== "click")}
							onClick={(e) => {
								e.stopPropagation();
								window.clearTimeout(trayHoverRef.current);
								trayHoverRef.current = 0;
								openPeek("tray", e.currentTarget);
							}}
						>
							{!trayAttached && isImpacted && <EdgeSurface edge="top" flares />}
							<TrayGlyph size={trayAttached ? 14 : 12} />
							{trayCountShown && notchTray && notchTray.shown.length > 0 && (
								<span>{notchTray.shown.length}</span>
							)}
						</motion.button>
					)}
				</AnimatePresence>
				{/* Music in its own bubble while a timer holds the collapsed pill */}
				<AnimatePresence onExitComplete={() => reportNotchRect.current()}>
					{showMusicBubble && (
						<motion.button
							key="music-bubble"
							ref={musicBubbleRef}
							type="button"
							className={`activity-bubble ${isHovered ? "expanded" : ""}`}
							aria-label={mediaInfo.title ? `Open music: ${mediaInfo.title}` : "Open music"}
							// Anchored at the pill's centre, offset past its right edge.
							style={{ left: "50%" }}
							initial={{ opacity: 0, scale: 0.4, x: -28, marginLeft: getDynamicWidth() / 2 + 8 + trayAttachedRight }}
							animate={{ opacity: 1, scale: 1, x: 0, marginLeft: getDynamicWidth() / 2 + 8 + trayAttachedRight }}
							exit={{ opacity: 0, scale: 0.4, x: -28 }}
							transition={{
								type: "spring",
								stiffness: 400,
								damping: 31,
								opacity: { duration: 0.15 }
							}}
							onAnimationComplete={() => reportNotchRect.current()}
							onClick={(e) => {
								e.stopPropagation();
								setIsHovered(true);
								openNotch("music");
							}}
						>
							{settingsAlbumArtEnabled && albumArtUrl ? (
								<img src={albumArtUrl} alt="" draggable={false} />
							) : (
								<Music size={14} strokeWidth={2.2} />
							)}
						</motion.button>
					)}
				</AnimatePresence>
				{/* Connected Bluetooth devices and their batteries */}
				<AnimatePresence onExitComplete={() => reportNotchRect.current()}>
					{showBtBubble && (
						<motion.button
							key="bt-bubble"
							ref={btBubbleRef}
							type="button"
							className={`activity-bubble bt-bubble ${isHovered ? "expanded" : ""}`}
							aria-label={`Bluetooth: ${btConnected
								.map((d) => (d.battery !== null ? `${d.name} ${d.battery}%` : d.name))
								.join(", ")}`}
							title={btConnected
								.map(
									(d) =>
										`${d.name}${d.battery !== null ? `: ${d.battery}%` : ""}${d.charging ? " (charging)" : ""}`
								)
								.join("\n")}
							// Past the pill's right edge, after the music bubble when it shows.
							style={{ left: "50%" }}
							initial={{
								opacity: 0,
								scale: 0.4,
								x: -28,
								marginLeft: getDynamicWidth() / 2 + 8 + trayAttachedRight + (showMusicBubble ? 42 : 0)
							}}
							animate={{
								opacity: 1,
								scale: 1,
								x: 0,
								marginLeft: getDynamicWidth() / 2 + 8 + trayAttachedRight + (showMusicBubble ? 42 : 0)
							}}
							exit={{ opacity: 0, scale: 0.4, x: -28 }}
							transition={{
								type: "spring",
								stiffness: 400,
								damping: 31,
								opacity: { duration: 0.15 }
							}}
							onAnimationComplete={() => reportNotchRect.current()}
							onClick={(e) => {
								e.stopPropagation();
								setIsHovered(true);
								openNotch("bluetooth");
							}}
						>
							<Bluetooth size={12} strokeWidth={2.4} className="bt-bubble-mark" />
							{btConnected.slice(0, 3).map((d) => (
								<span key={d.id} className="bt-bubble-device">
									<DeviceKindIcon kind={d.kind} size={13} strokeWidth={2.2} />
									<MiniBattery level={d.battery} charging={d.charging} low={btLowLevel} />
								</span>
							))}
						</motion.button>
					)}
				</AnimatePresence>
			</div>
		</div>
	);
}

function Calendar() {
	const [date] = useState(new Date());

	const daysInMonth = (year: number, month: number) => new Date(year, month + 1, 0).getDate();
	const firstDayOfMonth = (year: number, month: number) => new Date(year, month, 1).getDay();

	const currentMonth = date.getMonth();
	const currentYear = date.getFullYear();
	const monthName = date.toLocaleString("default", { month: "long" });

	const totalDays = daysInMonth(currentYear, currentMonth);
	const startDay = firstDayOfMonth(currentYear, currentMonth);
	const days = [];

	// Padding for start of month
	for (let i = 0; i < startDay; i++) {
		days.push(<div key={`empty-${i}`} className="calendar-day empty" />);
	}

	// Actual days
	const today = new Date().getDate();
	const isCurrentMonth =
		new Date().getMonth() === currentMonth && new Date().getFullYear() === currentYear;

	for (let i = 1; i <= totalDays; i++) {
		days.push(
			<div key={i} className={`calendar-day ${isCurrentMonth && i === today ? "today" : ""}`}>
				{i}
			</div>
		);
	}

	return (
		<div className="calendar-container">
			<div className="calendar-header">
				<span className="month-year">
					{monthName} {currentYear}
				</span>
				<span className="week-number">Week {isoWeek(date)}</span>
			</div>
			<div className="calendar-grid">
				{["S", "M", "T", "W", "T", "F", "S"].map((d, i) => (
					<div key={`${d}-${i}`} className="day-name">
						{d}
					</div>
				))}
				{days}
			</div>
		</div>
	);
}

function BluetoothIcon() {
	return (
		<svg
			width="18"
			height="18"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2.5"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d="M6.5 6.5l11 11L12 23V1l5.5 5.5-11 11" />
		</svg>
	);
}

function SettingsIcon() {
	return (
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2.5"
			strokeLinecap="round"
			strokeLinejoin="round"
			style={{ opacity: 0.9 }}
		>
			<circle cx="12" cy="12" r="3" />
			<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
		</svg>
	);
}

function BrightnessLowIcon() {
	return (
		<svg
			width="12"
			height="12"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			style={{ opacity: 0.5 }}
		>
			<circle cx="12" cy="12" r="5" fill="currentColor" />
		</svg>
	);
}

function MoonIcon() {
	return (
		<svg
			width="18"
			height="18"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2.5"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
		</svg>
	);
}

function DockIcon() {
	return (
		<svg
			width="18"
			height="18"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2.5"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<rect x="2" y="14" width="20" height="8" rx="2" />
			<line x1="6" y1="18" x2="6.01" y2="18" strokeWidth="3.5" strokeLinecap="round" />
			<line x1="10" y1="18" x2="10.01" y2="18" strokeWidth="3.5" strokeLinecap="round" />
			<line x1="14" y1="18" x2="14.01" y2="18" strokeWidth="3.5" strokeLinecap="round" />
			<line x1="18" y1="18" x2="18.01" y2="18" strokeWidth="3.5" strokeLinecap="round" />
		</svg>
	);
}

function NotchIcon() {
	return (
		<svg
			width="18"
			height="18"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2.5"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d="M4 3h16a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" />
			<path d="M9 9v4a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2V9" />
		</svg>
	);
}

function BellIcon() {
	return (
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2.5"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9z" />
			<path d="M13.73 21a2 2 0 0 1-3.46 0" />
		</svg>
	);
}

function ReloadIcon() {
	return (
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2.5"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67" />
		</svg>
	);
}

function BatterySaverIcon() {
	return (
		<svg
			width="18"
			height="18"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2.5"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<rect x="2" y="7" width="16" height="10" rx="2" />
			<path d="M22 11v2" />
			<path d="M6 12h4l2-3v6l-2-3H6" />
		</svg>
	);
}

export default App;
