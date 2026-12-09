import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Droplets, Sunrise, Sunset, Thermometer, Wind } from "lucide-react";
import { conditionOf, iconOf, type Forecast } from "../hooks/useWeather";
import { useClock24h } from "../hooks/useClock24h";
import "./WeatherPanel.css";

/**
 * The weather page in the notch, opened from the Weather status widget: the
 * weather now in more detail, today hour by hour, and the days ahead (7, or
 * all 16 the forecast reaches). Opened by pointing at the widget, it starts
 * with now and today, and the days open with a click; opened with a click,
 * they show at once.
 */
interface WeatherPanelProps {
	forecast: Forecast | null;
	temperature: number | null;
	condition: string;
	city: string;
	unit: string;
	/** Show the days ahead from the start. */
	daysOpen: boolean;
	onHeightChange?: (height: number) => void;
}

const hourLabel = (time: string, h24: boolean) => {
	const hour = Number(time.slice(11, 13));
	if (h24) return `${String(hour).padStart(2, "0")}`;
	return `${hour % 12 || 12}${hour < 12 ? "a" : "p"}`;
};
const clockOf = (time: string, h24: boolean) => {
	if (!time) return "–";
	const hour = Number(time.slice(11, 13));
	const minute = time.slice(14, 16);
	return h24 ? `${String(hour).padStart(2, "0")}:${minute}` : `${hour % 12 || 12}:${minute} ${hour < 12 ? "AM" : "PM"}`;
};
const dayName = (date: string, index: number) => {
	if (index === 0) return "Today";
	if (index === 1) return "Tomorrow";
	return new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
};

export function WeatherPanel({
	forecast,
	temperature,
	condition,
	city,
	unit,
	daysOpen,
	onHeightChange
}: WeatherPanelProps) {
	const h24 = useClock24h();
	const [days, setDays] = useState<0 | 7 | 16>(daysOpen ? 7 : 0);
	useEffect(() => {
		if (daysOpen) setDays((d) => (d === 0 ? 7 : d));
	}, [daysOpen]);
	const ref = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el || !onHeightChange) return;
		// In the notch's own pixels (offsetHeight ignores its zoom).
		const report = () => onHeightChange(el.offsetHeight);
		report();
		const observer = new ResizeObserver(report);
		observer.observe(el);
		return () => observer.disconnect();
	}, [onHeightChange]);

	const deg = unit === "fahrenheit" ? "°F" : "°C";
	if (!forecast) {
		return (
			<div className="weather-panel" ref={ref} onClick={(e) => e.stopPropagation()}>
				<div className="weather-empty">
					{temperature === null
						? "Pick a city in Settings > Notch > Weather to see the weather."
						: "Getting the forecast…"}
				</div>
			</div>
		);
	}
	const today = forecast.days[0];
	const NowIcon = iconOf(forecast.now.code, forecast.now.isDay);
	const shownDays = forecast.days.slice(0, days);
	// The bar under each day spans the lowest to the highest of the days shown.
	const lo = Math.min(...shownDays.map((d) => d.min));
	const hi = Math.max(...shownDays.map((d) => d.max));
	const span = Math.max(1, hi - lo);

	return (
		<div className="weather-panel" ref={ref} onClick={(e) => e.stopPropagation()}>
			<div className="weather-now">
				<NowIcon size={34} strokeWidth={1.6} className="weather-now-icon" />
				<div className="weather-now-main">
					<div className="weather-now-temp">
						{temperature ?? "–"}
						{deg}
					</div>
					<div className="weather-now-cond">
						{condition}
						{city ? ` · ${city}` : ""}
					</div>
				</div>
				{today && (
					<div className="weather-now-range">
						<span>H {today.max}°</span>
						<span>L {today.min}°</span>
					</div>
				)}
			</div>
			<div className="weather-facts">
				<div className="weather-fact">
					<span className="weather-fact-label">
						<Thermometer size={11} /> Feels like
					</span>
					<span className="weather-fact-value">{forecast.now.feels}°</span>
				</div>
				<div className="weather-fact">
					<span className="weather-fact-label">
						<Droplets size={11} /> Humidity
					</span>
					<span className="weather-fact-value">{forecast.now.humidity}%</span>
				</div>
				<div className="weather-fact" title={`Gusts up to ${forecast.now.gusts} ${forecast.windUnit}`}>
					<span className="weather-fact-label">
						<Wind size={11} /> Wind
					</span>
					<span className="weather-fact-value">
						{forecast.now.wind}
						<small> {forecast.windUnit}</small>
					</span>
				</div>
				{today && (
					<div className="weather-fact" title={`Sunrise ${clockOf(today.sunrise, h24)} · sunset ${clockOf(today.sunset, h24)}`}>
						<span className="weather-fact-label">
							<Sunrise size={11} /> Daylight
						</span>
						<span className="weather-fact-value weather-fact-sun">
							{clockOf(today.sunrise, h24)}
							<small>
								<Sunset size={10} /> {clockOf(today.sunset, h24)}
							</small>
						</span>
					</div>
				)}
			</div>

			<div className="weather-section">
				<div className="weather-label">Today, hour by hour</div>
				<div
					className="weather-hours weather-scroll"
					onWheel={(e) => {
						// The wheel scrolls the hours sideways.
						const el = e.currentTarget;
						if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) el.scrollLeft += e.deltaY;
					}}
				>
					{forecast.hours.map((hour, i) => {
						const Icon = iconOf(hour.code, hour.isDay);
						return (
							<div className={`weather-hour${i === 0 ? " now" : ""}`} key={hour.time} title={conditionOf(hour.code)}>
								<span className="weather-hour-time">{i === 0 ? "Now" : hourLabel(hour.time, h24)}</span>
								<Icon size={15} strokeWidth={1.9} />
								<span className="weather-hour-temp">{hour.temp}°</span>
								<span className={`weather-hour-rain${hour.rain >= 30 ? " wet" : ""}`}>
									{hour.rain > 0 ? `${hour.rain}%` : ""}
								</span>
							</div>
						);
					})}
				</div>
			</div>

			<div className="weather-section">
			<button
				type="button"
				className="weather-days-toggle"
				onClick={() => setDays(days === 0 ? 7 : days === 7 ? 16 : 0)}
			>
				{days === 0 ? "Next 7 days" : days === 7 ? `All ${forecast.days.length} days` : "Hide the days"}
				<ChevronDown size={12} className={days === 16 ? "up" : ""} />
			</button>
			{days > 0 && (
				<div className="weather-days weather-scroll">
					{shownDays.map((day, i) => {
						const Icon = iconOf(day.code, true);
						const left = ((day.min - lo) / span) * 100;
						const width = ((day.max - day.min) / span) * 100;
						return (
							<div className="weather-day" key={day.date} title={`${conditionOf(day.code)} · wind up to ${day.wind} ${forecast.windUnit}${day.rainSum > 0 ? ` · ${day.rainSum} ${forecast.rainUnit} rain` : ""}`}>
								<span className="weather-day-name">{dayName(day.date, i)}</span>
								<Icon size={14} strokeWidth={1.9} />
								<span className={`weather-day-rain${day.rain >= 30 ? " wet" : ""}`}>
									{day.rain > 0 ? `${day.rain}%` : ""}
								</span>
								<span className="weather-day-min">{day.min}°</span>
								<span className="weather-day-bar">
									<span style={{ left: `${left}%`, width: `${Math.max(width, 4)}%` }} />
								</span>
								<span className="weather-day-max">{day.max}°</span>
							</div>
						);
					})}
				</div>
			)}
			</div>
		</div>
	);
}
