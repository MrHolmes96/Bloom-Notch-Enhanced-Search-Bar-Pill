import type { ChangeEvent, CSSProperties } from "react";
import {
	Monitor,
	Eye,
	EyeOff,
	Circle,
	Columns2,
	Maximize2,
	Keyboard,
	Sparkles,
	RotateCcw,
	Timer,
	LayoutPanelLeft,
	HardDrive,
	Trash2,
	FolderOpen,
	FolderPlus,
	Plus,
	X,
	Contrast,
	Layers,
	Scaling
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { emitTo } from "@tauri-apps/api/event";
import { SettingRow } from "./SettingRow";
import { useStoredFlag, useStoredString } from "./useStoredSetting";
import { RecycleBinSettings } from "./RecycleBinSettings";
import { PreviewStyleRow } from "./PreviewStyleRow";
import { KNOWN_FOLDER_OPTIONS, parseEnabledFolders, parseCustomFolders } from "../dockExtras";

const START_ICON_PRESETS = [
	{ key: "default", src: "/bloom.png", label: "Bloom" },
	{ key: "bloom-colorful", src: "/bloom-colorful.png", label: "Colorful" },
	{ key: "bloom-golden", src: "/bloom-golden.png", label: "Golden" },
	{ key: "bloom-biscuit", src: "/bloom-biscuit.png", label: "Orange" },
	{ key: "windows", src: "/windows-11.png", label: "Windows" }
];

const startIconTileStyle = (active: boolean): CSSProperties => ({
	width: "48px",
	height: "48px",
	borderRadius: "12px",
	border: active ? "2px solid var(--bloom-accent, #007aff)" : "2px solid rgba(255,255,255,0.1)",
	background: active ? "rgba(0,122,255,0.15)" : "rgba(255,255,255,0.05)",
	display: "flex",
	alignItems: "center",
	justifyContent: "center",
	cursor: "pointer",
	transition: "all 0.15s ease",
	padding: "6px",
	color: "rgba(255,255,255,0.5)"
});

/** Settings > Dock's sub-sections. */
export type DockSection = "behavior" | "look" | "extras" | "widgets";

const SECTION_LABELS: Record<DockSection, string> = {
	behavior: "Dock",
	look: "Look",
	extras: "Extras",
	widgets: "Widgets Beside the Dock"
};

interface DockTabProps {
	section: DockSection;
	dockEnabled: boolean;
	toggleDock: () => void;
	dockMode: string;
	setDockModeValue: (mode: string) => void;
	dockEdgeDelay: number;
	handleDockEdgeDelayChange: (val: number) => void;
	dockPreviewEnabled: boolean;
	toggleDockPreview: () => void;
	dockIconOnly: boolean;
	toggleDockIconOnly: () => void;
	dockSeparatorEnabled: boolean;
	toggleDockSeparator: () => void;
	dockAdaptive: boolean;
	toggleDockAdaptive: () => void;
	dockWinNumberEnabled: boolean;
	toggleDockWinNumber: () => void;
	dockExtrasPosition: string;
	handleDockExtrasPositionChange: (position: string) => void;
	dockExtrasDrives: boolean;
	toggleDockExtrasDrives: () => void;
	dockExtrasRecycleBin: boolean;
	toggleDockExtrasRecycleBin: () => void;
	dockExtrasFolders: string;
	toggleDockExtraFolder: (id: string) => void;
	dockExtrasCustomFolders: string;
	handleAddDockExtraFolder: () => void;
	handleRemoveDockExtraFolder: (path: string) => void;
	startIcon: string;
	handleStartIconChange: (icon: string) => void;
}

export function DockTab({
	section,
	dockEnabled,
	toggleDock,
	dockMode,
	setDockModeValue,
	dockEdgeDelay,
	handleDockEdgeDelayChange,
	dockPreviewEnabled,
	toggleDockPreview,
	dockIconOnly,
	toggleDockIconOnly,
	dockSeparatorEnabled,
	toggleDockSeparator,
	dockAdaptive,
	toggleDockAdaptive,
	dockWinNumberEnabled,
	toggleDockWinNumber,
	dockExtrasPosition,
	handleDockExtrasPositionChange,
	dockExtrasDrives,
	toggleDockExtrasDrives,
	dockExtrasRecycleBin,
	toggleDockExtrasRecycleBin,
	dockExtrasFolders,
	toggleDockExtraFolder,
	dockExtrasCustomFolders,
	handleAddDockExtraFolder,
	handleRemoveDockExtraFolder,
	startIcon,
	handleStartIconChange
}: DockTabProps) {
	const [dividerOpacity, setDividerOpacity] = useStoredString("bloom-dock-divider-opacity", "24");
	const handleStartIconUpload = (e: ChangeEvent<HTMLInputElement>) => {
		const file = e.target.files?.[0];
		if (!file) return;
		const reader = new FileReader();
		reader.onload = () => {
			handleStartIconChange(`custom:${reader.result as string}`);
		};
		reader.readAsDataURL(file);
		e.target.value = "";
	};

	// Icon Size in an app's right-click menu: only when turned on here.
	const [iconSizeMenu, setIconSizeMenu] = useStoredFlag("bloom-dock-icon-size-menu", false);

	if (!dockEnabled && section !== "behavior") {
		return (
			<div className="setting-group-note">
				<Monitor size={11} /> The Bloom Dock is off; switch it on under Dock &gt; Behavior.
			</div>
		);
	}

	return (
		<>
			<div className="setting-group-label">{SECTION_LABELS[section]}</div>
			<div className="setting-group">
				{section === "behavior" && (
					<SettingRow icon={Monitor} label="Bloom Dock" desc="Replace Windows taskbar">
						<label className="toggle-switch">
							<input type="checkbox" checked={dockEnabled} onChange={toggleDock} />
							<span className="slider"></span>
						</label>
					</SettingRow>
				)}

				{dockEnabled && section === "behavior" && (
					<>
						<SettingRow
							icon={dockMode === "fixed" ? EyeOff : Eye}
							label="Behavior"
							desc="Choose how the dock appears"
						>
							<select
								className="settings-select"
								value={dockMode}
								onChange={(e) => setDockModeValue(e.target.value)}
							>
								<option value="fixed">Fixed</option>
								<option value="smart">Smart</option>
								<option value="peek">Peek</option>
							</select>
						</SettingRow>

						{dockMode !== "fixed" && (
							<SettingRow
								icon={Timer}
								label="Peek Delay"
								desc={
									dockEdgeDelay === 0
										? "Reveal instantly on bottom-edge contact"
										: `Rest on the bottom edge for ${dockEdgeDelay}ms to reveal`
								}
							>
								<input
									type="range"
									min="0"
									max="800"
									step="50"
									value={dockEdgeDelay}
									onChange={(e) => handleDockEdgeDelayChange(parseInt(e.target.value))}
									className="settings-slider"
								/>
							</SettingRow>
						)}

						<SettingRow
							icon={Keyboard}
							label="Win+Number Shortcuts"
							desc="Open pinned apps with Win+1 through Win+9"
							divider={dockMode === "fixed"}
						>
							<label className="toggle-switch">
								<input type="checkbox" checked={dockWinNumberEnabled} onChange={toggleDockWinNumber} />
								<span className="slider"></span>
							</label>
						</SettingRow>

						{dockMode === "fixed" && (
							<SettingRow
								icon={Maximize2}
								label="Adaptive Mode"
								desc="Stretch to full width when a window is maximized"
								divider={false}
							>
								<label className="toggle-switch">
									<input type="checkbox" checked={dockAdaptive} onChange={toggleDockAdaptive} />
									<span className="slider"></span>
								</label>
							</SettingRow>
						)}
					</>
				)}

				{dockEnabled && section === "look" && (
					<>
						<SettingRow icon={Eye} label="Show App Previews" desc="Show window thumbnails on hover">
							<label className="toggle-switch">
								<input type="checkbox" checked={dockPreviewEnabled} onChange={toggleDockPreview} />
								<span className="slider"></span>
							</label>
						</SettingRow>

						{dockPreviewEnabled && <PreviewStyleRow />}

						<SettingRow icon={Circle} label="Icon Only" desc="Remove icon background and padding">
							<label className="toggle-switch">
								<input type="checkbox" checked={dockIconOnly} onChange={toggleDockIconOnly} />
								<span className="slider"></span>
							</label>
						</SettingRow>

						<SettingRow
							icon={Scaling}
							label="Icon Size in the Right-Click Menu"
							desc="Size each app's icon up or down from its right-click menu; sizes already set stay either way"
						>
							<label className="toggle-switch">
								<input
									type="checkbox"
									checked={iconSizeMenu}
									onChange={(e) => setIconSizeMenu(e.target.checked)}
								/>
								<span className="slider"></span>
							</label>
						</SettingRow>

						<SettingRow icon={Columns2} label="App Separator" desc="Show a divider before unpinned apps">
							<label className="toggle-switch">
								<input type="checkbox" checked={dockSeparatorEnabled} onChange={toggleDockSeparator} />
								<span className="slider"></span>
							</label>
						</SettingRow>

						<SettingRow
							icon={Contrast}
							label="Divider Opacity"
							desc={`How visible the dock's dividers are, also the one before the bin (${Math.round(Number(dividerOpacity) || 0)}%)`}
						>
							<input
								type="range"
								min="0"
								max="100"
								step="1"
								value={Number(dividerOpacity) || 0}
								onChange={(e) => setDividerOpacity(e.target.value)}
								className="settings-slider"
							/>
						</SettingRow>

						<div
							className="setting-item"
							style={{ flexDirection: "column", alignItems: "flex-start", gap: "10px" }}
						>
							<div style={{ display: "flex", alignItems: "center", gap: "10px", width: "100%" }}>
								<div className="setting-icon-bg">
									<Sparkles size={14} strokeWidth={1.5} />
								</div>
								<div className="setting-info">
									<span className="setting-label">Start Menu Icon</span>
									<span className="setting-desc">Choose the dock start button icon</span>
								</div>
							</div>
							<div style={{ display: "flex", gap: "8px", flexWrap: "wrap", paddingLeft: "34px" }}>
								{START_ICON_PRESETS.map((icon) => (
									<div
										key={icon.key}
										onClick={() => handleStartIconChange(icon.key)}
										style={startIconTileStyle(startIcon === icon.key)}
										title={icon.label}
									>
										<img
											src={icon.src}
											alt={icon.label}
											style={{ width: "100%", height: "100%", objectFit: "contain" }}
											draggable={false}
										/>
									</div>
								))}
								<div
									onClick={() => document.getElementById("start-icon-file-input")?.click()}
									style={startIconTileStyle(startIcon.startsWith("custom:"))}
									title="Custom icon"
								>
									{startIcon.startsWith("custom:") ? (
										<img
											src={startIcon.replace("custom:", "")}
											alt="Custom"
											style={{
												width: "100%",
												height: "100%",
												objectFit: "contain",
												borderRadius: "8px"
											}}
											draggable={false}
										/>
									) : (
										<Plus size={20} strokeWidth={2} />
									)}
								</div>
								{startIcon !== "default" && (
									<div
										onClick={() => handleStartIconChange("default")}
										style={startIconTileStyle(false)}
										title="Reset to default"
									>
										<RotateCcw size={18} strokeWidth={1.5} />
									</div>
								)}
							</div>
							<input
								id="start-icon-file-input"
								type="file"
								accept=".png,.ico,.jpg,.jpeg,.svg,.bmp"
								style={{ display: "none" }}
								onChange={handleStartIconUpload}
							/>
						</div>
					</>
				)}

				{dockEnabled && section === "widgets" && (
					<>
						<SettingRow
							icon={Layers}
							label="Edit Widgets"
							desc="Shows the grid beside the dock and the widgets to drag onto it. Drop one widget on another to make a group; the mouse wheel flips through it. Also in the desktop's right-click menu beside the dock"
							action
							onClick={() => void emitTo("dock", "dock-widgets-edit").catch(() => {})}
						/>
						<SettingRow
							icon={Trash2}
							label="Remove All Widgets"
							desc="Clears both sides of the dock"
							action
							divider={false}
							onClick={() => {
								const empty = JSON.stringify({ version: 2, left: [], right: [] });
								localStorage.setItem("bloom-dock-widgets", empty);
								void invoke("save_setting", { key: "bloom-dock-widgets", value: empty }).catch(() => {});
							}}
						/>
					</>
				)}

				{dockEnabled && section === "extras" && (
					<>
						<SettingRow
							icon={Trash2}
							label="Recycle Bin"
							desc="In the dock, filling up bar by bar as the bin grows, updated the moment it changes"
						>
							<label className="toggle-switch">
								<input type="checkbox" checked={dockExtrasRecycleBin} onChange={toggleDockExtrasRecycleBin} />
								<span className="slider"></span>
							</label>
						</SettingRow>

						{dockExtrasRecycleBin && <RecycleBinSettings />}

						<SettingRow
							icon={LayoutPanelLeft}
							label="Dock Extras"
							desc="Show drives and folders beside the apps"
						>
							<select
								className="settings-select"
								value={dockExtrasPosition}
								onChange={(e) => handleDockExtrasPositionChange(e.target.value)}
							>
								<option value="off">Off</option>
								<option value="left">Left</option>
								<option value="right">Right</option>
							</select>
						</SettingRow>

						{dockExtrasPosition !== "off" && (
							<>
								<SettingRow
									icon={HardDrive}
									label="Drives"
									desc="Fixed, removable and connected network drives"
								>
									<label className="toggle-switch">
										<input type="checkbox" checked={dockExtrasDrives} onChange={toggleDockExtrasDrives} />
										<span className="slider"></span>
									</label>
								</SettingRow>

								<div
									className="setting-item"
									style={{ flexDirection: "column", alignItems: "flex-start", gap: "10px" }}
								>
									<div style={{ display: "flex", alignItems: "center", gap: "10px", width: "100%" }}>
										<div className="setting-icon-bg">
											<FolderOpen size={14} strokeWidth={1.5} />
										</div>
										<div className="setting-info">
											<span className="setting-label">Special Folders</span>
											<span className="setting-desc">Pick the folders that appear in the extras</span>
										</div>
									</div>
									<div style={{ display: "flex", gap: "8px", flexWrap: "wrap", paddingLeft: "34px" }}>
										{KNOWN_FOLDER_OPTIONS.map((folder) => {
											const active = parseEnabledFolders(dockExtrasFolders).includes(folder.id);
											return (
												<button
													key={folder.id}
													type="button"
													className={`folder-chip ${active ? "active" : ""}`}
													onClick={() => toggleDockExtraFolder(folder.id)}
												>
													{folder.label}
												</button>
											);
										})}
									</div>
								</div>

								<div
									className="setting-item"
									style={{ flexDirection: "column", alignItems: "flex-start", gap: "10px" }}
								>
									<div style={{ display: "flex", alignItems: "center", gap: "10px", width: "100%" }}>
										<div className="setting-icon-bg">
											<FolderPlus size={14} strokeWidth={1.5} />
										</div>
										<div className="setting-info">
											<span className="setting-label">Custom Folders</span>
											<span className="setting-desc">Add any folder to the extras section</span>
										</div>
									</div>
									<div
										style={{
											display: "flex",
											flexDirection: "column",
											gap: "6px",
											width: "100%",
											paddingLeft: "34px",
											boxSizing: "border-box"
										}}
									>
										{parseCustomFolders(dockExtrasCustomFolders).map((folder) => (
											<div key={folder.path} className="extra-folder-row">
												<span className="extra-folder-name">{folder.name}</span>
												<span className="extra-folder-path">{folder.path}</span>
												<button
													type="button"
													className="extra-folder-remove"
													title="Remove folder"
													onClick={() => handleRemoveDockExtraFolder(folder.path)}
												>
													<X size={14} strokeWidth={2} />
												</button>
											</div>
										))}
										<button type="button" className="folder-chip add" onClick={handleAddDockExtraFolder}>
											<Plus size={13} strokeWidth={2} />
											Add Folder...
										</button>
									</div>
								</div>
							</>
						)}
					</>
				)}
			</div>
		</>
	);
}
