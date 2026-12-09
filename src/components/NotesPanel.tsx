import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
	ArrowDownUp,
	Check,
	ChevronRight,
	Folder,
	FolderInput,
	FolderPlus,
	ListTodo,
	Maximize2,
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
}

export const FOLDERS_KEY = "bloom-notch-note-folders";
const FOLDER_FILTER_KEY = "bloom-notch-notes-folder";
const COLLAPSED_KEY = "bloom-notch-notes-collapsed";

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

/** A line of the list: a folder (with how many it holds here), or an item. */
type ListLine =
	| { type: "folder"; folder: NoteFolder; count: number; open: boolean }
	| { type: "item"; item: NoteItem; nested: boolean };

/**
 * The list's sections as shown: with no folder picked, each section's
 * folders (that can hold its kind) as lines that open to their items, then
 * the items in no folder; with a folder picked, only its items; with "No
 * folder", only the items in none.
 */
function buildList(
	items: NoteItem[],
	folders: NoteFolder[],
	view: NotesView,
	filter: string,
	collapsed: Set<string>,
	sort: NotesSort
) {
	const known = new Set(folders.map((f) => f.id));
	const folderOf = (n: NoteItem) => (n.folder && known.has(n.folder) ? n.folder : "");
	const picked = folders.find((f) => f.id === filter);
	const out: { kind: "notes" | "todos"; lines: ListLine[]; count: number }[] = [];
	for (const kind of ["notes", "todos"] as const) {
		if (view === "notes" && kind === "todos") continue;
		if (view === "todos" && kind === "notes") continue;
		if (picked && !holds(picked, kind)) continue;
		const ofKind = items.filter((n) => (kind === "todos") === n.todo);
		const lines: ListLine[] = [];
		let count = 0;
		if (picked) {
			for (const item of sorted(ofKind.filter((n) => folderOf(n) === picked.id), sort, kind)) {
				lines.push({ type: "item", item, nested: false });
				count++;
			}
		} else {
			if (filter !== "none") {
				const mine = folders
					.filter((f) => holds(f, kind))
					.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
				for (const folder of mine) {
					const inside = ofKind.filter((n) => folderOf(n) === folder.id);
					const open = !collapsed.has(`${kind}:${folder.id}`);
					lines.push({ type: "folder", folder, count: inside.length, open });
					count += inside.length;
					if (open) {
						for (const item of sorted(inside, sort, kind)) lines.push({ type: "item", item, nested: true });
					}
				}
			}
			for (const item of sorted(ofKind.filter((n) => !folderOf(n)), sort, kind)) {
				lines.push({ type: "item", item, nested: false });
				count++;
			}
		}
		out.push({ kind, lines, count });
	}
	// In "All", a section with nothing in it isn't shown.
	return view === "all" ? out.filter((s) => s.lines.length > 0) : out;
}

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
	const [collapsed, setCollapsedState] = useState<Set<string>>(() => {
		try {
			return new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]"));
		} catch {
			return new Set();
		}
	});
	/** A folder being made (its kind and name), or renamed (its id). */
	const [folderDraft, setFolderDraft] = useState<{ id?: string; name: string; kind: NoteFolder["kind"] } | null>(
		null
	);
	const setFolders = (next: NoteFolder[]) => {
		setFoldersState(next);
		saveStoredSetting(FOLDERS_KEY, JSON.stringify(next));
	};
	const setFolderFilter = (next: string) => {
		setFolderFilterState(next);
		saveStoredSetting(FOLDER_FILTER_KEY, next);
	};
	const toggleFolder = (key: string) => {
		const next = new Set(collapsed);
		if (next.has(key)) next.delete(key);
		else next.add(key);
		setCollapsedState(next);
		saveStoredSetting(COLLAPSED_KEY, JSON.stringify([...next]));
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
			setFolderDraft(null);
			return;
		}
		if (folderDraft.id) {
			setFolders(folders.map((f) => (f.id === folderDraft.id ? { ...f, name } : f)));
		} else {
			const folder: NoteFolder = { id: newId(), name, kind: folderDraft.kind, created: Date.now() };
			setFolders([...folders, folder]);
		}
		setFolderDraft(null);
		onPinChange(false);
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
		() => buildList(items, folders, view, folderFilter, collapsed, sort),
		[items, folders, view, folderFilter, collapsed, sort]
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
	const renderItem = (item: NoteItem, nested: boolean, kind: "notes" | "todos") => {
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
				{editing !== item.id && (homes.length > 0 || item.folder) && (
					<label className="notes-delete notes-move" title="Move to a folder">
						<FolderInput size={11} />
						<select
							value={item.folder && folders.some((f) => f.id === item.folder) ? item.folder : ""}
							onChange={(e) => moveTo(item, e.target.value)}
						>
							<option value="">In no folder</option>
							{homes.map((f) => (
								<option key={f.id} value={f.id}>
									{f.name}
									{f.kind === "shared" ? " (shared)" : ""}
								</option>
							))}
						</select>
					</label>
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
		<div className="notes-panel" onClick={(e) => e.stopPropagation()}>
			{folderDraft ? (
				<div className="notes-input-row">
					<select
						className="notes-folder-kind"
						title="What the folder holds"
						value={folderDraft.kind}
						disabled={!!folderDraft.id}
						onChange={(e) => setFolderDraft({ ...folderDraft, kind: e.target.value as NoteFolder["kind"] })}
					>
						<option value="notes">Notes folder</option>
						<option value="todos">To-Do folder</option>
						<option value="shared">Shared (both)</option>
					</select>
					<input
						className="notes-input"
						autoFocus
						placeholder={folderDraft.id ? "Folder's new name" : "Folder name, e.g. a project"}
						value={folderDraft.name}
						spellCheck={false}
						onChange={(e) => setFolderDraft({ ...folderDraft, name: e.target.value })}
						onFocus={() => onPinChange(true)}
						onBlur={() => onPinChange(false)}
						onKeyDown={(e) => {
							e.stopPropagation();
							if (e.key === "Enter") saveFolderDraft();
							if (e.key === "Escape") {
								setFolderDraft(null);
								onPinChange(false);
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
			<div className="notes-input-row">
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
					<label
						className={`notes-folder-filter${folderFilter ? " active" : ""}`}
						title="Show a folder (or all)"
					>
						<Folder size={11} />
						<span>
							{pickedFolder ? pickedFolder.name : folderFilter === "none" ? "No folder" : "All folders"}
						</span>
						<select
							value={pickedFolder || folderFilter === "none" ? folderFilter : ""}
							onChange={(e) => {
								if (e.target.value === "+") {
									setFolderDraft({
										name: "",
										kind: view === "notes" ? "notes" : view === "todos" ? "todos" : "shared"
									});
									return;
								}
								setFolderFilter(e.target.value);
							}}
						>
							<option value="">All folders</option>
							<option value="none">In no folder</option>
							{(["shared", "notes", "todos"] as const).map((kind) => {
								const mine = folders
									.filter((f) => f.kind === kind)
									.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
								return mine.length ? (
									<optgroup key={kind} label={kind === "shared" ? "Shared" : `${FOLDER_KIND_LABEL[kind]} folders`}>
										{mine.map((f) => (
											<option key={f.id} value={f.id}>
												{f.name} ({items.filter((n) => n.folder === f.id).length})
											</option>
										))}
									</optgroup>
								) : null;
							})}
							<option value="+">+ New folder…</option>
						</select>
					</label>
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
				<div className="notes-list" style={{ maxHeight: LIST_MAX_HEIGHT }}>
					{list.map((section) => (
						<div key={section.kind} className="notes-section">
							{view === "all" && (
								<div className="notes-section-title" style={{ height: HEADER_HEIGHT }}>
									{section.kind === "notes" ? "Notes" : "To-Do"}
									<span>{section.count}</span>
								</div>
							)}
							{section.lines.map((line) =>
								line.type === "folder" ? (
									<div
										key={`${section.kind}:${line.folder.id}`}
										className={`notes-row notes-folder${line.open ? " open" : ""}`}
										style={{ minHeight: NOTES_ROW_HEIGHT }}
										onClick={() => toggleFolder(`${section.kind}:${line.folder.id}`)}
										title={line.open ? "Close the folder" : "Open the folder"}
									>
										<ChevronRight size={12} className="notes-folder-chevron" />
										<Folder size={13} className={`notes-folder-icon notes-folder-icon--${line.folder.kind}`} />
										<span className="notes-text">
											{line.folder.name}
											{line.folder.kind === "shared" && <span className="notes-folder-tag">Shared</span>}
										</span>
										<span className="notes-folder-count">{line.count}</span>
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
									renderItem(line.item, line.nested, section.kind)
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
		</div>
	);
});
