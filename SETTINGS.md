# Bloom Settings Reference

All settings are stored in `settings.json` in Bloom's data folder (`%APPDATA%\com.mrholmes.bloom\`, opened from Settings > About > Data). The file is a flat JSON object with `bloom-` prefixed keys. Bloom watches this file for external changes and applies them in real-time.

## Quick Start

Edit `settings.json` with any text editor while Bloom is running. Changes are applied immediately — no restart required.

```json
{
	"bloom-dock-enabled": "true",
	"bloom-dock-mode": "smart",
	"bloom-theme-mode": "dark",
	"bloom-scale": "1.0"
}
```

## Settings Keys

### Dock

| Key                                | Type                             | Default       | Description                                                                                                                                                                      |
| ---------------------------------- | -------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bloom-dock-icon-sizes` | JSON object `{ "<app path, lower case>": steps }` | `{}` | Per-app icon size on top of the automatic sizing (right-click an app > Bloom Options > Icon Size, − / +): each step is 2 px on a 30 px icon, from −3 to +4; Auto (0) is left out. For an app whose icon still reads smaller or bigger than the rest, such as a dark tile on a dark dock. Browser-hosted apps are keyed `<path>:<name>`. |
| `bloom-dock-enabled`               | `"true"` / `"false"`             | `"true"`      | Show or hide the Bloom Dock (taskbar replacement).                                                                                                                               |
| `bloom-dock-mode`                  | `"fixed"` / `"smart"` / `"peek"` | `"smart"`     | Dock visibility behavior. **fixed** = always visible as AppBar. **smart** = auto-hide when overlapped by fullscreen apps. **peek** = hidden until cursor approaches bottom edge. |
| `bloom-dock-edge-delay`            | milliseconds `"0"`–`"2000"`      | `"200"`       | In smart/peek mode, how long the cursor must rest against the bottom screen edge before the dock appears. `"0"` reveals instantly.                                               |
| `bloom-dock-preview-enabled`       | `"true"` / `"false"`             | `"true"`      | Show window thumbnail previews when hovering dock icons.                                                                                                                         |
| `bloom-dock-icon-only`             | `"true"` / `"false"`             | `"false"`     | Minimal icon-only style (no background/padding around icons).                                                                                                                    |
| `bloom-dock-separator-enabled`     | `"true"` / `"false"`             | `"true"`      | Show a divider between pinned and unpinned dock apps when unpinned apps are present. Unpinned apps remain on the right when disabled.                                            |
| `bloom-dock-divider-opacity`      | `"0"`–`"100"`                    | `"24"`        | How visible the dock's dividers are, in percent: the one before unpinned apps, the ones around Dock Extras and the one before the bin.                                         |
| `bloom-start-icon`                 | icon key / `custom:<data URI>`   | `"default"`   | Start button icon: `default`, `bloom-colorful`, `bloom-golden`, `bloom-biscuit`, `windows`, or `custom:` followed by an uploaded image's data URI.                               |
| `bloom-dock-adaptive`              | `"true"` / `"false"`             | `"false"`     | Fixed dock only. Stretch the dock to full width like a traditional taskbar while a window is maximized, and contract back when it's restored.                                    |
| `bloom-dock-win-number-enabled`    | `"true"` / `"false"`             | `"true"`      | When the taskbar is replaced, Win+1 through Win+9 activate the matching pinned dock app (focus/minimize if running, launch otherwise) instead of the native taskbar slots.       |
| `bloom-dock-extras-position`       | `"off"` / `"left"` / `"right"`   | `"off"`       | Show a dock extras section with drives and folders beside the app icons, on the left or right side of the dock. |
| `bloom-dock-extras-drives`         | `"true"` / `"false"`             | `"true"`      | Show fixed, removable (with media) and connected mapped network drives in the dock extras. Empty card readers and unloaded discs are hidden.                                     |
| `bloom-dock-extras-recycle-bin`    | `"true"` / `"false"`             | `"true"`      | Show the Recycle Bin at the end of the dock (on its own, whether or not Dock Extras is on). Its icon shows how full the bin is. |
| `bloom-dock-bin-position` | `"end"` / `"start"` | `"end"` | Where the Recycle Bin sits: its own section at the right end of the dock, or right after Start. |
| `bloom-dock-bin-icons` | `"traybin"` / `"windows"` | `"traybin"` | Recycle Bin icons: Tray Bin's bin, drawn sharp at the dock's size, with one bar for anything under 100 MB and one more at 100 MB, 500 MB, 1 GB and 5 GB (five, full); or the Windows ones. The `"bloom"` value of an earlier build means `"traybin"`. |
| `bloom-dock-bin-only-empty-full` | `"true"` / `"false"` | `"false"` | Use only the empty and full icons instead of the 100 MB / 500 MB / 1 GB / 5 GB steps. |
| `bloom-dock-bin-levels` | `"5"` | absent | Set once when "Only Empty and Full Icons" was switched off so the five size bars apply (it could be left on by an earlier build). |
| `bloom-dock-bin-double-click` | `"open"` / `"empty"` | `"open"` | What a double click on the Recycle Bin does. With `"empty"`, a single click still opens it. |
| `bloom-dock-bin-confirm` | `"true"` / `"false"` | `"true"` | Ask before emptying the Recycle Bin. |
| `bloom-dock-bin-sound` | `"true"` / `"false"` | `"true"` | Play the Windows sound when emptying. |
| `bloom-dock-bin-progress` | `"true"` / `"false"` | `"true"` | Show the progress window while emptying. |
| `bloom-dock-extras-folders`        | comma-separated ids              | `"downloads"` | Known folders in the dock extras: any of `desktop`, `downloads`, `documents`, `pictures`, `music`, `videos`, or `"none"` for no folders.                                         |
| `bloom-dock-extras-custom-folders` | JSON array                       | `"[]"`        | User-added folders, e.g. `[{"name":"Projects","path":"D:\\Projects"}]`. Folders that no longer exist are skipped until they return.                                              |
| `bloom-dock-widgets` | JSON | `{"version":2,"left":[],"right":[]}` | Widgets beside the dock (Settings > Dock > Widgets, or the desktop menu's Dock widgets): per side, items `{id, cell, size: "small"\|"wide"\|"large", widgets: [kind...], rotate: seconds, desktop?: "show"\|"hide", smartHide?: "desktop", options}` on a grid of cells the dock's resting height, counted from the screen's edge inward (fixed: the dock growing, stretching or shrinking never moves or resizes a widget; one the dock reaches into steps aside until there is room; version 1 counted from the dock outward and is moved over once). The resting height is cached in localStorage `bloom-dock-widgets-rest-height`. Several widgets in one item make a group the mouse wheel flips through (`rotate` > 0 turns it on its own). Kinds: weather, battery, cpu, ram, disk, net, clock, date, worldclock (`options.worldclock.zone`), media, tasks (Blitzit today), focus (state in localStorage `bloom-dock-focus-<id>`),countdown (`options.countdown.date`/`label`), progress, awake (one cell: keep awake and the sleep timer, as the notch's widget; clicked, it turns keeping awake on or off; pointed at for a moment, the Awake panel opens above it and stays while the pointer is on the widget or the panel, or while typing in it), tray (one cell: a tray button. Pointed at, 3 quick apps slide out beside it, to the side in `options.tray.side` (`"left"`, `"right"`; always; absent: to the right, or to the left where the screen ends first; short of room on screen it slides in just enough to stay on it): the running favourites in `options.tray.favourites`, a JSON list of up to 3 program paths in lower case, then the next icons in the tray's order; it stays while the pointer is on the button or the apps, and while an app's tray menu from it is open. Clicked, the whole tray opens above it; pointing at the grip above the slide-out opens it too, unless `options.tray.expand` is `"off"`; the button shows how many icons the tray holds unless `options.tray.count` is `"off"`. Whether the pointer is still on them is asked of Windows (`pointer_in_window`) a few times a second, so resting still keeps them open. The notch's tray widget never stands in for it under Smart). `desktop` (a widget's menu, When it steps aside; for a group, the whole group): absent = Smart: hidden in calm moments (`smartHide` `"desktop"`: while the desktop is in front; absent: also while the notch is on screen, a small window in front) and while the notch on screen shows the same (its clock, its status widgets unless they wait for a hover; `notch-shows`); a group only when all of it would be; pointing at its spot brings its side's smart widgets back until 0.7 s after the pointer leaves. `"show"` = Always; `"hide"` = hidden while the desktop is in front (`dock-on-desktop`), pointing doesn't bring it back. Shelves follow the dock: hidden with it, and in smart mode while the window in front covers their side (`dock-widgets-covered`). |

### Notch

| Key                      | Type                             | Default   | Description                                                                                                                    |
| ------------------------ | -------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `bloom-notch-mode`       | `"fixed"` / `"smart"` / `"peek"` | `"fixed"` | Notch (top bar) visibility behavior. Same modes as dock. **peek** shows the notch briefly on media events and notifications.   |
| `bloom-notch-edge-delay` | milliseconds `"0"`–`"2000"`      | `"200"`   | In smart/peek mode, how long the cursor must rest against the top screen edge before the notch peeks. `"0"` reveals instantly. |
| `bloom-notch-widgets-on-hover` | `"true"` / `"false"`  | `"true"`  | Only show the status widgets (battery, weather, ...) while the notch is hovered. `"false"` shows them whenever the notch is visible, including when a hidden notch is revealed from the top edge. |
| `bloom-notch-shelf-in-scroll` | `"true"` / `"false"` | `"true"` | Scrolling or swiping on the notch also reaches the shelf, shown even when it is empty. |
| `bloom-notch-notes-in-scroll` | `"true"` / `"false"` | `"true"` | Scrolling or swiping on the notch also reaches the notes and to-dos panel. |
| `bloom-notch-notes` | JSON array of `{ id, text, todo, done, created }` | `"[]"` | The notch's quick notes and to-dos, newest first. |
| `bloom-control-center-buttons` | comma-separated ids, or `"none"` | `"dnd,energy-saver,tray,notifications,bloom-settings,restart-bloom"` | The control center's round buttons, in order. Also: `night-light`, `airplane`, `hotspot`, `rotation-lock`, `live-captions`, `project`, `cast`, `keyboard-layout`, `accessibility`, `nearby-sharing`, `vpn`, `color-filters`. |
| `bloom-tray-placement` | JSON object of icon key → `"shown"` / `"hidden"` | `"{}"` | Tray icons shown or hidden in the notch's tray when changed in Bloom (hidden ones sit in its "Hidden icons" menu). Keys are the program's file name (plus Windows' icon id when one program has several icons). Icons not listed are shown, unless Tray Icon Manager hides them. Bloom only; Windows' tray isn't changed. |
| `bloom-tray-live` | `"true"` / `"false"` | `"true"` | Bloom hosts the tray icons itself (passing everything on to Explorer), so the notch's tray shows each icon's live picture, updates instantly and clicks open at once. `"false"` reads icons from Windows' tray instead. Takes effect after restarting Bloom. |
| `bloom-notch-tray-bubble` | `"true"` / `"false"` | `"true"` | Before the tray was a status widget: whether it showed. Read once, with `bloom-notch-tray-bubble-side`, to put the tray in the status widget list (`bloom-status-widgets`) at that side's outer end; `bloom-notch-tray-widget-v2` `"true"` marks that done. The tray widget now is placed, moved and removed in Settings > Notch > Status Widgets, where its settings open under it (Style, Opens, Show How Many Icons). In the open notch it is in the top row on every page; pointed at (or clicked, with `bloom-notch-tray-open` `"click"`), the tray opens as a quick look that closes when the pointer leaves, and the notch opens again on the page it was on. |
| `bloom-notch-tray-style` | `"separate"` / `"attached"` | `"separate"` | The tray widget's style at rest (Settings > Notch > Status Widgets > Tray > Style): `separate`, a small notch of its own beside the pill; `attached`, part of the notch: the pill's surface reaches over it at the chosen side's end, and as far past the other end, so the notch stays symmetric about the clock on the screen's centre (one notch, one background, one pair of flares); the pill's content stays where it was and the bubbles on both sides move out past it. While the status row shows, the attached tray is one of the row's items at its side's end (the notch one widget wider); with music, a battery or update message, or widgets only on hover, it sits past the pill's end with the notch grown on both ends. In the status row, the left and right widget groups sit at the notch's ends with the same width (the wider group's natural width); the narrower group spreads its widgets over it, and a lone widget against several sits at its group's inner end, so the space from each side's inner widget to the clock is the same and the clock is the notch's centre. |
| `bloom-notch-tray-bubble-side` | `"left"` / `"right"` | `"left"` | Before the tray was a status widget: its side, read once (see `bloom-notch-tray-bubble`). Its side is now the status widget group it is in. |
| `bloom-tray-follow-manager` | `"true"` / `"false"` | `"true"` | Icons Tray Icon Manager hides (its `HiddenIcons` in `%AppData%\TrayIconManager\config.json`, read only, in any text encoding) stay hidden in the notch's tray. |

### Weather

| Key                              | Type                         | Default     | Description                                                                        |
| -------------------------------- | ---------------------------- | ----------- | ---------------------------------------------------------------------------------- |
| `bloom-weather-enabled`          | `"true"` / `"false"`         | `"true"`    | Show weather widget in the notch status bar.                                       |
| `bloom-weather-city`             | string                       | `""`        | City picked for the weather. Empty = no weather (Bloom never looks up where the PC is). |
| `bloom-weather-lat`              | number string                | (auto)      | Latitude coordinate for weather. Set automatically when a city is selected.        |
| `bloom-weather-lon`              | number string                | (auto)      | Longitude coordinate for weather. Set automatically when a city is selected.       |
| `bloom-weather-cached-temp`      | number string                | (none)      | Cached temperature value shown before next API fetch.                              |
| `bloom-weather-cached-condition` | string                       | (none)      | Cached weather condition text (e.g. "Partly Cloudy").                              |
| `bloom-temp-unit`                | `"celsius"` / `"fahrenheit"` | `"celsius"` | Temperature display unit.                                                          |
| `bloom-notch-weather-open` | `"hover"` / `"click"` | `"hover"` | The Weather status widget's forecast (Settings > Notch > Status Widgets > Weather > Forecast Opens): `hover`, pointed at for a moment it opens the weather page (now in detail and today hour by hour) and a click adds the days ahead; `click`, a click opens it all. The days show 7, then all 16 the forecast reaches. It closes when the pointer leaves the notch, and the notch opens again on its page. |

### Modules

| Key                         | Type                              | Default  | Description                                                                                              |
| --------------------------- | --------------------------------- | -------- | -------------------------------------------------------------------------------------------------------- |
| `bloom-calendar-enabled`    | `"true"` / `"false"`              | `"true"` | Enable calendar/timer mode in the notch.                                                                 |
| `bloom-music-mode-enabled`  | `"true"` / `"false"`              | `"true"` | Enable interactive music media widget.                                                                   |
| `bloom-music-compact-notch` | `"true"` / `"false"`              | `"true"` | Show compact music display (visualizer + artwork) in collapsed notch.                                    |
| `bloom-music-rest` | `"player"` / `"widgets"` / `"compact"` | `"player"` | What the notch shows at rest while music plays (Settings > Notch > While Music Plays): the full player (the same as when pointed at), the clock and widgets with the full player under them, or the small pill whose artwork opens the player. |
| `bloom-bt-bubble` | `"true"` / `"false"` | `"true"` | The battery bubble beside the notch while a Bluetooth device is connected: each device's type and battery (Settings > Notch > Bluetooth). A click opens the Bluetooth page. |
| `bloom-bt-low-battery` | number string (percent), `"0"` = off | `"20"` | A notification when a connected Bluetooth device is at this level or less, once until it is charged above it. Batteries are red at this level. |
| `bloom-notch-notes-view` | `"all"` / `"notes"` / `"todos"` | `"all"` | What the notch's Notes page lists: both sections (Notes and To-Do), or one of them. |
| `bloom-notch-note-folders` | JSON array of `{ id, name, kind: "notes"\|"todos"\|"shared", created, color?, icon? }` | `"[]"` | Folders for the notch's notes and to-dos: a notes folder holds notes, a to-do folder to-dos, a shared one both (a project). `color` is one of `accent` (Windows' accent colour), `red`, `orange`, `yellow`, `green`, `teal`, `sky`, `blue`, `violet`, `pink`, `grey` (absent: by kind, yellow / blue / violet); `icon` is the folder's own picture, a 64 px PNG data URL made from the PNG or JPG picked (it stays on the PC). Both set with the palette button on the folder's line. Made with the folder button or "+ New folder…" in the folder filter; renamed and deleted from its line in the list (deleting keeps what was in it, in no folder). An item's folder is its `folder` (a folder id) in `bloom-notch-notes`, set with the folder button on its line; with a folder picked in the filter, new items go in it. |
| `bloom-notch-notes-folder` | `""` / `"none"` / a folder id | `""` | The folder filter: all (each section's folders as lines that open to their items, then the items in none), only the items in no folder, or only one folder's items. |
| `bloom-notch-notes-folders-open` | JSON array of folder ids | `"[]"` | Folders open in All's Folders section (each closed until opened). All shows Folders (each opening to its notes, then its to-dos), then the notes in no folder, then the to-dos in no folder; Notes and To-Do show every note (or to-do) in one list, each in a folder tagged with its colour, picture and name. |
| `bloom-notch-notes-open` | a note's id, or `""` | `""` | The note open as a full page: kept until Back (or the note is deleted), so the notch comes back to it after it closes, after another page, and after a restart. |
| `bloom-notes-keep-formatting` | `"true"` / `"false"` | `"false"` | Settings > Notch > Pages > Notes > New Lines Keep Formatting: on, a new line goes on in the bold, italic, underline or strikethrough it was written in; off, it starts plain (turn one back on with its button or Ctrl+B, I, U). The format buttons light up in Windows' accent colour while on. |
| `bloom-notch-notes-sort` | `"newest"` / `"oldest"` / `"az"` / `"za"` | `"newest"` | The order of the Notes page's lists (open to-dos always come before done ones). |
| `bloom-notch-remember-panel` | `"true"` / `"false"` | `"true"` | Click opens the last-used panel when on; when off, click opens `bloom-notch-default-panel`. |
| `bloom-notch-default-panel` | `"calendar"` / `"command-center"` / `"shelf"` / `"notes"` / `"blitzit"` / `"ghelper"` | `"calendar"` | Page opened on click when panel memory is off (Settings > Notch > Pages > Opens On). If that page is off, Controls opens instead. |
| `bloom-notch-page-order` | JSON array of page ids | `["calendar","command-center","shelf","notes","blitzit","ghelper"]` | The order scrolling, swiping and the arrows go through the notch's pages (Settings > Notch > Pages). Pages missing from it go at the end; each page is switched on or off by its own setting. |
| `bloom-notch-last-panel`    | `"calendar"` / `"command-center"` | (unset)  | Last panel the notch was left on, saved by Bloom while panel memory is on. |
| `bloom-notch-click-to-open` | `"true"` / `"false"` | (legacy) | Old setting read only when `bloom-notch-remember-panel` is absent; `"false"` now selects fixed-panel behavior. |

### Shelf

| Key                   | Type                 | Default   | Description                                                                                                    |
| --------------------- | -------------------- | --------- | -------------------------------------------------------------------------------------------------------------- |
| `bloom-notch-shelf-open` | `"click"` / `"hover"` | `"click"` | How the shelf's bubble beside the pill opens the shelf (Settings > Notch > Shelf > Shelf Opens): `click`, only on a click; `hover`, when pointed at for a moment (or clicked), as the tray's: the notch widens to cover the bubble if needed. Either way it closes when the pointer leaves the notch. |
| `bloom-shelf-persist` | `"true"` / `"false"` | `"false"` | Keep notch shelf items across restarts. Off = items are cleared when Bloom closes. Max 10 items, newest first. Several items can be selected: a click on an item selects it or lets it go (also its round tick), Shift+click selects a range, Ctrl+A all; a double click opens a file (copies a text item). Dragging a selected item drags every selected file at once; the bar under the items opens, sends (LocalSend) or removes the selected; Delete removes them, Esc clears the selection, as does closing the notch. |
| `bloom-shelf-localsend` | `"true"` / `"false"` | `"true"` | A LocalSend button under the shelf's items: it turns picking on, and the picked items go to a nearby LocalSend device (found only while picking). |
| `bloom-shelf-localsend-receive-minutes` | number string | `"10"` | Receiving with LocalSend into the shelf (the shelf's "LocalSend: Enabled/Disabled" button) turns itself off after this many minutes without a transfer; `0` only when turned off. It is always off when Bloom starts. Received files are saved in Downloads. |

### Music Appearance

| Key                                | Type                      | Default     | Description                                                                                     |
| ---------------------------------- | ------------------------- | ----------- | ----------------------------------------------------------------------------------------------- |
| `bloom-media-layout`               | `"classic"` / `"compact"` | `"classic"` | Expanded player style. **classic** = large album art. **compact** = small thumbnail + controls. |
| `bloom-media-ambience-enabled`     | `"true"` / `"false"`      | `"true"`    | Colored ambient glow behind expanded album art.                                                 |
| `bloom-media-compact-glow-enabled` | `"true"` / `"false"`      | `"true"`    | Glow effect around the collapsed compact thumbnail.                                             |
| `bloom-media-visualizer-enabled`   | `"true"` / `"false"`      | `"true"`    | Audio visualizer bars in music mode. Also accepts `bloom-visualizer-enabled` (legacy alias).    |
| `bloom-media-album-art-enabled`    | `"true"` / `"false"`      | `"true"`    | Show album artwork in the notch music display.                                                  |

### Overlays

| Key                                | Type                 | Default  | Description                                                              |
| ---------------------------------- | -------------------- | -------- | ------------------------------------------------------------------------ |
| `bloom-volume-overlay-enabled`     | `"true"` / `"false"` | `"true"` | Show Bloom volume HUD when volume changes (replaces native Windows OSD). |
| `bloom-volume-edge-enabled`        | `"true"` / `"false"` | `"true"` | Trigger volume HUD by hovering the left screen edge.                     |
| `bloom-brightness-overlay-enabled` | `"true"` / `"false"` | `"true"` | Show Bloom brightness HUD when brightness changes.                       |
| `bloom-brightness-edge-enabled`    | `"true"` / `"false"` | `"true"` | Trigger brightness HUD by hovering the right screen edge.                |
| `bloom-brightness-key-step` | `"1"` / `"2"` / `"5"` / `"0"` | `"2"` | Percent a brightness key changes the brightness by, on any keyboard: keys that send HID brightness codes (seen through Raw Input) and laptop keys handled by the firmware. Bloom replaces Windows' 10% step; without a built-in screen the keys change external monitors over DDC/CI. `"0"` keeps Windows' own step. |

### Windows

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `bloom-window-memory` | `"true"` / `"false"` | `"true"` | Remember app windows' sizes and positions and restore them when the windows open again. Only the user's own moves and resizes are saved (dragging, snapping, maximising, Win+arrow keys), never an app sizing itself; a restored window is held in place for its first 2.5 s. Windows with a fixed title ("Steam", "Friends List") each keep their own size; windows titled after their document share one per app. Per app, Settings > Windows > Apps sets All windows / Main window only (ticked windows) / Off. Games are never sized, placed or saved: a program Windows' Game Bar lists as a game, one installed in a game launcher's library folder (Steam, Epic, GOG, Xbox, Riot, EA, Ubisoft, Amazon), or one whose window goes full screen in its first 20 s (never Windows' own programs such as File Explorer, nor the launchers themselves); nor is any window saved while it is full screen or within 5 s after. Kept in `window_positions.json` (`{"version":2,"apps":{path:{mode,windows}},"games":[path]}`; the first version's format is read and converted); activity is logged to `window-memory.log`. |
| `bloom-windows-snap-borders` | `"true"` / `"false"` | `"true"` | Windows snapped by Windows 11 (halves, thirds, quarters, Snap Layouts) lose Windows 11's border and get Bloom's own (below) instead; once they are no longer snapped (and when Bloom quits) they follow Windows' setting: no border, or the accent border when "Show accent colour on title bars and window borders" is on. Settings > Appearance > Window Borders. |
| `bloom-windows-snap-border-color` | `"#RRGGBB"` | `"#808080"` | Colour of Bloom's own border on snapped windows: one screen pixel wide along each edge. |
| `bloom-windows-snap-border-opacity` | number `"0"`–`"100"` | `"0"` | Opacity of that border in percent; `0` draws no border at all. |
| `bloom-dock-preview-style` | `"static"` / `"live"` | `"static"` | Dock window previews: a snapshot, or Windows' live preview of the window. |
| `bloom-notification-center` | `"windows"` / `"bloom"` | `"bloom"` with Bloom cards, else `"windows"` | What the notification button opens: Windows' notification center or Bloom's (top right, as tall as its notifications, scrolling past about six, grouped by app; buttons and replies work as in Windows). |

### Notifications

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `bloom-notify-style` | `"windows"` / `"bloom"` | `"windows"` | Windows' own pop-ups, or Bloom cards in Bloom's colors and opacity with the notification's buttons and reply box (Windows' pop-up is then hidden). |
| `bloom-notify-position` | `"default"` / `"top-right"` / `"top-left"` / `"bottom-right"` / `"bottom-left"` | `"default"` | Corner notifications come from, in either style. |
| `bloom-notify-radius` | number (px) | `"16"` | Corner rounding of Bloom cards. |
| `bloom-notify-duration` | number (seconds) | `"6"` | How long a Bloom card stays. |

### Integrations

| Key | Values | Default | Description |
| --- | --- | --- | --- |
| `bloom-notch-blitzit` | `"true"` / `"false"` | `"true"` | Scrolling or swiping on the notch also reaches Blitzit's page (add tasks, today's tasks, Blitz now). |
| `bloom-blitzit-server` | URL | `"https://core.blitzit.app/v3/mcp"` | Blitzit's connection for other apps (its MCP server). `https://integration-prd.blitzit.app/mcp` for Blitzit before version 3. The sign-in itself is not a setting: it is stored encrypted for this Windows user in `integrations\blitzit.bin` in Bloom's config folder. |
| `bloom-blitzit-tools` | JSON `{ create, lists, tasks, complete, move, reorder }` of tool names | `"{}"` | Which of Blitzit's actions Bloom uses, when chosen by hand in Settings > Integrations > Blitzit. Missing ones are found automatically from each action's name, description and inputs. |
| `bloom-ghelper-enabled` | `"true"` / `"false"` | `"true"` | Settings > Integrations > G-Helper: Bloom's G-Helper integration (its page in the notch: mode, GPU mode, screen, charge limit; and watching G-Helper). Connect / the × in Settings > Integrations switch it on and off. Shown only on a PC where G-Helper is installed. |
| `bloom-ghelper-exe` | path | none | Where G-Helper was last seen running from, to start it again when it isn't running. Kept by Bloom. |
| `bloom-touchscreen-ids` | device IDs | none | The touchscreen Bloom's "Bloom Touchscreen Off/On" scheduled tasks were made for (Toggle Touchscreen from a hotkey). Made again, with one Windows prompt, when it changes. Kept by Bloom. |
| `bloom-blitzit-list` | JSON `{ id, name }` | none | The Blitzit list new tasks go in, last chosen in the notch. |
| `bloom-blitzit-column` | text | `""` | The column shown in the list view, which new tasks go in (Today, This week, …); Today when not set. |
| `bloom-blitzit-view` | `"list"` / `"board"` | `"list"` | Blitzit's notch page as the list (add tasks to the list you're on) or as the board (Kanban: every column side by side, drag tasks between them). The lists and tasks, and changes waiting for a connection, aren't settings: they're kept in `integrations\blitzit-cache.json` and `integrations\blitzit-queue.json` in Bloom's config folder. |

### Search Bar Pill

| Key                                | Type                                   | Default       | Description                                                                                                       |
| ---------------------------------- | -------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------- |
| `bloom-launcher-enabled`           | `"true"` / `"false"`                   | `"true"`      | Turn the search bar and its shortcuts on or off.                                                                  |
| `bloom-launcher-hotkey`            | string                                 | `"Alt+Space"` | Shortcut that opens the search bar, e.g. `"Alt+Space"`, `"Ctrl+Shift+K"`, `"Win+F2"`.                             |
| `bloom-launcher-ignore-fullscreen` | `"true"` / `"false"`                   | `"false"`     | Ignore the shortcut while a full-screen app or game is in front.                                                  |
| `bloom-hotkey-screen-off` | shortcut text (`"Ctrl+Alt+B"`) or `""` | `""` | Settings > General > Shortcuts > Screen Off: turns the screen off (media keeps playing). Works everywhere, also with the search bar off. |
| `bloom-hotkey-notification-center` | shortcut text or `""` | `""` | Settings > General > Shortcuts > Notification Center: opens (and closes) the notification center the bell opens. |
| `bloom-hotkey-ghelper` | JSON array of `{ hotkey, action }` | `"[]"` | Settings > Integrations > G-Helper > Key Bindings: your hotkey (any keyboard) for each of G-Helper's keys (`action` is `key:m1` … `key:fnv`). It does what that key is set to do in G-Helper, read each time it is pressed. |
| `bloom-launcher-position`          | `"notch"` / `"upper"` / `"center"`     | `"notch"`     | Where the search bar opens: under the notch, a quarter down the screen, or near the middle.                       |
| `bloom-launcher-screen`            | `"cursor"` / `"focus"` / `"primary"`   | `"cursor"`    | Which monitor it opens on: the one with the mouse, the one with the active window, or the main monitor.           |
| `bloom-launcher-query-hotkeys`     | JSON array of `{ "hotkey", "query" }`  | `"[]"`        | Extra shortcuts that open the search bar with a search already typed in.                                          |
| `bloom-launcher-config`            | JSON object                            | (built in)    | Everything else on the Search Bar Pill page: plugins, keywords, web searches, file search, shell and more.        |

### Appearance

| Key                      | Type                                             | Default     | Description                                                                                                                                                 |
| ------------------------ | ------------------------------------------------ | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bloom-theme-mode`       | `"dark"` / `"light"` / `"custom"` / `"adaptive"` | `"dark"`    | Theme mode. **dark** = dark translucent. **light** = light translucent. **custom** = user-picked color. **adaptive** = follows Windows system accent color. |
| `bloom-theme-color`      | hex string                                       | `"#007aff"` | Custom theme color (used in `custom` and `adaptive` modes).                                                                                                 |
| `bloom-theme-opacity`    | float string                                     | `"0.80"`    | Background opacity (0.1 to 1.0).                                                                                                                            |
| `bloom-theme-saturation` | float string                                     | `"0.50"`    | Color saturation for custom/adaptive themes (0.0 to 1.0).                                                                                                   |
| `bloom-theme-brightness` | float string                                     | `"0.15"`    | Background brightness for custom/adaptive themes (0.0 to 1.0).                                                                                              |
| `bloom-corners-enabled`  | `"true"` / `"false"`                             | `"false"`   | Render rounded screen corner overlays on top edges.                                                                                                         |

### Status Widgets

| Key                    | Type        | Default                                    | Description                                                                                                 |
| ---------------------- | ----------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `bloom-status-widgets` | JSON string | `{"left":["weather"],"right":["battery"]}` | Widget layout in collapsed notch. Available: `"weather"`, `"battery"`, `"cpu"`, `"ram"`, `"disk"`, `"net"`, `"awake"` (keep awake and the sleep timer, below: a cup while keeping awake, a moon while a timer runs, with the time left; clicked, keeping awake turns on, as last used, or off; pointed at for a moment, the Awake panel opens as a quick look). A stored `"tray"` (once a status widget) is left out: the tray is the tray widget beside the pill (`bloom-notch-tray-bubble`). |

Example:

```json
{
	"bloom-status-widgets": "{\"left\":[\"cpu\",\"ram\"],\"right\":[\"battery\",\"net\"]}"
}
```

### Power Timer (keys `bloom-awake-*`)

Keep the PC (and the screen) awake, and a sleep timer, without a separate app (the notch's status widget `"awake"`, the dock widget `awake`). Bloom holds Windows awake from its own thread (`SetThreadExecutionState`, the same request Awake-type apps and video players make); nothing in Windows' power settings is changed, and it ends when Bloom quits. What is running is kept in `awake.json` in Bloom's data folder, so it carries on after a restart of Bloom until it runs out; changes are sent to the notch and the dock as `awake-changed`.

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `bloom-awake-last` | JSON `{ minutes: number\|null, display: boolean }` | `{"minutes":null,"display":true}` | The last way of keeping awake used from the panel: what a click on the widget turns on. `minutes` `null` = until turned off; `display` keeps the screen on too. |
| `bloom-awake-last-action` | `"sleep"`\|`"shutdown"`\|`"restart"`\|`"lock"`\|`"screen"` | `"sleep"` | What the timer does, as last chosen in the panel: the panel opens on it. |
| `bloom-awake-presets` | JSON array of `{ id, name, kind: "keep"\|"timer", minutes: number\|null, display?, action?: "sleep"\|"shutdown"\|"lock"\|"screen" }` | Presentation, Big download, Movie night, Music, screen off, Step away, Shut down tonight | The panel's named presets, in order: `keep` keeps awake for `minutes` (`null`: until turned off), with the screen on when `display`; `timer` starts the sleep timer with `action` after `minutes`. The panel's + makes one (name, kind, action or screen, minutes), the pencil shows × to remove them. |

The sleep timer does one thing when it runs out: `sleep` (Windows' sleep; Bloom checks that the PC really sleeps, and if not turns the screen off, which starts Modern Standby, and asks again, a few times, unless somebody uses the PC), `shutdown` or `restart` (Windows' own countdown with its 1-minute warning, forced: at the end apps are asked to close and save their settings, and one that refuses can't keep the PC on; still on after that with nobody there, it is tried again; Cancel in the panel aborts it with `shutdown /a`), `lock` (the lock screen), `screen` (turns the screens off, as Bloom's black screen does). Starting a timer replaces the one running. While a timer waits, Bloom keeps the PC from sleeping for being idle (the screen may still turn off), as Bloom is paused while the PC sleeps; the lid and the power button still sleep it. A timer that came due while the PC slept anyway or Bloom wasn't running: a shut down or restart runs up to 12 hours late, with the warning, if nobody shows up at the PC within a minute and a half; sleep, lock and screen off are skipped; a timer set before Windows last started is dropped. Everything the timer does is written to `awake.log` (in diagnostics, with `awake.json`).

### System

| Key                            | Type                 | Default   | Description                                                                                          |
| ------------------------------ | -------------------- | --------- | ---------------------------------------------------------------------------------------------------- |
| `bloom-notch-scale` | number `"0.8"`–`"1.3"` (Settings steps 0.02) | `bloom-scale`, else `"1.0"` | Size of the notch and its text, the volume and brightness pop-ups and the settings window (Settings > Appearance > Notch Size). |
| `bloom-dock-scale` | number `"0.8"`–`"1.3"` | `bloom-scale`, else `"1.0"` | Size of the dock, its icons and its menus (Settings > Appearance > Dock Size). |
| `bloom-start-portals` | `"true"` / `"false"` | `"false"` | Portals starts as administrator as you sign in, through Bloom's scheduled task "Bloom Start Portals" (set up once with Windows' permission): Windows runs it at sign-in, alongside Bloom, at normal priority; it runs `bloom.exe --launch-portals`, which starts Portals at normal priority and keeps its loading pop-up off the screen. A task set up by an earlier Bloom (no sign-in trigger) is run by Bloom as Bloom starts, and Bloom asks once to update it. Each step is logged to `startup-timing.log`. Other scheduled tasks that start Portals are switched off meanwhile and back on when this is turned off (Settings > Integrations > Portals; Connect / the × in Settings > Integrations switch it too). |
| `bloom-startup-keep` | JSON `{ "entry name": { "on": true/false, "command": "..." } }` | `{}` | The apps held at Always on or Always off in Settings > General > Startup. When anything else changes such an app's startup entry or its switch (the app itself, an update, a cleaner), Bloom puts it back at once, a removed entry after about 15 to 40 seconds (so an uninstall isn't undone), and again as Bloom starts and as Windows shuts down. An app that Windows missed at sign-in because of it is started once, two minutes in. Switching the app in Windows' Settings or Task Manager changes the choice. Apps not listed are never touched; entries of all users can't be held (they need an administrator). Every change is logged to `startup-apps.log`. |
| `bloom-settings-sidebar-open` | JSON `{ category: true/false }` (Settings window's localStorage) | `{}` | Which categories in the Settings sidebar show their pages; the arrow beside each one shows or hides them, and going to one of a category's pages shows them. Replaces `bloom-settings-integrations-open`, read once. |
| `bloom-dock-gap` | number `"0"`–`"40"` | `"6"` | Space in screen pixels between the dock and snapped or maximized windows (Settings > Appearance > Dock Gap). |
| `bloom-scale`                  | float string         | `"1.0"`   | The one size for everything in older versions. A part without its own size (`bloom-notch-scale`, `bloom-dock-scale`) still uses it; Settings no longer changes it. |
| `bloom-low-battery-threshold`  | integer string       | `"20"`    | Battery percentage that triggers the low-battery alert pulse (5 to 50, step 5).                      |
| `bloom-time-format-24h`        | `"true"` / `"false"` | `"false"` | Use the 24-hour clock everywhere Bloom shows a time: the notch, the notification center, the search bar and its file preview, notes and Blitzit's sync time (`useClock24h`, read from settings.json and followed live). When `"false"`, the 12-hour clock with AM/PM. |

### Internal (Do Not Edit Manually)

| Key                 | Type     | Description                                                                           |
| ------------------- | -------- | ------------------------------------------------------------------------------------- |
| `bloom-first-run`   | sentinel | Set to `"done"` after first launch. Triggers splash screen if absent.                 |
| `bloom-app-version` | string   | Last known app version. If it differs from current, splash screen is shown on update. |

## Privacy

Bloom keeps everything on this PC. What goes online, and only while it is turned on:

- Weather (Settings > Notch > Weather): the picked city's coordinates to open-meteo.com for the forecast, and what you type in its city search to their place-name search.
- Search suggestions in the search bar (off unless turned on in Settings > Search Bar): what you type, to the engine picked there.
- Blitzit, when you connect it: your tasks, to Blitzit.
- LocalSend: files to and from devices on your own network only, when you send or turn receiving on.

Nothing else: no updates check (new builds come from the personal-build release), no usage statistics, no crash reports sent anywhere. Web search opens your own browser only when you press Enter.

Bloom follows Windows' own privacy choices (Settings > Privacy & security): with "Search history on this device" off, the search bar keeps no history of what you type or open, and shows none kept before; with "Let Windows improve Start and search results by tracking app launches" off, it doesn't learn which results you pick most, nor keep shell commands. They are read again each time the search bar opens.

Bloom's logs (its data folder) hold no window titles, tray tooltips, file or page names, or what notifications said: programs by file name, windows by their kind (or a short tag). The diagnostics export (Settings > About) also takes your user folder and user name out of everything in it.

## Event System

Bloom uses two Tauri events for settings synchronization:

### `settings-changed`

- **Emitted by:** `save_setting` command (frontend or backend)
- **Payload:** `{ "key": "bloom-...", "value": ... }`
- **Purpose:** Broadcasts changes made through the Bloom UI to all windows
- **Key format:** Bloom-prefixed keys as-is (e.g. `"bloom-dock-mode"`)

### `settings-external-changed`

- **Emitted by:** File watcher (detects external edits to `settings.json`)
- **Payload:** `{ "key": "bloom-...", "value": ... }` or `{ "key": "bloom-...", "value": null }` for removed keys
- **Purpose:** Broadcasts changes made by external editors (VS Code, notepad, scripts)
- **Key format:** Bloom-prefixed keys as-is
- **Behavior:** Also syncs values to `localStorage` for instant frontend reads

### Flow

```
External editor saves settings.json
    ↓
File watcher detects change (ReadDirectoryChangesW)
    ↓
Diffs against SETTINGS_CACHE
    ↓
Emits settings-external-changed for each changed/removed key
    ↓
useSettingsSync hook updates React state + localStorage
    ↓
useSettingsSync hook updates React state
    ↓
UI re-renders with new values
```

## Example: Changing Dock Mode via Script

```powershell
# PowerShell: switch dock to smart mode
$json = Get-Content "$env:APPDATA\bloom\settings.json" | ConvertFrom-Json
$json.'bloom-dock-mode' = 'smart'
$json | ConvertTo-Json | Set-Content "$env:APPDATA\bloom\settings.json"
```

```python
# Python: disable dock
import json, os
path = os.path.join(os.environ['APPDATA'], 'bloom', 'settings.json')
with open(path) as f: settings = json.load(f)
settings['bloom-dock-enabled'] = 'false'
with open(path, 'w') as f: json.dump(settings, f)
```

## Notes

- All boolean values are strings (`"true"` / `"false"`) for consistency with `localStorage`.
- The `useSettingsSync` hook auto-converts `"true"` / `"false"` strings to booleans.
- `auto-hide` mode values in `bloom-dock-mode` and `bloom-notch-mode` are legacy aliases for `smart` — they are mapped automatically.
- Windows the dock leaves out although they look like app windows (cloaked by their app, fully see-through, parked off the screen) are written once each, with the reason, to `dock-windows.log` in Bloom's data folder (Settings > About > Diagnostics includes it). A minimised window always counts as open, as on the taskbar.
- Changing `bloom-notch-scale`, `bloom-dock-scale` or `bloom-scale` triggers AppBar re-registration to adjust reserved screen space.
- Settings → General → Reset to Defaults removes every `bloom-` key from `settings.json` and `localStorage` (except the `bloom-first-run` / `bloom-app-version` lifecycle sentinels), then restarts Bloom. Pinned apps (`pinned_apps.json`) and uploaded icons (`custom_icons/`) are preserved.
- Theme changes (`bloom-theme-*`) are applied by reading all theme values from `localStorage` and calling `applyTheme()` — the theme system depends on all five theme keys being in sync.
