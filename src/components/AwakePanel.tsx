import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, Coffee, Moon, Pencil, Plus, X } from "lucide-react";
import {
	ACTIONS,
	KEEP_DURATIONS,
	TIMER_DURATIONS,
	durationLabel,
	timeLeft,
	useAwakePresets,
	type Awake,
	type AwakePreset,
	type TimerAction
} from "../awake";
import "./AwakePanel.css";

/**
 * Keep awake and the sleep timer, as the notch's Awake page and the dock's
 * Awake widget show them: keep awake (until turned off or for a while, the
 * screen too or not), the sleep timer (sleep, shut down, lock or screen off
 * after a while) and the presets, Bloom's own and named ones made here.
 */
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
	const [action, setAction] = useState<TimerAction>(() => state.timer?.action ?? "sleep");
	const [custom, setCustom] = useState<null | "keep" | "timer">(null);
	const [customMinutes, setCustomMinutes] = useState("");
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
	useEffect(() => {
		onTyping?.(custom !== null || draft !== null);
	}, [custom, draft]);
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
		const minutes = Math.round(Number(customMinutes.replace(",", ".")));
		if (!Number.isFinite(minutes) || minutes <= 0) return;
		if (custom === "keep") awake.keep(minutes, display);
		if (custom === "timer") awake.timer(minutes, action);
		setCustom(null);
		setCustomMinutes("");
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
			{/* Keep awake */}
			<div className="awake-head">
				<Coffee size={14} strokeWidth={2.2} className={keep ? "awake-on" : undefined} />
				<span className="awake-title">Keep awake</span>
				<span className="awake-status">
					{keep
						? keep.until === null
							? "On, until turned off"
							: `On, ${timeLeft(keep.until - now)} left`
						: "Off"}
				</span>
				<button
					type="button"
					className={`awake-switch${keep ? " is-on" : ""}`}
					aria-label={keep ? "Turn keep awake off" : "Keep awake"}
					onClick={() => (keep ? awake.stop() : awake.keep(null, display))}
				>
					<span />
				</button>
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
			<label className="awake-check">
				<input
					type="checkbox"
					checked={display}
					onChange={(e) => {
						const on = e.target.checked;
						setDisplay(on);
						// Keeping awake already: the same time left, the screen as now set.
						if (keep) {
							const left = keep.until === null ? null : Math.max(1, Math.ceil((keep.until - now) / 60000));
							awake.keep(left, on, keep.label);
						}
					}}
				/>
				Keep the screen on too
			</label>

			{/* The sleep timer */}
			<div className="awake-head awake-head--timer">
				<Moon size={14} strokeWidth={2.2} className={timer ? "awake-on" : undefined} />
				<span className="awake-title">Sleep timer</span>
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
			{custom && (
				<form
					className="awake-custom"
					onSubmit={(e) => {
						e.preventDefault();
						submitCustom();
					}}
				>
					<span>{custom === "keep" ? "Keep awake for" : `${ACTIONS.find((a) => a.id === action)?.label} in`}</span>
					<input
						autoFocus
						inputMode="numeric"
						value={customMinutes}
						placeholder="90"
						onChange={(e) => setCustomMinutes(e.target.value.replace(/[^0-9]/g, "").slice(0, 5))}
						onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setCustom(null))}
					/>
					<span>min</span>
					<button type="submit" className="awake-icon" aria-label="Start">
						<Check size={13} strokeWidth={2.6} />
					</button>
				</form>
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
							{p.kind === "keep" ? <Coffee size={11} strokeWidth={2.4} /> : <Moon size={11} strokeWidth={2.4} />}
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
							Sleep timer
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
						<label className="awake-check">
							<input
								type="checkbox"
								checked={draft.display ?? true}
								onChange={(e) => setDraft({ ...draft, display: e.target.checked })}
							/>
							Keep the screen on too
						</label>
					)}
					<div className="awake-custom">
						<span>{draft.kind === "keep" ? "For" : "In"}</span>
						<input
							inputMode="numeric"
							value={draft.minutes === null ? "" : String(draft.minutes)}
							placeholder={draft.kind === "keep" ? "∞" : "30"}
							onChange={(e) => {
								const digits = e.target.value.replace(/[^0-9]/g, "").slice(0, 5);
								setDraft({ ...draft, minutes: digits ? Number(digits) : draft.kind === "keep" ? null : 0 });
							}}
						/>
						<span>min{draft.kind === "keep" ? " (empty: until turned off)" : ""}</span>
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
	);
}
