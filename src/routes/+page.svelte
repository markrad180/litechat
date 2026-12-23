<script lang="ts">
	import { fade } from 'svelte/transition';
	import { onMount, tick, untrack } from 'svelte';
	import { replaceState } from '$app/navigation';
	import ConversationList from './components/ConversationList.svelte';
	import Message from './components/Message.svelte';
	import Composer from './components/Composer.svelte';
	import Settings from './components/Settings.svelte';
	import About from './components/About.svelte';
	import Lightbox from './components/Lightbox.svelte';
	import Servers from './components/Servers.svelte';
	import ModelPicker from './components/ModelPicker.svelte';
	import ReasoningPicker from './components/ReasoningPicker.svelte';
	import { page } from '$app/state';
	import { api } from '#lib/api.js';
	import { extractPastedFiles } from '#lib/clipboard.js';
	import { applyActiveVersion } from '#lib/tailors.js';
	import { getTheme, setTheme } from '#lib/theme.svelte.js';
	import { setAccent } from '#lib/accent.svelte.js';
	import { workingContext } from '#lib/models.js';
	import type {
		AttachmentMeta,
		AppConfig,
		Conversation,
		ConversationMeta,
		Folder,
		PendingAttachment,
		ReasoningLevel,
		Message as ChatMessage,
		ServerConfig,
		StorageInfo,
		TailorSubmitOptions
	} from '#lib/types.js';

	interface LiveTool {
		id: string;
		name: string;
		args: Record<string, unknown>;
		summary?: string;
	}

	// load() (+page.ts) fetched the config and applied theme/accent pre-render.
	// Every config mutation assigns the server's fresh (stripped) response here, so
	// the client never runs a divergent copy.
	let storage = $state<StorageInfo | null>(page.data.storage ?? null);
	let config = $state<AppConfig | null>(page.data.config ?? null);
	// The active server is what the app talks to; capability records live on it.
	// (client-side find: #lib/config pulls in node:fs, so it can't be imported here)
	const activeSrv = $derived.by(() => {
		const c = config; // const so the narrowing survives the find callback
		return c ? c.servers.find((s) => s.id === c.activeServerId) ?? null : null;
	});
	// No active server → the full-screen server flow (required mode, not closable).
	// Zero servers and a deleted active server both land here.
	const needsServer = $derived(!config || !activeSrv);

	let model = $state('');
	let conversations = $state<ConversationMeta[]>([]);
	let folders = $state<Folder[]>([]);
	let starredOnly = $state(false);
	let searchQuery = $state('');
	let draftFolderId = $state<string | null>(null);
	let searchJump = $state<{
		convId: string;
		matchIndices: number[];
		activeIdx: number;
		terms: string[];
		phrases: string[];
		prefixTerms: string[];
	} | null>(null);
	let matchBarEl: HTMLDivElement | null = $state(null);
	let versionSlack = $state(0);
	let active = $state<Conversation | null>(null);
	const activeMatchBar = $derived(
		searchJump && active && searchJump.convId === active.id && searchJump.matchIndices.length > 0
			? searchJump
			: null
	);
	const activeMatchMessageIndex = $derived(
		activeMatchBar ? activeMatchBar.matchIndices[activeMatchBar.activeIdx] : null
	);
	const activeMatchIndexSet = $derived(
		activeMatchBar ? new Set(activeMatchBar.matchIndices) : null
	);
	let streaming = $state(false);
	let tailoring = $state<{
		convId: string;
		messageIndex: number;
		label: string;
		liveText: string;
		liveReasoning: string;
	} | null>(null);
	const busy = $derived(streaming || tailoring !== null);
	let externalUpdateNote = $state(false);
	let recoveryPath = $state('');
	let recoveryError = $state('');
	let recoveryBusy = $state(false);
	let aborter: AbortController | null = null; // in-flight turn; stop() aborts it
	let sentText = $state(''); // the user's just-sent message, shown before the server round-trip
	let trimmedNote = $state(''); // transient note (context-trim events, model swaps: orphaned-chat or mid-conversation); cleared on the next send
	let noteIsOrphanedModel = false;
	let refreshSeq = 0;
	let modelPickSeq = 0;
	let liveText = $state('');
	let liveReasoning = $state('');
	let liveTools = $state<LiveTool[]>([]);
	let livePhase = $state<'waiting' | 'thinking' | 'tools' | 'processing' | 'answering'>('waiting');
	let livePhaseSeq = $state(0);

	function setLivePhase(next: 'waiting' | 'thinking' | 'tools' | 'processing' | 'answering') {
		if (livePhase !== next) {
			livePhase = next;
			livePhaseSeq++;
		}
	}
	let error = $state('');
	let showSettings = $state(false);
	let serversOpen = $state(false);
	// Deleting the active server from the panel flips the full-screen gate on;
	// drop the panel flag so it doesn't re-render over the gate after re-add.
	$effect(() => {
		void needsServer;
		if (needsServer) serversOpen = false;
	});
	let aboutOpen = $state(false);
	let dragDepth = $state(0); // dragenter/leave pairs; >0 = a file drag is over the app
	const dragging = $derived(dragDepth > 0);
	let pendingDelete = $state<string | null>(null);
	let pendingDeleteFolder = $state<Folder | null>(null);
	let pendingShutdown = $state(false);
	let shutdownState = $state<'off' | 'stopping' | 'stopped'>('off');
	let chatEl: HTMLDivElement | null = $state(null);
	const savedSidebarW = page.data.config?.sidebarWidth;
	let sidebarW = $state(typeof savedSidebarW === 'number' && savedSidebarW >= 180 && savedSidebarW <= 480 ? savedSidebarW : 260);
	function persistSidebarW() {
		void api('/api/config', { method: 'PUT', body: JSON.stringify({ sidebarWidth: sidebarW }) });
	}

	// File drag over the app: counter balances enter/leave pairs across children,
	// so the overlay shows without flicker; only real file drags trigger it.
	function dragEnter(e: DragEvent) {
		if (
			e.dataTransfer?.types.includes('Files') &&
			!e.dataTransfer.types.includes('application/x-litechat-conv') &&
			!e.dataTransfer.types.includes('application/x-litechat-folder')
		) {
			dragDepth++;
		}
	}

	function dragLeave() {
		dragDepth = Math.max(0, dragDepth - 1);
	}

	function dragOver(e: DragEvent) {
		if (dragging) e.preventDefault(); // allow drop
	}

	function fileDrop(e: DragEvent) {
		e.preventDefault();
		dragDepth = 0;
		if (e.dataTransfer?.files.length) void attachFiles([...e.dataTransfer.files]);
	}

	// Long-press the logo for the About dialog.
	let logoTimer: ReturnType<typeof setTimeout> | null = null;
	function logoDown() {
		logoTimer = setTimeout(() => {
			logoTimer = null;
			aboutOpen = true;
		}, 600);
	}
	function logoCancel() {
		if (logoTimer) clearTimeout(logoTimer);
		logoTimer = null;
	}

	// Drag the divider: pointer capture keeps tracking even if the cursor leaves the 6px strip.
	function startResize(e: PointerEvent) {
		e.preventDefault();
		const el = e.currentTarget as HTMLElement;
		el.setPointerCapture(e.pointerId);
		const onMove = (ev: PointerEvent) => {
			sidebarW = Math.max(180, Math.min(480, ev.clientX));
		};
		// Commit once per drag session — the config round-trips to disk now.
		el.addEventListener('pointermove', onMove);
		el.addEventListener(
			'pointerup',
			() => {
				el.removeEventListener('pointermove', onMove);
				persistSidebarW();
			},
			{ once: true }
		);
	}

	// Page-level (like model), so the dock works before a conversation exists;
	// send() carries them into the conversation the first message creates.
	// Reasoning is restored from the conversation on open — it persists across
	// refreshes and only defaults to medium for a conversation created fresh.
	let webOn = $state(true);
	let reasoningLevel = $state<ReasoningLevel>('medium');
	let pending = $state<PendingAttachment[]>([]); // composer attachment chips
	// Lights the Vision pill: an image is loaded and goes out with the next turn.
	// 'ready' (not just non-error) so a doc upload's optimistic isImage can't flicker it on.
	const hasImage = $derived(pending.some((p) => p.isImage && p.status === 'ready'));
	// Shown in the optimistic bubble while streaming — same markup and URLs as the
	// post-finalize bubble, so the thumb never "pops in" when the turn settles.
	const pendingAtts = $derived.by(() => {
		const conv = active; // const so the guard's narrowing survives the callbacks
		if (!conv) return [];
		return pending
			.filter((p) => p.meta && conv.attachments?.some((a) => a.id === p.meta!.id))
			.map((p) => ({ ...p.meta!, url: `/api/conversations/${conv.id}/attachments/${p.meta!.id}` }));
	});
	let lightbox = $state<{ url: string; name: string } | null>(null);

	// A no-vision model (metadata-declared, or one whose image turn was rejected)
	// can't use staged images: demote ready image chips (attached before a model
	// switch, or before a rejection landed) and drop their bytes, so the server
	// never ships them into a turn. Docs stay attached — only isImage chips are touched.
	$effect(() => {
		if (activeSrv?.vision?.[model] !== false) return;
		const stale = pending.filter((p) => p.status === 'ready' && p.isImage && p.meta);
		if (!stale.length) return;
		pending = pending.map((p) =>
			stale.includes(p) ? { ...p, status: 'error', error: `Model “${model}” doesn’t support images` } : p
		);
		for (const p of stale) {
			if (!active) continue;
			const convId = active.id;
			const attId = p.meta!.id;
			void fetch(`/api/conversations/${convId}/attachments/${attId}`, { method: 'DELETE' }).then(async (res) => {
				if (!res.ok || !active || active.id !== convId) return;
				const data = (await res.json().catch(() => null)) as { updatedAt?: number } | null;
				active = {
					...active,
					attachments: (active.attachments ?? []).filter((a) => a.id !== attId),
					...(typeof data?.updatedAt === 'number' ? { updatedAt: data.updatedAt } : {})
				};
			});
		}
	});

	// Each spark re-appears at a new random point of the chip outline after it
	// fades — the position is re-rolled at animation-iteration end, when the
	// spark is invisible, so the jump never shows. Random side + x along the
	// long edges lands on the outline of the pill (radius 16px < 20% of width).
	function repositionSpark(e: AnimationEvent) {
		const el = e.target as HTMLElement;
		el.style.setProperty('--x', `${20 + Math.random() * 60}%`);
		el.style.setProperty('--y', Math.random() < 0.5 ? '0%' : '100%');
	}

	// ponytail: some model servers (older llama.cpp builds) can't decode WebP and 400
	// the whole turn — re-encode to PNG in the browser at upload so WebP works
	// everywhere. Fallback to the original if the canvas can't hold the image
	// (browsers cap canvas area); the server's 400 then names the real problem.
	async function webpToPng(file: File): Promise<File> {
		const bmp = await createImageBitmap(file);
		const canvas = document.createElement('canvas');
		canvas.width = bmp.width;
		canvas.height = bmp.height;
		canvas.getContext('2d')!.drawImage(bmp, 0, 0);
		bmp.close();
		const blob = await new Promise<Blob>((resolve, reject) =>
			canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encode failed'))), 'image/png')
		);
		return new File([blob], file.name.replace(/\.webp$/i, '.png'), { type: 'image/png', lastModified: file.lastModified });
	}

	// Attach files to the active conversation (creates one if needed, like send()).
	// Sequential per-file uploads: each chip fails independently with the server's
	// verbatim reason — a batch is never all-or-nothing.
	async function attachFiles(files: File[]) {
		if (!files.length) return;
		if (!active) {
			await createConversation();
			if (!active) return;
		}
		const convId = active.id;
		// Optimistic image gate: attach is always allowed unless the vision map
		// (/models metadata + observed turn outcomes — never a probe) has marked
		// this model `false`. A rejected send records the `false`, a successful
		// image turn records `true`. Docs are never gated — only image files.
		for (const file of files) {
			if (file.type.startsWith('image/') && activeSrv?.vision?.[model] === false) {
				error = `Model “${model}” rejected images before — remove the image or pick another model`;
				continue;
			}
			const key = crypto.randomUUID();
			pending = [...pending, { key, name: file.name, size: file.size, status: 'uploading', isImage: true }];
			try {
				let toSend = file;
				if (file.type === 'image/webp') {
					try {
						toSend = await webpToPng(file);
					} catch {
						// canvas too small for this image — send the original as-is
					}
				}
				const form = new FormData();
				form.append('file', toSend);
				const res = await fetch(`/api/conversations/${convId}/attachments`, { method: 'POST', body: form });
				const data = (await res.json().catch(() => null)) as {
					attachment?: AttachmentMeta;
					updatedAt?: number;
					error?: string;
				} | null;
				if (res.ok && data?.attachment) {
					const meta = data.attachment;
					const nextUpdatedAt = typeof data.updatedAt === 'number' ? { updatedAt: data.updatedAt } : {};
					if (meta.state === 'ready') {
						pending = pending.map((p) => (p.key === key ? { ...p, status: 'ready', isImage: meta.isImage, meta } : p));
						if (active?.id === convId) {
							active = { ...active, attachments: [...(active.attachments ?? []), meta], ...nextUpdatedAt };
						}
					} else {
						// 201 with a per-file failure (unsupported/parse/empty) — the chip
						// carries the reason; meta is kept so remove() can DELETE the bytes.
						pending = pending.map((p) => (p.key === key ? { ...p, status: 'error', isImage: false, error: meta.error, meta } : p));
						if (active?.id === convId && typeof data.updatedAt === 'number') {
							active = { ...active, updatedAt: data.updatedAt };
						}
					}
				} else {
					// 400s are per-file (size/type/parse) — the chip carries the reason;
					// anything else (404/500) also raises the banner.
					const msg = data?.error ?? `Upload failed — ${res.status}`;
					pending = pending.map((p) => (p.key === key ? { ...p, status: 'error', error: msg } : p));
					if (res.status !== 400) error = msg;
				}
			} catch (e) {
				const msg = `Upload failed — ${e instanceof Error ? e.message : String(e)}`;
				pending = pending.map((p) => (p.key === key ? { ...p, status: 'error', error: msg } : p));
				error = msg;
			}
		}
	}

	function removePending(key: string) {
		const p = pending.find((x) => x.key === key);
		if (!p) return;
		pending = pending.filter((x) => x.key !== key);
		if (p.meta && active) {
			const convId = active.id;
			void fetch(`/api/conversations/${convId}/attachments/${p.meta.id}`, { method: 'DELETE' })
				.then(async (res) => {
					if (!res.ok) {
						// server kept the file — restore the chip, it would otherwise
						// vanish from the UI while still being stuffed into context
						pending = [...pending, p];
						if (active?.id === convId) active = { ...active, attachments: [...(active.attachments ?? []), p.meta!] };
						return;
					}
					if (!active || active.id !== convId) return;
					const data = (await res.json().catch(() => null)) as { updatedAt?: number } | null;
					active = {
						...active,
						attachments: (active.attachments ?? []).filter((a) => a.id !== p.meta!.id),
						...(typeof data?.updatedAt === 'number' ? { updatedAt: data.updatedAt } : {})
					};
				})
				.catch(() => (error = 'Couldn’t remove the attachment'));
		}
	}

	// Persisted attachments for a message: its stamped ids intersected with what the
	// conversation still has — deleted attachments render nothing, never crash.
	function attachmentsFor(msg: ChatMessage): (AttachmentMeta & { url: string })[] {
		if (!active?.attachments || !msg.attachmentIds?.length) return [];
		const convId = active.id;
		return active.attachments.filter((a) => msg.attachmentIds!.includes(a.id)).map((a) => ({ ...a, url: `/api/conversations/${convId}/attachments/${a.id}` }));
	}

	async function refreshList() {
		conversations = await api<ConversationMeta[]>('/api/conversations');
	}

	async function refreshFolders() {
		folders = await api<Folder[]>('/api/folders');
	}

	// The open conversation lives in the URL hash — the browser persists it across
	// refreshes, so a reload lands back where you were. SvelteKit's replaceState
	// (not raw history) keeps its router in sync; hash-only, so no route load.
	function setHash(id: string | null) {
		const url = new URL(location.href);
		url.hash = id ? `#${id}` : '';
		replaceState(url, {});
	}

	function clearSearchJump() {
		searchJump = null;
	}

	function scrollToSearchMatch(index: number) {
		void tick().then(() => {
			requestAnimationFrame(() => {
				const mark =
					(chatEl?.querySelector(`[data-msg-index="${index}"] .search-jump-primary`) as HTMLElement | null) ??
					(chatEl?.querySelector(`[data-msg-index="${index}"] .search-jump-mark`) as HTMLElement | null);
				const msgEl = chatEl?.querySelector(`[data-msg-index="${index}"]`) as HTMLElement | null;
				const target = mark ?? msgEl;
				if (!target) return;
				const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
				target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
			});
		});
	}

	function stepSearchMatch(delta: 1 | -1) {
		if (!activeMatchBar || activeMatchBar.matchIndices.length <= 1) return;
		const len = activeMatchBar.matchIndices.length;
		const nextIdx = (activeMatchBar.activeIdx + delta + len) % len;
		searchJump = { ...activeMatchBar, activeIdx: nextIdx };
		scrollToSearchMatch(activeMatchBar.matchIndices[nextIdx]);
	}

	// Dismiss match bar automatically when the sidebar search query is cleared
	$effect(() => {
		if (!searchQuery.trim() && untrack(() => searchJump !== null)) {
			clearSearchJump();
		}
	});

	// Keyboard shortcuts for stepping through matches (Cmd/Ctrl+G, F3, Esc)
	$effect(() => {
		if (!activeMatchBar) return;
		const modalOpen =
			showSettings ||
			serversOpen ||
			aboutOpen ||
			Boolean(pendingDelete) ||
			Boolean(pendingDeleteFolder) ||
			pendingShutdown;
		if (modalOpen) return;
		const onKey = (e: KeyboardEvent) => {
			if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'g') || e.key === 'F3') {
				e.preventDefault();
				stepSearchMatch(e.shiftKey ? -1 : 1);
				return;
			}
			if (e.key === 'Escape') {
				const tag = document.activeElement?.tagName;
				if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
				e.preventDefault();
				clearSearchJump();
			}
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});

	// Roving tabindex fallback for the match toolbar when native `focusgroup` is unavailable
	$effect(() => {
		const bar = matchBarEl;
		if (!bar || 'focusGroup' in HTMLElement.prototype) return;
		const items = [...bar.querySelectorAll<HTMLButtonElement>('button')];
		if (items.length === 0) return;
		items.forEach((b, i) => (b.tabIndex = i === 0 ? 0 : -1));
		const onFocusIn = (e: FocusEvent) => {
			const target = e.target as HTMLButtonElement | null;
			if (target && items.includes(target)) {
				items.forEach((b) => (b.tabIndex = b === target ? 0 : -1));
			}
		};
		const onKeyDown = (e: KeyboardEvent) => {
			const idx = items.indexOf(document.activeElement as HTMLButtonElement);
			if (idx === -1) return;
			const rtl = getComputedStyle(bar).direction === 'rtl';
			let next = -1;
			if (e.key === 'ArrowRight') next = (idx + (rtl ? -1 : 1) + items.length) % items.length;
			else if (e.key === 'ArrowLeft') next = (idx + (rtl ? 1 : -1) + items.length) % items.length;
			else if (e.key === 'Home') next = 0;
			else if (e.key === 'End') next = items.length - 1;
			if (next !== -1) {
				e.preventDefault();
				items[next].focus();
			}
		};
		bar.addEventListener('focusin', onFocusIn);
		bar.addEventListener('keydown', onKeyDown);
		return () => {
			bar.removeEventListener('focusin', onFocusIn);
			bar.removeEventListener('keydown', onKeyDown);
		};
	});

	function buildSearchJump(
		convId: string,
		targetMessageIndex: number | undefined,
		terms: string[] = [],
		phrases: string[] = [],
		prefixTerms: string[] = [],
		matchingMessageIndices?: number[]
	) {
		const indices =
			matchingMessageIndices && matchingMessageIndices.length > 0
				? [...new Set(matchingMessageIndices)].sort((a, b) => a - b)
				: targetMessageIndex !== undefined
					? [targetMessageIndex]
					: [];
		if (indices.length === 0) return null;
		const preferred = targetMessageIndex !== undefined ? indices.indexOf(targetMessageIndex) : 0;
		return {
			convId,
			matchIndices: indices,
			activeIdx: preferred >= 0 ? preferred : 0,
			terms,
			phrases,
			prefixTerms
		};
	}

	async function openConversation(
		id: string,
		targetMessageIndex?: number,
		terms?: string[],
		phrases?: string[],
		prefixTerms?: string[],
		matchingMessageIndices?: number[],
		force = false
	) {
		if (busy) return;
		const nextJump = buildSearchJump(
			id,
			targetMessageIndex,
			terms ?? [],
			phrases ?? [],
			prefixTerms ?? [],
			matchingMessageIndices
		);
		if (active?.id === id && !force) {
			if (nextJump) {
				searchJump = nextJump;
				scrollToSearchMatch(nextJump.matchIndices[nextJump.activeIdx]);
			}
			return;
		}
		clearSearchJump();
		if (nextJump) {
			searchJump = nextJump;
		}
		active = await api<Conversation>(`/api/conversations/${id}`);
		externalUpdateNote = false;
		setHash(id);
		trimmedNote = '';
		noteIsOrphanedModel = false;
		webOn = active.webTools ?? true;
		reasoningLevel = active.reasoning ?? 'medium';
		if (active.model && activeSrv?.models.includes(active.model)) {
			model = active.model;
		} else if (active.model) {
			// This chat's model isn't on the active server (created on another
			// server, or the server's list changed): seed a usable model so
			// follow-ups work, and say so. Stateless — if the model reappears on
			// the list, the original comes back on the next open.
			model = seedModel(activeSrv);
			// Quote the model that generated the last turn, not the picker's
			// selection — a switch that never generated anything isn't "used".
			// "isn't on the current server" always refers to the picker's
			// selection (that's why this branch fired).
			trimmedNote = orphanedModelNote(active, model);
			noteIsOrphanedModel = true;
			void probeModel(model);
		}
	}

	// Materialize the record — the first message (or attachment) creates the
	// conversation; the sidebar never lists chats with zero messages.
	async function createConversation() {
		const folderId = draftFolderId;
		draftFolderId = null;
		active = await api<Conversation>('/api/conversations', {
			method: 'POST',
			body: JSON.stringify({
				model: model || undefined,
				webTools: webOn,
				reasoning: reasoningLevel,
				...(folderId ? { folderId } : {})
			})
		});
		setHash(active.id);
		await refreshList();
	}

	// "New chat" = a blank slate, not a record: no POST, no sidebar row.
	async function newConversation(folderId: string | null = null) {
		if (busy) return;
		// Staged chips point at bytes in the current conversation — delete them
		// so they don't linger (attachmentsFor() would silently drop them anyway).
		for (const p of pending) {
			if (p.meta && active) void fetch(`/api/conversations/${active.id}/attachments/${p.meta.id}`, { method: 'DELETE' });
		}
		pending = [];
		active = null;
		draftFolderId = folderId ?? null;
		externalUpdateNote = false;
		setHash(null);
	}

	function deleteConversation(id: string) {
		if (busy) return;
		pendingDelete = id;
	}

	async function confirmDelete() {
		if (!pendingDelete) return;
		const id = pendingDelete;
		pendingDelete = null;
		await api(`/api/conversations/${id}`, { method: 'DELETE' });
		if (active?.id === id) {
			active = null;
			setHash(null);
		}
		await refreshList();
	}

	async function patchConvMeta(id: string, patch: { pinned?: boolean; starred?: boolean; title?: string; folderId?: string | null }) {
		if (busy) return;
		try {
			const updated = await api<Conversation>(`/api/conversations/${id}`, {
				method: 'PUT',
				body: JSON.stringify({ ...patch, touch: false })
			});
			if (active?.id === id) {
				active = {
					...active,
					...(patch.title !== undefined ? { title: updated.title } : {}),
					...(patch.pinned !== undefined ? { pinned: updated.pinned } : {}),
					...(patch.starred !== undefined ? { starred: updated.starred } : {}),
					...(patch.folderId !== undefined ? { folderId: updated.folderId } : {})
				};
			}
			await refreshList();
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		}
	}

	async function createFolderAction(name: string, parentId: string | null) {
		if (busy) return;
		try {
			await api<Folder>('/api/folders', {
				method: 'POST',
				body: JSON.stringify({ name, parentId })
			});
			await refreshFolders();
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		}
	}

	async function renameFolderAction(id: string, name: string) {
		if (busy) return;
		try {
			await api<Folder>(`/api/folders/${id}`, {
				method: 'PUT',
				body: JSON.stringify({ name })
			});
			await refreshFolders();
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		}
	}

	function toggleFolderAction(id: string, collapsed: boolean) {
		folders = folders.map((f) => (f.id === id ? { ...f, collapsed } : f));
		void api<Folder>(`/api/folders/${id}`, {
			method: 'PUT',
			body: JSON.stringify({ collapsed })
		}).catch(() => void refreshFolders());
	}

	async function moveFolderAction(id: string, parentId: string | null) {
		if (busy) return;
		try {
			await api<Folder>(`/api/folders/${id}`, {
				method: 'PUT',
				body: JSON.stringify({ parentId })
			});
			await refreshFolders();
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		}
	}

	async function confirmDeleteFolder() {
		if (!pendingDeleteFolder) return;
		const target = pendingDeleteFolder;
		pendingDeleteFolder = null;
		try {
			const res = await api<{ ok: true; reparentedTo: string | null }>(`/api/folders/${target.id}`, {
				method: 'DELETE'
			});
			if (active?.folderId === target.id) {
				active = { ...active, folderId: res.reparentedTo };
			}
			await Promise.all([refreshFolders(), refreshList()]);
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		}
	}

	$effect(() => {
		if (!pendingDelete && !pendingDeleteFolder && !pendingShutdown) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === 'Escape') {
				pendingDelete = null;
				pendingDeleteFolder = null;
				pendingShutdown = false;
			}
		};
		document.addEventListener('keydown', onKey);
		return () => document.removeEventListener('keydown', onKey);
	});

	async function confirmShutdown() {
		shutdownState = 'stopping';
		pendingShutdown = false;
		// sendBeacon is guaranteed to deliver on page unload, unlike a fetch
		// that window.close() can abort; fall back if it can't queue.
		if (!navigator.sendBeacon('/api/shutdown')) void fetch('/api/shutdown', { method: 'POST' }).catch(() => {});
		// start.sh opens a Chrome app window, which closes for real here; on a
		// user-opened tab every browser ignores close(), so poll until the server
		// is gone and swap to the stopped screen instead.
		window.close();
		for (;;) {
			await new Promise((r) => setTimeout(r, 300));
			try {
				await fetch('/api/config', { cache: 'no-store' });
			} catch {
				break; // connection refused — the server is down
			}
		}
		shutdownState = 'stopped';
	}

	async function updateConversation(patch: Record<string, unknown>) {
		if (!active) return;
		active = await api<Conversation>(`/api/conversations/${active.id}`, {
			method: 'PUT',
			body: JSON.stringify(patch)
		});
	}

	function orphanedModelNote(conv: Conversation, nextModel: string): string {
		return conv.lastModel && conv.lastModel !== conv.model
			? `This chat's last turn used ${conv.lastModel} — ${conv.model} isn't on the current server, switched to ${nextModel || 'no model'}.`
			: `This chat used ${conv.model}, which isn't on the current server — switched to ${nextModel || 'no model'}.`;
	}

	// Pill seed: this server's last pick if it's still on the model list, else
	// the first model (lastModel can outlive a /models refresh that dropped it).
	function seedModel(srv: ServerConfig | null) {
		return srv?.lastModel && srv.models.includes(srv.lastModel) ? srv.lastModel : srv?.models[0] ?? '';
	}

	function chooseModel(m: string) {
		modelPickSeq++;
		model = m;
		// Mid-conversation model swap: if the generated history came from a
		// different model, say so (mirrors the orphaned-chat note in
		// openConversation). Quotes lastModel — the model that actually produced
		// the last turn — not the picker's previous selection. Fresh chats and
		// un-stamped old chats stay silent.
		if (active && active.messages.length && active.lastModel && active.lastModel !== m) {
			trimmedNote = `This chat used ${active.lastModel} — switched to ${m}.`;
			noteIsOrphanedModel = false;
		}
		// touch: false — a model pick is housekeeping, not activity: the
		// conversation keeps its last-activity time and sidebar position.
		if (active) void updateConversation({ model: m, touch: false });
		void probeModel(m);
		// Remember the pick per server so a refresh doesn't bounce the pill back to
		// models[0] (and re-probe a model that's already known).
		if (config && activeSrv) {
			const srvId = activeSrv.id;
			const updatedServers = config.servers.map((s) => (s.id === srvId ? { ...s, lastModel: m } : s));
			config = { ...config, servers: updatedServers };
			void api('/api/config', {
				method: 'PUT',
				body: JSON.stringify({ servers: updatedServers })
			}).catch(() => {});
		}
	}

	// Reasoning-effort discovery: fire-and-forget for a model with no recorded
	// set; on success the result is merged into the active server's record and
	// the reasoning picker reacts. Best-effort: failures just re-probe next
	// selection. (Vision is never probed — its map comes from metadata and turns.)
	async function probeModel(m: string) {
		const srvId = activeSrv?.id;
		if (!m || !srvId) return;
		const rec = () => config?.servers.find((s) => s.id === srvId);
		const reasoning = rec()?.reasoning;
		if (reasoning && m in reasoning) return;
		try {
			const res = await fetch('/api/models/probe', { method: 'POST', body: JSON.stringify({ model: m }) });
			if (!res.ok) return;
			const data = (await res.json()) as { reasoning?: ReasoningLevel[] | null };
			if (!config) return;
			config = {
				...config,
				servers: config.servers.map((s) =>
					s.id === srvId
						? { ...s, ...(data.reasoning ? { reasoning: { ...s.reasoning, [m]: data.reasoning } } : {}) }
						: s
				)
			};
		} catch {
			// network hiccup — next selection retries
		}
	}

	async function readSse(
		body: ReadableStream<Uint8Array>,
		onEvent: (event: string, payload: Record<string, unknown>) => void
	) {
		const reader = body.getReader();
		const decoder = new TextDecoder();
		let buffer = '';
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			const frames = buffer.split('\n\n');
			buffer = frames.pop() ?? '';
			for (const frame of frames) {
				const m = frame.match(/^event: (\w+)\ndata: (.+)$/s);
				if (!m) continue;
				const [, event, data] = m;
				onEvent(event, JSON.parse(data) as Record<string, unknown>);
			}
		}
	}

	async function send(text: string) {
		if (busy) return;
		if (!active) await createConversation();
		if (!active) return;
		versionSlack = 0;
		error = '';
		trimmedNote = '';
		noteIsOrphanedModel = false;
		liveText = '';
		liveReasoning = '';
		liveTools = [];
		livePhase = 'waiting';
		livePhaseSeq = 0;
		streaming = true;
		sentText = text; // show it instantly; the post-stream re-read replaces it
		const history = active.messages; // excludes the new user message; the server appends it
		const ac = new AbortController();
		aborter = ac;
		try {
			const hadImages = hasImage;
			const res = await fetch('/api/chat', {
				method: 'POST',
				body: JSON.stringify({
					conversationId: active.id,
					model,
					messages: history,
					newUser: text,
					// Web toggle: calculator always on, web_search/web_fetch follow the chip.
					tools: webOn ? undefined : ['calculator'],
					reasoning: reasoningLevel
				}),
				signal: ac.signal
			});
			if (!res.ok) {
				const body = (await res.text().catch(() => '')).trim();
				const hint = hadImages ? ` — “${model}” may not support images (the attached image was rejected)` : '';
				throw new Error(`${res.status}${body ? ` ${body}` : ''}${hint}`);
			}
			await readSse(res.body!, (event, payload) => {
				if (event === 'token') {
					const chunk = String(payload.content ?? '');
					liveText += chunk;
					if (chunk.trim().length > 0 || liveText.trim().length > 0) {
						setLivePhase('answering');
					}
				} else if (event === 'reasoning') {
					const chunk = String(payload.content ?? '');
					if (chunk) {
						if (liveReasoning && livePhase !== 'thinking' && !liveReasoning.endsWith('\n\n')) {
							liveReasoning += '\n\n';
						}
						liveReasoning += chunk;
						setLivePhase('thinking');
					}
				} else if (event === 'tool_call') {
					liveTools = [...liveTools, payload as unknown as LiveTool];
					setLivePhase('tools');
				} else if (event === 'tool_result') {
					liveTools = liveTools.map((t) =>
						t.id === payload.id ? { ...t, summary: String(payload.summary ?? '') } : t
					);
					if (liveTools.every((t) => Boolean(t.summary))) {
						setLivePhase('processing');
					}
				} else if (event === 'context') {
					const notes: string[] = [];
					const trimmed = Number(payload.trimmed ?? 0);
					if (trimmed)
						notes.push(`Trimmed ${trimmed} older message${trimmed === 1 ? '' : 's'} to fit the context window`);
					if (payload.docsTruncated) notes.push('Attached documents were truncated to fit the context window');
					trimmedNote = notes.join(' · ');
					noteIsOrphanedModel = false;
				} else if (event === 'error') error = String(payload.message ?? 'Error');
			});
			await finalize(text);
		} catch (e) {
			if (e instanceof DOMException && e.name === 'AbortError') {
				// User pressed stop — not an error. The live thread (sentText, liveText,
				// liveTools) is cleared in finally and only lived on screen, while the
				// server persists exactly this exchange — mirror it into active, with
				// 'Stopped.' results for unfinished tool calls, as the server does.
				// A re-read would race that persist and blank the reply.
				const mirrored: ChatMessage[] = [{ role: 'user', content: text }];
				if (liveText || liveTools.length)
					mirrored.push({
						role: 'assistant',
						content: liveText,
					...(liveReasoning ? { reasoning: liveReasoning } : {}),
					...(liveTools.length
						? {
								tool_calls: liveTools.map((t) => ({ id: t.id, name: t.name, arguments: JSON.stringify(t.args) }))
						  }
						: {})
				});
				for (const t of liveTools)
					mirrored.push({ role: 'tool', tool_call_id: t.id, name: t.name, content: 'Stopped.' } as ChatMessage);
				const convId = active.id;
				active = { ...active, messages: [...active.messages, ...mirrored] };
				await finalize(text, true).catch(() => {});
				// The server finishes persisting the stopped exchange asynchronously;
				// sync updatedAt shortly after so focus checks don't flag our own stop
				// as an external disk edit.
				setTimeout(() => {
					void api<Conversation>(`/api/conversations/${convId}`)
						.then((disk) => {
							if (active?.id === convId && disk.updatedAt > active.updatedAt) {
								active = { ...active, updatedAt: disk.updatedAt };
							}
						})
						.catch(() => {});
				}, 500);
			} else {
				error = e instanceof Error ? e.message : String(e);
				// The server may just have recorded evidence (a vision `false` from a
				// rejected image turn) — pull it so attach blocking and chip demotion
				// react now, not on the next reload.
				void refreshConfig();
			}
		} finally {
			aborter = null;
			streaming = false;
			sentText = '';
			liveText = '';
			liveReasoning = '';
			liveTools = [];
			livePhase = 'waiting';
			livePhaseSeq = 0;
		}
	}

	function stop() {
		aborter?.abort();
	}

	async function tailorMessage(messageIndex: number, opts: TailorSubmitOptions) {
		if (busy || !active || !model) return;
		const convId = active.id;
		error = '';
		tailoring = {
			convId,
			messageIndex,
			label: opts.label,
			liveText: '',
			liveReasoning: ''
		};
		const ac = new AbortController();
		aborter = ac;
		try {
			const res = await fetch('/api/chat/tailor', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					conversationId: convId,
					messageIndex,
					model,
					presetIds: opts.presetIds,
					keepTailors: opts.keepTailors,
					reset: opts.reset,
					...(opts.customInstruction ? { customInstruction: opts.customInstruction } : {}),
					reasoning: reasoningLevel
				}),
				signal: ac.signal
			});
			if (!res.ok) {
				const data = (await res.json().catch(() => null)) as { error?: string } | null;
				throw new Error(data?.error ?? `Tailor failed (${res.status})`);
			}
			await readSse(res.body!, (event, payload) => {
				if (!tailoring) return;
				if (event === 'token') tailoring = { ...tailoring, liveText: tailoring.liveText + String(payload.content ?? '') };
				else if (event === 'reasoning')
					tailoring = { ...tailoring, liveReasoning: tailoring.liveReasoning + String(payload.content ?? '') };
				else if (event === 'error') error = String(payload.message ?? 'Tailor error');
			});
			const fresh = await api<Conversation>(`/api/conversations/${convId}`);
			if (active?.id === convId) active = fresh;
			void refreshConfig();
		} catch (e) {
			if (e instanceof DOMException && e.name === 'AbortError') {
				const partial = tailoring?.liveText ?? '';
				if (partial.trim().length > 0 && active?.id === convId) {
					const target = active.messages[messageIndex];
					if (target && target.role === 'assistant') {
						const existingVersions =
							Array.isArray(target.versions) && target.versions.length > 0
								? [...target.versions]
								: [
										{
											content: typeof target.content === 'string' ? target.content : '',
											label: 'Original',
											...(target.reasoning ? { reasoning: target.reasoning } : {}),
											...(target.reasoningLevel ? { reasoningLevel: target.reasoningLevel } : {}),
											...(target.stats ? { stats: target.stats } : {}),
											...(active.lastModel ? { model: active.lastModel } : {}),
											createdAt: active.updatedAt
										}
									];
						const singlePresetId =
							opts.resolvedTailors.length === 1 ? opts.resolvedTailors[0].presetId : undefined;
						const customTexts = opts.resolvedTailors
							.map((t) => t.customInstruction?.trim())
							.filter((x): x is string => Boolean(x));
						const summaryCustom = customTexts.length > 0 ? customTexts.join(' → ') : undefined;
						const nextVersions = [
							...existingVersions,
							{
								content: partial,
								label: opts.label,
								...(singlePresetId ? { presetId: singlePresetId } : {}),
								...(summaryCustom ? { customInstruction: summaryCustom } : {}),
								tailors: opts.resolvedTailors,
								parentVersion: opts.parentVersion,
								model,
								...(tailoring?.liveReasoning ? { reasoning: tailoring.liveReasoning } : {}),
								createdAt: Date.now()
							}
						];
						const updatedMsg: ChatMessage = {
							...target,
							versions: nextVersions,
							activeVersion: nextVersions.length - 1
						};
						applyActiveVersion(updatedMsg);
						active = {
							...active,
							messages: active.messages.map((m, idx) => (idx === messageIndex ? updatedMsg : m))
						};
					}
				}
			} else {
				error = e instanceof Error ? e.message : String(e);
				void refreshConfig();
			}
		} finally {
			aborter = null;
			tailoring = null;
		}
	}

	async function anchorVersionAction(messageIndex: number, fn: () => Promise<Conversation>) {
		const statsBefore = chatEl?.querySelector(`[data-msg-index="${messageIndex}"] .msg-stats`) as HTMLElement | null;
		const beforeTop = statsBefore?.getBoundingClientRect().top ?? null;
		const updated = await fn();
		active = updated;
		await tick();
		if (chatEl && beforeTop !== null) {
			const statsAfter = chatEl.querySelector(`[data-msg-index="${messageIndex}"] .msg-stats`) as HTMLElement | null;
			if (statsAfter) {
				const delta = statsAfter.getBoundingClientRect().top - beforeTop;
				if (delta !== 0) {
					const targetScroll = chatEl.scrollTop + delta;
					const maxScroll = Math.max(0, chatEl.scrollHeight - chatEl.clientHeight);
					if (targetScroll > maxScroll) {
						versionSlack += targetScroll - maxScroll;
						await tick();
					}
					chatEl.scrollTop = targetScroll;
					// Trim excess slack if the version grew back taller
					if (versionSlack > 0 && delta > 0) {
						const trim = Math.min(versionSlack, delta);
						versionSlack -= trim;
					}
				}
			}
		}
	}

	async function switchVersion(messageIndex: number, activeVersion: number) {
		if (busy || !active) return;
		const convId = active.id;
		try {
			await anchorVersionAction(messageIndex, () =>
				api<Conversation>(`/api/conversations/${convId}/messages/${messageIndex}/version`, {
					method: 'PUT',
					body: JSON.stringify({ activeVersion })
				})
			);
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		}
	}

	async function deleteVersion(messageIndex: number, versionIndex: number) {
		if (busy || !active) return;
		const convId = active.id;
		try {
			await anchorVersionAction(messageIndex, () =>
				api<Conversation>(`/api/conversations/${convId}/messages/${messageIndex}/version?v=${versionIndex}`, {
					method: 'DELETE'
				})
			);
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		}
	}

	// The server records capability evidence mid-turn (a successful image turn
	// sets vision `true`, a rejected image turn sets `false`, a rejected effort
	// clears reasoning) — pull the fresh config after every turn so the client
	// never runs a stale copy.
	async function refreshConfig() {
		try {
			config = await api<AppConfig>('/api/config');
		} catch {
			// offline — the next page load repairs it
		}
	}

	// Post-turn sync: re-read the persisted conversation (live text is replaced by
	// what's on disk, tool rows included), name the chat in the background, refresh.
	// keepLive (user stop): skip the re-read — the streamed partial is what the
	// server persists, and re-reading races its write and can blank the reply.
	async function finalize(text: string, keepLive = false) {
		const fresh = keepLive ? active! : await api<Conversation>(`/api/conversations/${active!.id}`);
		if (!keepLive) active = fresh;
		pending = []; // the chips are now part of the persisted user message
		const convId = fresh.id;
		// Background: ask the same model (non-reasoning) to name the chat;
		// the 48-char truncation stays as the offline/failed fallback.
		if (fresh.title === 'New chat')
			void (async () => {
				const t = await api<{ title: string }>(`/api/conversations/${convId}/title`, { method: 'POST' }).catch(
					() => null
				);
				const title = t?.title || text.slice(0, 48);
				const updated = await api<Conversation>(`/api/conversations/${convId}`, {
					method: 'PUT',
					body: JSON.stringify({ title, touch: false })
				});
				if (active?.id === convId) active = { ...active, title: updated.title, updatedAt: updated.updatedAt };
				void refreshList();
			})().catch(() => {});
		await refreshList();
		if (keepLive && active?.id === convId) {
			const meta = conversations.find((c) => c.id === convId);
			if (meta && meta.updatedAt > active.updatedAt) {
				active = { ...active, updatedAt: meta.updatedAt };
			}
		}
		void refreshConfig();
	}

	function toolResultsFor(msg: ChatMessage): Record<string, string> {
		if (!active) return {};
		const out: Record<string, string> = {};
		for (const m of active.messages) {
			if (m.role === 'tool' && m.tool_call_id && typeof m.content === 'string') out[m.tool_call_id] = m.content;
		}
		return out;
	}

	// Consecutive pure reasoning/tool-call assistant rounds (no content) are one turn's
	// thinking — merge them into a single message so it renders as one thinking block.
	// Tool results come from toolResultsFor's global map, so merged pills still resolve.
	const renderItems = $derived.by(() => {
		const items: { key: string; msg: ChatMessage; messageIndex: number | null }[] = [];
		const convKey = active?.id ?? 'draft';
		const list = active?.messages ?? [];
		let group: ChatMessage | null = null;
		const flush = () => {
			if (group) {
				items.push({ key: `${convKey}:group-${items.length}`, msg: group, messageIndex: null });
				group = null;
			}
		};
		for (let i = 0; i < list.length; i++) {
			const m = list[i];
			if (m.role === 'tool') continue;
			if (m.role === 'assistant' && !(typeof m.content === 'string' && m.content.trim())) {
				if (!group) group = { role: 'assistant', content: '' };
				if (m.reasoning) {
					group.reasoning = group.reasoning ? `${group.reasoning}\n\n${m.reasoning}` : m.reasoning;
				}
				if (m.tool_calls?.length) group.tool_calls = [...(group.tool_calls ?? []), ...m.tool_calls];
				continue;
			}
			flush();
			items.push({ key: `${convKey}:${m.role}-${i}`, msg: m, messageIndex: i });
		}
		flush();
		return items;
	});

	const enterApp = async () => {
		await Promise.all([refreshList(), refreshFolders()]);
		// Restore the conversation that was open before the refresh (URL hash).
		// A stale hash (conversation since deleted) falls through to a fresh chat.
		const id = location.hash.slice(1);
		if (id && conversations.some((c) => c.id === id)) void openConversation(id);
	};

	// The Servers flow (required gate or the sidebar panel) persists a new config
	// and hands back the server's fresh response — assign it, re-seed the model
	// if the active server's list no longer holds it, refresh live models when
	// activating an existing server, and re-probe.
	async function onServersChanged(cfg: AppConfig) {
		const prevConfig = config;
		const prevActiveId = prevConfig?.activeServerId ?? null;
		const nextActiveId = cfg.activeServerId;
		const switchedToExistingServer =
			nextActiveId !== null &&
			nextActiveId !== prevActiveId &&
			Boolean(prevConfig?.servers.some((s) => s.id === nextActiveId));

		const seq = ++refreshSeq;
		config = cfg;
		if (activeSrv) {
			if (switchedToExistingServer && !active?.model) {
				model = seedModel(activeSrv);
			} else if (!model || !activeSrv.models.includes(model)) {
				model = seedModel(activeSrv);
			}
		}
		void enterApp();
		// persist the whole config (the PUT inherits stored keys by id); a failed
		// write leaves the local state as-is — the panel can retry
		try {
			await api('/api/config', { method: 'PUT', body: JSON.stringify(cfg) });
		} catch {
			if (model) void probeModel(model);
			return;
		}
		if (seq !== refreshSeq) return;
		if (switchedToExistingServer) {
			void refreshActiveServerModels(nextActiveId);
		} else if (model) {
			void probeModel(model);
		}
	}

	function onConfigSaved(cfg: AppConfig) {
		config = cfg;
	}

	// Soft-follow (Gemini-style): track the stream only while the user sits at the
	// bottom. Scrolling up — during thinking or output — stops the follow; scrolling
	// back to the bottom resumes it. Conversation switches and a just-sent message
	// force the snap. (Setting picks replace `active` with equal content — no scroll.)
	const msgCount = $derived(active?.messages.length ?? 0);
	const activeId = $derived(active?.id ?? '');
	let chatPinned = $state(true);
	function onChatScroll() {
		if (!chatEl) return;
		chatPinned = chatEl.scrollHeight - chatEl.scrollTop - chatEl.clientHeight < 8;
	}
	// The Latest chip's way back: real scroll events flip chatPinned as the smooth
	// glide reaches the bottom (the follow effect snaps the last few px). Lazy
	// images can move the bottom mid-glide — when scrolling settles near-but-short
	// of the tail, glide once more. (scrollend: Chrome/FF/Safari 18+; where absent,
	// the single glide is what you get.)
	function jumpLatest() {
		if (!chatEl) return;
		const el = chatEl;
		const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
		const glide = () => el.scrollTo({ top: el.scrollHeight, behavior: reduce ? 'auto' : 'smooth' });
		glide();
		if (reduce) return;
		el.addEventListener('scrollend', () => {
			const d = el.scrollHeight - el.scrollTop - el.clientHeight;
			if (d > 8 && d < 400) glide(); // >400 means the user scrolled up mid-glide — hands off
		}, { once: true });
	}
	$effect(() => {
		void activeId; // conversation switch → jump to target message or land at the bottom
		versionSlack = 0;
		const jump = untrack(() => searchJump);
		if (jump !== null && jump.convId === activeId && jump.matchIndices.length > 0) {
			scrollToSearchMatch(jump.matchIndices[jump.activeIdx]);
			return;
		}
		if (chatEl) {
			chatEl.scrollTop = chatEl.scrollHeight;
			chatPinned = true;
		}
	});
	let lastSent = '';
	$effect(() => {
		const force = sentText !== '' && sentText !== lastSent;
		lastSent = sentText;
		void msgCount;
		void sentText;
		void liveText;
		void liveReasoning;
		// Do not hijack scroll when jumping to a search hit
		if (untrack(() => searchJump !== null) && !force) return;
		// untrack: scrolling back into the bottom 8px flips chatPinned — a reactive
		// read would re-run this effect and hard-snap scrollTop, clipping the last
		// few px of a smooth glide (the tiny jump). Only content changes scroll.
		const pinned = untrack(() => chatPinned);
		if (chatEl && (pinned || force)) chatEl.scrollTop = chatEl.scrollHeight;
	});

	// Context-usage indicator: real prompt tokens from the last turn vs the working limit.
	const lastPrompt = $derived(
		[...((active?.messages ?? []).filter((m) => m.stats))].at(-1)?.stats?.prompt ?? 0
	);
	// Unknown ceiling (server reports no context size) → no indicator rather than a
	// percentage of an assumed window.
	const working = $derived(activeSrv ? workingContext(activeSrv, model, config?.contextReserve) : null);
	const contextPct = $derived(activeSrv && lastPrompt && working ? lastPrompt / working : 0);

	async function refreshStorageInfo() {
		try {
			storage = await api<StorageInfo>('/api/storage');
		} catch {
			/* ignore */
		}
	}

	async function refreshActiveServerModels(serverId: string) {
		const seq = ++refreshSeq;
		const pickAtStart = modelPickSeq;
		try {
			const res = await fetch('/api/servers/refresh', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ serverId })
			});
			if (!res.ok) return;
			const data = (await res.json()) as {
				refreshed?: boolean;
				server?: ServerConfig;
			};
			if (!data.refreshed || !data.server) return;
			if (seq !== refreshSeq || !config || config.activeServerId !== serverId) return;

			const freshSrv = data.server;
			config = {
				...config,
				servers: config.servers.map((s) =>
					s.id === serverId
						? {
								...s,
								models: freshSrv.models,
								modelContext: freshSrv.modelContext,
								vision: freshSrv.vision
							}
						: s
				)
			};

			const updatedSrv = config.servers.find((s) => s.id === serverId) ?? null;
			if (!updatedSrv) return;

			if (modelPickSeq === pickAtStart && !busy) {
				if (active?.model) {
					if (updatedSrv.models.includes(active.model)) {
						model = active.model;
						if (noteIsOrphanedModel) {
							trimmedNote = '';
							noteIsOrphanedModel = false;
						}
					} else if (!model || !updatedSrv.models.includes(model)) {
						model = seedModel(updatedSrv);
						trimmedNote = orphanedModelNote(active, model);
						noteIsOrphanedModel = true;
					}
				} else {
					model = seedModel(updatedSrv);
				}
			}

			if (model && updatedSrv.models.includes(model)) {
				void probeModel(model);
			}
		} catch {
			// offline or unreachable — keep cached models silently
		}
	}

	async function onStorageSwitched(res: { storage: StorageInfo; config: AppConfig | null }) {
		refreshSeq++;
		storage = res.storage;
		config = res.config;
		if (res.config) {
			setTheme(res.config.theme === 'dark' ? 'dark' : 'light');
			setAccent(res.config.accent ?? '');
			if (
				typeof res.config.sidebarWidth === 'number' &&
				res.config.sidebarWidth >= 180 &&
				res.config.sidebarWidth <= 480
			) {
				sidebarW = res.config.sidebarWidth;
			}
		}
		active = null;
		pending = [];
		trimmedNote = '';
		noteIsOrphanedModel = false;
		error = '';
		externalUpdateNote = false;
		starredOnly = false;
		searchQuery = '';
		draftFolderId = null;
		setHash(null);
		if (res.storage.available && res.config) {
			const srv = res.config.servers.find((s) => s.id === res.config!.activeServerId) ?? null;
			model = seedModel(srv);
			if (srv) {
				await Promise.all([refreshList().catch(() => {}), refreshFolders().catch(() => {})]);
				void refreshActiveServerModels(srv.id);
			}
		}
	}

	async function retryStorage() {
		recoveryBusy = true;
		recoveryError = '';
		try {
			const s = await api<StorageInfo>('/api/storage');
			storage = s;
			if (s.available) {
				const cfg = await api<AppConfig>('/api/config');
				await onStorageSwitched({ storage: s, config: cfg });
			} else {
				recoveryError = 'Folder is still unavailable.';
			}
		} catch (e) {
			recoveryError = e instanceof Error ? e.message : String(e);
		} finally {
			recoveryBusy = false;
		}
	}

	async function recoveryBrowse() {
		if (recoveryBusy) return;
		recoveryBusy = true;
		recoveryError = '';
		try {
			const res = await api<{ path?: string; cancelled: boolean }>('/api/storage/pick', { method: 'POST' });
			if (!res.cancelled && res.path) recoveryPath = res.path;
		} catch (e) {
			recoveryError = e instanceof Error ? e.message : String(e);
		} finally {
			recoveryBusy = false;
		}
	}

	async function recoveryUseFolder() {
		const trimmed = recoveryPath.trim();
		if (!trimmed || recoveryBusy) return;
		recoveryBusy = true;
		recoveryError = '';
		try {
			const inspected = await api<{ valid: boolean; exists: boolean; reason?: string }>('/api/storage/inspect', {
				method: 'POST',
				body: JSON.stringify({ path: trimmed })
			});
			if (!inspected.valid) {
				recoveryError = inspected.reason ?? 'Invalid folder';
				return;
			}
			const mode = inspected.exists ? 'use-existing' : 'fresh';
			const res = await api<{ storage: StorageInfo; config: AppConfig | null }>('/api/storage/switch', {
				method: 'POST',
				body: JSON.stringify({ path: trimmed, mode })
			});
			recoveryPath = '';
			await onStorageSwitched(res);
		} catch (e) {
			recoveryError = e instanceof Error ? e.message : String(e);
		} finally {
			recoveryBusy = false;
		}
	}

	async function recoveryReset() {
		if (recoveryBusy) return;
		recoveryBusy = true;
		recoveryError = '';
		try {
			const res = await api<{ storage: StorageInfo; config: AppConfig | null }>('/api/storage/switch', {
				method: 'POST',
				body: JSON.stringify({ mode: 'reset' })
			});
			await onStorageSwitched(res);
		} catch (e) {
			recoveryError = e instanceof Error ? e.message : String(e);
		} finally {
			recoveryBusy = false;
		}
	}

	// Window-focus sync refresh (at most once every 5s)
	let lastFocusRefresh = 0;
	$effect(() => {
		const onFocus = () => {
			if (busy || needsServer || !storage?.available || showSettings || serversOpen) return;
			const now = Date.now();
			if (now - lastFocusRefresh < 5000) return;
			lastFocusRefresh = now;
			void (async () => {
				try {
					const [freshConvs, freshFolders] = await Promise.all([
						api<ConversationMeta[]>('/api/conversations'),
						api<Folder[]>('/api/folders')
					]);
					conversations = freshConvs;
					folders = freshFolders;
					if (active) {
						const meta = freshConvs.find((c) => c.id === active!.id);
						if (meta && meta.updatedAt > active.updatedAt) {
							externalUpdateNote = true;
						}
					}
				} catch {
					/* ignore offline/transient focus errors */
				}
			})();
		};
		window.addEventListener('focus', onFocus);
		return () => window.removeEventListener('focus', onFocus);
	});

	// Global paste handler for attaching files/images when focus is outside inputs
	$effect(() => {
		const onPaste = (e: ClipboardEvent) => {
			if (
				e.defaultPrevented ||
				needsServer ||
				!storage?.available ||
				showSettings ||
				serversOpen ||
				aboutOpen ||
				pendingDelete ||
				pendingDeleteFolder ||
				pendingShutdown ||
				busy
			)
				return;
			if ((e.target as HTMLElement | null)?.closest('input, textarea, [contenteditable="true"]')) return;
			const files = extractPastedFiles(e.clipboardData);
			if (!files.length) return;
			e.preventDefault();
			void attachFiles(files);
		};
		window.addEventListener('paste', onPaste);
		return () => window.removeEventListener('paste', onPaste);
	});

	onMount(() => {
		// Config arrived with the page data (load in +page.ts). The pill seeds from
		// the active server's last pick (or its first model on a fresh server), then
		// refreshes the active server's live model list in the background.
		if (!needsServer && storage?.available !== false) {
			model = seedModel(activeSrv);
			if (activeSrv) void refreshActiveServerModels(activeSrv.id);
			void enterApp();
		}
	});
</script>

{#if storage && !storage.available}
	<div class="onboard">
		<div class="onboard-card recovery-card">
			<h1>Data folder unavailable</h1>
			<p class="sub">LiteChat couldn’t reach your configured data folder. If it’s on an external or cloud drive, make sure it’s mounted and retry.</p>
			<code class="storage-path">{storage.dataDir}</code>
			{#if recoveryError}
				<div class="onboard-error">{recoveryError}</div>
			{/if}
			<div class="recovery-actions">
				<button class="btn-primary" disabled={recoveryBusy} onclick={() => void retryStorage()}>
					{recoveryBusy ? 'Checking…' : 'Retry'}
				</button>
				<button class="btn-ghost" disabled={recoveryBusy} onclick={() => void recoveryReset()}>
					Reset to default
				</button>
			</div>
			<div class="field">
				Choose another folder
				<div class="storage-input-row">
					<input
						type="text"
						placeholder="/path/to/LiteChat"
						bind:value={recoveryPath}
						disabled={recoveryBusy}
					/>
					{#if storage.pickerSupported}
						<button class="btn-ghost" type="button" disabled={recoveryBusy} onclick={() => void recoveryBrowse()}>
							Browse…
						</button>
					{/if}
				</div>
			</div>
			{#if recoveryPath.trim()}
				<div class="onboard-actions">
					<button class="btn-primary" disabled={recoveryBusy} onclick={() => void recoveryUseFolder()}>
						Use this folder
					</button>
				</div>
			{/if}
		</div>
	</div>
{:else if needsServer}
	<Servers required config={config ?? { servers: [], activeServerId: null }} onchange={onServersChanged} />
{:else}
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div class="shell" ondragenter={dragEnter} ondragleave={dragLeave} ondragover={dragOver} ondrop={fileDrop}>
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div class="logo-bar" onpointerdown={logoDown} onpointerup={logoCancel} onpointerleave={logoCancel} onpointercancel={logoCancel}>LiteChat</div>
		<div class="app" style:grid-template-columns="{sidebarW}px 6px 1fr">
		<aside class="sidebar">
			<ConversationList
				conversations={conversations}
				folders={folders}
				activeId={active?.id}
				busy={busy}
				bind:starredOnly
				bind:searchQuery
				shortcutDisabled={showSettings || serversOpen || aboutOpen || Boolean(pendingDelete) || Boolean(pendingDeleteFolder) || pendingShutdown}
				onselect={openConversation}
				onnew={newConversation}
				ondelete={deleteConversation}
				onpin={(id, pinned) => void patchConvMeta(id, { pinned })}
				onstar={(id, starred) => void patchConvMeta(id, { starred })}
				onrenameconv={(id, title) => void patchConvMeta(id, { title })}
				onmoveconv={(id, folderId) => void patchConvMeta(id, { folderId })}
				oncreatefolder={createFolderAction}
				onrenamefolder={renameFolderAction}
				ontogglefolder={toggleFolderAction}
				onmovefolder={(id, parentId) => void moveFolderAction(id, parentId)}
				ondeletefolder={(f) => { if (!busy) pendingDeleteFolder = f; }}
			/>
			<div class="sidebar-footer">
				<button
					class="icon-btn"
					aria-label="Stop app"
					title="Stop app"
					onclick={() => (pendingShutdown = true)}
				>
					<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18.36 6.64a9 9 0 1 1-12.73 0" /><line x1="12" y1="2" x2="12" y2="12" /></svg>
				</button>
				<button
					class="icon-btn"
					aria-label="Settings"
					title="Settings"
					onclick={() => {
						void refreshStorageInfo();
						showSettings = true;
					}}
				>
					<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>
				</button>
				<button
					class="icon-btn"
					aria-label="Toggle theme"
					title="Toggle theme"
					onclick={() => {
						const t = getTheme() === 'light' ? 'dark' : 'light';
						setTheme(t);
						void api('/api/config', { method: 'PUT', body: JSON.stringify({ theme: t }) });
					}}
				>
					{#if getTheme() === 'light'}
						<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" /></svg>
					{:else}
						<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="5" /><line x1="12" y1="1" x2="12" y2="3" /><line x1="12" y1="21" x2="12" y2="23" /><line x1="4.22" y1="4.22" x2="5.64" y2="5.64" /><line x1="18.36" y1="18.36" x2="19.78" y2="19.78" /><line x1="1" y1="12" x2="3" y2="12" /><line x1="21" y1="12" x2="23" y2="12" /><line x1="4.22" y1="19.78" x2="5.64" y2="18.36" /><line x1="18.36" y1="5.64" x2="19.78" y2="4.22" /></svg>
					{/if}
				</button>
			</div>
		</aside>
		<div class="resize-handle" aria-hidden="true" onpointerdown={startResize}></div>
		<main class="main" data-width={config?.threadWidth ?? 'fit'}>
			{#if error}
				<div class="error-banner">
					<span>{error}</span>
					<button onclick={() => (error = '')} aria-label="Dismiss">✕</button>
				</div>
			{/if}
			{#if externalUpdateNote && active}
				<div class="sync-banner">
					<span>This chat was updated on disk</span>
					<button class="btn-ghost small" onclick={() => active && void openConversation(active.id, undefined, undefined, undefined, undefined, undefined, true)}>Reload</button>
					<button class="icon-btn" onclick={() => (externalUpdateNote = false)} aria-label="Dismiss">✕</button>
				</div>
			{/if}
			{#if activeMatchBar}
				<div
					class="search-match-bar"
					role="toolbar"
					aria-label="Search matches"
					{...({ focusgroup: 'toolbar wrap' } as Record<string, string>)}
					bind:this={matchBarEl}
					transition:fade={{ duration: 100 }}
				>
					<svg class="smb-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></svg>
					<span class="smb-count" role="status" aria-live="polite">
						{activeMatchBar.activeIdx + 1} / {activeMatchBar.matchIndices.length}
					</span>
					<span class="smb-sep" role="separator" aria-orientation="vertical"></span>
					<button
						type="button"
						class="smb-btn"
						aria-label="Previous match"
						title="Previous match (Shift+F3)"
						aria-disabled={activeMatchBar.matchIndices.length <= 1 ? 'true' : undefined}
						onclick={() => stepSearchMatch(-1)}
					>
						<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 15-6-6-6 6" /></svg>
					</button>
					<button
						type="button"
						class="smb-btn"
						aria-label="Next match"
						title="Next match (F3)"
						aria-disabled={activeMatchBar.matchIndices.length <= 1 ? 'true' : undefined}
						onclick={() => stepSearchMatch(1)}
					>
						<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
					</button>
					<button
						type="button"
						class="smb-btn smb-close"
						aria-label="Close match navigator"
						title="Dismiss highlights (Esc)"
						onclick={clearSearchJump}
					>
						<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
					</button>
				</div>
			{/if}

			<div
				class="chat-scroll"
				bind:this={chatEl}
				onscroll={onChatScroll}
			>
				<div class="thread" style:padding-bottom={versionSlack > 0 ? `${16 + versionSlack}px` : undefined}>
					{#if (!active || active.messages.length === 0) && !sentText && !streaming}
						<div class="empty-state">
							<svg class="fox" viewBox="2000 800 2250 3500" aria-hidden="true">
								<defs>
									<linearGradient id="fox-grad" x1="0" y1="0" x2="0" y2="1">
										<stop offset="0" stop-color="var(--accent)" />
										<stop offset="1" stop-color="color-mix(in srgb, var(--accent) 45%, #ffffff)" />
									</linearGradient>
								</defs>
								<path fill="url(#fox-grad)" d="M2902.22 4281.01 c-389.40 -53.10 -691.53 -289.92 -811.77 -637.21 -26.25 -76.29 -37.84 -128.17 -43.33 -194.70 l-4.27 -49.44 21.97 0 c16.48 0 23.80 3.66 29.30 14.04 13.43 25.02 62.87 78.74 97.05 104.98 70.80 54.93 167.85 95.83 272.83 117.19 72.63 14.04 224 14.04 361.33 -0.61 122.07 -12.82 261.84 -10.99 317.99 4.88 109.25 30.52 200.81 107.42 238.65 198.97 10.38 26.25 14.65 50.66 17.09 109.86 l3.66 76.29 14.04 -42.72 c25.02 -76.90 16.48 -151.98 -29.30 -244.14 -62.87 -128.78 -178.22 -208.13 -338.75 -235.60 -41.50 -7.32 -171.51 -4.88 -245.36 4.27 l-32.35 4.27 0 -20.75 c0 -19.53 17.09 -38.45 224.61 -246.58 141.60 -142.82 245.36 -242.31 281.98 -269.78 133.06 -101.32 286.25 -150.15 439.45 -139.77 78.13 4.88 126.34 17.09 192.26 48.83 144.04 68.36 249.02 199.58 294.19 367.43 14.65 54.93 16.48 70.80 16.48 173.34 0.61 120.85 -6.10 169.07 -36.01 256.96 -76.29 224.61 -264.89 415.04 -502.93 509.03 -199.58 78.74 -559.69 120.85 -778.81 90.94z m732.42 -785.52 c13.43 -62.26 66.53 -113.53 137.33 -132.45 l27.47 -7.32 -37.23 -13.43 c-67.75 -25.02 -103.76 -59.81 -124.51 -123.29 l-14.04 -41.50 -10.38 31.74 c-23.19 71.41 -64.09 114.14 -128.17 134.89 l-32.35 10.38 36.62 13.43 c48.22 17.70 87.89 53.10 111.08 100.10 10.38 20.75 18.92 40.89 18.92 45.78 0 15.26 10.99 2.44 15.26 -18.31z" />
								<path fill="url(#fox-grad)" d="M2316.89 3509.52 c-126.95 -34.18 -227.05 -131.23 -264.89 -256.35 -29.30 -97.66 -32.35 -232.54 -7.32 -335.69 23.80 -97.66 80.57 -211.18 159.30 -317.99 47 -64.09 151.37 -167.85 217.90 -217.29 45.17 -33.57 49.44 -38.45 36.62 -40.89 -60.42 -12.82 -86.06 -19.53 -117.80 -33.57 -61.65 -26.86 -105.59 -54.93 -147.09 -94.60 -37.23 -35.40 -39.06 -39.06 -39.06 -65.92 0 -26.25 1.83 -29.91 34.79 -59.81 45.17 -41.50 84.23 -62.87 154.42 -86.67 54.32 -17.70 64.70 -19.53 164.79 -21.36 192.87 -4.88 241.70 14.65 433.35 174.56 97.05 80.57 148.32 112.30 182.50 112.30 33.57 0 67.14 -20.75 168.46 -101.32 169.07 -135.50 232.54 -169.07 358.89 -191.04 146.48 -25.63 317.99 13.43 406.49 92.77 27.47 25.02 31.13 30.52 31.13 52.49 0 21.36 -3.66 28.08 -34.79 57.37 -67.14 64.70 -171.51 122.68 -272.22 151.98 -73.24 20.75 -119.02 27.47 -187.38 27.47 l-57.98 0 31.74 21.36 c79.35 53.71 151.37 137.94 177 208.74 15.87 43.95 24.41 133.67 15.26 163.57 l-4.88 18.31 -79.35 4.27 c-133.06 6.71 -231.32 31.74 -353.39 90.33 -134.89 64.70 -225.83 139.77 -372.92 308.23 -153.81 175.78 -180.05 203.86 -227.05 241.70 -54.32 43.95 -142.82 88.50 -199.58 100.10 -59.81 12.21 -155.03 10.99 -206.91 -3.05z" />
								<path fill="url(#fox-grad)" d="M3081.05 2125.24 c-36.01 -23.80 -44.56 -42.72 -44.56 -97.05 0 -41.50 -2.44 -51.88 -12.82 -64.09 -6.71 -7.93 -39.06 -48.22 -70.80 -90.33 -68.36 -89.72 -118.41 -138.55 -167.85 -162.96 -61.65 -29.91 -148.93 -21.97 -200.20 18.92 -11.60 8.54 -8.54 9.16 39.67 9.77 113.53 0 197.14 42.11 234.38 117.80 9.16 17.09 15.87 41.50 15.87 54.93 l0 23.80 -22.58 -2.44 c-12.82 -1.83 -46.39 -9.77 -75.07 -18.31 -206.30 -62.26 -480.35 -5.49 -612.18 126.34 -21.97 21.97 -31.74 27.47 -48.83 27.47 -20.14 0 -20.75 -0.61 -25.02 -28.08 -14.65 -109.25 11.60 -200.81 92.16 -321.66 l39.67 -59.81 -23.80 -31.74 c-95.21 -126.95 -136.11 -259.40 -136.11 -440.06 0 -95.83 4.88 -135.50 28.08 -229.49 18.31 -76.29 36.62 -115.97 57.37 -126.95 9.77 -4.88 29.30 -6.71 54.32 -4.88 33.57 1.83 51.88 8.54 119.02 42.11 204.47 102.54 397.95 272.83 443.12 388.79 4.27 11.60 8.54 21.97 9.77 23.19 0.61 1.22 22.58 -3.66 48.83 -10.38 113.53 -28.08 170.29 -34.18 319.82 -34.18 147.71 0.61 189.21 4.88 297.85 32.35 42.72 10.99 43.95 10.99 43.95 0 0 -33.57 53.10 -105.59 137.94 -188.60 95.21 -91.55 192.87 -160.52 302.73 -213.01 111.69 -53.10 159.30 -60.42 191.04 -30.52 15.87 15.26 47.61 112.92 61.04 191.65 12.21 72.63 12.21 240.48 0 312.50 -18.31 101.93 -57.37 194.09 -117.19 273.44 l-31.74 42.72 12.21 15.26 c89.11 115.97 115.36 186.77 115.36 310.06 l0 75.07 -21.97 0 c-17.70 0 -28.08 -5.49 -54.32 -29.30 -154.42 -141.60 -387.57 -183.11 -619.51 -111.08 -21.97 6.71 -48.83 12.21 -59.20 12.21 -18.92 0 -20.14 -1.22 -20.14 -21.36 0 -31.13 13.43 -59.20 43.33 -91.55 48.83 -53.10 91.55 -69.58 194.70 -75.68 l64.09 -3.66 -42.72 -21.36 c-37.23 -18.92 -48.22 -21.36 -88.50 -21.36 -37.23 0 -52.49 3.05 -81.18 16.48 -48.83 23.19 -112.30 86.06 -192.26 190.43 l-65.31 84.84 2.44 40.89 c1.83 47 -6.71 68.97 -36.01 93.99 -23.80 19.53 -72.63 21.97 -98.88 4.88z" />
							</svg>
							<h1>How can I help?</h1>
						</div>
					{:else}
						{#each renderItems as item (item.key)}
							{@const isTailoring = Boolean(
								tailoring &&
									tailoring.convId === active?.id &&
									item.messageIndex !== null &&
									tailoring.messageIndex === item.messageIndex
							)}
							{@const isHighlightedMsg = Boolean(
								activeMatchBar && item.messageIndex !== null && activeMatchIndexSet?.has(item.messageIndex)
							)}
							<Message
								message={isTailoring && tailoring
									? { ...item.msg, content: tailoring.liveText, reasoning: tailoring.liveReasoning }
									: item.msg}
								messageIndex={item.messageIndex}
								highlightTerms={isHighlightedMsg ? activeMatchBar?.terms : undefined}
								highlightPhrases={isHighlightedMsg ? activeMatchBar?.phrases : undefined}
								highlightPrefixTerms={isHighlightedMsg ? activeMatchBar?.prefixTerms : undefined}
								highlightActive={isHighlightedMsg && activeMatchMessageIndex === item.messageIndex}
								live={isTailoring}
								tailoringLabel={isTailoring && tailoring ? tailoring.label : undefined}
								busy={busy}
								customTailors={config?.customTailors ?? []}
								results={toolResultsFor(item.msg)}
								attachments={attachmentsFor(item.msg)}
								onThumbClick={(a) => (lightbox = { url: a.url, name: a.name })}
								ontailor={item.messageIndex !== null && item.msg.role === 'assistant' && !item.msg.tool_calls?.length
									? (opts) => void tailorMessage(item.messageIndex!, opts)
									: undefined}
								onversion={item.messageIndex !== null
									? (idx) => void switchVersion(item.messageIndex!, idx)
									: undefined}
								ondeleteversion={item.messageIndex !== null
									? (idx) => void deleteVersion(item.messageIndex!, idx)
									: undefined}
								onstop={isTailoring ? stop : undefined}
							/>
						{/each}
						{#if sentText}
							<Message
								message={{ role: 'user', content: sentText }}
								attachments={pendingAtts}
								onThumbClick={(a) => (lightbox = { url: a.url, name: a.name })}
							/>
						{/if}
						{#if streaming}
							<Message
								message={{ role: 'assistant', content: liveText, reasoning: liveReasoning }}
								tools={liveTools}
								phase={livePhase}
								phaseSeq={livePhaseSeq}
								thinkingVerbThemes={config?.thinkingVerbThemes}
								live
							/>
						{/if}
						{#if trimmedNote}
							<div class="trim-note">{trimmedNote}</div>
						{/if}
					{/if}
				</div>
				<div class="chat-tail">
					{#if !chatPinned}
						<div class="chat-fade" transition:fade={{ duration: 100 }} aria-hidden="true"></div>
					<button class="jump-latest" transition:fade={{ duration: 100 }} onclick={jumpLatest}>
							<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14" /><path d="m19 12-7 7-7-7" /></svg>
							Latest
						</button>
					{/if}
				</div>
			</div>

			<div class="dock">
				<div class="dock-inner">
					{#if contextPct >= 0.8}
						<div class="context-indicator" class:hard={contextPct >= 0.94}>
							Context {Math.round(contextPct * 100)}%{contextPct >= 0.94 ? ' — nearly full' : ''}
						</div>
					{/if}
					<div class="dock-controls">
						<ModelPicker model={model} models={activeSrv?.models ?? []} onselect={chooseModel} />
						<button
							class="web-chip"
							class:on={webOn}
							aria-pressed={webOn}
							title={webOn ? 'Web tools on' : 'Web tools off'}
							onclick={() => {
								webOn = !webOn;
								if (active) void updateConversation({ webTools: webOn });
							}}
						>
							<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="10" /><path d="M2 12h20" /><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" /></svg>
							Web
						</button>
						{#if activeSrv?.vision?.[model] === true}
							<span class="vision-chip" class:on={hasImage} title={hasImage ? 'Image attached — included with your next message' : 'This model accepts image attachments'}>
								<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2" ry="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" /></svg>
								Vision
								{#if hasImage}
									<!-- Sparks bloom on the rim at drifting phases (mismatched durations
									     never re-sync) so the constellation reads as random. -->
									<span class="spark" aria-hidden="true" onanimationiteration={repositionSpark} style="--x: 78%; --y: 0%; --s: 1.6; --i: 0.95; --d: 3.1s; --dl: 0.4s"></span>
									<span class="spark" aria-hidden="true" onanimationiteration={repositionSpark} style="--x: 16%; --y: 100%; --s: 1; --i: 0.75; --d: 4.7s; --dl: 1.8s"></span>
									<span class="spark" aria-hidden="true" onanimationiteration={repositionSpark} style="--x: 48%; --y: 0%; --s: 0.7; --i: 0.55; --d: 5.9s; --dl: 3.2s"></span>
								{/if}
							</span>
						{/if}
						<ReasoningPicker
							level={reasoningLevel}
							supported={activeSrv?.reasoning?.[model]}
							onselect={(l) => {
								reasoningLevel = l;
								if (active) void updateConversation({ reasoning: l });
							}}
						/>
					</div>
					<Composer
						onsubmit={send}
						disabled={tailoring !== null}
						streaming={streaming}
						onstop={stop}
						placeholder="Message · Enter to send · Shift+Enter for a new line"
						attachments={pending}
						onattach={attachFiles}
						onremove={removePending}
						initialHeight={config?.composerHeight && config.composerHeight > 0 ? config.composerHeight : null}
						oncommit={(h) => void api('/api/config', { method: 'PUT', body: JSON.stringify({ composerHeight: h ?? 0 }) })}
					/>
				</div>
			</div>
		</main>
	</div>
	{#if dragging}
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div class="drop-overlay" role="presentation">
			<svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="M7 10l5 5 5-5" /><path d="M12 15V3" /></svg>
			<p>Drop files to attach</p>
		</div>
	{/if}
	{#if showSettings && config}
		<!-- The flow takes over the screen; drop the modal so its Escape handler
			doesn't close both layers at once. -->
		<Settings
			config={config}
			storage={storage}
			busy={busy}
			onmanage={() => {
				showSettings = false;
				serversOpen = true;
			}}
			onsaved={onConfigSaved}
			onstorageswitched={(res) => void onStorageSwitched(res)}
			onstoragecleared={(nextStorage) => {
				storage = nextStorage;
				active = null;
				conversations = [];
				folders = [];
				pending = [];
				searchQuery = '';
				starredOnly = false;
				trimmedNote = '';
				noteIsOrphanedModel = false;
				externalUpdateNote = false;
				setHash(null);
			}}
			onclose={() => (showSettings = false)}
		/>
	{/if}
	{#if serversOpen && config}
		<Servers config={config} onchange={onServersChanged} onclose={() => (serversOpen = false)} />
	{/if}
	{#if aboutOpen}
		<About onclose={() => (aboutOpen = false)} />
	{/if}
	{#if lightbox}
		<Lightbox url={lightbox.url} name={lightbox.name} onclose={() => (lightbox = null)} />
	{/if}
{#if pendingDelete}
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<!-- svelte-ignore a11y_click_events_have_key_events -->
	<div class="modal-overlay" onclick={() => (pendingDelete = null)}>
		<!-- svelte-ignore a11y_interactive_supports_focus -->
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<div class="confirm-modal" role="dialog" aria-label="Delete conversation" onclick={(e) => e.stopPropagation()}>
			<h2>Delete this conversation?</h2>
			<div class="confirm-actions">
				<button class="btn-ghost" onclick={() => (pendingDelete = null)}>Cancel</button>
				<button class="btn-danger" onclick={() => void confirmDelete()}>Delete</button>
			</div>
		</div>
	</div>
{/if}
{#if pendingDeleteFolder}
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<!-- svelte-ignore a11y_click_events_have_key_events -->
	<div class="modal-overlay" onclick={() => (pendingDeleteFolder = null)}>
		<!-- svelte-ignore a11y_interactive_supports_focus -->
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<div class="confirm-modal" role="dialog" aria-label="Delete folder" onclick={(e) => e.stopPropagation()}>
			<h2>Delete folder ‘{pendingDeleteFolder.name}’?</h2>
			<p>Chats and subfolders inside will be moved up — nothing will be deleted.</p>
			<div class="confirm-actions">
				<button class="btn-ghost" onclick={() => (pendingDeleteFolder = null)}>Cancel</button>
				<button class="btn-danger" onclick={() => void confirmDeleteFolder()}>Delete folder</button>
			</div>
		</div>
	</div>
{/if}
{#if pendingShutdown}
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<!-- svelte-ignore a11y_click_events_have_key_events -->
	<div class="modal-overlay" onclick={() => (pendingShutdown = false)}>
		<!-- svelte-ignore a11y_interactive_supports_focus -->
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<div class="confirm-modal" role="dialog" aria-label="Stop LiteChat" onclick={(e) => e.stopPropagation()}>
			<h2>Stop LiteChat?</h2>
			<p>The app will stop. Your chats stay saved.</p>
			<div class="confirm-actions">
				<button class="btn-ghost" onclick={() => (pendingShutdown = false)}>Cancel</button>
				<button class="btn-danger" onclick={() => confirmShutdown()}>Stop app</button>
			</div>
		</div>
	</div>
{/if}
{#if shutdownState !== 'off'}
	<div class="modal-overlay" role="status" aria-live="polite">
		<div class="confirm-modal">
			{#if shutdownState === 'stopping'}
				<h2>Stopping LiteChat…</h2>
			{:else}
				<h2>LiteChat has stopped</h2>
				<p>You can close this tab now. Your chats stay saved.</p>
			{/if}
		</div>
	</div>
{/if}
</div>
{/if}
