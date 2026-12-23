<script lang="ts">
	import { api } from '#lib/api.js';
	import { getAccent, setAccent } from '#lib/accent.svelte.js';
	import { BUILT_IN_TAILORS } from '#lib/tailors.js';
	import { ALL_THINKING_VERB_THEME_IDS, THINKING_VERB_THEMES } from '#lib/thinking-verbs.js';
	import type {
		AppConfig,
		StorageInfo,
		StorageInspectResult,
		TailorConflictGroup,
		TailorPreset,
		ThinkingVerbThemeId,
		ThreadWidth
	} from '#lib/types.js';

	let {
		config,
		storage = null,
		busy = false,
		onmanage,
		onsaved,
		onstorageswitched,
		onstoragecleared,
		onclose
	}: {
		config: AppConfig | null;
		storage?: StorageInfo | null;
		busy?: boolean;
		onmanage: () => void; // opens the full-screen server flow
		onsaved: (cfg: AppConfig) => void;
		onstorageswitched?: (res: { storage: StorageInfo; config: AppConfig | null }) => void;
		onstoragecleared?: (nextStorage: StorageInfo) => void;
		onclose: () => void;
	} = $props();

	$effect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key === 'Escape') onclose();
		};
		document.addEventListener('keydown', onKey);
		return () => document.removeEventListener('keydown', onKey);
	});

	const TABS = ['servers', 'visual', 'tailors', 'storage'] as const;
	let tab = $state<(typeof TABS)[number]>('servers');
	const tabIndex = $derived(TABS.indexOf(tab));

	const WIDTHS: { value: ThreadWidth; label: string; hint: string }[] = [
		{ value: 'narrow', label: 'Narrow', hint: 'Focused 720px reading column.' },
		{ value: 'fit', label: 'Fit', hint: 'Prose stays 720px; tables and code expand up to 1040px.' },
		{ value: 'wide', label: 'Wide', hint: 'Spacious 1120px layout for the full thread and composer.' }
	];
	// svelte-ignore state_referenced_locally
	let threadWidth = $state<ThreadWidth>(config?.threadWidth ?? 'fit');
	$effect(() => {
		threadWidth = config?.threadWidth ?? 'fit';
	});
	const widthIndex = $derived(Math.max(0, WIDTHS.findIndex((w) => w.value === threadWidth)));

	async function pickThreadWidth(w: ThreadWidth) {
		threadWidth = w;
		const cfg = await api<AppConfig>('/api/config', {
			method: 'PUT',
			body: JSON.stringify({ threadWidth: w })
		}).catch(() => null);
		if (cfg) onsaved(cfg);
	}

	// Tailors tab state
	const CONFLICT_OPTIONS: { value: TailorConflictGroup | ''; label: string }[] = [
		{ value: '', label: 'None' },
		{ value: 'length', label: 'Length' },
		{ value: 'format', label: 'Format' },
		{ value: 'tone', label: 'Tone' }
	];
	let editingTailorId = $state<string | null>(null);
	let addingTailor = $state(false);
	let tailorLabel = $state('');
	let tailorPrompt = $state('');
	let tailorConflict = $state<TailorConflictGroup | ''>('');
	let tailorError = $state('');
	let savingTailor = $state(false);

	function startAddTailor() {
		editingTailorId = null;
		addingTailor = true;
		tailorLabel = '';
		tailorPrompt = '';
		tailorConflict = '';
		tailorError = '';
	}

	function startEditTailor(p: TailorPreset) {
		addingTailor = false;
		editingTailorId = p.id;
		tailorLabel = p.label;
		tailorPrompt = p.prompt;
		tailorConflict = p.conflictGroup ?? '';
		tailorError = '';
	}

	function cancelTailorForm() {
		addingTailor = false;
		editingTailorId = null;
		tailorLabel = '';
		tailorPrompt = '';
		tailorConflict = '';
		tailorError = '';
	}

	async function saveTailorForm() {
		const label = tailorLabel.trim();
		const prompt = tailorPrompt.trim();
		if (!label || label.length > 32) {
			tailorError = 'Label must be 1–32 characters';
			return;
		}
		if (!prompt || prompt.length > 2000) {
			tailorError = 'Instruction must be 1–2000 characters';
			return;
		}
		savingTailor = true;
		tailorError = '';
		try {
			const cur = config?.customTailors ?? [];
			const conflictPart = tailorConflict ? { conflictGroup: tailorConflict } : {};
			const next: TailorPreset[] = editingTailorId
				? cur.map((t) =>
						t.id === editingTailorId ? { id: t.id, label, prompt, category: 'custom', ...conflictPart } : t
					)
				: [...cur, { id: crypto.randomUUID(), label, prompt, category: 'custom', ...conflictPart }];
			const fresh = await api<AppConfig>('/api/config', {
				method: 'PUT',
				body: JSON.stringify({ customTailors: next })
			});
			onsaved(fresh);
			cancelTailorForm();
		} catch (e) {
			tailorError = e instanceof Error ? e.message : String(e);
		} finally {
			savingTailor = false;
		}
	}

	async function deleteCustomTailor(id: string) {
		savingTailor = true;
		tailorError = '';
		try {
			const next = (config?.customTailors ?? []).filter((t) => t.id !== id);
			const fresh = await api<AppConfig>('/api/config', {
				method: 'PUT',
				body: JSON.stringify({ customTailors: next })
			});
			onsaved(fresh);
			if (editingTailorId === id) cancelTailorForm();
		} catch (e) {
			tailorError = e instanceof Error ? e.message : String(e);
		} finally {
			savingTailor = false;
		}
	}

	// Universal context reserve (%), not per-server. Committed on blur/Enter, not
	// per keystroke.
	// svelte-ignore state_referenced_locally
	let reservePct = $state(Math.round((config?.contextReserve ?? 0.11) * 100)); // re-seeded by the effect below
	$effect(() => {
		void config?.contextReserve;
		reservePct = Math.round((config?.contextReserve ?? 0.11) * 100);
	});

	function commitReserve() {
		const pct = Math.round(Math.max(0, Math.min(90, Number.isNaN(reservePct) ? 11 : reservePct)));
		reservePct = pct;
		// The PUT response is the fresh config — hand it up so the app never runs a stale copy.
		void api<AppConfig>('/api/config', { method: 'PUT', body: JSON.stringify({ contextReserve: pct / 100 }) })
			.then((cfg) => onsaved(cfg))
			.catch(() => {});
	}

	// Visual: 3×5 rainbow-ish grid; includes the default azure so a selection is always visible.
	const ACCENTS = [
		{ hex: '#dc143c', name: 'Crimson' },
		{ hex: '#ff5252', name: 'Scarlet' },
		{ hex: '#f43f5e', name: 'Rose' },
		{ hex: '#ff6f61', name: 'Coral' },
		{ hex: '#ff8c7a', name: 'Salmon' },
		{ hex: '#d97757', name: 'Terracotta' },
		{ hex: '#ff7a1a', name: 'Orange' },
		{ hex: '#ff9f43', name: 'Tangerine' },
		{ hex: '#ffc0a1', name: 'Peach' },
		{ hex: '#ffc93c', name: 'Amber' },
		{ hex: '#f5c518', name: 'Gold' },
		{ hex: '#e8f542', name: 'Lemon' },
		{ hex: '#a3e635', name: 'Lime' },
		{ hex: '#7fff00', name: 'Chartreuse' },
		{ hex: '#22c55e', name: 'Green' },
		{ hex: '#10b981', name: 'Emerald' },
		{ hex: '#00ffa3', name: 'Mint' },
		{ hex: '#2dd4bf', name: 'Teal' },
		{ hex: '#40e0d0', name: 'Turquoise' },
		{ hex: '#00e5ff', name: 'Cyan' },
		{ hex: '#38bdf8', name: 'Sky' },
		{ hex: '#007fff', name: 'Azure' },
		{ hex: '#3b82f6', name: 'Blue' },
		{ hex: '#2c3e70', name: 'Navy' },
		{ hex: '#6366f1', name: 'Indigo' },
		{ hex: '#7c3aed', name: 'Violet' },
		{ hex: '#a855f7', name: 'Purple' },
		{ hex: '#c58af9', name: 'Lavender' },
		{ hex: '#ec4899', name: 'Pink' },
		{ hex: '#ff2d95', name: 'Magenta' }
	];
	let selected = $state(getAccent());

	async function pick(hex: string) {
		setAccent(hex);
		selected = hex;
		// The PUT response is the fresh config — hand it up so the app never runs a stale copy.
		const cfg = await api<AppConfig>('/api/config', { method: 'PUT', body: JSON.stringify({ accent: hex }) }).catch(() => null);
		if (cfg) onsaved(cfg);
	}

	// Thinking status verb themes (default: all 10 enabled; minimum 1 active).
	// svelte-ignore state_referenced_locally
	let verbThemes = $state<ThinkingVerbThemeId[]>(
		config?.thinkingVerbThemes?.length ? [...config.thinkingVerbThemes] : [...ALL_THINKING_VERB_THEME_IDS]
	);
	$effect(() => {
		const saved = config?.thinkingVerbThemes;
		verbThemes = saved?.length ? [...saved] : [...ALL_THINKING_VERB_THEME_IDS];
	});
	const allVerbThemesSelected = $derived(verbThemes.length === ALL_THINKING_VERB_THEME_IDS.length);

	async function saveVerbThemes(next: ThinkingVerbThemeId[]) {
		if (next.length === 0) return;
		verbThemes = next;
		const cfg = await api<AppConfig>('/api/config', {
			method: 'PUT',
			body: JSON.stringify({ thinkingVerbThemes: next })
		}).catch(() => null);
		if (cfg) onsaved(cfg);
	}

	function toggleVerbTheme(id: ThinkingVerbThemeId) {
		const on = verbThemes.includes(id);
		if (on) {
			if (verbThemes.length <= 1) return; // keep at least one group enabled
			void saveVerbThemes(verbThemes.filter((t) => t !== id));
		} else {
			// Preserve canonical theme order when re-enabling
			const nextSet = new Set<ThinkingVerbThemeId>([...verbThemes, id]);
			const ordered = ALL_THINKING_VERB_THEME_IDS.filter((t) => nextSet.has(t));
			void saveVerbThemes(ordered);
		}
	}

	function selectAllVerbThemes() {
		void saveVerbThemes([...ALL_THINKING_VERB_THEME_IDS]);
	}

	// Storage tab state
	let storagePathInput = $state('');
	let inspectResult = $state<StorageInspectResult | null>(null);
	let inspecting = $state(false);
	let pickingFolder = $state(false);
	let switchingStorage = $state(false);
	let confirmClear = $state(false);
	let clearingStorage = $state(false);
	let storageError = $state('');
	let inspectTimer: ReturnType<typeof setTimeout> | null = null;

	async function openCurrentFolder() {
		storageError = '';
		try {
			await api('/api/storage/open', { method: 'POST' });
		} catch (e) {
			storageError = e instanceof Error ? e.message : String(e);
		}
	}

	async function clearLocalData() {
		if (clearingStorage || busy) return;
		clearingStorage = true;
		storageError = '';
		try {
			const res = await api<{ storage: StorageInfo }>('/api/storage/clear', { method: 'POST' });
			confirmClear = false;
			onstoragecleared?.(res.storage);
		} catch (e) {
			storageError = e instanceof Error ? e.message : String(e);
		} finally {
			clearingStorage = false;
		}
	}

	async function runInspect(raw: string) {
		const trimmed = raw.trim();
		if (!trimmed) {
			inspectResult = null;
			return;
		}
		inspecting = true;
		storageError = '';
		try {
			inspectResult = await api<StorageInspectResult>('/api/storage/inspect', {
				method: 'POST',
				body: JSON.stringify({ path: trimmed })
			});
		} catch (e) {
			storageError = e instanceof Error ? e.message : String(e);
			inspectResult = null;
		} finally {
			inspecting = false;
		}
	}

	function onPathInput() {
		storageError = '';
		if (inspectTimer) clearTimeout(inspectTimer);
		const val = storagePathInput;
		if (!val.trim()) {
			inspectResult = null;
			return;
		}
		inspectTimer = setTimeout(() => {
			void runInspect(val);
		}, 300);
	}

	async function browseFolder() {
		if (pickingFolder || busy || storage?.envOverride) return;
		pickingFolder = true;
		storageError = '';
		try {
			const res = await api<{ path?: string; cancelled: boolean }>('/api/storage/pick', { method: 'POST' });
			if (!res.cancelled && res.path) {
				storagePathInput = res.path;
				await runInspect(res.path);
			}
		} catch (e) {
			storageError = e instanceof Error ? e.message : String(e);
		} finally {
			pickingFolder = false;
		}
	}

	async function performSwitch(mode: 'use-existing' | 'copy' | 'move' | 'fresh' | 'reset') {
		if (switchingStorage || busy || storage?.envOverride) return;
		switchingStorage = true;
		storageError = '';
		try {
			const res = await api<{ storage: StorageInfo; config: AppConfig | null }>('/api/storage/switch', {
				method: 'POST',
				body: JSON.stringify({ path: mode === 'reset' ? undefined : storagePathInput.trim(), mode })
			});
			storagePathInput = '';
			inspectResult = null;
			onstorageswitched?.(res);
		} catch (e) {
			storageError = e instanceof Error ? e.message : String(e);
		} finally {
			switchingStorage = false;
		}
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div class="modal-overlay" onclick={onclose}>
	<!-- svelte-ignore a11y_interactive_supports_focus -->
	<!-- svelte-ignore a11y_click_events_have_key_events -->
	<div class="modal" role="dialog" aria-label="Settings" onclick={(e) => e.stopPropagation()}>
		<div class="modal-tabs">
			<span class="modal-title">Settings</span>
			<button class="icon-btn" aria-label="Close settings" onclick={onclose}>
				<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12" /></svg>
			</button>
		</div>
		<div class="settings-tabs" style:--tab-idx={tabIndex}>
			<div class="tab-slider" aria-hidden="true"></div>
			<button class="tab-btn" class:active={tab === 'servers'} onclick={() => (tab = 'servers')}>Servers</button>
			<button class="tab-btn" class:active={tab === 'visual'} onclick={() => (tab = 'visual')}>Visual</button>
			<button class="tab-btn" class:active={tab === 'tailors'} onclick={() => (tab = 'tailors')}>Tailors</button>
			<button class="tab-btn" class:active={tab === 'storage'} onclick={() => (tab = 'storage')}>Storage</button>
		</div>
		{#if tab === 'servers'}
			<div class="modal-panel">
				<button class="btn-primary" onclick={onmanage}>Manage servers</button>
				<label class="field">
					Context reserve
					<span class="reserve-row">
						<input
							type="number"
							min="0"
							max="90"
							bind:value={reservePct}
							onblur={commitReserve}
							onkeydown={(e) => e.key === 'Enter' && commitReserve()}
						/>
						<span class="unit">%</span>
					</span>
				</label>
				<p class="settings-hint">Kept free of every server’s context window for output. Applies to all servers. (Default 11%)</p>
			</div>
		{:else if tab === 'visual'}
			<div class="modal-panel">
				<!-- div, not label: a label wrapping the grid forwards hover/click
				 to its first control (the first dot) in Safari — the whole grid
				 area would hover the first dot. -->
				<div class="field">
					Thread width
					<div class="seg-control seg-3" style:--seg-idx={widthIndex} role="radiogroup" aria-label="Thread width">
						<div class="seg-slider" aria-hidden="true"></div>
						{#each WIDTHS as w (w.value)}
							<button
								class="seg-btn"
								class:active={threadWidth === w.value}
								type="button"
								role="radio"
								aria-checked={threadWidth === w.value}
								onclick={() => void pickThreadWidth(w.value)}
							>
								{w.label}
							</button>
						{/each}
					</div>
					<p class="settings-hint">{WIDTHS[widthIndex]?.hint}</p>
				</div>
				<div class="field">
					Accent color
					<div class="accent-grid">
						{#each ACCENTS as { hex, name } (hex)}
							<button
								class="accent-dot"
								class:selected={hex === selected}
								style="background:{hex}"
								aria-label="Accent {name}"
								data-tip="{name} ({hex})"
								onclick={() => pick(hex)}
							></button>
						{/each}
					</div>
				</div>
				<div class="field">
					<div class="verb-themes-head">
						<span>Thinking status themes</span>
						{#if !allVerbThemesSelected}
							<button class="verb-themes-all" type="button" onclick={selectAllVerbThemes}>
								Select all ({verbThemes.length}/{ALL_THINKING_VERB_THEME_IDS.length})
							</button>
						{:else}
							<span class="verb-themes-count">All {ALL_THINKING_VERB_THEME_IDS.length} active</span>
						{/if}
					</div>
					<div class="verb-themes-grid" role="group" aria-label="Thinking status themes">
						{#each THINKING_VERB_THEMES as theme (theme.id)}
							{@const active = verbThemes.includes(theme.id)}
							{@const locked = active && verbThemes.length <= 1}
							<button
								class="verb-theme-chip"
								class:active
								class:locked
								type="button"
								aria-pressed={active}
								title={locked ? 'At least one theme must stay active' : `${theme.label} (${theme.verbs.slice(0, 3).join(', ')}…)`}
								onclick={() => toggleVerbTheme(theme.id)}
							>
								<span>{theme.label}</span>
							</button>
						{/each}
					</div>
					<p class="settings-hint">Shown next to Assistant while Thinking is collapsed. At least one theme stays active.</p>
				</div>
			</div>
		{:else if tab === 'tailors'}
			<div class="modal-panel">
				<div class="tailors-head">
					<span class="storage-label">Custom tailors</span>
					{#if !addingTailor && !editingTailorId}
						<button class="btn-ghost small" type="button" onclick={startAddTailor}>+ Add custom tailor</button>
					{/if}
				</div>

				{#if addingTailor || editingTailorId}
					<div class="tailor-form">
						<label class="field">
							Label
							<input
								type="text"
								maxlength="32"
								placeholder="e.g. Executive memo"
								bind:value={tailorLabel}
								disabled={savingTailor}
							/>
						</label>
						<label class="field">
							Instruction
							<textarea
								rows="3"
								maxlength="2000"
								placeholder="Describe how to rewrite the assistant response…"
								bind:value={tailorPrompt}
								disabled={savingTailor}
							></textarea>
						</label>
						<div class="field">
							<span>Replaces category (optional)</span>
							<div class="tailor-conflict-picker" role="radiogroup" aria-label="Replaces category">
								{#each CONFLICT_OPTIONS as opt (opt.value)}
									<button
										class="tailor-pill"
										class:selected={tailorConflict === opt.value}
										type="button"
										role="radio"
										aria-checked={tailorConflict === opt.value}
										disabled={savingTailor}
										onclick={() => (tailorConflict = opt.value)}
									>
										{opt.label}
									</button>
								{/each}
							</div>
							<span class="settings-hint">Leave as None to stack freely with built-in tailors.</span>
						</div>
						{#if tailorError}
							<div class="onboard-error">{tailorError}</div>
						{/if}
						<div class="confirm-actions">
							<button class="btn-ghost small" type="button" disabled={savingTailor} onclick={cancelTailorForm}>Cancel</button>
							<button class="btn-primary" type="button" disabled={savingTailor} onclick={() => void saveTailorForm()}>
								{savingTailor ? 'Saving…' : 'Save'}
							</button>
						</div>
					</div>
				{/if}

				{#if (config?.customTailors?.length ?? 0) === 0}
					<p class="settings-hint">No custom tailors yet. Save reusable rewrite instructions here to access them from any response.</p>
				{:else}
					<div class="tailor-list">
						{#each config?.customTailors ?? [] as t (t.id)}
							<div class="tailor-item">
								<div class="tailor-item-info">
									<div class="tailor-item-head">
										<span class="tailor-item-label">{t.label}</span>
										{#if t.conflictGroup}
											<span class="tailor-item-conflict">Replaces {t.conflictGroup}</span>
										{/if}
									</div>
									<span class="tailor-item-prompt">{t.prompt}</span>
								</div>
								<div class="tailor-item-actions">
									<button class="btn-ghost small" type="button" disabled={savingTailor} onclick={() => startEditTailor(t)}>Edit</button>
									<button class="btn-ghost small" type="button" disabled={savingTailor} onclick={() => void deleteCustomTailor(t.id)}>Delete</button>
								</div>
							</div>
						{/each}
					</div>
				{/if}

				<details class="builtin-tailors">
					<summary>Built-in presets ({BUILT_IN_TAILORS.length})</summary>
					<div class="builtin-tailor-list">
						{#each BUILT_IN_TAILORS as p (p.id)}
							<div class="builtin-tailor-row">
								<span class="builtin-tailor-name">{p.label}</span>
								<span class="builtin-tailor-desc">{p.description}</span>
							</div>
						{/each}
					</div>
				</details>
			</div>
		{:else}
			<div class="modal-panel">
				{#if storage}
					<div class="storage-current">
						<div class="storage-head">
							<span class="storage-label">Data folder</span>
							<span class="storage-badge" class:custom={storage.isCustom}>
								{storage.isCustom ? 'Custom' : 'Default'}
							</span>
						</div>
						<button
							class="storage-path storage-path-btn"
							type="button"
							title="Open folder"
							onclick={() => void openCurrentFolder()}
						>
							<span class="storage-path-text">{storage.dataDir}</span>
							<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /><polyline points="15 3 21 3 21 9" /><line x1="10" y1="14" x2="21" y2="3" /></svg>
						</button>
						<div class="storage-stats">
							{storage.stats.conversationCount} {storage.stats.conversationCount === 1 ? 'chat' : 'chats'} · {storage.stats.folderCount} {storage.stats.folderCount === 1 ? 'folder' : 'folders'}
						</div>
					</div>

					{#if storage.envOverride}
						<p class="settings-hint">Storage location is currently overridden by environment variables.</p>
					{:else}
						{#if busy}
							<p class="settings-hint">Wait for the current response to finish before changing folders.</p>
						{/if}
						<div class="field">
							Change folder
							<div class="storage-input-row">
								<input
									type="text"
									placeholder="/path/to/Google Drive/LiteChat"
									bind:value={storagePathInput}
									oninput={onPathInput}
									disabled={busy || switchingStorage}
								/>
								{#if storage.pickerSupported}
									<button
										class="btn-ghost"
										type="button"
										disabled={busy || pickingFolder || switchingStorage}
										onclick={() => void browseFolder()}
									>
										{pickingFolder ? 'Opening…' : 'Browse…'}
									</button>
								{/if}
							</div>
						</div>

						{#if storageError}
							<div class="onboard-error">{storageError}</div>
						{/if}

						{#if inspecting}
							<p class="settings-hint">Checking folder…</p>
						{:else if inspectResult}
							<div class="storage-card">
								{#if !inspectResult.valid}
									<div class="onboard-error">{inspectResult.reason ?? 'Invalid folder'}</div>
								{:else if inspectResult.sameAsCurrent}
									<p class="settings-hint">Already using this folder.</p>
								{:else if inspectResult.existing.hasConfig || inspectResult.existing.conversationCount > 0}
									<p class="storage-card-msg">
										Found existing LiteChat data ({inspectResult.existing.conversationCount} {inspectResult.existing.conversationCount === 1 ? 'chat' : 'chats'}{inspectResult.existing.hasConfig ? ', config.json' : ''}).
									</p>
									<div class="storage-actions">
										<button
											class="btn-primary"
											disabled={busy || switchingStorage}
											onclick={() => void performSwitch('use-existing')}
										>
											Load existing data
										</button>
									</div>
								{:else}
									<p class="storage-card-msg">
										{inspectResult.exists ? 'Folder is empty and ready.' : 'Folder will be created.'}
									</p>
									<div class="storage-actions">
										<button
											class="btn-primary"
											disabled={busy || switchingStorage}
											onclick={() => void performSwitch('copy')}
										>
											Copy current data here
										</button>
										<button
											class="btn-ghost"
											disabled={busy || switchingStorage}
											onclick={() => void performSwitch('move')}
										>
											Move current data here
										</button>
										<button
											class="btn-ghost"
											disabled={busy || switchingStorage}
											onclick={() => void performSwitch('fresh')}
										>
											Start fresh
										</button>
									</div>
								{/if}
							</div>
						{/if}

						{#if storage.isCustom}
							<div class="storage-reset">
								<button
									class="btn-ghost small"
									disabled={busy || switchingStorage}
									onclick={() => void performSwitch('reset')}
								>
									Reset to default
								</button>
							</div>
						{/if}
					{/if}

					<div class="storage-danger-zone">
						{#if confirmClear}
							<div class="storage-card">
								<p class="storage-card-msg">
									Delete all chats, folders, and attachments in this folder? Your server settings will be kept. This cannot be undone.
								</p>
								<div class="storage-actions">
									<button class="btn-ghost small" type="button" disabled={clearingStorage} onclick={() => (confirmClear = false)}>
										Cancel
									</button>
									<button class="btn-danger small" type="button" disabled={clearingStorage || busy} onclick={() => void clearLocalData()}>
										{clearingStorage ? 'Deleting…' : 'Delete all data'}
									</button>
								</div>
							</div>
						{:else}
							<button
								class="btn-danger-ghost small"
								type="button"
								disabled={busy || clearingStorage}
								onclick={() => (confirmClear = true)}
							>
								Delete local storage…
							</button>
						{/if}
					</div>

					<p class="settings-hint">
						Point this at a Google Drive, OneDrive, or iCloud Drive folder to sync across computers. Server API keys are encrypted locally on each machine and never stored in <code>config.json</code>.
					</p>
				{:else}
					<p class="settings-hint">Storage information unavailable.</p>
				{/if}
			</div>
		{/if}
	</div>
</div>
