import { useState, useEffect, useRef, useCallback, type ComponentType } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
	Sun,
	Moon,
	Cloud,
	CloudRain,
	CloudSnow,
	CloudLightning,
	CloudFog,
	CloudDrizzle,
	Thermometer,
	type LucideProps
} from "lucide-react";

// WMO weather interpretation codes
// https://open-meteo.com/en/docs#weathervariables
const WMO_CODES: Record<number, string> = {
	0: "Clear",
	1: "Mostly Clear",
	2: "Partly Cloudy",
	3: "Overcast",
	45: "Foggy",
	48: "Foggy",
	51: "Drizzle",
	53: "Drizzle",
	55: "Drizzle",
	56: "Freezing Drizzle",
	57: "Freezing Drizzle",
	61: "Rainy",
	63: "Rainy",
	65: "Rainy",
	66: "Freezing Rain",
	67: "Freezing Rain",
	71: "Snowy",
	73: "Snowy",
	75: "Snowy",
	77: "Snowy",
	80: "Rain Showers",
	81: "Rain Showers",
	82: "Rain Showers",
	85: "Snow Showers",
	86: "Snow Showers",
	95: "Stormy",
	96: "Stormy",
	99: "Stormy"
};

const REFRESH_INTERVAL_MS = 30 * 60 * 1000; // 30 minutes

interface WeatherState {
	temperature: number | null;
	weatherCondition: string;
	weatherIcon: ComponentType<LucideProps>;
	forecast: Forecast | null;
}

/** The weather now in more detail, today hour by hour, and 16 days ahead. */
export interface Forecast {
	now: {
		code: number;
		feels: number;
		humidity: number;
		wind: number;
		gusts: number;
		precipitation: number;
		isDay: boolean;
	};
	/** From this hour on, 24 hours. */
	hours: { time: string; temp: number; code: number; rain: number; isDay: boolean }[];
	/** From today, up to 16 days. */
	days: {
		date: string;
		code: number;
		max: number;
		min: number;
		rain: number;
		rainSum: number;
		wind: number;
		sunrise: string;
		sunset: string;
	}[];
	/** km/h or mph, mm or inch, as the temperature's unit. */
	windUnit: string;
	rainUnit: string;
	fetched: number;
}

export const conditionOf = (code: number) => WMO_CODES[code] || "Unknown";
export const iconOf = (code: number, isDay = true) => getWeatherIcon(conditionOf(code), isDay);

interface ResolvedLocation {
	lat: number;
	lon: number;
	city?: string;
}

function getWeatherIcon(condition: string, isDay = true): ComponentType<LucideProps> {
	switch (condition) {
		case "Clear":
		case "Mostly Clear":
			return isDay ? Sun : Moon;
		case "Partly Cloudy":
		case "Overcast":
			return Cloud;
		case "Foggy":
			return CloudFog;
		case "Drizzle":
		case "Freezing Drizzle":
			return CloudDrizzle;
		case "Rainy":
		case "Rain Showers":
		case "Freezing Rain":
			return CloudRain;
		case "Snowy":
		case "Snow Showers":
			return CloudSnow;
		case "Stormy":
			return CloudLightning;
		default:
			return Thermometer;
	}
}

async function fetchWeatherForCoords(
	latitude: number,
	longitude: number,
	unit: string
): Promise<WeatherState> {
	const fahrenheit = unit === "fahrenheit";
	const unitParam = fahrenheit
		? "&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch"
		: "";
	// One request: now, the next hours and 16 days, for the picked city only.
	const response = await fetch(
		`https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}` +
			"&current=temperature_2m,weather_code,is_day,apparent_temperature,relative_humidity_2m,wind_speed_10m,wind_gusts_10m,precipitation" +
			"&hourly=temperature_2m,weather_code,precipitation_probability,is_day" +
			"&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max,sunrise,sunset" +
			`&forecast_days=16&timezone=auto${unitParam}`
	);

	if (!response.ok) {
		throw new Error(`Weather API returned ${response.status}`);
	}

	const data = await response.json();

	if (typeof data?.current?.temperature_2m !== "number") {
		throw new Error("Invalid weather API response shape");
	}

	const temp = Math.round(data.current.temperature_2m);
	const code = data.current.weather_code;
	const condition = WMO_CODES[code] || "Unknown";
	const isDay = data.current.is_day === 1;

	return {
		temperature: temp,
		weatherCondition: condition,
		weatherIcon: getWeatherIcon(condition, isDay),
		forecast: readForecast(data, fahrenheit)
	};
}

function readForecast(data: any, fahrenheit: boolean): Forecast | null {
	try {
		const c = data.current;
		const h = data.hourly;
		const d = data.daily;
		// The hours from this one on (the API's times are the city's local time).
		const nowKey = String(c.time ?? "").slice(0, 13);
		let from = (h.time as string[]).findIndex((t) => t.slice(0, 13) >= nowKey);
		if (from < 0) from = 0;
		const hours = (h.time as string[]).slice(from, from + 24).map((time, i) => ({
			time,
			temp: Math.round(h.temperature_2m[from + i]),
			code: h.weather_code[from + i],
			rain: h.precipitation_probability?.[from + i] ?? 0,
			isDay: h.is_day?.[from + i] === 1
		}));
		const days = (d.time as string[]).map((date, i) => ({
			date,
			code: d.weather_code[i],
			max: Math.round(d.temperature_2m_max[i]),
			min: Math.round(d.temperature_2m_min[i]),
			rain: d.precipitation_probability_max?.[i] ?? 0,
			rainSum: d.precipitation_sum?.[i] ?? 0,
			wind: Math.round(d.wind_speed_10m_max?.[i] ?? 0),
			sunrise: d.sunrise?.[i] ?? "",
			sunset: d.sunset?.[i] ?? ""
		}));
		return {
			now: {
				code: c.weather_code,
				feels: Math.round(c.apparent_temperature),
				humidity: Math.round(c.relative_humidity_2m),
				wind: Math.round(c.wind_speed_10m),
				gusts: Math.round(c.wind_gusts_10m ?? 0),
				precipitation: c.precipitation ?? 0,
				isDay: c.is_day === 1
			},
			hours,
			days,
			windUnit: fahrenheit ? "mph" : "km/h",
			rainUnit: fahrenheit ? "in" : "mm",
			fetched: Date.now()
		};
	} catch {
		return null;
	}
}

/**
 * The city picked in Settings > Notch > Weather. Bloom never looks up where
 * this PC is: with no city picked there is no weather. A city name without
 * coordinates can only be one older builds guessed from the IP address, so
 * it is dropped and a city has to be picked.
 */
async function resolveLocation(): Promise<ResolvedLocation | null> {
	const settings = (await invoke("load_settings").catch(() => ({}))) as Record<string, any>;
	const savedLat = settings["bloom-weather-lat"] || localStorage.getItem("bloom-weather-lat");
	const savedLon = settings["bloom-weather-lon"] || localStorage.getItem("bloom-weather-lon");
	const savedCity = settings["bloom-weather-city"] || localStorage.getItem("bloom-weather-city");
	const lat = parseFloat(savedLat);
	const lon = parseFloat(savedLon);
	if (Number.isFinite(lat) && Number.isFinite(lon)) {
		return { lat, lon, city: savedCity || undefined };
	}
	if (savedCity) {
		localStorage.removeItem("bloom-weather-city");
		invoke("save_setting", { key: "bloom-weather-city", value: null }).catch(() => {});
	}
	return null;
}

/** No city picked: nothing to show, and no old reading kept around. */
function forgetWeather(): void {
	localStorage.removeItem("bloom-weather-cached-temp");
	localStorage.removeItem("bloom-weather-cached-condition");
	for (const key of ["bloom-weather-cached-temp", "bloom-weather-cached-condition"]) {
		invoke("save_setting", { key, value: null }).catch(() => {});
	}
}

async function persistWeather(temp: number | null, condition: string): Promise<void> {
	if (temp !== null) {
		invoke("save_setting", {
			key: "bloom-weather-cached-temp",
			value: temp
		}).catch(() => {});
	}
	if (condition) {
		invoke("save_setting", {
			key: "bloom-weather-cached-condition",
			value: condition
		}).catch(() => {});
	}
}

export function useWeather(enabled: boolean) {
	const [temperature, setTemperature] = useState<number | null>(() => {
		const cached = localStorage.getItem("bloom-weather-cached-temp");
		return cached !== null ? Number(cached) : null;
	});
	const [weatherCondition, setWeatherCondition] = useState<string>(
		() => localStorage.getItem("bloom-weather-cached-condition") || ""
	);
	const [weatherIcon, setWeatherIcon] = useState<ComponentType<LucideProps>>(() => Thermometer);
	const [forecast, setForecast] = useState<Forecast | null>(null);
	const [cityName, setCityName] = useState<string>(
		() => localStorage.getItem("bloom-weather-city") || ""
	);
	const [tempUnit, setTempUnit] = useState<string>(
		() => localStorage.getItem("bloom-temp-unit") || "celsius"
	);

	const tempUnitRef = useRef(tempUnit);
	tempUnitRef.current = tempUnit;

	const enabledRef = useRef(enabled);
	enabledRef.current = enabled;

	// Core fetch + refresh logic
	const doFetch = useCallback(
		async (showStaleOnError = true, coords?: { lat: number; lon: number }) => {
			if (!enabledRef.current) return;

			try {
				const location = coords ? { ...coords, city: undefined } : await resolveLocation();
				if (!location) {
					setTemperature(null);
					setWeatherCondition("");
					setForecast(null);
					setCityName("");
					forgetWeather();
					return;
				}
				const result = await fetchWeatherForCoords(location.lat, location.lon, tempUnitRef.current);

				setTemperature(result.temperature);
				setWeatherCondition(result.weatherCondition);
				setWeatherIcon(() => result.weatherIcon);
				setForecast(result.forecast);
				persistWeather(result.temperature, result.weatherCondition);
			} catch (e) {
				console.warn("Weather fetch failed:", e);
				if (!showStaleOnError && import.meta.env.DEV) {
					const mockTemp = tempUnitRef.current === "fahrenheit" ? 72 : 22;
					setTemperature(mockTemp);
					setWeatherCondition("Partly Cloudy");
					setWeatherIcon(() => Cloud);
				}
			}
		},
		[]
	);

	// Load cached values from Tauri settings on mount
	useEffect(() => {
		invoke("load_settings")
			.then((settings: any) => {
				const cachedTemp =
					settings["bloom-weather-cached-temp"] ??
					localStorage.getItem("bloom-weather-cached-temp");
				if (cachedTemp !== undefined && cachedTemp !== null) {
					setTemperature(Number(cachedTemp));
				}
				const cachedCond =
					settings["bloom-weather-cached-condition"] ??
					localStorage.getItem("bloom-weather-cached-condition");
				if (cachedCond) {
					setWeatherCondition(String(cachedCond));
					setWeatherIcon(() => getWeatherIcon(String(cachedCond)));
				}
				const savedUnit = settings["bloom-temp-unit"] ?? localStorage.getItem("bloom-temp-unit");
				if (savedUnit) {
					setTempUnit(String(savedUnit));
				}
				const savedCity =
					settings["bloom-weather-city"] ?? localStorage.getItem("bloom-weather-city");
				if (savedCity) {
					setCityName(String(savedCity));
				}
			})
			.catch(() => {});
	}, []);

	// Listen for temp unit changes
	useEffect(() => {
		const unlisten = listen<{ key: string; value: any }>("settings-changed", (event) => {
			const { key, value } = event.payload;
			if (key === "temp-unit") {
				setTempUnit(value ? "fahrenheit" : "celsius");
			}
		});
		const unlistenExternal = listen<{ key: string; value: any }>(
			"settings-external-changed",
			(event) => {
				const { key, value } = event.payload;
				if (key === "bloom-temp-unit") {
					setTempUnit(String(value));
				}
			}
		);
		return () => {
			unlisten.then((fn) => fn());
			unlistenExternal.then((fn) => fn());
		};
	}, []);

	// Listen for instant refresh from Settings (direct Tauri event with coords)
	useEffect(() => {
		if (!enabled) return;

		const unlisten = listen<{ lat: number; lon: number } | true>("weather-refresh", (event) => {
			const payload = event.payload;
			if (payload && typeof payload === "object" && "lat" in payload && "lon" in payload) {
				doFetch(false, { lat: (payload as any).lat, lon: (payload as any).lon });
			} else {
				doFetch(false);
			}
		});
		return () => {
			unlisten.then((fn) => fn());
		};
	}, [enabled, doFetch]);

	// Listen for city name changes from Settings
	useEffect(() => {
		const unlisten = listen<{ key: string; value: any }>("settings-changed", (event) => {
			const { key, value } = event.payload;
			if (key === "weather-city") {
				setCityName(String(value || ""));
			}
		});
		return () => {
			unlisten.then((fn) => fn());
		};
	}, []);

	// Initial fetch + 30-min interval
	useEffect(() => {
		if (!enabled) return;

		doFetch(false);

		const interval = setInterval(() => doFetch(false), REFRESH_INTERVAL_MS);
		return () => clearInterval(interval);
	}, [enabled, doFetch]);

	// Re-fetch when temperature unit changes (without resetting interval)
	useEffect(() => {
		if (!enabled) return;
		doFetch(true);
	}, [tempUnit, enabled, doFetch]);

	return {
		temperature,
		weatherCondition,
		weatherIcon,
		cityName,
		tempUnit,
		forecast,
		refresh: () => doFetch(true)
	};
}
