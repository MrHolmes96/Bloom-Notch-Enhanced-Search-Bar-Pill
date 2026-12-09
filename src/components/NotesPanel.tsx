import { lazy, memo, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
	ArrowDownUp,
	Check,
	ChevronDown,
	ChevronRight,
	Folder,
	FolderInput,
	FolderPlus,
	ImagePlus,
	ListTodo,
	Maximize2,
	Palette,
	Pencil,
	StickyNote,
	X
} from "lucide-react";
import { saveStoredSetting } from "../settings/useStoredSetting";
import { noteHasMore, noteTitle } from "./noteFormat";
import { setNoteItemDone } from "./noteTodos";
import { PanelBoundary } from "./PanelBoundary";
import "./NotesPanel.css";

// The editor (and its toolbar) is its own download, fetched when the notes
// page opens, so it is ready before a note is.
const loadNoteEditor = () => import("./NoteEditor");
const NoteEditor = lazy(loadNoteEditor);

/**
 * Quick notes and to-dos in the notch, for things that don't belong in a
 * calendar. They are shown in two sections, Notes and To-Do (or one of them),
 * sorted as chosen. To-dos can be ticked off and cleared; a note opens as a
 * full page in the notch on a double-click, for longer text, so no separate
 * notes app is needed.
 */

export interface NoteItem {
	id: string;
	text: string;
	todo: boolean;
	done: boolean;
	created: number;
	/** When the text was last changed (absent until it is). */
	updated?: number;
	/** The text is Markdown, as the note's editor writes it (notes from
	 * before the editor's toolbar are plain text). */
	md?: boolean;
	/** A note's own title for the list (else its first line shows). */
	title?: string;
	/** A note: its bullets and checklist items go to To-Do as they are written. */
	autoTodo?: boolean;
	/** A note: the words of its items made into to-dos (see noteTodos.ts). */
	todoLinks?: string[];
	/** A to-do made from a note's item: that note, and the item's words. */
	from?: { note: string; text: string };
	/** The folder it is in (absent: none). */
	folder?: string;
}

/**
 * A folder for notes, for to-dos, or shared (a project's notes and to-dos
 * together). Kept in `bloom-notch-note-folders`.
 */
export interface NoteFolder {
	id: string;
	name: string;
	kind: "notes" | "todos" | "shared";
	created: number;
	/** Its colour: one of FOLDER_COLORS' ids, or "accent" (absent: by kind). */
	color?: string;
	/** Its own picture, a small PNG as a data URL (absent: the folder icon). */
	icon?: string;
}

/** The colours a folder can have; "accent" follows Windows' accent colour. */
export const FOLDER_COLORS: { id: string; label: string; value: string }[] = [
	{ id: "accent", label: "Windows accent", value: "var(--windows-accent, #3b82f6)" },
	{ id: "red", label: "Red", value: "#f87171" },
	{ id: "orange", label: "Orange", value: "#fb923c" },
	{ id: "yellow", label: "Yellow", value: "#fbbf24" },
	{ id: "green", label: "Green", value: "#4ade80" },
	{ id: "teal", label: "Teal", value: "#2dd4bf" },
	{ id: "sky", label: "Sky", value: "#38bdf8" },
	{ id: "blue", label: "Blue", value: "#60a5fa" },
	{ id: "violet", label: "Violet", value: "#a78bfa" },
	{ id: "pink", label: "Pink", value: "#f472b6" },
	{ id: "grey", label: "Grey", value: "#a1a1aa" }
];
const KIND_COLOR: Record<NoteFolder["kind"], string> = { notes: "#fbbf24", todos: "#60a5fa", shared: "#a78bfa" };
export const folderColor = (folder: NoteFolder) =>
	FOLDER_COLORS.find((c) => c.id === folder.color)?.value ?? KIND_COLOR[folder.kind];

/** A folder's mark: its picture, or the folder icon on a tile in its colour. */
function FolderMark({ folder, size = 18 }: { folder: NoteFolder; size?: number }) {
	if (folder.icon) {
		return <img className="notes-folder-img" src={folder.icon} alt="" style={{ width: size, height: size }} draggable={false} />;
	}
	return (
		<span
			className="notes-folder-mark"
			style={{ width: size, height: size, ["--folder-color" as string]: folderColor(folder) }}
		>
			<Folder size={Math.round(size * 0.62)} strokeWidth={2.2} fill="currentColor" fillOpacity={0.28} />
		</span>
	);
}

/** A picture made into a 64 px square PNG (cropped to fill), small enough to
 * keep with the folders. */
const squareIcon = (file: File) =>
	new Promise<string>((resolve, reject) => {
		const url = URL.createObjectURL(file);
		const img = new Image();
		img.onload = () => {
			const side = 64;
			const canvas = document.createElement("canvas");
			canvas.width = side;
			canvas.height = side;
			const ctx = canvas.getContext("2d");
			if (!ctx) return reject(new Error("no canvas"));
			const scale = Math.max(side / img.naturalWidth, side / img.naturalHeight);
			const w = img.naturalWidth * scale;
			const h = img.naturalHeight * scale;
			ctx.imageSmoothingQuality = "high";
			ctx.drawImage(img, (side - w) / 2, (side - h) / 2, w, h);
			URL.revokeObjectURL(url);
			resolve(canvas.toDataURL("image/png"));
		};
		img.onerror = () => {
			URL.revokeObjectURL(url);
			reject(new Error("not a picture"));
		};
		img.src = url;
	});

/**
 * A menu inside the notes page, next to what opened it: below it, or above
 * when there is more room there, scrolling if it is longer than the room. It
 * stays in the notch (a Windows drop-down list is a window of its own, and
 * moving onto it closed the notch).
 */
function NotesMenu({
	anchor,
	panel,
	onClose,
	children,
	width = 190
}: {
	anchor: HTMLElement;
	panel: HTMLElement;
	onClose: () => void;
	children: ReactNode;
	width?: number;
}) {
	const ref = useRef<HTMLDivElement>(null);
	const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number; maxHeight: number } | null>(null);
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		const pr = panel.getBoundingClientRect();
		// The notch may be zoomed: work in its own pixels.
		const z = pr.width / (panel.offsetWidth || pr.width) || 1;
		const ar = anchor.getBoundingClientRect();
		const below = (pr.bottom - ar.bottom) / z - 6;
		const above = (ar.top - pr.top) / z - 6;
		const natural = el.scrollHeight;
		const left = Math.min(Math.max(6, (ar.right - pr.left) / z - width), panel.offsetWidth - width - 6);
		if (natural <= below || below >= above) {
			setPlace({ left, top: (ar.bottom - pr.top) / z + 4, maxHeight: Math.max(60, below - 4) });
		} else {
			setPlace({ left, bottom: (pr.bottom - ar.top) / z + 4, maxHeight: Math.max(60, above - 4) });
		}
	}, [anchor, panel, width]);
	useEffect(() => {
		const away = (e: PointerEvent) => {
			const t = e.target as Node;
			if (ref.current?.contains(t) || anchor.contains(t)) return;
			onClose();
		};
		const key = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.stopPropagation();
				onClose();
			}
		};
		document.addEventListener("pointerdown", away, true);
		document.addEventListener("keydown", key, true);
		return () => {
			document.removeEventListener("pointerdown", away, true);
			document.removeEventListener("keydown", key, true);
		};
	}, [anchor, onClose]);
	return (
		<div
			ref={ref}
			className="notes-menu notes-menu-list"
			style={{
				width,
				left: place?.left ?? 0,
				top: place?.top,
				bottom: place?.bottom,
				maxHeight: place?.maxHeight,
				visibility: place ? "visible" : "hidden"
			}}
			onClick={(e) => e.stopPropagation()}
		>
			{children}
		</div>
	);
}

function MenuItem({
	icon,
	label,
	hint,
	checked,
	onPick
}: {
	icon?: ReactNode;
	label: ReactNode;
	hint?: ReactNode;
	checked?: boolean;
	onPick: () => void;
}) {
	return (
		<button
			type="button"
			className={`notes-menu-item${checked ? " checked" : ""}`}
			// A box being typed in (a folder's name) keeps its place.
			onMouseDown={(e) => e.preventDefault()}
			onClick={onPick}
		>
			<span className="notes-menu-icon">{icon}</span>
			<span className="notes-menu-label">{label}</span>
			{hint !== undefined && <span className="notes-menu-hint">{hint}</span>}
			{checked && <Check size={12} strokeWidth={2.6} className="notes-menu-check" />}
		</button>
	);
}

export const FOLDERS_KEY = "bloom-notch-note-folders";
const FOLDER_FILTER_KEY = "bloom-notch-notes-folder";
/** The folders open in the list (closed until opened). */
const OPENED_KEY = "bloom-notch-notes-folders-open";

export function parseFolders(raw: unknown): NoteFolder[] {
	try {
		const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
		return Array.isArray(parsed)
			? parsed.filter(
					(f) =>
						f &&
						typeof f.id === "string" &&
						typeof f.name === "string" &&
						(f.kind === "notes" || f.kind === "todos" || f.kind === "shared")
				)
			: [];
	} catch {
		return [];
	}
}

/** Whether a folder can hold notes (or to-dos). */
const holds = (folder: NoteFolder, kind: "notes" | "todos") =>
	folder.kind === "shared" || folder.kind === kind;

const FOLDER_KIND_NAME: Record<NoteFolder["kind"], string> = {
	notes: "Notes folder",
	todos: "To-Do folder",
	shared: "Shared (both)"
};

const FOLDER_KIND_LABEL: Record<NoteFolder["kind"], string> = {
	notes: "Notes",
	todos: "To-Do",
	shared: "Shared"
};

/** What the note's editor hands over with its text (see noteTodos.ts). */
export interface TodoSync {
	/** Items to make into to-dos. */
	add: { text: string; done: boolean }[];
	/** Linked items whose words changed. */
	renamed: { from: string; to: string }[];
	/** Each linked item, ticked or struck through or not. */
	states: { text: string; done: boolean }[];
	/** The words of every linked item now. */
	links: string[];
}

/** How a note shows in the list: its title, else its first line. */
export function noteLabel(item: NoteItem): string {
	return item.title?.trim() || noteTitle(item.text, !!item.md);
}

export type NotesView = "all" | "notes" | "todos";
export type NotesSort = "newest" | "oldest" | "az" | "za";

/** What the notch needs to know to size itself around the panel. */
export interface NotesLayout {
	view: NotesView;
	/** A note is open as a full page. */
	editorOpen: boolean;
	/** The list's rows (items and folders) and section headings, as shown. */
	rows?: number;
	headers?: number;
}

export const NOTES_KEY = "bloom-notch-notes";
const VIEW_KEY = "bloom-notch-notes-view";
const SORT_KEY = "bloom-notch-notes-sort";
export const NOTES_ROW_HEIGHT = 30;
/** A section's heading in the list. */
const HEADER_HEIGHT = 22;
/** The list scrolls past this height. */
const LIST_MAX_HEIGHT = 5 * NOTES_ROW_HEIGHT + 2 * HEADER_HEIGHT;
/**
 * While a note is open the notch takes this share of the screen, from its top
 * edge: 68 % of its width and 63 % of its height, on any screen and size.
 */
const EDITOR_WIDTH_SHARE = 0.68;
const EDITOR_HEIGHT_SHARE = 0.63;

/** The notch's size with a note open, in the notch's own units (`scale` is
 * its size setting, which zooms it). */
export function notesEditorSize(scale: number) {
	const zoom = scale > 0 ? scale : 1;
	return {
		width: Math.round((window.screen.width * EDITOR_WIDTH_SHARE) / zoom),
		height: Math.round((window.screen.height * EDITOR_HEIGHT_SHARE) / zoom)
	};
}

const SORT_LABELS: Record<NotesSort, string> = {
	newest: "Newest",
	oldest: "Oldest",
	az: "A–Z",
	za: "Z–A"
};
const SORT_ORDER: NotesSort[] = ["newest", "oldest", "az", "za"];

export function parseNotes(raw: unknown): NoteItem[] {
	if (Array.isArray(raw)) return raw as NoteItem[];
	if (typeof raw !== "string" || !raw) return [];
	try {
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed)
			? parsed.filter((n) => n && typeof n.id === "string" && typeof n.text === "string")
			: [];
	} catch {
		return [];
	}
}

export const readNotesView = (value: unknown): NotesView =>
	value === "notes" || value === "todos" ? value : "all";
const readNotesSort = (value: unknown): NotesSort =>
	value === "oldest" || value === "az" || value === "za" ? value : "newest";

/** The note open as a full page, kept until "Back" (or it is deleted), so
 * the notch comes back to it: after closing, a restart, another page. */
const OPEN_NOTE_KEY = "bloom-notch-notes-open";

export const initialNotesLayout = (): NotesLayout => ({
	view: readNotesView(localStorage.getItem(VIEW_KEY)),
	editorOpen: !!localStorage.getItem(OPEN_NOTE_KEY)
});

/** The sections shown for a view, each with its items. */
function sections(items: NoteItem[], view: NotesView) {
	const notes = items.filter((n) => !n.todo);
	const todos = items.filter((n) => n.todo);
	const shown: { kind: "notes" | "todos"; items: NoteItem[] }[] = [];
	if (view !== "todos") shown.push({ kind: "notes", items: notes });
	if (view !== "notes") shown.push({ kind: "todos", items: todos });
	// In "All", an empty section isn't shown.
	return view === "all" ? shown.filter((s) => s.items.length > 0) : shown;
}

/** Panel height inside the open notch, below its 36 px header. */
export function notesPanelHeight(items: NoteItem[], layout: NotesLayout, scale = 1) {
	if (layout.editorOpen) return notesEditorSize(scale).height - 36;
	const shown = sections(items, layout.view);
	const rows = layout.rows ?? shown.reduce((sum, s) => sum + s.items.length, 0);
	const headers = layout.headers ?? (layout.view === "all" ? shown.length : 0);
	const content = rows * NOTES_ROW_HEIGHT + headers * HEADER_HEIGHT;
	const list = rows === 0 ? 34 : Math.min(content, LIST_MAX_HEIGHT);
	const clear = items.some((n) => n.done) && layout.view !== "notes" ? 28 : 0;
	// Padding, input row, gap, toolbar, gap, list, "clear done", padding.
	return 12 + 34 + 8 + 22 + 8 + list + clear + 12;
}

function sorted(items: NoteItem[], sort: NotesSort, kind: "notes" | "todos") {
	const list = [...items];
	const by: Record<NotesSort, (a: NoteItem, b: NoteItem) => number> = {
		newest: (a, b) => b.created - a.created,
		oldest: (a, b) => a.created - b.created,
		az: (a, b) => noteLabel(a).localeCompare(noteLabel(b), undefined, { sensitivity: "base" }),
		za: (a, b) => noteLabel(b).localeCompare(noteLabel(a), undefined, { sensitivity: "base" })
	};
	list.sort(by[sort]);
	// Open to-dos come before the ones that are done.
	if (kind === "todos") list.sort((a, b) => Number(a.done) - Number(b.done));
	return list;
}

/** A line of the list: a folder (with how many it holds), or an item (with
 * its folder, when the line should show where it belongs). */
type ListLine =
	| { type: "folder"; folder: NoteFolder; count: number; open: boolean }
	| { type: "item"; item: NoteItem; nested: boolean; tag?: NoteFolder };

type ListSection = { key: "folders" | "notes" | "todos"; lines: ListLine[]; count: number };

/**
 * The list as shown.
 * - All: Folders (each opens to its notes, then its to-dos), then the notes
 *   in no folder, then the to-dos in no folder; each folder once.
 * - Notes or To-Do: every note (or to-do) in one list, each in a folder
 *   tagged with it (its colour, picture and name).
 * With a folder picked in the filter, only what is in it (in All, as Notes
 * and To-Do); with "No folder", only what is in none.
 */
function buildList(
	items: NoteItem[],
	folders: NoteFolder[],
	view: NotesView,
	filter: string,
	opened: Set<string>,
	sort: NotesSort
): ListSection[] {
	const byId = new Map(folders.map((f) => [f.id, f]));
	const folderOf = (n: NoteItem) => (n.folder ? byId.get(n.folder) : undefined);
	const picked = byId.get(filter);
	const inView = (n: NoteItem) => {
		if (picked) return folderOf(n) === picked;
		if (filter === "none") return !folderOf(n);
		return true;
	};
	const notes = sorted(items.filter((n) => !n.todo && inView(n)), sort, "notes");
	const todos = sorted(items.filter((n) => n.todo && inView(n)), sort, "todos");
	const plain = (list: NoteItem[], tagged: boolean): ListLine[] =>
		list.map((item) => ({ type: "item", item, nested: false, tag: tagged ? folderOf(item) : undefined }));

	if (view !== "all") {
		const list = view === "notes" ? notes : todos;
		// Tags only where they tell something (not inside a picked folder).
		return [{ key: view, lines: plain(list, !picked), count: list.length }];
	}

	const out: ListSection[] = [];
	if (!picked && filter !== "none" && folders.length > 0) {
		const lines: ListLine[] = [];
		const mine = [...folders].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
		for (const folder of mine) {
			const inNotes = notes.filter((n) => folderOf(n) === folder);
			const inTodos = todos.filter((n) => folderOf(n) === folder);
			const open = opened.has(folder.id);
			lines.push({ type: "folder", folder, count: inNotes.length + inTodos.length, open });
			if (open) {
				for (const item of [...inNotes, ...inTodos]) lines.push({ type: "item", item, nested: true });
			}
		}
		out.push({ key: "folders", lines, count: folders.length });
	}
	const loose = (list: NoteItem[]) => (picked ? list : list.filter((n) => !folderOf(n)));
	const looseNotes = loose(notes);
	const looseTodos = loose(todos);
	if (looseNotes.length) out.push({ key: "notes", lines: plain(looseNotes, false), count: looseNotes.length });
	if (looseTodos.length) out.push({ key: "todos", lines: plain(looseTodos, false), count: looseTodos.length });
	return out;
}

const SECTION_TITLE: Record<ListSection["key"], string> = { folders: "Folders", notes: "Notes", todos: "To-Do" };

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

interface NotesPanelProps {
	items: NoteItem[];
	onChange: (next: NoteItem[]) => void;
	/** Keeps the notch open while typing. */
	onPinChange: (pinned: boolean) => void;
	/** The view and whether a note is open, for the notch's size. */
	onLayoutChange: (layout: NotesLayout) => void;
	/** The notch is open on the notes: an open note takes the keyboard. */
	active?: boolean;
}

// Drawn again only when the notes change, not on every redraw of the notch.
export const NotesPanel = memo(function NotesPanel({
	items,
	onChange,
	onPinChange,
	onLayoutChange,
	active = true
}: NotesPanelProps) {
	const [draft, setDraft] = useState("");
	const [todo, setTodo] = useState(() => localStorage.getItem("bloom-notch-notes-kind") !== "note");
	const [editing, setEditing] = useState<string | null>(null);
	/** A note's title is being edited (else a to-do's words). */
	const [editingTitle, setEditingTitle] = useState(false);
	const [editText, setEditText] = useState("");
	const [view, setViewState] = useState<NotesView>(() =>
		readNotesView(localStorage.getItem(VIEW_KEY))
	);
	const [sort, setSortState] = useState<NotesSort>(() =>
		readNotesSort(localStorage.getItem(SORT_KEY))
	);
	const [openNote, setOpenNoteState] = useState<string | null>(() => {
		const id = localStorage.getItem(OPEN_NOTE_KEY);
		return id && items.some((n) => n.id === id && !n.todo) ? id : null;
	});
	const setOpenNote = (id: string | null) => {
		setOpenNoteState(id);
		saveStoredSetting(OPEN_NOTE_KEY, id ?? "");
	};
	// Folders: notes', to-dos' and shared ones; the one picked in the filter
	// ("" all, "none" items in no folder); folders closed in the list.
	const [folders, setFoldersState] = useState<NoteFolder[]>(() =>
		parseFolders(localStorage.getItem(FOLDERS_KEY))
	);
	const [folderFilter, setFolderFilterState] = useState(
		() => localStorage.getItem(FOLDER_FILTER_KEY) ?? ""
	);
	const [opened, setOpenedState] = useState<Set<string>>(() => {
		try {
			return new Set(JSON.parse(localStorage.getItem(OPENED_KEY) ?? "[]"));
		} catch {
			return new Set();
		}
	});
	/** A folder being made (its kind and name), or renamed (its id). */
	const [folderDraft, setFolderDraft] = useState<{ id?: string; name: string; kind: NoteFolder["kind"] } | null>(
		null
	);
	/** The menu open in the page (in place of Windows' drop-down lists). */
	type MenuOpen =
		| { kind: "move"; itemId: string; anchor: HTMLElement }
		| { kind: "filter"; anchor: HTMLElement }
		| { kind: "folderKind"; anchor: HTMLElement }
		| { kind: "style"; folderId: string; anchor: HTMLElement };
	const [menu, setMenu] = useState<MenuOpen | null>(null);
	const closeMenu = useRef(() => setMenu(null)).current;
	const panelRef = useRef<HTMLDivElement>(null);
	const addInputRef = useRef<HTMLInputElement>(null);
	// Leaving the folder's name box with Enter or Esc goes back to the "Add"
	// box, so the notch stays as it was (open while typing) rather than
	// closing as if typing had stopped.
	const backToAddRef = useRef(false);
	useEffect(() => {
		if (!folderDraft && backToAddRef.current) {
			backToAddRef.current = false;
			addInputRef.current?.focus();
		}
	}, [folderDraft]);
	// A picture being picked for a folder: Windows' file window is a window of
	// its own, so the notch is held open until the pointer is back on it.
	const pickingRef = useRef<{ folderId: string; back: boolean } | null>(null);
	const iconInputRef = useRef<HTMLInputElement>(null);
	useEffect(() => {
		// Closing Windows' file window without a picture.
		const input = iconInputRef.current;
		if (!input) return;
		const cancel = () => void iconPicked(undefined);
		input.addEventListener("cancel", cancel);
		return () => input.removeEventListener("cancel", cancel);
	});
	const pickIcon = (folderId: string) => {
		pickingRef.current = { folderId, back: false };
		onPinChange(true);
		iconInputRef.current?.click();
	};
	const iconPicked = async (file: File | undefined) => {
		const picking = pickingRef.current;
		if (!picking) return;
		picking.back = true;
		if (!file) return;
		try {
			const icon = await squareIcon(file);
			setFolders(foldersRef.current.map((f) => (f.id === picking.folderId ? { ...f, icon } : f)));
		} catch (e) {
			console.warn("Folder picture:", e);
		}
	};
	const pointerBack = () => {
		if (pickingRef.current?.back) {
			pickingRef.current = null;
			onPinChange(false);
		}
	};
	const foldersRef = useRef(folders);
	foldersRef.current = folders;
	const setFolders = (next: NoteFolder[]) => {
		foldersRef.current = next;
		setFoldersState(next);
		saveStoredSetting(FOLDERS_KEY, JSON.stringify(next));
	};
	const setFolderFilter = (next: string) => {
		setFolderFilterState(next);
		saveStoredSetting(FOLDER_FILTER_KEY, next);
	};
	const toggleFolder = (id: string) => {
		const next = new Set(opened);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		setOpenedState(next);
		saveStoredSetting(OPENED_KEY, JSON.stringify([...next]));
	};
	// A folder deleted elsewhere: the filter goes back to all.
	const pickedFolder = folders.find((f) => f.id === folderFilter);
	useEffect(() => {
		if (folderFilter && folderFilter !== "none" && !pickedFolder) setFolderFilter("");
	}, [folderFilter, pickedFolder]);
	const saveFolderDraft = () => {
		if (!folderDraft) return;
		const name = folderDraft.name.trim();
		if (!name) {
			backToAddRef.current = true;
			setFolderDraft(null);
			return;
		}
		if (folderDraft.id) {
			setFolders(folders.map((f) => (f.id === folderDraft.id ? { ...f, name } : f)));
		} else {
			const folder: NoteFolder = { id: newId(), name, kind: folderDraft.kind, created: Date.now() };
			setFolders([...folders, folder]);
		}
		backToAddRef.current = true;
		setFolderDraft(null);
	};
	/** A folder goes; what was in it stays, in no folder. */
	const deleteFolder = (folder: NoteFolder) => {
		setFolders(folders.filter((f) => f.id !== folder.id));
		onChange(items.map((n) => (n.folder === folder.id ? { ...n, folder: undefined } : n)));
		if (folderFilter === folder.id) setFolderFilter("");
	};
	const moveTo = (item: NoteItem, folder: string) =>
		onChange(items.map((n) => (n.id === item.id ? { ...n, folder: folder || undefined } : n)));

	// The latest list, for the editor's saves (it keeps typing between them).
	const itemsRef = useRef(items);
	itemsRef.current = items;
	/** Hands on a new list made from `itemsRef`, which follows it at once, so
	 * a second change before the next draw builds on this one. */
	const commit = (next: NoteItem[]) => {
		itemsRef.current = next;
		onChange(next);
	};

	useEffect(() => {
		void loadNoteEditor();
	}, []);

	const list = useMemo(
		() => buildList(items, folders, view, folderFilter, opened, sort),
		[items, folders, view, folderFilter, opened, sort]
	);
	const listRows = list.reduce((sum, section) => sum + section.lines.length, 0);
	const listHeaders = view === "all" ? list.length : 0;
	useEffect(() => {
		onLayoutChange({ view, editorOpen: openNote !== null, rows: listRows, headers: listHeaders });
	}, [view, openNote, listRows, listHeaders]);

	// A note deleted elsewhere (another window) closes its page.
	useEffect(() => {
		if (openNote && !items.some((n) => n.id === openNote)) setOpenNote(null);
	}, [items, openNote]);

	const setView = (next: NotesView) => {
		setViewState(next);
		saveStoredSetting(VIEW_KEY, next);
	};
	const nextSort = () => {
		const next = SORT_ORDER[(SORT_ORDER.indexOf(sort) + 1) % SORT_ORDER.length];
		setSortState(next);
		saveStoredSetting(SORT_KEY, next);
	};

	const add = () => {
		const text = draft.trim();
		if (!text) return;
		const folder = pickedFolder && holds(pickedFolder, todo ? "todos" : "notes") ? pickedFolder.id : undefined;
		onChange([{ id: newId(), text, todo, done: false, created: Date.now(), folder }, ...items]);
		setDraft("");
		// A new item shows in its section.
		if (view !== "all" && (view === "todos") !== todo) setView("all");
	};

	/** Opens a new note as a full page, starting with what was typed. */
	const addFullNote = () => {
		const id = newId();
		const folder = pickedFolder && holds(pickedFolder, "notes") ? pickedFolder.id : undefined;
		onChange([
			{ id, text: draft, todo: false, done: false, created: Date.now(), folder },
			...items
		]);
		setDraft("");
		setOpenNote(id);
	};

	const update = (id: string, change: Partial<NoteItem>) =>
		onChange(items.map((n) => (n.id === id ? { ...n, ...change } : n)));

	const finishEdit = (save: boolean) => {
		if (save && editing) {
			const text = editText.trim();
			// A title left empty goes back to the note's first line.
			if (editingTitle) update(editing, { title: text || undefined });
			else if (text) update(editing, { text, updated: Date.now() });
		}
		setEditing(null);
		setEditingTitle(false);
		onPinChange(false);
	};

	/** Ticks a to-do off (or back on); one made from a note's item ticks or
	 * strikes that item in the note too. */
	const toggleDone = (item: NoteItem) => {
		const done = !item.done;
		const from = item.from;
		onChange(
			items.map((n) => {
				if (n.id === item.id) return { ...n, done };
				if (from && n.id === from.note && n.md) {
					const text = setNoteItemDone(n.text, from.text, done);
					return text === null ? n : { ...n, text };
				}
				return n;
			})
		);
	};

	/** The note's text, and what its editor says about its linked to-dos. */
	const saveFromEditor = (id: string, text: string, sync: TodoSync | null) => {
		const current = itemsRef.current;
		const known = current.find((n) => n.id === id);
		if (!known) return;
		let changed = false;
		let next = current;
		if (!(known.text === text && known.md)) {
			next = next.map((n) => (n.id === id ? { ...n, text, md: true, updated: Date.now() } : n));
			changed = true;
		}
		if (sync) {
			const renamed = new Map(sync.renamed.map((r) => [r.from, r.to]));
			const states = new Map(sync.states.map((s) => [s.text, s.done]));
			next = next.map((n) => {
				if (!n.todo || n.from?.note !== id) return n;
				let item = n;
				const to = renamed.get(n.from.text);
				if (to !== undefined) {
					item = {
						...item,
						// Words changed in the list stay as they were made there.
						text: item.text === n.from.text ? to : item.text,
						from: { note: id, text: to }
					};
				}
				const done = states.get(item.from!.text);
				if (done !== undefined && done !== item.done) item = { ...item, done };
				if (item !== n) changed = true;
				return item;
			});
			const now = Date.now();
			const added: NoteItem[] = sync.add
				.filter(
					(a) =>
						a.text &&
						!next.some((n) => n.todo && n.from?.note === id && n.from.text === a.text)
				)
				.map((a, i) => ({
					id: newId(),
					text: a.text,
					todo: true,
					done: a.done,
					created: now + i,
					from: { note: id, text: a.text }
				}));
			if (added.length) {
				next = [...added, ...next];
				changed = true;
			}
			const before = known.todoLinks ?? [];
			if (before.length !== sync.links.length || before.some((w, i) => w !== sync.links[i])) {
				next = next.map((n) => (n.id === id ? { ...n, todoLinks: sync.links } : n));
				changed = true;
			}
		}
		if (changed) commit(next);
	};

	const doneCount = items.filter((n) => n.done).length;
	const counts = {
		notes: items.filter((n) => !n.todo).length,
		todos: items.filter((n) => n.todo).length
	};

	/** An item's line: a to-do's tick or a note's dot, its words (double-click
	 * to edit a to-do or open a note), and on hover its folder, a note's
	 * title and delete. */
	const renderItem = (item: NoteItem, nested: boolean, tag?: NoteFolder) => {
		const kind = item.todo ? "todos" : "notes";
		const homes = folders
			.filter((f) => holds(f, kind))
			.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
		return (
			<div
				key={item.id}
				className={`notes-row${item.done ? " done" : ""}${nested ? " nested" : ""}`}
				style={{ minHeight: NOTES_ROW_HEIGHT }}
			>
				{item.todo ? (
					<button
						type="button"
						className={`notes-check${item.done ? " checked" : ""}`}
						title={item.done ? "Mark as not done" : "Mark as done"}
						onClick={() => toggleDone(item)}
					>
						{item.done && <Check size={11} strokeWidth={3} />}
					</button>
				) : (
					<span className="notes-dot" />
				)}
				{editing === item.id ? (
					<input
						className="notes-edit"
						autoFocus
						placeholder={editingTitle ? noteTitle(item.text, !!item.md) || "Title" : undefined}
						value={editText}
						onChange={(e) => setEditText(e.target.value)}
						onFocus={() => onPinChange(true)}
						onBlur={() => finishEdit(true)}
						onKeyDown={(e) => {
							e.stopPropagation();
							if (e.key === "Enter") finishEdit(true);
							if (e.key === "Escape") finishEdit(false);
						}}
					/>
				) : (
					<span
						className="notes-text"
						title={item.todo ? "Double-click to edit" : "Double-click to open"}
						onDoubleClick={() => {
							if (item.todo) {
								setEditing(item.id);
								setEditingTitle(false);
								setEditText(item.text);
							} else {
								setOpenNote(item.id);
							}
						}}
					>
						{(item.todo ? noteTitle(item.text, !!item.md) : noteLabel(item)) || "Empty note"}
						{!item.todo && !item.title?.trim() && noteHasMore(item.text) && (
							<span className="notes-more"> …</span>
						)}
					</span>
				)}
				{tag && editing !== item.id && (
					<span
						className="notes-item-tag"
						title={`In ${tag.name}`}
						style={{ ["--folder-color" as string]: folderColor(tag) }}
					>
						<FolderMark folder={tag} size={12} />
						<span>{tag.name}</span>
					</span>
				)}
				{editing !== item.id && (homes.length > 0 || item.folder) && (
					<button
						type="button"
						className={`notes-delete notes-move${menu?.kind === "move" && menu.itemId === item.id ? " open" : ""}`}
						title="Move to a folder"
						onClick={(e) =>
							setMenu(
								menu?.kind === "move" && menu.itemId === item.id
									? null
									: { kind: "move", itemId: item.id, anchor: e.currentTarget }
							)
						}
					>
						<FolderInput size={11} />
					</button>
				)}
				{!item.todo && editing !== item.id && (
					<button
						type="button"
						className="notes-delete"
						title="Give the note a title"
						onClick={() => {
							setEditing(item.id);
							setEditingTitle(true);
							setEditText(item.title ?? "");
						}}
					>
						<Pencil size={11} />
					</button>
				)}
				<button
					type="button"
					className="notes-delete"
					title="Delete"
					onClick={() => onChange(items.filter((n) => n.id !== item.id))}
				>
					<X size={12} />
				</button>
			</div>
		);
	};

	const byName = (a: NoteFolder, b: NoteFolder) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
	const countIn = (f: NoteFolder) => items.filter((n) => n.folder === f.id).length;

	/** The open menu's contents. */
	const renderMenu = (open: MenuOpen, panel: HTMLElement) => {
		const wrap = (children: ReactNode, width?: number) => (
			<NotesMenu anchor={open.anchor} panel={panel} onClose={closeMenu} width={width}>
				{children}
			</NotesMenu>
		);
		if (open.kind === "filter") {
			const pick = (value: string) => {
				setFolderFilter(value);
				setMenu(null);
			};
			return wrap(
				<>
					<MenuItem icon={<Folder size={12} />} label="All folders" checked={!folderFilter} onPick={() => pick("")} />
					<MenuItem
						icon={<Folder size={12} className="notes-menu-dim" />}
						label="In no folder"
						hint={items.filter((n) => !n.folder || !folders.some((f) => f.id === n.folder)).length}
						checked={folderFilter === "none"}
						onPick={() => pick("none")}
					/>
					{(["shared", "notes", "todos"] as const).map((kind) => {
						const mine = folders.filter((f) => f.kind === kind).sort(byName);
						return mine.length ? (
							<div key={kind}>
								<div className="notes-menu-heading">
									{kind === "shared" ? "Shared" : `${FOLDER_KIND_LABEL[kind]} folders`}
								</div>
								{mine.map((f) => (
									<MenuItem
										key={f.id}
										icon={<FolderMark folder={f} size={15} />}
										label={f.name}
										hint={countIn(f)}
										checked={folderFilter === f.id}
										onPick={() => pick(f.id)}
									/>
								))}
							</div>
						) : null;
					})}
					<div className="notes-menu-divider" />
					<MenuItem
						icon={<FolderPlus size={12} />}
						label="New folder…"
						onPick={() => {
							setMenu(null);
							setFolderDraft({
								name: "",
								kind: view === "notes" ? "notes" : view === "todos" ? "todos" : "shared"
							});
						}}
					/>
				</>,
				200
			);
		}
		if (open.kind === "move") {
			const item = items.find((n) => n.id === open.itemId);
			if (!item) return null;
			const kind = item.todo ? "todos" : "notes";
			const current = item.folder && folders.some((f) => f.id === item.folder) ? item.folder : "";
			const pick = (value: string) => {
				moveTo(item, value);
				setMenu(null);
			};
			return wrap(
				<>
					<div className="notes-menu-heading">Move to</div>
					<MenuItem
						icon={<Folder size={12} className="notes-menu-dim" />}
						label="No folder"
						checked={!current}
						onPick={() => pick("")}
					/>
					{folders
						.filter((f) => holds(f, kind))
						.sort(byName)
						.map((f) => (
							<MenuItem
								key={f.id}
								icon={<FolderMark folder={f} size={15} />}
								label={f.name}
								hint={f.kind === "shared" ? "Shared" : undefined}
								checked={current === f.id}
								onPick={() => pick(f.id)}
							/>
						))}
				</>
			);
		}
		if (open.kind === "folderKind") {
			return wrap(
				<>
					{(["notes", "todos", "shared"] as const).map((kind) => (
						<MenuItem
							key={kind}
							icon={<FolderMark folder={{ id: "", name: "", kind, created: 0 }} size={15} />}
							label={FOLDER_KIND_NAME[kind]}
							checked={folderDraft?.kind === kind}
							onPick={() => {
								if (folderDraft) setFolderDraft({ ...folderDraft, kind });
								setMenu(null);
							}}
						/>
					))}
				</>,
				170
			);
		}
		const folder = folders.find((f) => f.id === open.folderId);
		if (!folder) return null;
		const update = (patch: Partial<NoteFolder>) =>
			setFolders(foldersRef.current.map((f) => (f.id === folder.id ? { ...f, ...patch } : f)));
		return wrap(
			<>
				<div className="notes-menu-heading">Colour</div>
				<div className="notes-swatches">
					<button
						type="button"
						className={`notes-swatch notes-swatch--auto${!folder.color ? " picked" : ""}`}
						title={`Default (${FOLDER_KIND_LABEL[folder.kind]})`}
						style={{ ["--swatch" as string]: KIND_COLOR[folder.kind] }}
						onClick={() => update({ color: undefined })}
					/>
					{FOLDER_COLORS.map((c) => (
						<button
							key={c.id}
							type="button"
							className={`notes-swatch${folder.color === c.id ? " picked" : ""}${c.id === "accent" ? " notes-swatch--accent" : ""}`}
							title={c.label}
							style={{ ["--swatch" as string]: c.value }}
							onClick={() => update({ color: c.id })}
						/>
					))}
				</div>
				<div className="notes-menu-divider" />
				<div className="notes-menu-heading">Picture</div>
				<MenuItem
					icon={<ImagePlus size={12} />}
					label={folder.icon ? "Change the picture…" : "Use a picture…"}
					hint="PNG, JPG"
					onPick={() => {
						setMenu(null);
						pickIcon(folder.id);
					}}
				/>
				{folder.icon && (
					<MenuItem
						icon={<X size={12} />}
						label="Remove the picture"
						onPick={() => {
							update({ icon: undefined });
							setMenu(null);
						}}
					/>
				)}
			</>,
			200
		);
	};

	const note = openNote ? items.find((n) => n.id === openNote) : undefined;
	if (note) {
		return (
			<PanelBoundary key={note.id} page="Notes">
			<Suspense fallback={<div className="notes-panel notes-editor" />}>
			<NoteEditor
				key={note.id}
				note={note}
				active={active}
				onPinChange={onPinChange}
				onSave={(text, sync) => saveFromEditor(note.id, text, sync)}
				onTitle={(title) =>
					commit(
						itemsRef.current.map((n) =>
							n.id === note.id ? { ...n, title: title.trim() ? title : undefined } : n
						)
					)
				}
				onAutoTodo={(on) =>
					commit(itemsRef.current.map((n) => (n.id === note.id ? { ...n, autoTodo: on } : n)))
				}
				onClose={(text) => {
					const current = itemsRef.current;
					// A note left empty isn't kept.
					if (!text.trim()) onChange(current.filter((n) => n.id !== note.id));
					setOpenNote(null);
				}}
				onDelete={() => {
					onChange(itemsRef.current.filter((n) => n.id !== note.id));
					setOpenNote(null);
				}}
			/>
			</Suspense>
			</PanelBoundary>
		);
	}

	return (
		<div
			className="notes-panel"
			ref={panelRef}
			onClick={(e) => e.stopPropagation()}
			onPointerEnter={pointerBack}
			onPointerMove={pointerBack}
		>
			<input
				ref={iconInputRef}
				type="file"
				accept="image/png,image/jpeg,image/webp,image/gif,image/bmp,image/x-icon,.ico"
				hidden
				onChange={(e) => {
					void iconPicked(e.target.files?.[0]);
					e.target.value = "";
				}}
			/>
			{folderDraft ? (
				<div className="notes-input-row" key="folder-draft">
					<button
						type="button"
						className="notes-folder-kind"
						title="What the folder holds"
						disabled={!!folderDraft.id}
						onMouseDown={(e) => e.preventDefault()}
						onClick={(e) =>
							setMenu(menu?.kind === "folderKind" ? null : { kind: "folderKind", anchor: e.currentTarget })
						}
					>
						{FOLDER_KIND_NAME[folderDraft.kind]}
						{!folderDraft.id && <ChevronDown size={11} />}
					</button>
					<input
						className="notes-input"
						autoFocus
						placeholder={folderDraft.id ? "Folder's new name" : "Folder name, e.g. a project"}
						value={folderDraft.name}
						spellCheck={false}
						onChange={(e) => setFolderDraft({ ...folderDraft, name: e.target.value })}
						onFocus={() => onPinChange(true)}
						onBlur={() => {
							// Going back to the "Add" box keeps the notch held open.
							if (!backToAddRef.current) onPinChange(false);
						}}
						onKeyDown={(e) => {
							e.stopPropagation();
							if (e.key === "Enter") saveFolderDraft();
							if (e.key === "Escape") {
								backToAddRef.current = true;
								setFolderDraft(null);
							}
						}}
					/>
					<button type="button" className="notes-kind" title="Save the folder (Enter)" onClick={saveFolderDraft}>
						<Check size={14} />
					</button>
					<button
						type="button"
						className="notes-kind"
						title="Cancel (Esc)"
						onClick={() => {
							setFolderDraft(null);
							onPinChange(false);
						}}
					>
						<X size={14} />
					</button>
				</div>
			) : (
			<div className="notes-input-row" key="add">
				<button
					type="button"
					className="notes-kind"
					title={todo ? "Adding to-dos (click for notes)" : "Adding notes (click for to-dos)"}
					onClick={() => {
						const next = !todo;
						setTodo(next);
						localStorage.setItem("bloom-notch-notes-kind", next ? "todo" : "note");
					}}
				>
					{todo ? <ListTodo size={15} /> : <StickyNote size={15} />}
				</button>
				<input
					ref={addInputRef}
					className="notes-input"
					placeholder={todo ? "Add a to-do…" : "Add a note…"}
					value={draft}
					spellCheck={false}
					onChange={(e) => setDraft(e.target.value)}
					onFocus={() => onPinChange(true)}
					onBlur={() => onPinChange(false)}
					onKeyDown={(e) => {
						e.stopPropagation();
						// Shift+Enter writes a note as a full page.
						if (e.key === "Enter" && e.shiftKey && !todo) {
							e.preventDefault();
							addFullNote();
							return;
						}
						if (e.key === "Enter") add();
						if (e.key === "Escape") (e.target as HTMLInputElement).blur();
					}}
				/>
				{!todo && (
					<button
						type="button"
						className="notes-kind"
						title="Write a full note (Shift+Enter)"
						onClick={addFullNote}
					>
						<Maximize2 size={13} />
					</button>
				)}
			</div>
			)}

			<div className="notes-toolbar">
				<div className="notes-views" role="tablist">
					{(
						[
							["all", "All"],
							["notes", `Notes ${counts.notes}`],
							["todos", `To-Do ${counts.todos}`]
						] as [NotesView, string][]
					).map(([id, label]) => (
						<button
							key={id}
							type="button"
							role="tab"
							aria-selected={view === id}
							className={`notes-view${view === id ? " active" : ""}`}
							onClick={() => setView(id)}
						>
							{label}
						</button>
					))}
				</div>
				<div className="notes-tools-right">
					<button
						type="button"
						className={`notes-folder-filter${folderFilter ? " active" : ""}`}
						title="Show a folder (or all)"
						onClick={(e) => setMenu(menu?.kind === "filter" ? null : { kind: "filter", anchor: e.currentTarget })}
					>
						{pickedFolder ? <FolderMark folder={pickedFolder} size={13} /> : <Folder size={11} />}
						<span>
							{pickedFolder ? pickedFolder.name : folderFilter === "none" ? "No folder" : "All folders"}
						</span>
						<ChevronDown size={10} className="notes-folder-filter-caret" />
					</button>
					<button
						type="button"
						className="notes-sort notes-sort--icon"
						title="New folder"
						onClick={() =>
							setFolderDraft({
								name: "",
								kind: view === "notes" ? "notes" : view === "todos" ? "todos" : "shared"
							})
						}
					>
						<FolderPlus size={12} />
					</button>
					<button
						type="button"
						className="notes-sort"
						title={`Order: ${SORT_LABELS[sort]} first (click to change)`}
						onClick={nextSort}
					>
						<ArrowDownUp size={11} />
						{SORT_LABELS[sort]}
					</button>
				</div>
			</div>

			{list.every((section) => section.lines.length === 0) ? (
				<div className="notes-empty">
					{pickedFolder
						? `${pickedFolder.name} is empty. Type above and press Enter`
						: view === "todos"
							? "No to-dos. Type above and press Enter"
							: view === "notes"
								? "No notes. Type above and press Enter"
								: "Nothing here yet. Type above and press Enter"}
				</div>
			) : (
				<div className="notes-list" style={{ maxHeight: LIST_MAX_HEIGHT }} onScroll={() => menu && setMenu(null)}>
					{list.map((section) => (
						<div key={section.key} className="notes-section">
							{view === "all" && (
								<div className="notes-section-title" style={{ height: HEADER_HEIGHT }}>
									{SECTION_TITLE[section.key]}
									<span>{section.count}</span>
								</div>
							)}
							{section.lines.map((line) =>
								line.type === "folder" ? (
									<div
										key={`folder:${line.folder.id}`}
										className={`notes-row notes-folder${line.open ? " open" : ""}`}
										style={{ minHeight: NOTES_ROW_HEIGHT }}
										onClick={() => toggleFolder(line.folder.id)}
										title={line.open ? "Close the folder" : "Open the folder"}
									>
										<ChevronRight size={12} className="notes-folder-chevron" />
										<FolderMark folder={line.folder} />
										<span className="notes-text">
											{line.folder.name}
											{line.folder.kind === "shared" && (
												<span
													className="notes-folder-tag"
													style={{ ["--folder-color" as string]: folderColor(line.folder) }}
												>
													Shared
												</span>
											)}
										</span>
										<span className="notes-folder-count">{line.count}</span>
										<button
											type="button"
											className={`notes-delete${menu?.kind === "style" && menu.folderId === line.folder.id ? " open" : ""}`}
											title="Colour and picture"
											onClick={(e) => {
												e.stopPropagation();
												setMenu(
													menu?.kind === "style" && menu.folderId === line.folder.id
														? null
														: { kind: "style", folderId: line.folder.id, anchor: e.currentTarget }
												);
											}}
										>
											<Palette size={11} />
										</button>
										<button
											type="button"
											className="notes-delete"
											title="Rename the folder"
											onClick={(e) => {
												e.stopPropagation();
												setFolderDraft({ id: line.folder.id, name: line.folder.name, kind: line.folder.kind });
											}}
										>
											<Pencil size={11} />
										</button>
										<button
											type="button"
											className="notes-delete"
											title="Delete the folder (what is in it stays, in no folder)"
											onClick={(e) => {
												e.stopPropagation();
												deleteFolder(line.folder);
											}}
										>
											<X size={12} />
										</button>
									</div>
								) : (
									renderItem(line.item, line.nested, line.tag)
								)
							)}
						</div>
					))}
				</div>
			)}

			{doneCount > 0 && view !== "notes" && (
				<button
					type="button"
					className="notes-clear"
					onClick={() => onChange(items.filter((n) => !n.done))}
				>
					Clear {doneCount} done
				</button>
			)}

			{menu && panelRef.current && renderMenu(menu, panelRef.current)}
		</div>
	);
});
