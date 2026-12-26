import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useStoredString } from "./settings/useStoredSetting";

/**
 * Keep awake and the sleep timer (src-tauri/src/awake.rs), for the notch's and
 * the dock's Awake widgets and their panel: the live state, what to do with
 * it, and the presets (Bloom's own and the ones made in the panel, named,
 * kept in `bloom-awake-presets`).
 */

export type TimerAction = "sleep" | "shutdown" | "restart" | "lock" | "screen";

export interface AwakeKeep {
	/** Until when (ms since 1970); null: until turned off. */
	until: number | null;
	/** The screen kept on too. */
	display: boolean;
	label: string | null;
	started: number;
}

export interface AwakeTimer {
	at: number;
	action: TimerAction;
	label: string | null;
	started: number;
}

/** A shut down or restart Windows is counting down to (its 1-minute warning). */
export interface AwakeCountdown {
	at: number;
	action: TimerAction;
}

export interface AwakeState {
	keep: AwakeKeep | null;
	timer: AwakeTimer | null;
	countdown?: AwakeCountdown | null;
}

/**
 * The sleep timer to show: the one waiting, or Windows' last-minute countdown
 * to a shut down or restart once it ran out.
 */
export function shownTimer(state: AwakeState): AwakeTimer | null {
	if (state.timer) return state.timer;
	const c = state.countdown;
	return c ? { at: c.at, action: c.action, label: null, started: c.at - 60_000 } : null;
}

export interface AwakePreset {
	id: string;
	name: string;
	/** Keep awake, or a sleep timer. */
	kind: "keep" | "timer";
	/** How long; null (keep awake only): until turned off. */
	minutes: number | null;
	/** Keep awake: the screen too. */
	display?: boolean;
	/** Sleep timer: what then. */
	action?: TimerAction;
}

export const PRESETS_KEY = "bloom-awake-presets";
/** The last keep-awake set, for a click on a widget (minutes, screen). */
export const LAST_KEEP_KEY = "bloom-awake-last";
/** The sleep timer's action last chosen in the panel: what it opens on. */
export const LAST_ACTION_KEY = "bloom-awake-last-action";

export const ACTIONS: { id: TimerAction; label: string; verb: string }[] = [
	{ id: "sleep", label: "Sleep", verb: "Sleeps" },
	{ id: "shutdown", label: "Shut down", verb: "Shuts down" },
	{ id: "restart", label: "Restart", verb: "Restarts" },
	{ id: "lock", label: "Lock", verb: "Locks" },
	{ id: "screen", label: "Screen off", verb: "Screen off" }
];

export const KEEP_DURATIONS: (number | null)[] = [null, 30, 60, 120, 240];
export const TIMER_DURATIONS: number[] = [15, 30, 45, 60, 90, 120];

export const DEFAULT_PRESETS: AwakePreset[] = [
	{ id: "presentation", name: "Presentation", kind: "keep", minutes: null, display: true },
	{ id: "download", name: "Big download", kind: "keep", minutes: 240, display: false },
	{ id: "movie", name: "Movie night", kind: "timer", minutes: 120, action: "sleep" },
	{ id: "music", name: "Music, screen off", kind: "timer", minutes: 1, action: "screen" },
	{ id: "away", name: "Step away", kind: "timer", minutes: 5, action: "lock" },
	{ id: "night", name: "Shut down tonight", kind: "timer", minutes: 60, action: "shutdown" }
];

/** "∞", "45 min", "1 h", "1 h 30", "2 d". */
export function durationLabel(minutes: number | null): string {
	if (minutes === null) return "∞";
	if (minutes < 60) return `${minutes} min`;
	if (minutes >= 24 * 60 && minutes % (24 * 60) === 0) return `${minutes / (24 * 60)} d`;
	const h = Math.floor(minutes / 60);
	const m = minutes % 60;
	return m ? `${h} h ${m}` : `${h} h`;
}

/** Time left as "1:23:05" or "23:05" (a countdown). */
export function timeLeft(ms: number): string {
	const total = Math.max(0, Math.ceil(ms / 1000));
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	const two = (n: number) => String(n).padStart(2, "0");
	return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** Time left short, for a widget: "1:23" (h:mm) or "23m". */
export function shortLeft(ms: number): string {
	const minutes = Math.max(0, Math.ceil(ms / 60000));
	if (minutes >= 60) return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
	return `${minutes}m`;
}

export function parsePresets(raw: string): AwakePreset[] {
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return DEFAULT_PRESETS;
		return parsed.filter(
			(p): p is AwakePreset =>
				!!p &&
				typeof p.id === "string" &&
				typeof p.name === "string" &&
				(p.kind === "keep" || p.kind === "timer")
		);
	} catch {
		return DEFAULT_PRESETS;
	}
}

/** The presets, and a way to change them (kept in settings). */
export function useAwakePresets(): [AwakePreset[], (next: AwakePreset[]) => void] {
	const [raw, setRaw] = useStoredString(PRESETS_KEY, JSON.stringify(DEFAULT_PRESETS));
	const presets = useMemo(() => parsePresets(raw), [raw]);
	const set = useCallback((next: AwakePreset[]) => setRaw(JSON.stringify(next)), [setRaw]);
	return [presets, set];
}

export interface Awake {
	state: AwakeState;
	/** Now, ticking every second while anything runs. */
	now: number;
	keep: (minutes: number | null, display: boolean, label?: string | null) => void;
	stop: () => void;
	timer: (minutes: number, action: TimerAction, label?: string | null) => void;
	cancelTimer: () => void;
	/** A widget's click: keep awake as last set, or stop. */
	toggle: () => void;
	apply: (preset: AwakePreset) => void;
}

/** Keep awake and the sleep timer, live (only while `on`). */
export function useAwake(on = true): Awake {
	const [state, setState] = useState<AwakeState>({ keep: null, timer: null });
	const [now, setNow] = useState(() => Date.now());
	const [lastRaw, setLastRaw] = useStoredString(LAST_KEEP_KEY, JSON.stringify({ minutes: null, display: true }));
	useEffect(() => {
		if (!on) return;
		let alive = true;
		void invoke<AwakeState>("awake_state")
			.then((s) => alive && s && setState(s))
			.catch(() => {});
		const off = listen<AwakeState>("awake-changed", (e) => setState(e.payload));
		return () => {
			alive = false;
			void off.then((f) => f());
		};
	}, [on]);
	const running = !!(state.keep?.until || state.timer || state.countdown);
	useEffect(() => {
		if (!on || !running) return;
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [on, running]);
	const keep = useCallback(
		(minutes: number | null, display: boolean, label: string | null = null) => {
			setLastRaw(JSON.stringify({ minutes, display }));
			void invoke<AwakeState>("awake_keep", { minutes, display, label })
				.then(setState)
				.catch(() => {});
		},
		[setLastRaw]
	);
	const stop = useCallback(() => {
		void invoke<AwakeState>("awake_stop").then(setState).catch(() => {});
	}, []);
	const timer = useCallback((minutes: number, action: TimerAction, label: string | null = null) => {
		void invoke<AwakeState>("sleep_timer", { minutes, action, label })
			.then(setState)
			.catch(() => {});
	}, []);
	const cancelTimer = useCallback(() => {
		void invoke<AwakeState>("sleep_timer_cancel").then(setState).catch(() => {});
	}, []);
	const toggle = useCallback(() => {
		if (state.keep) {
			stop();
			return;
		}
		let last = { minutes: null as number | null, display: true };
		try {
			last = { ...last, ...JSON.parse(lastRaw) };
		} catch {
			// The default.
		}
		keep(last.minutes, last.display);
	}, [state.keep, lastRaw, keep, stop]);
	const apply = useCallback(
		(preset: AwakePreset) => {
			if (preset.kind === "keep") keep(preset.minutes, preset.display ?? true, preset.name);
			else timer(preset.minutes ?? 30, preset.action ?? "sleep", preset.name);
		},
		[keep, timer]
	);
	return { state, now, keep, stop, timer, cancelTimer, toggle, apply };
}
