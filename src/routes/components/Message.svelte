<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { fade } from 'svelte/transition';
	import { parseSearchContent } from '#lib/tools/web-search.js';
	import { renderMarkdown } from '#lib/md.js';
	import { splitJumpHighlight } from '#lib/search-highlight.js';
	import { fmtCount, fmtRate, fmtWall } from '#lib/stats.js';
	import {
		BUILT_IN_TAILORS,
		findTailorPreset,
		formatRecipeTooltip,
		getVersionTailors,
		recipesEqual,
		resolveTailorRecipe,
		tailorIdentityKey,
		type IncomingTailor
	} from '#lib/tailors.js';
	import { pickThinkingVerb, verbsForThemes } from '#lib/thinking-verbs.js';
	import type {
		AppliedTailor,
		AttachmentMeta,
		Message as ChatMessage,
		ReasoningLevel,
		TailorPreset,
		TailorSubmitOptions,
		ThinkingVerbThemeId
	} from '#lib/types.js';

	const uid = $props.id();

	type LivePhase = 'waiting' | 'thinking' | 'tools' | 'processing' | 'answering';

	let {
		message,
		messageIndex = null,
		highlightTerms = undefined,
		highlightPhrases = undefined,
		highlightPrefixTerms = undefined,
		highlightActive = true,
		busy = false,
		tailoringLabel = undefined,
		customTailors = [],
		thinkingVerbThemes = undefined,
		phase = undefined,
		phaseSeq = 0,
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
		highlightPhrases?: string[];
		highlightPrefixTerms?: string[];
		highlightActive?: boolean;
		busy?: boolean;
		tailoringLabel?: string;
		customTailors?: TailorPreset[];
		thinkingVerbThemes?: ThinkingVerbThemeId[];
		phase?: LivePhase;
		phaseSeq?: number;
		tools?: { id: string; name: string; args: Record<string, unknown>; summary?: string }[];
		results?: Record<string, string>;
		live?: boolean;
		attachments?: (AttachmentMeta & { url: string })[]; // persisted attachments for display
		onThumbClick?: (a: AttachmentMeta & { url: string }) => void; // opens the lightbox
		ontailor?: (opts: TailorSubmitOptions) => void;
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

	const activeVersionTailors = $derived(
		activeVerIdx > 0 && currentVersion ? getVersionTailors(currentVersion, customTailors) : []
	);
	const currentVersionTooltip = $derived(
		activeVerIdx > 0 && currentVersion
			? formatRecipeTooltip(activeVersionTailors)
			: currentVersion?.label ?? 'Original'
	);

	// Response Tailor popover state (flat multi-select card with radio conflict groups & daisy-chain inheritance)
	let tailorOpen = $state(false);
	let tailorBtnEl: HTMLButtonElement | null = $state(null);
	let tailorPopEl: HTMLDivElement | null = $state(null);
	let customInputEl: HTMLInputElement | null = $state(null);
	let popLeft = $state(0);
	let popTop = $state(0);
	let resetMode = $state(false);
	let droppedInheritedKeys = $state<Record<string, boolean>>({});
	let selectedPresetIds = $state<string[]>([]);
	let customText = $state('');

	const lengthPresets = BUILT_IN_TAILORS.filter((p) => p.category === 'length');
	const formatPresets = BUILT_IN_TAILORS.filter((p) => p.category === 'format');
	const tonePresets = BUILT_IN_TAILORS.filter((p) => p.category === 'tone');
	const stylePresets = BUILT_IN_TAILORS.filter((p) => p.category === 'style');

	const activeInheritedKeys = $derived(new Set(activeVersionTailors.map(tailorIdentityKey)));
	const keptInheritedInput = $derived(
		resetMode ? [] : activeVersionTailors.filter((t) => !droppedInheritedKeys[tailorIdentityKey(t)])
	);
	const inheritedCustoms = $derived(
		resetMode
			? []
			: activeVersionTailors.filter(
					(t) => Boolean(t.customInstruction) && !droppedInheritedKeys[tailorIdentityKey(t)]
				)
	);
	const incomingTailors = $derived.by<IncomingTailor[]>(() => {
		const out: IncomingTailor[] = [];
		for (const id of selectedPresetIds) {
			const preset = findTailorPreset(id, customTailors);
			if (!preset) continue;
			out.push({
				presetId: preset.id,
				label: preset.label,
				prompt: preset.prompt,
				...(preset.conflictGroup ? { conflictGroup: preset.conflictGroup } : {})
			});
		}
		const trimmed = customText.trim();
		if (trimmed) {
			out.push({
				label: 'Custom',
				customInstruction: trimmed,
				prompt: trimmed
			});
		}
		return out;
	});
	const resolvedRecipe = $derived(
		resolveTailorRecipe({
			inherited: keptInheritedInput,
			originalInherited: activeVersionTailors,
			incoming: incomingTailors,
			isViewingTailoredVersion: activeVerIdx > 0,
			reset: resetMode
		})
	);

	const selectedPresetSet = $derived(new Set(selectedPresetIds));
	const keptPresetSet = $derived(
		new Set(resolvedRecipe.kept.map((t) => t.presetId).filter((id): id is string => Boolean(id)))
	);
	const replacedPresetSet = $derived(
		new Set(resolvedRecipe.replaced.map((t) => t.presetId).filter((id): id is string => Boolean(id)))
	);

	const isRevertToOriginal = $derived(
		activeVerIdx > 0 && !resetMode && resolvedRecipe.all.length === 0 && !customText.trim()
	);
	const canSubmitTailor = $derived(
		resolvedRecipe.all.length > 0 &&
			(resetMode || !recipesEqual(resolvedRecipe.all, activeVersionTailors) || Boolean(customText.trim()))
	);

	function presetState(p: TailorPreset): 'selected' | 'inherited' | 'replaced' | 'idle' {
		if (selectedPresetSet.has(p.id)) return 'selected';
		if (keptPresetSet.has(p.id)) return 'inherited';
		if (replacedPresetSet.has(p.id)) return 'replaced';
		return 'idle';
	}

	function positionTailorPopover() {
		if (!tailorBtnEl) return;
		const br = tailorBtnEl.getBoundingClientRect();
		const pr = tailorPopEl?.getBoundingClientRect();
		const popW = pr?.width ?? 400;
		const popH = pr?.height ?? 260;
		const pad = 8;
		popLeft = Math.max(pad, Math.min(br.left, window.innerWidth - popW - pad));
		if (br.top >= popH + 14) {
			popTop = br.top - popH - 8;
		} else if (window.innerHeight - br.bottom >= popH + 14) {
			popTop = br.bottom + 8;
		} else {
			popTop = Math.max(pad, Math.min(br.top - popH - 8, window.innerHeight - popH - pad));
		}
	}

	function closeTailorPopover(restoreFocus = false) {
		tailorOpen = false;
		if (restoreFocus) tailorBtnEl?.focus();
	}

	function toggleTailorPopover() {
		if (busy || !ontailor) return;
		if (tailorOpen) {
			closeTailorPopover();
			return;
		}
		resetMode = false;
		droppedInheritedKeys = {};
		selectedPresetIds = [];
		customText = '';
		positionTailorPopover();
		tailorOpen = true;
	}

	function clearSelectedConflictGroup(group: TailorPreset['conflictGroup']) {
		if (!group) return;
		selectedPresetIds = selectedPresetIds.filter(
			(id) => findTailorPreset(id, customTailors)?.conflictGroup !== group
		);
	}

	function togglePreset(p: TailorPreset) {
		const state = presetState(p);
		const key = `preset:${p.id}`;
		if (state === 'selected') {
			selectedPresetIds = selectedPresetIds.filter((id) => id !== p.id);
			return;
		}
		if (state === 'inherited') {
			droppedInheritedKeys = { ...droppedInheritedKeys, [key]: true };
			return;
		}
		if (state === 'replaced') {
			// Restore the displaced inherited preset by clearing the conflicting new pick.
			clearSelectedConflictGroup(p.conflictGroup);
			const nextDropped = { ...droppedInheritedKeys };
			delete nextDropped[key];
			droppedInheritedKeys = nextDropped;
			return;
		}
		// If this was an inherited preset that the user manually toggled off, restore it.
		if (!resetMode && activeInheritedKeys.has(key) && droppedInheritedKeys[key]) {
			clearSelectedConflictGroup(p.conflictGroup);
			const nextDropped = { ...droppedInheritedKeys };
			delete nextDropped[key];
			droppedInheritedKeys = nextDropped;
			return;
		}
		// Fresh selection: swap any conflicting newly-selected preset in the same group.
		clearSelectedConflictGroup(p.conflictGroup);
		selectedPresetIds = [...selectedPresetIds, p.id];
	}

	function dropInheritedCustom(t: AppliedTailor) {
		const key = tailorIdentityKey(t);
		droppedInheritedKeys = { ...droppedInheritedKeys, [key]: true };
	}

	function toggleResetMode() {
		resetMode = !resetMode;
		droppedInheritedKeys = {};
	}

	function submitTailor() {
		if (isRevertToOriginal) {
			closeTailorPopover();
			onversion?.(0);
			return;
		}
		if (!canSubmitTailor) return;
		const trimmed = customText.trim();
		const opts: TailorSubmitOptions = {
			presetIds: [...selectedPresetIds],
			...(trimmed ? { customInstruction: trimmed } : {}),
			keepTailors: keptInheritedInput.map((t) => ({ ...t })),
			reset: resetMode,
			label: resolvedRecipe.label,
			resolvedTailors: resolvedRecipe.all.map((t) => ({ ...t })),
			parentVersion: resetMode ? 0 : activeVerIdx
		};
		closeTailorPopover();
		customText = '';
		ontailor?.(opts);
	}

	function onTailorFormSubmit(e: SubmitEvent) {
		e.preventDefault();
		submitTailor();
	}

	$effect(() => {
		if (!tailorOpen) return;
		void resetMode;
		void inheritedCustoms.length;
		void tick().then(positionTailorPopover);
		const onDown = (e: PointerEvent) => {
			const t = e.target as Node;
			if (tailorPopEl?.contains(t) || tailorBtnEl?.contains(t)) return;
			closeTailorPopover();
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key === 'Escape') {
				e.preventDefault();
				closeTailorPopover(true);
			} else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
				e.preventDefault();
				submitTailor();
			}
		};
		const onResize = () => positionTailorPopover();
		document.addEventListener('pointerdown', onDown, true);
		document.addEventListener('keydown', onKey);
		window.addEventListener('resize', onResize);
		return () => {
			document.removeEventListener('pointerdown', onDown, true);
			document.removeEventListener('keydown', onKey);
			window.removeEventListener('resize', onResize);
		};
	});

	// Content is a string wherever persisted; ContentBlock[] is wire-only, so the
	// string-only paths below guard the union type defensively.
	const contentText = $derived(typeof message.content === 'string' ? message.content : '');
	const hasContent = $derived(contentText.trim().length > 0);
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
	// Intermediate assistant turns that invoke tools precede the final reply;
	// hide response-level actions (Copy / Tailor) so only completed answers show them.
	const isToolStep = $derived(calls.length > 0);
	const toolsInFlight = $derived(tools.some((t) => !t.summary));
	const effectivePhase = $derived<LivePhase | undefined>(
		phase ??
			(live
				? toolsInFlight
					? 'tools'
					: message.content
						? 'answering'
						: message.reasoning
							? 'thinking'
							: 'waiting'
				: undefined)
	);
	const waiting = $derived(live && effectivePhase === 'waiting' && !message.content && !message.reasoning && !tools.length);
	const working = $derived(live && effectivePhase === 'tools' && toolsInFlight);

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

	// Declarative search highlighting for user messages (never mutates Svelte-owned Text nodes)
	const highlightedUserParts = $derived.by(() => {
		const hasHighlight =
			message.role === 'user' &&
			((highlightTerms && highlightTerms.length > 0) || (highlightPhrases && highlightPhrases.length > 0));
		if (!hasHighlight) {
			return userParts.map((p) => ({
				href: p.href,
				segs: [{ text: p.text, hit: false, isPrimary: false }]
			}));
		}
		const hlOpts = {
			wordBoundary: true,
			phrases: highlightPhrases,
			prefixTerms: highlightPrefixTerms
		};
		const hits: { partIdx: number; segIdx: number; offset: number; phraseHit: boolean; termKey: string }[] = [];
		let docOffset = 0;
		const parts = userParts.map((p, partIdx) => {
			const rawSegs = splitJumpHighlight(p.text, highlightTerms ?? [], hlOpts);
			let localOffset = 0;
			const segs = rawSegs.map((seg, segIdx) => {
				if (seg.hit) {
					hits.push({
						partIdx,
						segIdx,
						offset: docOffset + localOffset,
						phraseHit: Boolean(seg.phraseHit),
						termKey: seg.termKey ?? seg.text.toLowerCase()
					});
				}
				localOffset += seg.text.length;
				return { text: seg.text, hit: seg.hit, isPrimary: false };
			});
			docOffset += p.text.length;
			return { href: p.href, segs };
		});

		if (highlightActive && hits.length > 0) {
			let primary = hits[0];
			const firstPhrase = hits.find((h) => h.phraseHit);
			if (firstPhrase) {
				primary = firstPhrase;
			} else if (hits.length > 1) {
				const counts = new Map<string, number>();
				let left = 0;
				let bestDistinct = 0;
				let bestSpan = Infinity;
				for (let right = 0; right < hits.length; right++) {
					const rk = hits[right].termKey;
					counts.set(rk, (counts.get(rk) ?? 0) + 1);
					while (left < right && (counts.get(hits[left].termKey) ?? 0) > 1) {
						const lk = hits[left].termKey;
						counts.set(lk, (counts.get(lk) ?? 1) - 1);
						left++;
					}
					const distinct = counts.size;
					const span = hits[right].offset - hits[left].offset;
					if (distinct > bestDistinct || (distinct === bestDistinct && span < bestSpan)) {
						bestDistinct = distinct;
						bestSpan = span;
						primary = hits[left];
					}
				}
			}
			parts[primary.partIdx].segs[primary.segIdx].isPrimary = true;
		}
		return parts;
	});

	// Word-level search jump highlighting for assistant `{@html}` markdown output:
	// wraps matching terms/phrases in <mark class="search-jump-mark">, tagging the primary target.
	$effect(() => {
		const terms = highlightTerms;
		const phrases = highlightPhrases;
		const prefixTerms = highlightPrefixTerms;
		const isActive = highlightActive;
		void html;
		if (message.role !== 'assistant') return;
		const container = mdEl;
		if (!container || ((!terms || terms.length === 0) && (!phrases || phrases.length === 0))) return;

		const createdMarks: { el: HTMLElement; offset: number; phraseHit: boolean; termKey: string }[] = [];
		const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
		const textNodes: Text[] = [];
		let n: Node | null;
		while ((n = walker.nextNode())) {
			if (n.textContent && n.parentElement && !n.parentElement.closest('button')) {
				textNodes.push(n as Text);
			}
		}

		const hlOpts = { wordBoundary: true, phrases, prefixTerms };
		let docOffset = 0;

		for (const node of textNodes) {
			const val = node.textContent ?? '';
			const segs = splitJumpHighlight(val, terms ?? [], hlOpts);
			if (!segs.some((s) => s.hit)) {
				docOffset += val.length;
				continue;
			}
			const frag = document.createDocumentFragment();
			let localOffset = 0;
			for (const seg of segs) {
				if (seg.hit) {
					const mark = document.createElement('mark');
					mark.className = 'search-jump-mark';
					mark.textContent = seg.text;
					createdMarks.push({
						el: mark,
						offset: docOffset + localOffset,
						phraseHit: Boolean(seg.phraseHit),
						termKey: seg.termKey ?? seg.text.toLowerCase()
					});
					frag.appendChild(mark);
				} else {
					frag.appendChild(document.createTextNode(seg.text));
				}
				localOffset += seg.text.length;
			}
			docOffset += val.length;
			node.parentNode?.replaceChild(frag, node);
		}

		// Pick the primary jump target when this message is the currently active search match
		if (isActive && createdMarks.length > 0) {
			let primaryEl = createdMarks[0].el;
			const firstPhrase = createdMarks.find((m) => m.phraseHit);
			if (firstPhrase) {
				primaryEl = firstPhrase.el;
			} else if (createdMarks.length > 1) {
				const counts = new Map<string, number>();
				let left = 0;
				let bestDistinct = 0;
				let bestSpan = Infinity;
				for (let right = 0; right < createdMarks.length; right++) {
					const rk = createdMarks[right].termKey;
					counts.set(rk, (counts.get(rk) ?? 0) + 1);
					while (left < right && (counts.get(createdMarks[left].termKey) ?? 0) > 1) {
						const lk = createdMarks[left].termKey;
						counts.set(lk, (counts.get(lk) ?? 1) - 1);
						left++;
					}
					const distinct = counts.size;
					const span = createdMarks[right].offset - createdMarks[left].offset;
					if (distinct > bestDistinct || (distinct === bestDistinct && span < bestSpan)) {
						bestDistinct = distinct;
						bestSpan = span;
						primaryEl = createdMarks[left].el;
					}
				}
			}
			primaryEl.classList.add('search-jump-primary');
		}

		return () => {
			for (const { el: mark } of createdMarks) {
				const parent = mark.parentNode;
				if (!parent) continue;
				parent.replaceChild(document.createTextNode(mark.textContent ?? ''), mark);
				parent.normalize();
			}
		};
	});
	// Thinking block state: opens automatically when a turn goes live, collapses
	// when it finishes, and respects manual clicks on the Thinking pill throughout
	// (a one-way `open={live}` attribute would snap back open on every token).
	let thinkingOpen = $state(untrack(() => live));
	let prevLive = untrack(() => live);
	$effect(() => {
		if (live !== prevLive) {
			prevLive = live;
			thinkingOpen = live;
			if (live) thinkPinned = true;
		}
	});

	// Soft-follow inside the thinking <pre> (mirrors the main chat's chatPinned +
	// Latest chip): while live, follow the tail only while pinned to the bottom;
	// scrolling up unlocks auto-follow and surfaces the Latest chip. On finished
	// messages, Latest also appears whenever you're above the end of a long block.
	let thinkPre = $state<HTMLPreElement | undefined>(undefined);
	let thinkPinned = $state(true);

	function updateThinkPinned() {
		if (!thinkPre || !thinkingOpen) return;
		const overflow = thinkPre.scrollHeight - thinkPre.clientHeight;
		thinkPinned = overflow <= 8 || thinkPre.scrollHeight - thinkPre.scrollTop - thinkPre.clientHeight < 8;
	}

	function onThinkScroll() {
		updateThinkPinned();
	}

	function jumpLatestThinking() {
		if (!thinkPre) return;
		const el = thinkPre;
		const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
		if (reduce) {
			el.scrollTop = el.scrollHeight;
			thinkPinned = true;
			return;
		}
		let userInterrupted = false;
		const cancel = () => {
			userInterrupted = true;
		};
		el.addEventListener('wheel', cancel, { passive: true, once: true });
		el.addEventListener('touchstart', cancel, { passive: true, once: true });
		el.addEventListener('pointerdown', cancel, { passive: true, once: true });
		const cleanup = () => {
			el.removeEventListener('wheel', cancel);
			el.removeEventListener('touchstart', cancel);
			el.removeEventListener('pointerdown', cancel);
		};
		el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
		el.addEventListener(
			'scrollend',
			() => {
				cleanup();
				if (userInterrupted) return;
				const d = el.scrollHeight - el.scrollTop - el.clientHeight;
				if (d > 8) el.scrollTop = el.scrollHeight;
				thinkPinned = true;
			},
			{ once: true }
		);
	}

	$effect(() => {
		const reasoning = message.reasoning;
		const isLive = live;
		const isOpen = thinkingOpen;
		const el = thinkPre;
		if (!reasoning || !isOpen || !el) return;
		if (isLive && untrack(() => thinkPinned)) {
			el.scrollTop = el.scrollHeight;
		} else {
			void tick().then(() => {
				requestAnimationFrame(updateThinkPinned);
			});
		}
	});

	// Playful state-reactive status verb shown next to Assistant ONLY when the
	// thinking block is collapsed while the model is thinking or digesting tool
	// results. Rolls a fresh verb on state transitions, pauses (~2.5s), or long
	// uninterrupted stretches (~7.5s).
	const inStatusPhase = $derived(
		live && !tailoringLabel && (effectivePhase === 'thinking' || effectivePhase === 'processing')
	);
	const showThinkingBadge = $derived(inStatusPhase && Boolean(message.reasoning) && !thinkingOpen);
	let thinkingVerb = $state('');
	let lastThinkingVerb = '';
	const usedThinkingVerbs = new Set<string>();
	let verbRotatedAt = 0;
	let prevPhase: LivePhase | undefined = undefined;
	let prevPhaseSeq = -1;

	function nextDistinctVerb(themes?: readonly ThinkingVerbThemeId[]): string {
		const pool = verbsForThemes(themes);
		const fresh = pool.filter((v) => !usedThinkingVerbs.has(v));
		let picked: string;
		if (fresh.length > 0) {
			picked = fresh[Math.floor(Math.random() * fresh.length)];
		} else {
			usedThinkingVerbs.clear();
			picked = pickThinkingVerb(themes, lastThinkingVerb || thinkingVerb);
		}
		usedThinkingVerbs.add(picked);
		lastThinkingVerb = picked;
		return picked;
	}

	function rotateThinkingVerb() {
		thinkingVerb = nextDistinctVerb(thinkingVerbThemes);
		verbRotatedAt = Date.now();
	}

	// React to phase transitions (tool completion -> processing, answering -> thinking,
	// initial thinking, including fast tool calls batched into one tick) and theme edits.
	$effect(() => {
		const themes = thinkingVerbThemes;
		const curPhase = effectivePhase;
		const curSeq = phaseSeq;
		if (!live || tailoringLabel) {
			thinkingVerb = '';
			lastThinkingVerb = '';
			usedThinkingVerbs.clear();
			verbRotatedAt = 0;
			prevPhase = undefined;
			prevPhaseSeq = -1;
			return;
		}
		const prev = prevPhase;
		const prevSeq = prevPhaseSeq;
		prevPhase = curPhase;
		prevPhaseSeq = curSeq;

		if (curPhase !== 'thinking' && curPhase !== 'processing') {
			thinkingVerb = '';
			return;
		}

		const pool = verbsForThemes(themes);
		const current = untrack(() => thinkingVerb);
		const seqJumped = prevSeq !== -1 && curSeq !== prevSeq;
		const simpleProcessingToThinking =
			prev === 'processing' && curPhase === 'thinking' && curSeq === prevSeq + 1;
		const enteredFreshState =
			curPhase === 'processing'
				? prev !== 'processing' || seqJumped
				: !simpleProcessingToThinking && (prev !== 'thinking' || seqJumped);

		if (!current || !pool.includes(current) || enteredFreshState) {
			thinkingVerb = nextDistinctVerb(themes);
			verbRotatedAt = Date.now();
		}
	});

	// React to streaming pauses (~2.5s without a new reasoning chunk) or long
	// uninterrupted stretches (~7.5s since last rotation) while the badge is shown.
	$effect(() => {
		void message.reasoning;
		void effectivePhase;
		if (!showThinkingBadge) return;
		const pauseTimer = setTimeout(() => {
			rotateThinkingVerb();
		}, 2500);
		const elapsed = Date.now() - verbRotatedAt;
		const stretchTimer = setTimeout(() => {
			rotateThinkingVerb();
		}, Math.max(1000, 7500 - elapsed));
		return () => {
			clearTimeout(pauseTimer);
			clearTimeout(stretchTimer);
		};
	});

	const COPY_ICON =
		'<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>';
	const CHECK_ICON =
		'<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>';

	const copyResetTimers = new WeakMap<HTMLButtonElement, { timer: ReturnType<typeof setTimeout>; tip: string }>();

	// Icon copy: write the plain text, flash a check + "Copied!" for a beat.
	function copyMessage(btn: HTMLButtonElement, text: string) {
		void navigator.clipboard.writeText(text);
		const prev = copyResetTimers.get(btn);
		const originalTip = prev?.tip ?? btn.dataset.tip ?? 'Copy';
		if (prev) clearTimeout(prev.timer);
		btn.innerHTML = CHECK_ICON;
		btn.dataset.tip = 'Copied!';
		btn.dataset.copied = 'true';
		const timer = setTimeout(() => {
			btn.innerHTML = COPY_ICON;
			btn.dataset.tip = originalTip;
			delete btn.dataset.copied;
			copyResetTimers.delete(btn);
		}, 1200);
		copyResetTimers.set(btn, { timer, tip: originalTip });
	}

	// Code-block copy buttons and raw-HTML links live inside the innerHTML, so delegate from the container.
	function onMarkdownClick(e: MouseEvent) {
		const btn = (e.target as HTMLElement).closest('.copy-btn') as HTMLButtonElement | null;
		if (btn) {
			const code = btn.parentElement?.querySelector('code');
			if (!code) return;
			copyMessage(btn, code.textContent ?? '');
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
				{:else if showThinkingBadge && thinkingVerb}
					<span class="thinking-badge" role="status" aria-live="polite">
						<span class="spinner" aria-hidden="true"></span>
						{#key thinkingVerb}
							<span class="thinking-verb" in:fade={{ duration: 150 }}>{thinkingVerb}…</span>
						{/key}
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
			<details class="thinking" bind:open={thinkingOpen}>
				<summary class="thinking-pill">
					<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6" /><path d="M10 22h4" /><path d="M12 2a6 6 0 0 0-4 10.5c.6.6 1 1.5 1 2.5h6c0-1 .4-1.9 1-2.5A6 6 0 0 0 12 2z" /></svg>
					Thinking{message.reasoningLevel ? ` · ${levelLabel(message.reasoningLevel)}` : ''}
				</summary>
				<div class="thinking-body">
					<pre bind:this={thinkPre} onscroll={onThinkScroll}>{message.reasoning}</pre>
					{#if !thinkPinned}
						<div class="thinking-tail" transition:fade={{ duration: 100 }}>
							<div class="thinking-fade" aria-hidden="true"></div>
							<button class="jump-latest thinking-latest" type="button" onclick={jumpLatestThinking}>
								<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14" /><path d="m19 12-7 7-7-7" /></svg>
								Latest
							</button>
						</div>
					{/if}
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
			<div class="content">
				{#each highlightedUserParts as p, i (i)}
					{#if p.href}
						<a href={p.href} target="_blank" rel="noopener noreferrer">
							{#each p.segs as seg, j (j)}{#if seg.hit}<mark class="search-jump-mark" class:search-jump-primary={seg.isPrimary}>{seg.text}</mark>{:else}{seg.text}{/if}{/each}
						</a>
					{:else}
						{#each p.segs as seg, j (j)}{#if seg.hit}<mark class="search-jump-mark" class:search-jump-primary={seg.isPrimary}>{seg.text}</mark>{:else}{seg.text}{/if}{/each}
					{/if}
				{/each}
			</div>
			{#if contentText}
				<div class="msg-actions">
					<button
						class="stat-copy"
						aria-label="Copy prompt"
						data-tip="Copy prompt"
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
			{#if live && message.content && effectivePhase === 'answering'}
				<span class="caret"></span>
			{/if}
		{/if}
		{#if message.role === 'assistant' && !live && (message.stats || (hasContent && !isToolStep) || hasVersions)}
			<div class="msg-stats">
				{#if message.stats}
				<span class="stat stat-prompt" data-tip="Prompt processing · {message.stats.prompt.toLocaleString()} tokens">
					<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5" /><path d="M5 12l7-7 7 7" /></svg>
					{fmtRate(message.stats.prompt, message.stats.wallMs / 1000)}
				</span>
				<span class="stat stat-completion" data-tip="Decode speed · {message.stats.completion.toLocaleString()} tokens">
					<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14" /><path d="M19 12l-7 7-7-7" /></svg>
					{fmtRate(message.stats.completion, message.stats.wallMs / 1000)}
				</span>
				<span class="stat stat-wall" data-tip="Wall time · {(message.stats.wallMs / 1000).toFixed(2)}s">
					<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="13" r="8" /><path d="M12 9v4" /><path d="M9 2h6" /></svg>
					{fmtWall(message.stats.wallMs)}
				</span>
				<span class="stat stat-tokens" data-tip="Context · {(message.stats.prompt + message.stats.completion).toLocaleString()} tokens">
					<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h16" /><path d="M4 15h16" /><path d="M10 3 8 21" /><path d="M16 3l-2 18" /></svg>
					{fmtCount(message.stats.prompt + message.stats.completion)}
				</span>
				{/if}
				{#if hasContent && !isToolStep}
					<button
						class="stat-copy"
						aria-label="Copy response"
						data-tip="Copy response"
						onclick={(e) => copyMessage(e.currentTarget, contentText)}
					>
						{@html COPY_ICON}
					</button>
				{/if}
				{#if (hasContent && !isToolStep && ontailor) || (hasVersions && currentVersion)}
					<span class="tailor-pill-group" class:modified={hasVersions && Boolean(currentVersion)}>
						{#if hasContent && !isToolStep && ontailor}
							<button
								class="stat-copy stat-tailor"
								type="button"
								bind:this={tailorBtnEl}
								aria-label="Tailor response"
								aria-haspopup="dialog"
								aria-expanded={tailorOpen}
								data-tip={tailorOpen ? undefined : 'Tailor response'}
								disabled={busy}
								onclick={toggleTailorPopover}
							>
								<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6" /><path d="M18.375 2.625a1.874 1.874 0 1 1 2.65 2.65L11.5 14.8l-3.7.9.9-3.7Z" /><path d="m15.5 5.5 2.65 2.65" /></svg>
							</button>
						{/if}
						{#if hasVersions && currentVersion}
							{#if hasContent && !isToolStep && ontailor}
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
								<span class="ver-label" title={currentVersionTooltip}>
									{currentVersion.label}
								</span>
								{#if activeVerIdx > 0}
									<button
										class="ver-del"
										type="button"
										aria-label="Remove tailored version"
										data-tip="Remove tailored version"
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
			role="dialog"
			aria-label="Tailor response"
			bind:this={tailorPopEl}
			style:left="{popLeft}px"
			style:top="{popTop}px"
		>
			<div class="tailor-rows">
				<div class="tailor-row">
					<span class="tailor-row-label" id="tailor-cat-length-{uid}">Length</span>
					<div class="tailor-row-pills" role="radiogroup" aria-labelledby="tailor-cat-length-{uid}">
						{#each lengthPresets as p (p.id)}
							{@const st = presetState(p)}
							<button
								class="tailor-pill"
								class:selected={st === 'selected'}
								class:inherited={st === 'inherited'}
								class:replaced={st === 'replaced'}
								type="button"
								role="radio"
								aria-checked={st === 'selected' || st === 'inherited'}
								title={st === 'inherited'
									? `${p.description ?? p.prompt} (active — click to remove)`
									: st === 'replaced'
										? `Replaced by new Length selection — click to restore ${p.label}`
										: p.description ?? p.prompt}
								onclick={() => togglePreset(p)}
							>
								{p.label}
							</button>
						{/each}
					</div>
				</div>

				<div class="tailor-row">
					<span class="tailor-row-label" id="tailor-cat-format-{uid}">Format</span>
					<div class="tailor-row-pills" role="radiogroup" aria-labelledby="tailor-cat-format-{uid}">
						{#each formatPresets as p (p.id)}
							{@const st = presetState(p)}
							<button
								class="tailor-pill"
								class:selected={st === 'selected'}
								class:inherited={st === 'inherited'}
								class:replaced={st === 'replaced'}
								type="button"
								role="radio"
								aria-checked={st === 'selected' || st === 'inherited'}
								title={st === 'inherited'
									? `${p.description ?? p.prompt} (active — click to remove)`
									: st === 'replaced'
										? `Replaced by new Format selection — click to restore ${p.label}`
										: p.description ?? p.prompt}
								onclick={() => togglePreset(p)}
							>
								{p.label}
							</button>
						{/each}
					</div>
				</div>

				<div class="tailor-row">
					<span class="tailor-row-label" id="tailor-cat-tone-{uid}">Tone</span>
					<div class="tailor-row-pills" role="radiogroup" aria-labelledby="tailor-cat-tone-{uid}">
						{#each tonePresets as p (p.id)}
							{@const st = presetState(p)}
							<button
								class="tailor-pill"
								class:selected={st === 'selected'}
								class:inherited={st === 'inherited'}
								class:replaced={st === 'replaced'}
								type="button"
								role="radio"
								aria-checked={st === 'selected' || st === 'inherited'}
								title={st === 'inherited'
									? `${p.description ?? p.prompt} (active — click to remove)`
									: st === 'replaced'
										? `Replaced by new Tone selection — click to restore ${p.label}`
										: p.description ?? p.prompt}
								onclick={() => togglePreset(p)}
							>
								{p.label}
							</button>
						{/each}
					</div>
				</div>

				<div class="tailor-row">
					<span class="tailor-row-label" id="tailor-cat-style-{uid}">Style</span>
					<div class="tailor-row-pills" role="group" aria-labelledby="tailor-cat-style-{uid}">
						{#each stylePresets as p (p.id)}
							{@const st = presetState(p)}
							<button
								class="tailor-pill"
								class:selected={st === 'selected'}
								class:inherited={st === 'inherited'}
								type="button"
								aria-pressed={st === 'selected' || st === 'inherited'}
								title={st === 'inherited'
									? `${p.description ?? p.prompt} (active — click to remove)`
									: p.description ?? p.prompt}
								onclick={() => togglePreset(p)}
							>
								{p.label}
							</button>
						{/each}
					</div>
				</div>

				<div class="tailor-row tailor-row-custom">
					<span class="tailor-row-label" id="tailor-cat-custom-{uid}">Custom</span>
					<div class="tailor-row-pills" role="group" aria-labelledby="tailor-cat-custom-{uid}">
						{#each customTailors as p (p.id)}
							{@const st = presetState(p)}
							<button
								class="tailor-pill"
								class:selected={st === 'selected'}
								class:inherited={st === 'inherited'}
								class:replaced={st === 'replaced'}
								type="button"
								aria-pressed={st === 'selected' || st === 'inherited'}
								title={p.conflictGroup
									? `${p.prompt} (replaces ${p.conflictGroup})`
									: p.prompt}
								onclick={() => togglePreset(p)}
							>
								{p.label}
							</button>
						{/each}
						{#each inheritedCustoms as ic (tailorIdentityKey(ic))}
							<button
								class="tailor-pill inherited tailor-inherited-custom"
								type="button"
								title={`Active custom instruction: "${ic.customInstruction}" — click to remove`}
								onclick={() => dropInheritedCustom(ic)}
							>
								<span class="tailor-custom-chip-text">“{ic.customInstruction}”</span>
								<span class="tailor-chip-x" aria-hidden="true">×</span>
							</button>
						{/each}
						<form
							class="tailor-custom-form"
							class:selected={Boolean(customText.trim())}
							onsubmit={onTailorFormSubmit}
						>
							<input
								class="tailor-custom-input"
								type="text"
								placeholder={activeVerIdx > 0 && !resetMode
									? 'Add a tweak to this version…'
									: 'Add a one-off instruction…'}
								maxlength="2000"
								bind:this={customInputEl}
								bind:value={customText}
							/>
							{#if customText}
								<button
									class="tailor-custom-clear"
									type="button"
									aria-label="Clear custom instruction"
									title="Clear"
									onclick={() => {
										customText = '';
										customInputEl?.focus();
									}}
								>
									×
								</button>
							{/if}
						</form>
					</div>
				</div>
			</div>

			<div class="tailor-footer">
				<div class="tailor-preview" title={resolvedRecipe.tooltip}>
					{#if isRevertToOriginal}
						<span class="tailor-preview-muted">All tailors removed</span>
					{:else if resolvedRecipe.all.length === 0}
						<span class="tailor-preview-muted">
							{resetMode ? 'Starting fresh from Original' : 'Select one or more tailors'}
						</span>
					{:else}
						<span class="tailor-preview-chain">{resolvedRecipe.label}</span>
						{#if resolvedRecipe.replaced.length > 0}
							<span class="tailor-preview-note">
								replaces {resolvedRecipe.replaced.map((r) => r.label).join(', ')}
							</span>
						{:else if resetMode && activeVerIdx > 0}
							<span class="tailor-preview-note">from Original</span>
						{/if}
					{/if}
				</div>
				<div class="tailor-footer-actions">
					{#if activeVerIdx > 0}
						<button
							class="tailor-reset-btn"
							type="button"
							title={resetMode
								? 'Resume chaining on the current tailored version'
								: 'Ignore active tailors and start fresh from Original'}
							onclick={toggleResetMode}
						>
							{resetMode ? `Chain v${activeVerIdx + 1}` : 'Reset'}
						</button>
					{/if}
					<button
						class="btn-primary tailor-run-btn"
						class:revert={isRevertToOriginal}
						type="button"
						aria-label={isRevertToOriginal ? 'Switch to Original' : 'Tailor response'}
						title={isRevertToOriginal
							? 'Switch back to Original'
							: canSubmitTailor
								? `Tailor · ${resolvedRecipe.label} (⌘↵)`
								: 'Select tailors to run'}
						disabled={!canSubmitTailor && !isRevertToOriginal}
						onclick={submitTailor}
					>
						{#if isRevertToOriginal}
							Original
						{:else}
							<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14" /><path d="m12 5 7 7-7 7" /></svg>
						{/if}
					</button>
				</div>
			</div>
		</div>
	{/if}
{/if}
