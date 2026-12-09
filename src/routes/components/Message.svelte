<script lang="ts">
	import { tick } from 'svelte';
	import { parseSearchContent } from '#lib/tools/web-search.js';
	import { renderMarkdown } from '#lib/md.js';
	import { splitHighlight } from '#lib/search-highlight.js';
	import { fmtCount, fmtRate, fmtWall } from '#lib/stats.js';
	import { BUILT_IN_TAILORS } from '#lib/tailors.js';
	import type { AttachmentMeta, Message as ChatMessage, ReasoningLevel, TailorPreset } from '#lib/types.js';

	let {
		message,
		messageIndex = null,
		highlightTerms = undefined,
		highlightFading = false,
		busy = false,
		tailoringLabel = undefined,
		customTailors = [],
		tools = [],
		results = {},
		live = false,
		attachments = [],
		onThumbClick,
		ontailor,
		onversion,
		ondeleteversion,
		onstop
	}: {
		message: ChatMessage;
		messageIndex?: number | null;
		highlightTerms?: string[];
		highlightFading?: boolean;
		busy?: boolean;
		tailoringLabel?: string;
		customTailors?: TailorPreset[];
		tools?: { id: string; name: string; args: Record<string, unknown>; summary?: string }[];
		results?: Record<string, string>;
		live?: boolean;
		attachments?: (AttachmentMeta & { url: string })[]; // persisted attachments for display
		onThumbClick?: (a: AttachmentMeta & { url: string }) => void; // opens the lightbox
		ontailor?: (opts: { presetId?: string; label: string; customInstruction?: string }) => void;
		onversion?: (index: number) => void;
		ondeleteversion?: (index: number) => void;
		onstop?: () => void;
	} = $props();

	const versions = $derived(message.versions ?? []);
	const hasVersions = $derived(!live && versions.length > 1);
	const activeVerIdx = $derived(
		hasVersions ? Math.min(Math.max(message.activeVersion ?? 0, 0), versions.length - 1) : 0
	);
	const currentVersion = $derived(hasVersions ? versions[activeVerIdx] : null);

	// Tailor popover state (Option A: inline horizontal bloom pill bar)
	let tailorOpen = $state(false);
	let tailorCat = $state<'length' | 'format' | 'tone' | 'custom' | null>(null);
	let tailorBtnEl: HTMLButtonElement | null = $state(null);
	let tailorPopEl: HTMLDivElement | null = $state(null);
	let customInputEl: HTMLInputElement | null = $state(null);
	let popLeft = $state(0);
	let popTop = $state(0);
	let customText = $state('');

	const lengthPresets = BUILT_IN_TAILORS.filter((p) => p.category === 'length');
	const formatPresets = BUILT_IN_TAILORS.filter((p) => p.category === 'format');
	const tonePresets = BUILT_IN_TAILORS.filter((p) => p.category === 'tone');

	const activeCatPresets = $derived(
		tailorCat === 'length'
			? lengthPresets
			: tailorCat === 'format'
				? formatPresets
				: tailorCat === 'tone'
					? tonePresets
					: tailorCat === 'custom'
						? customTailors
						: []
	);
	const activeCatLabel = $derived(
		tailorCat === 'length'
			? 'Length'
			: tailorCat === 'format'
				? 'Format'
				: tailorCat === 'tone'
					? 'Tone'
					: tailorCat === 'custom'
						? 'Custom'
						: ''
	);

	function positionTailorPopover() {
		if (!tailorBtnEl) return;
		const br = tailorBtnEl.getBoundingClientRect();
		const pr = tailorPopEl?.getBoundingClientRect();
		const popW = pr?.width ?? 280;
		const popH = pr?.height ?? 38;
		const pad = 8;
		popLeft = Math.max(pad, Math.min(br.left, window.innerWidth - popW - pad));
		// Open directly above the Tailor button so it never overlaps the dock chips below;
		// only fall back below if the button is near the very top of the viewport.
		popTop = br.top >= popH + 14 ? br.top - popH - 8 : br.bottom + 8;
	}

	function toggleTailorPopover() {
		if (busy || !ontailor) return;
		if (tailorOpen) {
			tailorOpen = false;
			tailorCat = null;
			return;
		}
		tailorCat = null;
		customText = '';
		positionTailorPopover();
		tailorOpen = true;
	}

	async function selectTailorCat(cat: 'length' | 'format' | 'tone' | 'custom') {
		tailorCat = cat;
		await tick();
		positionTailorPopover();
		if (cat === 'custom') customInputEl?.focus();
	}

	async function backToCategories() {
		tailorCat = null;
		await tick();
		positionTailorPopover();
	}

	$effect(() => {
		if (!tailorOpen) return;
		void tailorCat;
		void tick().then(positionTailorPopover);
		const onDown = (e: PointerEvent) => {
			const t = e.target as Node;
			if (tailorPopEl?.contains(t) || tailorBtnEl?.contains(t)) return;
			tailorOpen = false;
			tailorCat = null;
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key === 'Escape') {
				e.preventDefault();
				tailorOpen = false;
				tailorCat = null;
			}
		};
		document.addEventListener('pointerdown', onDown, true);
		document.addEventListener('keydown', onKey);
		return () => {
			document.removeEventListener('pointerdown', onDown, true);
			document.removeEventListener('keydown', onKey);
		};
	});

	function pickPreset(p: TailorPreset) {
		tailorOpen = false;
		tailorCat = null;
		ontailor?.({ presetId: p.id, label: p.label });
	}

	function submitCustomTailor(e: SubmitEvent) {
		e.preventDefault();
		const trimmed = customText.trim();
		if (!trimmed) return;
		tailorOpen = false;
		tailorCat = null;
		customText = '';
		ontailor?.({ label: 'Custom', customInstruction: trimmed });
	}

	// Content is a string wherever persisted; ContentBlock[] is wire-only, so the
	// string-only paths below guard the union type defensively.
	const contentText = $derived(typeof message.content === 'string' ? message.content : '');
	const html = $derived(message.role === 'assistant' && contentText ? renderMarkdown(contentText) : '');
	// User bubbles are plain text, not markdown. Tidy the composer's raw newlines
	// (trailing spaces, 3+ blank lines) and linkify bare URLs so long ones wrap
	// cleanly. Copy still copies the original text.
	const userParts = $derived.by(() => {
		if (message.role !== 'user' || !contentText) return [];
		const text = contentText.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
		// ponytail: regex linkify (2nd group catches trailing sentence punctuation, kept as plain text)
		return text.split(/(https?:\/\/[^\s<>"')\]]+)([.,;:!?]*)/g).map((p) =>
			/^https?:\/\//.test(p) ? { text: p, href: p } : { text: p }
		);
	});
	const calls = $derived(message.tool_calls ?? []);
	const waiting = $derived(live && !message.content && !message.reasoning && !tools.length);
	const working = $derived(live && !message.content && tools.length > 0);

	// One label for both web tools — the backend complexity stays hidden.
	function labelFor(name: string): string {
		return name === 'calculator' ? 'calculator' : 'web search';
	}

	// One pill per turn: a single label for a batch of like calls, a count when mixed.
	function toolLabel(list: { name: string }[]): string {
		const labels = [...new Set(list.map((tc) => labelFor(tc.name)))];
		if (labels.length === 1) return list.length > 1 ? `${labels[0]} ×${list.length}` : labels[0];
		return `${list.length} tool calls`;
	}

	// UI label for the wire level (xhigh is a server-side name, 'Ultra' is the user's).
	function levelLabel(l: ReasoningLevel): string {
		return l === 'xhigh' ? 'Ultra' : l.charAt(0).toUpperCase() + l.slice(1);
	}

	// Broken thumbs (attachment file deleted on disk) fall back to a named chip.
	// A Record, not a Set — $state tracks property access/assignment reliably,
	// while Set .has/.add does not invalidate the dependent {#if} here.
	let brokenThumbs = $state<Record<string, boolean>>({});

	let mdEl: HTMLDivElement | null = $state(null);
	let userContentEl: HTMLDivElement | null = $state(null);

	// Word-level search jump highlighting: wraps only matching terms in <mark class="search-jump-mark">
	// inside the rendered text nodes, cleaning up automatically when cleared or re-rendered.
	$effect(() => {
		const terms = highlightTerms;
		void html;
		void contentText;
		const container = message.role === 'assistant' ? mdEl : userContentEl;
		if (!container || !terms || terms.length === 0) return;

		const createdMarks: HTMLElement[] = [];
		const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
		const textNodes: Text[] = [];
		let n: Node | null;
		while ((n = walker.nextNode())) {
			if (n.textContent && n.parentElement && !n.parentElement.closest('button')) {
				textNodes.push(n as Text);
			}
		}

		for (const node of textNodes) {
			const val = node.textContent ?? '';
			const segs = splitHighlight(val, terms);
			if (!segs.some((s) => s.hit)) continue;
			const frag = document.createDocumentFragment();
			for (const seg of segs) {
				if (seg.hit) {
					const mark = document.createElement('mark');
					mark.className = 'search-jump-mark';
					mark.textContent = seg.text;
					createdMarks.push(mark);
					frag.appendChild(mark);
				} else {
					frag.appendChild(document.createTextNode(seg.text));
				}
			}
			node.parentNode?.replaceChild(frag, node);
		}

		return () => {
			for (const mark of createdMarks) {
				const parent = mark.parentNode;
				if (!parent) continue;
				parent.replaceChild(document.createTextNode(mark.textContent ?? ''), mark);
				parent.normalize();
			}
		};
	});
	// While a live turn is thinking, the <pre> grows under a 240px max-height
	// and would sit pinned to its top; follow the tail so the user sees it work.
	let thinkPre = $state<HTMLPreElement | undefined>(undefined);
	$effect(() => {
		if (live && message.reasoning && thinkPre) thinkPre.scrollTop = thinkPre.scrollHeight;
	});

	const COPY_ICON =
		'<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>';
	const CHECK_ICON =
		'<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>';

	// Icon copy: write the plain text, flash a check for a beat.
	function copyMessage(btn: HTMLButtonElement, text: string) {
		void navigator.clipboard.writeText(text);
		btn.innerHTML = CHECK_ICON;
		setTimeout(() => (btn.innerHTML = COPY_ICON), 1200);
	}

	// Code-block copy buttons and raw-HTML links live inside the innerHTML, so delegate from the container.
	function onMarkdownClick(e: MouseEvent) {
		const btn = (e.target as HTMLElement).closest('.copy-btn') as HTMLButtonElement | null;
		if (btn) {
			const code = btn.parentElement?.querySelector('code');
			if (!code) return;
			void navigator.clipboard.writeText(code.textContent ?? '');
			btn.innerHTML = CHECK_ICON;
			setTimeout(() => (btn.innerHTML = COPY_ICON), 1200);
			return;
		}
		const link = (e.target as HTMLElement).closest('a') as HTMLAnchorElement | null;
		if (!link) return;
		const rawHref = (link.getAttribute('href') ?? '').trim();
		if (!rawHref || rawHref.startsWith('#')) return;
		try {
			const parsed = new URL(rawHref, location.href);
			if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.protocol !== 'mailto:') {
				e.preventDefault();
				return;
			}
		} catch {
			e.preventDefault();
			return;
		}
		if (link.target !== '_blank') {
			e.preventDefault();
			window.open(link.href, '_blank', 'noopener,noreferrer');
		}
	}
</script>

{#if message.role === 'user' || message.role === 'assistant'}
	<div
		class="msg {message.role}"
		class:live={live}
		class:search-fading={highlightFading}
		data-msg-index={messageIndex !== null ? messageIndex : undefined}
	>
		{#if message.role === 'assistant'}
			<div class="msg-label">
				Assistant
				{#if tailoringLabel}
					<span class="tailoring-badge">
						<span class="spinner" aria-hidden="true"></span>
						Tailoring · {tailoringLabel}…
						{#if onstop}
							<button class="tailor-stop-btn" type="button" onclick={onstop}>Stop</button>
						{/if}
					</span>
				{/if}
			</div>
		{/if}
		{#if waiting}
			<div class="waiting" aria-label="Assistant is working"><span class="dot"></span><span class="dot"></span><span class="dot"></span></div>
		{:else if working}
			<div class="waiting-status">{tools.some((t) => t.name === 'calculator') ? 'Calculating' : 'Searching the web'}…</div>
		{/if}
		{#if message.reasoning}
			<details class="thinking" open={live}>
				<summary class="thinking-pill">
					<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6" /><path d="M10 22h4" /><path d="M12 2a6 6 0 0 0-4 10.5c.6.6 1 1.5 1 2.5h6c0-1 .4-1.9 1-2.5A6 6 0 0 0 12 2z" /></svg>
					Thinking{message.reasoningLevel ? ` · ${levelLabel(message.reasoningLevel)}` : ''}
				</summary>
				<div class="thinking-body">
					<pre bind:this={thinkPre}>{message.reasoning}</pre>
				</div>
			</details>
		{/if}
		{#if calls.length}
			<div class="tools">
				<!-- one pill per turn; the expanded body is the per-call history -->
				<details class="tool">
					<summary class="tool-pill">
					{#if calls.some((tc) => tc.name !== 'calculator')}
						<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="10" /><path d="M2 12h20" /><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" /></svg>
					{:else}
						<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 9h14" /><path d="M5 15h14" /></svg>
					{/if}
					{toolLabel(calls)}
				</summary>
					<div class="tool-body">
						{#each calls as tc (tc.id)}
							{@const result = results[tc.id] ?? ''}
							<!-- no result (or an error) = struck-out label, no data -->
							<div class="tool-call" class:empty={!result || result.startsWith('Error:')}>
								<div class="tool-call-name">{labelFor(tc.name)}</div>
								{#if result && !result.startsWith('Error:')}
									<!-- display-only: compact rows for search results, raw text otherwise -->
									{@const rows = tc.name === 'web_search' ? parseSearchContent(result) : null}
									{#if rows}
										<div class="tool-search">
											{#each rows as r}
												<div class="tool-search-result">
													<a href={r.url} target="_blank" rel="noreferrer">{r.title}</a>
													{#if r.snippet}<p>{r.snippet}</p>{/if}
												</div>
											{/each}
										</div>
									{:else}
										<pre>{result}</pre>
									{/if}
								{/if}
							</div>
						{/each}
					</div>
				</details>
			</div>
		{/if}
		{#if tools.length}
			<div class="tools">
				<div class="tool-live">
					<div class="tool-row">
						{#if tools.every((t) => t.summary)}
							<span>✓</span>{toolLabel(tools)}
						{:else}
							<span class="spinner"></span>
							{tools.filter((t) => t.summary).length} of {tools.length} tools…
						{/if}
					</div>
				</div>
			</div>
		{/if}
		{#if message.role === 'user'}
			{#if attachments.length}
				<div class="msg-atts">
					{#each attachments as a (a.id)}
						{#if a.isImage}
							{#if !brokenThumbs[a.id]}
								<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
								<!-- svelte-ignore a11y_click_events_have_key_events -->
								<img
									class="att-thumb"
									src={a.url}
									alt={a.name}
									loading="lazy"
									onclick={() => onThumbClick?.(a)}
									onerror={() => (brokenThumbs[a.id] = true)}
								/>
							{:else}
								<span class="att-chip error">{a.name} — file unavailable</span>
							{/if}
						{:else}
							<a class="att-chip ready" href={a.url} target="_blank" rel="noopener noreferrer" title="Download {a.name}">
								<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" /></svg>
								<span class="att-name">{a.name}</span>
							</a>
						{/if}
					{/each}
				</div>
			{/if}
			<div class="content" bind:this={userContentEl}>
				{#each userParts as p, i (i)}
					{#if p.href}
						<a href={p.href} target="_blank" rel="noopener noreferrer">{p.text}</a>
					{:else}
						{p.text}
					{/if}
				{/each}
			</div>
			{#if contentText}
				<div class="msg-actions">
					<button
						class="stat-copy"
						aria-label="Copy message"
						onclick={(e) => copyMessage(e.currentTarget, contentText)}
					>
						{@html COPY_ICON}
					</button>
				</div>
			{/if}
		{:else if html || live}
			<!-- svelte-ignore a11y_click_events_have_key_events -->
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div class="md" bind:this={mdEl} onclick={onMarkdownClick}>{@html html}</div>
			{#if live && message.content}
				<span class="caret"></span>
			{/if}
		{/if}
		{#if message.role === 'assistant' && !live && (message.stats || contentText || hasVersions)}
			<div class="msg-stats">
				{#if message.stats}
				<span class="stat stat-prompt">
					<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5" /><path d="M5 12l7-7 7 7" /></svg>
					{fmtRate(message.stats.prompt, message.stats.wallMs / 1000)}
				</span>
				<span class="stat stat-completion">
					<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14" /><path d="M19 12l-7 7-7-7" /></svg>
					{fmtRate(message.stats.completion, message.stats.wallMs / 1000)}
				</span>
				<span class="stat stat-wall">
					<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="13" r="8" /><path d="M12 9v4" /><path d="M9 2h6" /></svg>
					{fmtWall(message.stats.wallMs)}
				</span>
				<span class="stat stat-tokens">
					<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h16" /><path d="M4 15h16" /><path d="M10 3 8 21" /><path d="M16 3l-2 18" /></svg>
					{fmtCount(message.stats.prompt + message.stats.completion)}
				</span>
				{/if}
				{#if contentText}
					<button class="stat-copy" aria-label="Copy message" onclick={(e) => copyMessage(e.currentTarget, contentText)}>
						{@html COPY_ICON}
					</button>
				{/if}
				{#if (contentText && ontailor) || (hasVersions && currentVersion)}
					<span class="tailor-pill-group" class:modified={hasVersions && Boolean(currentVersion)}>
						{#if contentText && ontailor}
							<button
								class="stat-copy stat-tailor"
								type="button"
								bind:this={tailorBtnEl}
								aria-label="Tailor response"
								aria-haspopup="dialog"
								aria-expanded={tailorOpen}
								title="Tailor response"
								disabled={busy}
								onclick={toggleTailorPopover}
							>
								<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6" /><path d="M18.375 2.625a1.874 1.874 0 1 1 2.65 2.65L11.5 14.8l-3.7.9.9-3.7Z" /><path d="m15.5 5.5 2.65 2.65" /></svg>
							</button>
						{/if}
						{#if hasVersions && currentVersion}
							{#if contentText && ontailor}
								<span class="ver-sep" aria-hidden="true"></span>
							{/if}
							<span class="ver-switcher">
								<button
									class="ver-btn"
									type="button"
									aria-label="Previous version"
									disabled={busy || activeVerIdx <= 0}
									onclick={() => onversion?.(activeVerIdx - 1)}
								>‹</button>
								<span class="ver-count">{activeVerIdx + 1}/{versions.length}</span>
								<button
									class="ver-btn"
									type="button"
									aria-label="Next version"
									disabled={busy || activeVerIdx >= versions.length - 1}
									onclick={() => onversion?.(activeVerIdx + 1)}
								>›</button>
								<span class="ver-label" title={currentVersion.customInstruction ?? currentVersion.label}>
									{currentVersion.label}
								</span>
								{#if activeVerIdx > 0}
									<button
										class="ver-del"
										type="button"
										aria-label="Remove tailored version"
										title="Remove this tailored version"
										disabled={busy}
										onclick={() => ondeleteversion?.(activeVerIdx)}
									>✕</button>
								{/if}
							</span>
						{/if}
					</span>
				{/if}
			</div>
		{/if}
	</div>
	{#if tailorOpen}
		<div
			class="tailor-popover"
			class:expanded={tailorCat !== null}
			role="dialog"
			aria-label="Tailor response"
			bind:this={tailorPopEl}
			style:left="{popLeft}px"
			style:top="{popTop}px"
		>
			{#if tailorCat === null}
				<button class="tailor-pill tailor-cat" type="button" style:--i={0} onclick={() => void selectTailorCat('length')}>Length</button>
				<button class="tailor-pill tailor-cat" type="button" style:--i={1} onclick={() => void selectTailorCat('format')}>Format</button>
				<button class="tailor-pill tailor-cat" type="button" style:--i={2} onclick={() => void selectTailorCat('tone')}>Tone</button>
				<button class="tailor-pill tailor-cat" type="button" style:--i={3} onclick={() => void selectTailorCat('custom')}>Custom</button>
			{:else}
				<button
					class="tailor-pill tailor-back"
					type="button"
					aria-label="Back to tailor categories"
					onclick={() => void backToCategories()}
				>
					<span aria-hidden="true">‹</span>
					{activeCatLabel}
				</button>
				<span class="tailor-sep" aria-hidden="true"></span>
				{#each activeCatPresets as p, idx (p.id)}
					<button
						class="tailor-pill tailor-opt"
						type="button"
						style:--i={idx}
						title={p.description ?? p.prompt}
						onclick={() => pickPreset(p)}
					>
						{p.label}
					</button>
				{/each}
				{#if tailorCat === 'custom'}
					{#if activeCatPresets.length > 0}
						<span class="tailor-sep" aria-hidden="true"></span>
					{/if}
					<form class="tailor-custom-form" style:--i={activeCatPresets.length} onsubmit={submitCustomTailor}>
						<input
							class="tailor-custom-input"
							type="text"
							placeholder="Custom instruction…"
							maxlength="2000"
							bind:this={customInputEl}
							bind:value={customText}
						/>
						<button class="btn-primary tailor-custom-go" type="submit" disabled={!customText.trim()}>Go</button>
					</form>
				{/if}
			{/if}
		</div>
	{/if}
{/if}
