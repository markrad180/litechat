<script lang="ts">
	import { tick } from 'svelte';
	import type { ConversationMeta, Folder, SearchHit } from '#lib/types.js';
	import {
		canMoveFolder,
		folderBreadcrumb,
		folderDepth,
		folderNameCompare,
		MAX_FOLDER_DEPTH
	} from '#lib/folder-tree.js';
	import { splitHighlight } from '#lib/search-highlight.js';
	import { fullDate, timeAgo } from '#lib/time.js';
	import ContextMenu, { type MenuItem } from './ContextMenu.svelte';

	let {
		conversations,
		folders = [],
		activeId,
		busy = false,
		starredOnly = $bindable(false),
		searchQuery = $bindable(''),
		shortcutDisabled = false,
		onselect,
		onnew,
		ondelete,
		onpin,
		onstar,
		onrenameconv,
		onmoveconv,
		oncreatefolder,
		onrenamefolder,
		ontogglefolder,
		onmovefolder,
		ondeletefolder
	}: {
		conversations: ConversationMeta[];
		folders?: Folder[];
		activeId?: string;
		busy?: boolean;
		starredOnly?: boolean;
		searchQuery?: string;
		shortcutDisabled?: boolean;
		onselect: (
			id: string,
			targetMessageIndex?: number,
			terms?: string[],
			phrases?: string[],
			prefixTerms?: string[]
		) => void;
		onnew: (folderId?: string | null) => void;
		ondelete: (id: string) => void;
		onpin?: (id: string, pinned: boolean) => void;
		onstar?: (id: string, starred: boolean) => void;
		onrenameconv?: (id: string, title: string) => void;
		onmoveconv?: (id: string, folderId: string | null) => void;
		oncreatefolder?: (name: string, parentId: string | null) => Promise<void>;
		onrenamefolder?: (id: string, name: string) => Promise<void>;
		ontogglefolder?: (id: string, collapsed: boolean) => void;
		onmovefolder?: (id: string, parentId: string | null) => void;
		ondeletefolder?: (folder: Folder) => void;
	} = $props();

	const isMac = typeof navigator !== 'undefined' && navigator.platform.includes('Mac');
	const shortcutLabel = isMac ? '⌘K' : 'Ctrl K';

	let searchInputEl: HTMLInputElement | null = $state(null);
	let searchHits = $state<SearchHit[]>([]);
	let searching = $state(false);
	let selectedHitIndex = $state(0);
	let searchAborter: AbortController | null = null;
	let searchTimer: ReturnType<typeof setTimeout> | null = null;

	const searchActive = $derived(searchQuery.trim().length > 0);
	const isFuzzyOnly = $derived(searchHits.length > 0 && searchHits.every((h) => Boolean(h.fuzzy)));

	async function runSearch(q: string, starred: boolean) {
		searchAborter?.abort();
		if (!q.trim()) {
			searchHits = [];
			searching = false;
			return;
		}
		const ac = new AbortController();
		searchAborter = ac;
		searching = true;
		try {
			// Preserve trailing space so the server knows when a word was completed
			const params = new URLSearchParams({ q: q.trimStart() });
			if (starred) params.set('starred', 'true');
			const res = await fetch(`/api/conversations/search?${params.toString()}`, { signal: ac.signal });
			if (!res.ok) {
				if (!ac.signal.aborted) searchHits = [];
				return;
			}
			const data = (await res.json()) as SearchHit[];
			if (ac.signal.aborted) return;
			searchHits = data;
			selectedHitIndex = 0;
		} catch (e) {
			if (e instanceof DOMException && e.name === 'AbortError') return;
		} finally {
			if (searchAborter === ac) {
				searchAborter = null;
				searching = false;
			}
		}
	}

	$effect(() => {
		const q = searchQuery;
		const starred = starredOnly;
		void conversations; // re-sync search hits when a chat is pinned/starred/moved/renamed/deleted
		void folders;
		if (searchTimer) {
			clearTimeout(searchTimer);
			searchTimer = null;
		}
		if (!q.trim()) {
			searchAborter?.abort();
			searchHits = [];
			searching = false;
			return;
		}
		searchTimer = setTimeout(() => {
			searchTimer = null;
			void runSearch(q, starred);
		}, 150);
		return () => {
			if (searchTimer) {
				clearTimeout(searchTimer);
				searchTimer = null;
			}
		};
	});

	$effect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (shortcutDisabled) return;
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
				e.preventDefault();
				searchInputEl?.focus();
				searchInputEl?.select();
			}
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});

	function openHit(hit: SearchHit) {
		onselect(
			hit.id,
			hit.matchType === 'message' ? hit.messageIndex : undefined,
			hit.matchedTerms,
			hit.matchedPhrases,
			hit.prefixTerms
		);
	}

	function onSearchKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.preventDefault();
			searchQuery = '';
			searchHits = [];
			searchInputEl?.blur();
			return;
		}
		if (e.key === 'ArrowDown' && searchHits.length > 0) {
			e.preventDefault();
			selectedHitIndex = (selectedHitIndex + 1) % searchHits.length;
			return;
		}
		if (e.key === 'ArrowUp' && searchHits.length > 0) {
			e.preventDefault();
			selectedHitIndex = (selectedHitIndex - 1 + searchHits.length) % searchHits.length;
			return;
		}
		if (e.key === 'Enter') {
			e.preventDefault();
			if (searchTimer) {
				clearTimeout(searchTimer);
				searchTimer = null;
				void runSearch(searchQuery, starredOnly);
				return;
			}
			const hit = searchHits[selectedHitIndex];
			if (hit) openHit(hit);
		}
	}

	const folderById = $derived(new Map(folders.map((f) => [f.id, f])));
	const pinnedConvs = $derived(conversations.filter((c) => c.pinned));
	const unfiledConvs = $derived(
		conversations.filter((c) => !c.folderId || !folderById.has(c.folderId))
	);
	const starredConvs = $derived(
		conversations
			.filter((c) => c.starred)
			.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt)
	);

	function childFolders(parentId: string | null): Folder[] {
		return folders.filter((f) => f.parentId === parentId).sort(folderNameCompare);
	}

	function convsInFolder(folderId: string): ConversationMeta[] {
		return conversations.filter((c) => c.folderId === folderId);
	}

	// Build flattened alphabetical folder list with depth for "Move to folder" / "Move folder" submenus
	function flatFolderChoices(excludeCheck?: (f: Folder) => boolean): { folder: Folder; depth: number }[] {
		const out: { folder: Folder; depth: number }[] = [];
		function walk(parentId: string | null, depth: number) {
			for (const f of childFolders(parentId)) {
				if (!excludeCheck || excludeCheck(f)) {
					out.push({ folder: f, depth });
				}
				walk(f.id, depth + 1);
			}
		}
		walk(null, 0);
		return out;
	}

	// Context menu state
	let menu = $state<{ x: number; y: number; items: MenuItem[] } | null>(null);

	// Inline rename state (for either conversation or folder)
	let renaming = $state<{ kind: 'conv' | 'folder'; id: string; value: string } | null>(null);
	let renameInputEl: HTMLInputElement | null = $state(null);

	// Inline new folder creation state
	let creatingFolder = $state<{ parentId: string | null; value: string } | null>(null);
	let newFolderInputEl: HTMLInputElement | null = $state(null);

	async function startRename(kind: 'conv' | 'folder', id: string, current: string) {
		if (busy) return;
		renaming = { kind, id, value: current };
		await tick();
		renameInputEl?.focus();
		renameInputEl?.select();
	}

	async function commitRename() {
		if (!renaming) return;
		const { kind, id, value } = renaming;
		const trimmed = value.trim();
		renaming = null;
		if (!trimmed) return;
		if (kind === 'conv') {
			onrenameconv?.(id, trimmed);
		} else {
			await onrenamefolder?.(id, trimmed);
		}
	}

	async function startNewFolder(parentId: string | null) {
		if (busy) return;
		if (parentId) {
			const parent = folderById.get(parentId);
			if (parent?.collapsed) ontogglefolder?.(parentId, false);
		}
		creatingFolder = { parentId, value: '' };
		await tick();
		newFolderInputEl?.focus();
	}

	async function commitNewFolder() {
		if (!creatingFolder) return;
		const { parentId, value } = creatingFolder;
		const trimmed = value.trim();
		creatingFolder = null;
		if (!trimmed) return;
		await oncreatefolder?.(trimmed, parentId);
	}

	function openConvMenu(c: ConversationMeta, x: number, y: number) {
		if (busy) return;
		const choices = flatFolderChoices();
		const moveItems: MenuItem[] = [
			{
				label: 'Unfiled (Root)',
				checked: !c.folderId,
				action: () => onmoveconv?.(c.id, null)
			},
			...choices.map(({ folder, depth }) => ({
				label: folder.name,
				indent: depth + 1,
				checked: c.folderId === folder.id,
				action: () => onmoveconv?.(c.id, folder.id)
			}))
		];
		menu = {
			x,
			y,
			items: [
				{
					label: c.pinned ? 'Unpin' : 'Pin to top',
					action: () => onpin?.(c.id, !c.pinned)
				},
				{
					label: c.starred ? 'Unstar' : 'Star',
					action: () => onstar?.(c.id, !c.starred)
				},
				{
					label: 'Rename',
					action: () => void startRename('conv', c.id, c.title)
				},
				{
					label: 'Move to folder',
					submenu: moveItems
				},
				{ separator: true },
				{
					label: 'Delete',
					danger: true,
					action: () => ondelete(c.id)
				}
			]
		};
	}

	function openFolderMenu(f: Folder, x: number, y: number) {
		if (busy) return;
		const depth = folderDepth(f.id, folderById);
		const validTargets = flatFolderChoices((cand) => canMoveFolder(f.id, cand.id, folders));
		const moveItems: MenuItem[] = [
			{
				label: 'Top level (Root)',
				checked: f.parentId === null,
				action: () => onmovefolder?.(f.id, null)
			},
			...validTargets.map(({ folder, depth: d }) => ({
				label: folder.name,
				indent: d + 1,
				checked: f.parentId === folder.id,
				action: () => onmovefolder?.(f.id, folder.id)
			}))
		];
		const items: MenuItem[] = [
			{
				label: 'New chat in folder',
				action: () => onnew(f.id)
			}
		];
		if (depth < MAX_FOLDER_DEPTH) {
			items.push({
				label: 'New subfolder',
				action: () => void startNewFolder(f.id)
			});
		}
		items.push(
			{
				label: 'Rename',
				action: () => void startRename('folder', f.id, f.name)
			},
			{
				label: 'Move folder',
				submenu: moveItems
			},
			{ separator: true },
			{
				label: 'Delete folder',
				danger: true,
				action: () => ondeletefolder?.(f)
			}
		);
		menu = { x, y, items };
	}

	// HTML5 Drag-and-Drop state machine
	let draggedItem = $state<{ kind: 'conv' | 'folder'; id: string } | null>(null);
	let dropTarget = $state<string | 'root' | null>(null);
	let autoExpandTimer: ReturnType<typeof setTimeout> | null = null;
	let autoExpandId: string | null = null;

	function clearAutoExpand() {
		if (autoExpandTimer) clearTimeout(autoExpandTimer);
		autoExpandTimer = null;
		autoExpandId = null;
	}

	function clearDrag() {
		draggedItem = null;
		dropTarget = null;
		clearAutoExpand();
	}

	function onConvDragStart(e: DragEvent, c: ConversationMeta) {
		if (busy) {
			e.preventDefault();
			return;
		}
		draggedItem = { kind: 'conv', id: c.id };
		e.dataTransfer?.setData('application/x-litechat-conv', c.id);
		if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
	}

	function onFolderDragStart(e: DragEvent, f: Folder) {
		if (busy) {
			e.preventDefault();
			return;
		}
		e.stopPropagation();
		draggedItem = { kind: 'folder', id: f.id };
		e.dataTransfer?.setData('application/x-litechat-folder', f.id);
		if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
	}

	function canDropOnFolder(targetFolder: Folder): boolean {
		if (!draggedItem) return false;
		if (draggedItem.kind === 'conv') {
			const c = conversations.find((x) => x.id === draggedItem!.id);
			return Boolean(c && c.folderId !== targetFolder.id);
		}
		const draggedFolder = folderById.get(draggedItem.id);
		if (!draggedFolder || draggedFolder.parentId === targetFolder.id) return false;
		return canMoveFolder(draggedItem.id, targetFolder.id, folders);
	}

	function canDropOnRoot(): boolean {
		if (!draggedItem) return false;
		if (draggedItem.kind === 'conv') {
			const c = conversations.find((x) => x.id === draggedItem!.id);
			return Boolean(c && c.folderId);
		}
		const draggedFolder = folderById.get(draggedItem.id);
		return Boolean(draggedFolder && draggedFolder.parentId !== null);
	}

	function onFolderDragOver(e: DragEvent, targetFolder: Folder) {
		e.stopPropagation();
		if (!canDropOnFolder(targetFolder)) {
			if (dropTarget === targetFolder.id) dropTarget = null;
			if (autoExpandId === targetFolder.id) clearAutoExpand();
			return;
		}
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
		dropTarget = targetFolder.id;
		if (targetFolder.collapsed && autoExpandId !== targetFolder.id) {
			clearAutoExpand();
			autoExpandId = targetFolder.id;
			autoExpandTimer = setTimeout(() => {
				ontogglefolder?.(targetFolder.id, false);
				clearAutoExpand();
			}, 500);
		}
	}

	function onFolderDragLeave(e: DragEvent, targetFolder: Folder) {
		e.stopPropagation();
		if ((e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) return;
		if (dropTarget === targetFolder.id) dropTarget = null;
		if (autoExpandId === targetFolder.id) clearAutoExpand();
	}

	function onFolderDrop(e: DragEvent, targetFolder: Folder) {
		e.preventDefault();
		e.stopPropagation();
		const item = draggedItem;
		clearDrag();
		if (!item) return;
		if (item.kind === 'conv') {
			onmoveconv?.(item.id, targetFolder.id);
		} else if (canMoveFolder(item.id, targetFolder.id, folders)) {
			onmovefolder?.(item.id, targetFolder.id);
		}
	}

	function onRootDragOver(e: DragEvent) {
		if (!canDropOnRoot()) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
		dropTarget = 'root';
	}

	function onRootDragLeave(e: DragEvent) {
		if ((e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) return;
		if (dropTarget === 'root') dropTarget = null;
	}

	function onRootDrop(e: DragEvent) {
		e.preventDefault();
		const item = draggedItem;
		clearDrag();
		if (!item) return;
		if (item.kind === 'conv') onmoveconv?.(item.id, null);
		else onmovefolder?.(item.id, null);
	}
</script>

{#snippet convRow(c: ConversationMeta, showBreadcrumb: boolean)}
	{@const crumb = showBreadcrumb ? folderBreadcrumb(c.folderId, folderById) : undefined}
	<li
		class:active={c.id === activeId}
		draggable={!busy && renaming?.id !== c.id}
		ondragstart={(e) => onConvDragStart(e, c)}
		ondragend={clearDrag}
		oncontextmenu={(e) => {
			e.preventDefault();
			openConvMenu(c, e.clientX, e.clientY);
		}}
	>
		{#if renaming?.kind === 'conv' && renaming.id === c.id}
			<input
				class="inline-rename"
				bind:this={renameInputEl}
				bind:value={renaming.value}
				maxlength="120"
				onblur={() => void commitRename()}
				onkeydown={(e) => {
					if (e.key === 'Enter') {
						e.preventDefault();
						void commitRename();
					} else if (e.key === 'Escape') {
						e.preventDefault();
						renaming = null;
					}
				}}
			/>
		{:else}
			<button
				class="title"
				onclick={() => onselect(c.id)}
				onmouseenter={(e) => {
					const t = e.currentTarget.querySelector('.t') as HTMLElement | null;
					if (t) t.title = t.scrollWidth > t.clientWidth ? c.title : '';
				}}
			>
				<span class="title-main">
					{#if c.starred}
						<span class="star-dot" aria-label="Starred">★</span>
					{/if}
					<span class="t">{c.title}</span>
				</span>
				{#if crumb}
					<span class="conv-crumb">{crumb}</span>
				{/if}
			</button>
			<span class="entry-slot">
				<span class="meta" title={fullDate(c.updatedAt)}>{timeAgo(c.updatedAt)}</span>
				<button
					class="more-btn"
					aria-label={`More actions for ${c.title}`}
					onclick={(e) => {
						e.stopPropagation();
						const r = e.currentTarget.getBoundingClientRect();
						openConvMenu(c, r.right, r.bottom + 2);
					}}
				>
					<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg>
				</button>
			</span>
		{/if}
	</li>
{/snippet}

{#snippet folderNode(f: Folder, depth: number)}
	{@const kids = childFolders(f.id)}
	{@const convs = convsInFolder(f.id)}
	<div class="folder-node" style:--depth={depth} role="group">
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			class="folder-row"
			class:drop-over={dropTarget === f.id}
			draggable={!busy && renaming?.id !== f.id}
			ondragstart={(e) => onFolderDragStart(e, f)}
			ondragend={clearDrag}
			ondragover={(e) => onFolderDragOver(e, f)}
			ondragleave={(e) => onFolderDragLeave(e, f)}
			ondrop={(e) => onFolderDrop(e, f)}
			oncontextmenu={(e) => {
				e.preventDefault();
				e.stopPropagation();
				openFolderMenu(f, e.clientX, e.clientY);
			}}
		>
			<button
				class="folder-toggle"
				aria-label={f.collapsed ? `Expand ${f.name}` : `Collapse ${f.name}`}
				aria-expanded={!f.collapsed}
				onclick={() => ontogglefolder?.(f.id, !f.collapsed)}
			>
				<svg class="chevron" class:open={!f.collapsed} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6" /></svg>
				<svg class="folder-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" /></svg>
			</button>
			{#if renaming?.kind === 'folder' && renaming.id === f.id}
				<input
					class="inline-rename"
					bind:this={renameInputEl}
					bind:value={renaming.value}
					maxlength="80"
					onblur={() => void commitRename()}
					onkeydown={(e) => {
						if (e.key === 'Enter') {
							e.preventDefault();
							void commitRename();
						} else if (e.key === 'Escape') {
							e.preventDefault();
							renaming = null;
						}
					}}
				/>
			{:else}
				<button
					class="folder-name"
					onclick={() => ontogglefolder?.(f.id, !f.collapsed)}
					ondblclick={(e) => {
						e.stopPropagation();
						void startRename('folder', f.id, f.name);
					}}
				>
					<span class="t">{f.name}</span>
				</button>
				<button
					class="more-btn folder-more"
					aria-label={`More actions for folder ${f.name}`}
					onclick={(e) => {
						e.stopPropagation();
						const r = e.currentTarget.getBoundingClientRect();
						openFolderMenu(f, r.right, r.bottom + 2);
					}}
				>
					<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg>
				</button>
			{/if}
		</div>

		{#if !f.collapsed}
			<div class="folder-children">
				{#if creatingFolder && creatingFolder.parentId === f.id}
					<div class="new-folder-row">
						<input
							class="inline-rename"
							placeholder="Subfolder name…"
							bind:this={newFolderInputEl}
							bind:value={creatingFolder.value}
							maxlength="80"
							onblur={() => void commitNewFolder()}
							onkeydown={(e) => {
								if (e.key === 'Enter') {
									e.preventDefault();
									void commitNewFolder();
								} else if (e.key === 'Escape') {
									e.preventDefault();
									creatingFolder = null;
								}
							}}
						/>
					</div>
				{/if}
				{#each kids as kid (kid.id)}
					{@render folderNode(kid, depth + 1)}
				{/each}
				{#if convs.length > 0}
					<ul class="folder-convs">
						{#each convs as c (c.id)}
							{@render convRow(c, false)}
						{/each}
					</ul>
				{/if}
			</div>
		{/if}
	</div>
{/snippet}

<div class="sidebar-top">
	<div class="sidebar-actions">
		<button class="new-btn" onclick={() => onnew(null)}>
			<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14" /></svg>
			New chat
		</button>
		<button
			class="icon-btn new-folder-btn"
			aria-label="New folder"
			title="New folder"
			disabled={busy}
			onclick={() => void startNewFolder(null)}
		>
			<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 10v6" /><path d="M9 13h6" /><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" /></svg>
		</button>
	</div>
	<div class="sidebar-search-row">
		<div class="search-box">
			<svg class="search-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></svg>
			<input
				class="search-input"
				type="search"
				placeholder="Search chats…"
				aria-label="Search chats"
				bind:this={searchInputEl}
				bind:value={searchQuery}
				onkeydown={onSearchKeydown}
			/>
			{#if searchQuery}
				<button
					class="search-clear"
					type="button"
					aria-label="Clear search"
					onclick={() => {
						searchQuery = '';
						searchHits = [];
						searchInputEl?.focus();
					}}
				>
					✕
				</button>
			{:else}
				<kbd class="search-kbd">{shortcutLabel}</kbd>
			{/if}
		</div>
		<button
			class="icon-btn star-filter-btn"
			class:active={starredOnly}
			aria-pressed={starredOnly}
			aria-label="Filter starred chats"
			title="Starred chats"
			onclick={() => (starredOnly = !starredOnly)}
		>
			★
		</button>
	</div>
</div>

<div class="conv-list">
	{#if searchActive}
		{#if searching && searchHits.length === 0}
			<div class="sidebar-empty">Searching…</div>
		{:else if searchHits.length === 0}
			<div class="sidebar-empty">No matching chats</div>
		{:else}
			{#if isFuzzyOnly}
				<div class="section-hdr search-fuzzy-note">Closest matches</div>
			{/if}
			<ul class="conv-group search-results" class:is-searching={searching}>
				{#each searchHits as hit, idx (`hit-${hit.id}-${hit.messageIndex ?? 't'}`)}
					{@const hitMeta = conversations.find((x) => x.id === hit.id) ?? {
						id: hit.id,
						title: hit.title,
						updatedAt: hit.updatedAt,
						folderId: hit.folderId,
						pinned: hit.pinned,
						starred: hit.starred
					}}
					<li
						class:active={hit.id === activeId}
						class:search-selected={idx === selectedHitIndex}
						oncontextmenu={(e) => {
							e.preventDefault();
							openConvMenu(hitMeta, e.clientX, e.clientY);
						}}
					>
						{#if renaming?.kind === 'conv' && renaming.id === hit.id}
							<input
								class="inline-rename"
								bind:this={renameInputEl}
								bind:value={renaming.value}
								maxlength="120"
								onblur={() => void commitRename()}
								onkeydown={(e) => {
									if (e.key === 'Enter') {
										e.preventDefault();
										void commitRename();
									} else if (e.key === 'Escape') {
										e.preventDefault();
										renaming = null;
									}
								}}
							/>
						{:else}
							<button
								class="title search-hit"
								onclick={() => openHit(hit)}
								onmouseenter={() => (selectedHitIndex = idx)}
							>
								<span class="title-main">
									{#if hitMeta.starred}
										<span class="star-dot" aria-label="Starred">★</span>
									{/if}
									<span class="t">
										{#each splitHighlight(hit.title, hit.matchedTerms, {
											wordBoundary: true,
											phrases: hit.matchedPhrases,
											prefixTerms: hit.prefixTerms
										}) as seg, sIdx (sIdx)}
											{#if seg.hit}<mark class="search-mark">{seg.text}</mark>{:else}{seg.text}{/if}
										{/each}
									</span>
								</span>
								{#if hit.folderPath}
									<span class="conv-crumb">{hit.folderPath}</span>
								{/if}
								{#if hit.snippet}
									<span class="search-snippet">
										{#each splitHighlight(hit.snippet, hit.matchedTerms, {
											wordBoundary: true,
											phrases: hit.matchedPhrases,
											prefixTerms: hit.prefixTerms
										}) as seg, sIdx (sIdx)}
											{#if seg.hit}<mark class="search-mark">{seg.text}</mark>{:else}{seg.text}{/if}
										{/each}
									</span>
								{/if}
							</button>
							<span class="entry-slot">
								<span class="meta" title={fullDate(hit.updatedAt)}>{timeAgo(hit.updatedAt)}</span>
								<button
									class="more-btn"
									aria-label={`More actions for ${hit.title}`}
									onclick={(e) => {
										e.stopPropagation();
										const r = e.currentTarget.getBoundingClientRect();
										openConvMenu(hitMeta, r.right, r.bottom + 2);
									}}
								>
									<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg>
								</button>
							</span>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	{:else if starredOnly}
		{#if starredConvs.length === 0}
			<div class="sidebar-empty">No starred chats yet</div>
		{:else}
			<ul class="conv-group">
				{#each starredConvs as c (`star-${c.id}`)}
					{@render convRow(c, true)}
				{/each}
			</ul>
		{/if}
	{:else}
		{#if pinnedConvs.length > 0}
			<div class="pinned-section">
				<div class="section-hdr">PINNED</div>
				<ul class="conv-group">
					{#each pinnedConvs as c (`pin-${c.id}`)}
						{@render convRow(c, true)}
					{/each}
				</ul>
			</div>
		{/if}

		{#if folders.length > 0 || (creatingFolder && creatingFolder.parentId === null)}
			<div class="folder-tree">
				<div class="section-hdr">FOLDERS</div>
				{#if creatingFolder && creatingFolder.parentId === null}
					<div class="new-folder-row">
						<input
							class="inline-rename"
							placeholder="Folder name…"
							bind:this={newFolderInputEl}
							bind:value={creatingFolder.value}
							maxlength="80"
							onblur={() => void commitNewFolder()}
							onkeydown={(e) => {
								if (e.key === 'Enter') {
									e.preventDefault();
									void commitNewFolder();
								} else if (e.key === 'Escape') {
									e.preventDefault();
									creatingFolder = null;
								}
							}}
						/>
					</div>
				{/if}
				{#each childFolders(null) as f (f.id)}
					{@render folderNode(f, 0)}
				{/each}
			</div>
		{/if}

		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			class="unfiled-list"
			class:drop-over={dropTarget === 'root'}
			ondragover={onRootDragOver}
			ondragleave={onRootDragLeave}
			ondrop={onRootDrop}
		>
			{#if unfiledConvs.length > 0 || canDropOnRoot()}
				<div class="section-hdr">CHATS</div>
			{/if}
			<ul class="conv-group">
				{#each unfiledConvs as c (c.id)}
					{@render convRow(c, false)}
				{/each}
			</ul>
		</div>
	{/if}
</div>

{#if menu}
	<ContextMenu x={menu.x} y={menu.y} items={menu.items} onclose={() => (menu = null)} />
{/if}
