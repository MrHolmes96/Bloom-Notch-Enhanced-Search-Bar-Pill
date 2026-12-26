import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, Minus, Pencil, Plus, Power, Timer, X } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
	ACTIONS,
	KEEP_DURATIONS,
	LAST_ACTION_KEY,
	TIMER_DURATIONS,
	durationLabel,
	timeLeft,
	useAwakePresets,
	type Awake,
	type AwakePreset,
	type TimerAction
} from "../awake";
import { useStoredString } from "../settings/useStoredSetting";
import "./AwakePanel.css";

/**
 * The Power Timer, as the notch's page and the dock's widget show it: keep
 * the PC awake (until turned off or for a while, the screen too or not), the
 * timer (sleep, shut down, restart, lock or screen off after a while) and
 * the presets, Bloom's own and named ones made here. A custom time is set
 * with − and + (no typing, which the dock's pop-up can't take).
 */

/** The next step up or down from `minutes`: 5 min under an hour, 15 under
 * three, 30 under twelve, then an hour. */
function stepMinutes(minutes: number, dir: 1 | -1) {
	const step = (m: number) => (m < 60 ? 5 : m < 180 ? 15 : m < 720 ? 30 : 60);
	const next = dir > 0 ? minutes + step(minutes) : minutes - step(minutes - 1);
	return Math.min(7 * 24 * 60, Math.max(5, next));
}

function Stepper({
	minutes,
	onChange,
	onStart,
	label
}: {
	minutes: number;
	onChange: (minutes: number) => void;
	onStart: () => void;
	label: string;
}) {
	return (
		<div className="awake-stepper">
			<span className="awake-stepper-label">{label}</span>
			<button type="button" className="awake-icon" aria-label="Less time" onClick={() => onChange(stepMinutes(minutes, -1))}>
				<Minus size={13} strokeWidth={2.6} />
			</button>
			<span className="awake-stepper-value">{durationLabel(minutes)}</span>
			<button type="button" className="awake-icon" aria-label="More time" onClick={() => onChange(stepMinutes(minutes, 1))}>
				<Plus size={13} strokeWidth={2.6} />
			</button>
			<button type="button" className="awake-save" onClick={onStart}>
				Start
			</button>
		</div>
	);
}

function Switch({ on, label, onToggle }: { on: boolean; label: string; onToggle: () => void }) {
	return (
		<button type="button" className={`awake-switch${on ? " is-on" : ""}`} aria-label={label} aria-pressed={on} onClick={onToggle}>
			<span />
		</button>
	);
}
export function AwakePanel({
	awake,
	onHeightChange,
	onTyping
}: {
	awake: Awake;
	/** Its height, for the notch to fit it. */
	onHeightChange?: (height: number) => void;
	/** While a name or minutes are typed (the notch stays open then). */
	onTyping?: (typing: boolean) => void;
}) {
	const { state, now } = awake;
	const [presets, setPresets] = useAwakePresets();
	const [display, setDisplay] = useState(() => state.keep?.display ?? true);
	// Opens on the action last chosen, not on Sleep again each time: a time
	// clicked then set a timer that put the PC to sleep instead of shutting
	// it down.
	const [lastAction, setLastAction] = useStoredString(LAST_ACTION_KEY, "sleep");
	const [action, setAction] = useState<TimerAction>(
		() => state.timer?.action ?? ACTIONS.find((a) => a.id === lastAction)?.id ?? "sleep"
	);
	const [custom, setCustom] = useState<null | "keep" | "timer">(null);
	const [customMinutes, setCustomMinutes] = useState(90);
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState<AwakePreset | null>(null);
	const root = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (state.keep) setDisplay(state.keep.display);
	}, [state.keep?.display]);
	useEffect(() => {
		if (state.timer) setAction(state.timer.action);
	}, [state.timer?.action]);
	useLayoutEffect(() => {
		const el = root.current;
		if (!el || !onHeightChange) return;
		const say = () => onHeightChange(el.offsetHeight);
		say();
		const observer = new ResizeObserver(say);
		observer.observe(el);
		return () => observer.disconnect();
	}, [onHeightChange]);
	// Only naming a preset types; the window takes the keyboard for it.
	useEffect(() => {
		onTyping?.(draft !== null);
	}, [draft]);
	useEffect(() => () => onTyping?.(false), []);

	const keep = state.keep;
	const timer = state.timer;
	// Windows' 1-minute warning before a shut down or restart: Cancel aborts it.
	const countdown = state.countdown ?? null;
	const countdownVerb = countdown?.action === "restart" ? "Restarting" : "Shutting down";
	const keepMinutes = keep ? (keep.until === null ? null : Math.round((keep.until - keep.started) / 60000)) : undefined;
	const timerMinutes = timer ? Math.round((timer.at - timer.started) / 60000) : undefined;
	const verb = ACTIONS.find((a) => a.id === (timer?.action ?? action))?.verb ?? "Sleeps";

	const submitCustom = () => {
		if (custom === "keep") awake.keep(customMinutes, display);
		if (custom === "timer") awake.timer(customMinutes, action);
		setCustom(null);
	};

	const savePreset = () => {
		if (!draft || !draft.name.trim()) return;
		const clean: AwakePreset = { ...draft, name: draft.name.trim().slice(0, 40) };
		const exists = presets.some((p) => p.id === clean.id);
		setPresets(exists ? presets.map((p) => (p.id === clean.id ? clean : p)) : [...presets, clean]);
		setDraft(null);
	};

	const presetActive = (p: AwakePreset) =>
		p.kind === "keep" ? keep?.label === p.name : timer?.label === p.name;

	return (
		<div className="awake-panel" ref={root} onClick={(e) => e.stopPropagation()}>
			<div className="awake-scroll">
			{/* Keep awake */}
			<div className="awake-head">
				<Power size={14} strokeWidth={2.4} className={keep ? "awake-on" : undefined} />
				<span className="awake-title">Keep awake</span>
				<span className="awake-status">
					{keep
						? keep.until === null
							? "On, until turned off"
							: `On, ${timeLeft(keep.until - now)} left`
						: "Off"}
				</span>
				<Switch
					on={!!keep}
					label={keep ? "Turn keep awake off" : "Keep awake"}
					onToggle={() => (keep ? awake.stop() : awake.keep(null, display))}
				/>
			</div>
			<div className="awake-chips">
				{KEEP_DURATIONS.map((minutes) => (
					<button
						type="button"
						key={String(minutes)}
						className={`awake-chip${keep && keepMinutes === minutes && !keep.label ? " is-on" : ""}`}
						title={minutes === null ? "Until turned off" : `For ${durationLabel(minutes)}`}
						onClick={() => awake.keep(minutes, display)}
					>
						{durationLabel(minutes)}
					</button>
				))}
				<button
					type="button"
					className={`awake-chip${custom === "keep" ? " is-on" : ""}`}
					onClick={() => setCustom(custom === "keep" ? null : "keep")}
				>
					Custom
				</button>
			</div>
			{custom === "keep" && (
				<Stepper minutes={customMinutes} onChange={setCustomMinutes} onStart={submitCustom} label="Keep awake for" />
			)}
			<div className="awake-row">
				<span>Keep the screen on too</span>
				<Switch
					on={display}
					label="Keep the screen on too"
					onToggle={() => {
						const on = !display;
						setDisplay(on);
						// Keeping awake already: the same time left, the screen as now set.
						if (keep) {
							const left = keep.until === null ? null : Math.max(1, Math.ceil((keep.until - now) / 60000));
							awake.keep(left, on, keep.label);
						}
					}}
				/>
			</div>

			{/* The sleep timer */}
			<div className="awake-head awake-head--timer">
				<Timer size={14} strokeWidth={2.4} className={timer || countdown ? "awake-on" : undefined} />
				<span className="awake-title">Timer</span>
				<span className={`awake-status${countdown ? " awake-status--warn" : ""}`}>
					{countdown
						? `${countdownVerb} in ${timeLeft(countdown.at - now)}`
						: timer
							? `${verb} in ${timeLeft(timer.at - now)}`
							: "Off"}
				</span>
				{(timer || countdown) && (
					<button type="button" className="awake-link" onClick={awake.cancelTimer}>
						Cancel
					</button>
				)}
			</div>
			<div className="awake-segments">
				{ACTIONS.map((a) => (
					<button
						type="button"
						key={a.id}
						className={`awake-seg${action === a.id ? " is-on" : ""}`}
						onClick={() => {
							setAction(a.id);
							setLastAction(a.id);
							// A timer that runs keeps its time and takes the new action.
							if (timer) awake.timer(Math.max(1, Math.ceil((timer.at - now) / 60000)), a.id, timer.label);
						}}
					>
						{a.label}
					</button>
				))}
			</div>
			<div className="awake-chips">
				{TIMER_DURATIONS.map((minutes) => (
					<button
						type="button"
						key={minutes}
						className={`awake-chip${timer && timerMinutes === minutes && !timer.label ? " is-on" : ""}`}
						onClick={() => awake.timer(minutes, action)}
					>
						{durationLabel(minutes)}
					</button>
				))}
				<button
					type="button"
					className={`awake-chip${custom === "timer" ? " is-on" : ""}`}
					onClick={() => setCustom(custom === "timer" ? null : "timer")}
				>
					Custom
				</button>
			</div>
			{custom === "timer" && (
				<Stepper
					minutes={customMinutes}
					onChange={setCustomMinutes}
					onStart={submitCustom}
					label={`${ACTIONS.find((x) => x.id === action)?.label} in`}
				/>
			)}

			{/* Presets */}
			<div className="awake-head awake-head--presets">
				<span className="awake-title">Presets</span>
				<button
					type="button"
					className={`awake-icon${editing ? " is-on" : ""}`}
					title={editing ? "Done" : "Edit presets"}
					onClick={() => {
						setEditing(!editing);
						setDraft(null);
					}}
				>
					{editing ? <Check size={12} strokeWidth={2.6} /> : <Pencil size={12} strokeWidth={2.2} />}
				</button>
				<button
					type="button"
					className="awake-icon"
					title="New preset"
					onClick={() =>
						setDraft({ id: `p${Date.now().toString(36)}`, name: "", kind: "timer", minutes: 30, action: "sleep", display: true })
					}
				>
					<Plus size={13} strokeWidth={2.4} />
				</button>
			</div>
			<div className="awake-presets">
				{presets.map((p) => (
					<div key={p.id} className={`awake-preset${presetActive(p) ? " is-on" : ""}`}>
						<button
							type="button"
							className="awake-preset-main"
							title={
								p.kind === "keep"
									? `Keep awake ${p.minutes === null ? "until turned off" : `for ${durationLabel(p.minutes)}`}${p.display ? ", screen on" : ""}`
									: `${ACTIONS.find((a) => a.id === p.action)?.label ?? "Sleep"} in ${durationLabel(p.minutes)}`
							}
							onClick={() => (editing ? setDraft(p) : awake.apply(p))}
						>
							{p.kind === "keep" ? <Power size={11} strokeWidth={2.4} /> : <Timer size={11} strokeWidth={2.4} />}
							<span>{p.name}</span>
							<em>{durationLabel(p.minutes)}</em>
						</button>
						{editing && (
							<button
								type="button"
								className="awake-preset-remove"
								title="Remove preset"
								onClick={() => setPresets(presets.filter((x) => x.id !== p.id))}
							>
								<X size={10} strokeWidth={2.8} />
							</button>
						)}
					</div>
				))}
				{presets.length === 0 && <span className="awake-empty">No presets: + makes one</span>}
			</div>
			{draft && (
				<form
					className="awake-draft"
					onSubmit={(e) => {
						e.preventDefault();
						savePreset();
					}}
				>
					<input
						autoFocus
						onFocus={() => void getCurrentWindow().setFocus().catch(() => {})}
						className="awake-draft-name"
						placeholder="Name, e.g. Gaming session"
						value={draft.name}
						maxLength={40}
						onChange={(e) => setDraft({ ...draft, name: e.target.value })}
						onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setDraft(null))}
					/>
					<div className="awake-segments">
						<button
							type="button"
							className={`awake-seg${draft.kind === "keep" ? " is-on" : ""}`}
							onClick={() => setDraft({ ...draft, kind: "keep" })}
						>
							Keep awake
						</button>
						<button
							type="button"
							className={`awake-seg${draft.kind === "timer" ? " is-on" : ""}`}
							onClick={() => setDraft({ ...draft, kind: "timer", minutes: draft.minutes ?? 30 })}
						>
							Timer
						</button>
					</div>
					{draft.kind === "timer" ? (
						<div className="awake-segments">
							{ACTIONS.map((a) => (
								<button
									type="button"
									key={a.id}
									className={`awake-seg${(draft.action ?? "sleep") === a.id ? " is-on" : ""}`}
									onClick={() => setDraft({ ...draft, action: a.id })}
								>
									{a.label}
								</button>
							))}
						</div>
					) : (
						<div className="awake-row">
							<span>Keep the screen on too</span>
							<Switch
								on={draft.display ?? true}
								label="Keep the screen on too"
								onToggle={() => setDraft({ ...draft, display: !(draft.display ?? true) })}
							/>
						</div>
					)}
					<div className="awake-stepper">
						<span className="awake-stepper-label">{draft.kind === "keep" ? "For" : "In"}</span>
						{draft.kind === "keep" && (
							<button
								type="button"
								className={`awake-chip${draft.minutes === null ? " is-on" : ""}`}
								onClick={() => setDraft({ ...draft, minutes: draft.minutes === null ? 60 : null })}
							>
								∞
							</button>
						)}
						<button
							type="button"
							className="awake-icon"
							aria-label="Less time"
							onClick={() => setDraft({ ...draft, minutes: stepMinutes(draft.minutes ?? 60, -1) })}
						>
							<Minus size={13} strokeWidth={2.6} />
						</button>
						<span className="awake-stepper-value">{durationLabel(draft.minutes)}</span>
						<button
							type="button"
							className="awake-icon"
							aria-label="More time"
							onClick={() => setDraft({ ...draft, minutes: stepMinutes(draft.minutes ?? 60, 1) })}
						>
							<Plus size={13} strokeWidth={2.6} />
						</button>
					</div>
					<div className="awake-draft-buttons">
						<button type="button" className="awake-link" onClick={() => setDraft(null)}>
							Cancel
						</button>
						<button
							type="submit"
							className="awake-save"
							disabled={!draft.name.trim() || (draft.kind === "timer" && !draft.minutes)}
						>
							Save preset
						</button>
					</div>
				</form>
			)}
			</div>
		</div>
	);
}
