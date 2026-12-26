import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { AppWindow, ExternalLink } from "lucide-react";
import { SettingRow } from "./SettingRow";

/** One app of Windows' startup list (see startup_apps.rs). */
interface StartupApp {
	name: string;
	exe: string;
	on: boolean;
	keep: boolean | null;
	all_users: boolean;
}

/** An entry's name without what frameworks and Bloom's list add to it. */
function displayName(app: StartupApp) {
	return app.name.replace(/^electron\.app\./, "").replace(/ \(all users\)$/, "");
}

function describe(app: StartupApp) {
	const now = app.on ? "Starts with Windows" : "Doesn't start with Windows";
	return app.all_users ? `${now} · set for all users` : now;
}

/** Settings > General > Startup: how each app starts, and holding it there. */
export function StartupAppsSettings() {
	const [apps, setApps] = useState<StartupApp[] | null>(null);
	const [error, setError] = useState("");

	const refresh = useCallback(() => {
		invoke<StartupApp[]>("startup_apps_list").then(setApps).catch(console.error);
	}, []);

	useEffect(() => {
		refresh();
		const stop = listen("startup-apps-changed", refresh);
		return () => {
			void stop.then((off) => off());
		};
	}, [refresh]);

	const choose = (app: StartupApp, value: string) => {
		setError("");
		const keep = value === "windows" ? null : value === "on";
		invoke<StartupApp[]>("startup_apps_keep", { name: app.name, keep })
			.then(setApps)
			.catch((e) => {
				setError(`${displayName(app)}: ${String(e)}`);
				refresh();
			});
	};

	return (
		<>
			<div className="setting-group-label">Startup Apps</div>
			<div className="setting-group">
				{apps?.map((app) => (
					<SettingRow key={app.name} icon={AppWindow} label={displayName(app)} desc={describe(app)}>
						{!app.all_users && (
							<select
								className="settings-select"
								aria-label={`How ${displayName(app)} starts`}
								value={app.keep === null ? "windows" : app.keep ? "on" : "off"}
								onChange={(e) => choose(app, e.target.value)}
							>
								<option value="windows">Left to Windows</option>
								<option value="on">Always on</option>
								<option value="off">Always off</option>
							</select>
						)}
					</SettingRow>
				))}
				<SettingRow
					icon={ExternalLink}
					label="Windows' Startup Settings"
					desc="Store apps and apps set for all users are switched there"
					action
					divider={false}
					onClick={() => void invoke("open_startup_apps_settings").catch(console.error)}
				/>
			</div>
			<div className="setting-group-note">
				{error ||
					"Any app can change Windows' startup list, also its own entry. Set an app to Always on or Always off, and Bloom puts it back whenever something else changes it. Switching it in Windows' Settings or Task Manager changes your choice here too."}
			</div>
		</>
	);
}
