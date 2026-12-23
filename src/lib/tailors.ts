import type {
	AppliedTailor,
	Message,
	MessageVersion,
	TailorConflictGroup,
	TailorPreset
} from './types.js';

export const TAILOR_CONFLICT_GROUPS: readonly TailorConflictGroup[] = ['length', 'format', 'tone'];

export function isTailorConflictGroup(value: unknown): value is TailorConflictGroup {
	return value === 'length' || value === 'format' || value === 'tone';
}

export const TAILOR_SYSTEM_BASE =
	'You are rewriting an existing assistant response according to specific tailoring instructions.\n' +
	'Rules:\n' +
	'- Preserve all factual accuracy, technical correctness, URLs, and code blocks unless an instruction explicitly asks to simplify or omit them.\n' +
	'- Treat <original_response> as the authoritative source of all facts, code, links, and nuances — never invent facts or drop requested detail.\n' +
	'- If <current_version> is also provided, it shows the tailored version the user is currently viewing. Apply the new adjustment to its progression while consulting <original_response> so no factual accuracy or detail is lost.\n' +
	'- Output ONLY the rewritten response. Do not include any preamble ("Sure, here is..."), sign-off, meta-commentary, or wrapping quotes.\n' +
	'- If a <context_user_prompt> block is provided, use it ONLY to resolve ambiguous references; do NOT re-answer it from scratch.';

export const BUILT_IN_TAILORS: readonly TailorPreset[] = [
	// --- Length (mutually exclusive) ---
	{
		id: 'condense',
		label: 'Condense',
		description: 'Shorter and tighter without losing substance',
		category: 'length',
		conflictGroup: 'length',
		builtIn: true,
		prompt:
			'Condense this response by roughly 40–60%. Cut filler, redundancy, throat-clearing, and repetition while preserving every essential fact, caveat, and actionable detail. Preserve the existing formatting unless a format instruction specifies otherwise.'
	},
	{
		id: 'expand',
		label: 'Expand',
		description: 'More depth, examples, and context',
		category: 'length',
		conflictGroup: 'length',
		builtIn: true,
		prompt:
			'Expand and elaborate on this response with richer depth. Add clearer explanations of why and how, include concrete examples, nuance, or edge cases where helpful, and flesh out terse points while keeping the core intent accurate.'
	},
	{
		id: 'tldr',
		label: 'TL;DR',
		description: 'Ultra-brief executive summary',
		category: 'length',
		conflictGroup: 'length',
		builtIn: true,
		prompt:
			'Distill this entire response into an ultra-brief executive TL;DR capturing only the bottom-line answer and the most important takeaways. Keep it to 1–3 crisp sentences by default, or—if combined with a format instruction (such as bullets, a table, or action items)—strictly follow that format while keeping it extremely brief (at most 3–4 short items or rows).'
	},
	// --- Format (mutually exclusive) ---
	{
		id: 'paragraph',
		label: 'Paragraph',
		description: 'Natural, flowing prose paragraphs',
		category: 'format',
		conflictGroup: 'format',
		builtIn: true,
		prompt:
			'Format the entire response as natural, well-structured prose paragraphs with smooth logical transitions. Convert any bullet points, tables, or numbered lists into flowing sentences (keep fenced code blocks intact if present). Do not use bullet or numbered lists.'
	},
	{
		id: 'bullet',
		label: 'Bullet',
		description: 'Scannable Markdown bullet points',
		category: 'format',
		conflictGroup: 'format',
		builtIn: true,
		prompt:
			'Format the response as scannable Markdown bullet points. Group related points logically with nested sub-bullets when helpful, use short bold lead-ins where they improve clarity, and keep each bullet focused on one clear idea (match depth and detail to the source or any length instruction).'
	},
	{
		id: 'table',
		label: 'Table',
		description: 'Structured Markdown table',
		category: 'format',
		conflictGroup: 'format',
		builtIn: true,
		prompt:
			'Format the response as a clean, well-aligned Markdown table with descriptive column headers organizing the information, comparisons, options, or steps. Keep cells readable and well-structured, scaling row and column detail to match any length instruction (include at most one brief intro sentence if helpful).'
	},
	{
		id: 'action-items',
		label: 'Action Items',
		description: 'Concrete next-step checklist',
		category: 'format',
		conflictGroup: 'format',
		builtIn: true,
		prompt:
			'Format the response as a Markdown task checklist (`- [ ] ...`) of concrete, actionable next steps. Start each item with a clear action verb and order steps logically; scale supporting context or sub-details to match any length instruction rather than dropping requested detail.'
	},
	// --- Tone (mutually exclusive) ---
	{
		id: 'professional',
		label: 'Professional',
		description: 'Polished tone for emails or docs',
		category: 'tone',
		conflictGroup: 'tone',
		builtIn: true,
		prompt:
			'Use a clear, polished, confident professional tone suitable for a work email, stakeholder update, or formal document. Remove casual slang and informal phrasing without sounding stiff or robotic.'
	},
	{
		id: 'casual',
		label: 'Casual',
		description: 'Relaxed tone for Slack or chat',
		category: 'tone',
		conflictGroup: 'tone',
		builtIn: true,
		prompt:
			'Use a warm, relaxed, conversational tone suitable for Slack, team chat, or a message to a colleague. Keep it natural, approachable, and direct without losing technical accuracy.'
	},
	// --- Style (stackable modifiers — compatible with Length, Format, and Tone) ---
	{
		id: 'humanize',
		label: 'Humanize',
		description: 'Natural human voice with AI tells removed',
		category: 'style',
		builtIn: true,
		prompt:
			'Rewrite this response so it reads as genuinely human-written rather than AI-generated:\n' +
			'- Cut AI vocabulary clichés (e.g., delve, tapestry, leverage, multifaceted, underscore, navigate, realm, foster, beacon, testament, pivotal, seamless, robust, landscape, paradigm, embark, game-changer, comprehensive).\n' +
			'- Eliminate formulaic AI structures: no "It\'s not just X — it\'s Y" contrasts, no robotic filler transitions ("Furthermore,", "Moreover,", "In addition,", "It is worth noting that", "In conclusion,"), and avoid artificial three-part parallel clichés.\n' +
			'- Stop overusing em dashes (—), semicolons, and colons before every clause; use plain periods, commas, and parentheses naturally.\n' +
			'- Vary sentence length and rhythm organically: mix crisp short sentences with longer natural ones, use active voice, and use natural contractions where appropriate for the tone.\n' +
			'- Sound direct, grounded, and specific — never sycophantic, over-hedged, or breathlessly enthusiastic.\n' +
			'- Keep all factual content, technical accuracy, links, and code blocks intact, and fully respect any requested format or length.'
	},
	{
		id: 'eli5',
		label: 'ELI5',
		description: 'Simple, jargon-free explanation with analogies',
		category: 'style',
		builtIn: true,
		prompt:
			'Explain the concepts like I am 5 years old. Replace technical jargon with plain everyday words, use concrete relatable analogies from daily life, keep sentences clear and accessible, and preserve the core truth without talking down to the reader.'
	}
];

export const BUILT_IN_TAILOR_IDS = new Set(BUILT_IN_TAILORS.map((p) => p.id));

export function findTailorPreset(
	id: string,
	customTailors: readonly TailorPreset[] = []
): TailorPreset | undefined {
	return BUILT_IN_TAILORS.find((p) => p.id === id) ?? customTailors.find((p) => p.id === id);
}

export function getVersionTailors(
	version: MessageVersion | null | undefined,
	customTailors: readonly TailorPreset[] = []
): AppliedTailor[] {
	if (!version) return [];
	if (Array.isArray(version.tailors) && version.tailors.length > 0) {
		return version.tailors.map((t) => {
			const preset = t.presetId ? findTailorPreset(t.presetId, customTailors) : undefined;
			const conflictGroup = t.conflictGroup ?? preset?.conflictGroup;
			return {
				...t,
				...(conflictGroup ? { conflictGroup } : {}),
				...(t.prompt ? {} : preset?.prompt ? { prompt: preset.prompt } : {})
			};
		});
	}
	if (version.presetId) {
		const preset = findTailorPreset(version.presetId, customTailors);
		return [
			{
				presetId: version.presetId,
				label: version.label || preset?.label || version.presetId,
				...(preset?.prompt ? { prompt: preset.prompt } : {}),
				...(preset?.conflictGroup ? { conflictGroup: preset.conflictGroup } : {}),
				step: 1
			}
		];
	}
	if (version.customInstruction?.trim()) {
		return [
			{
				label: version.label || 'Custom',
				customInstruction: version.customInstruction.trim(),
				prompt: version.customInstruction.trim(),
				step: 1
			}
		];
	}
	return [];
}

export interface IncomingTailor {
	presetId?: string;
	label: string;
	customInstruction?: string;
	prompt?: string;
	conflictGroup?: TailorConflictGroup;
}

export interface ResolvedTailorRecipe {
	kept: AppliedTailor[];
	primary: AppliedTailor[];
	all: AppliedTailor[];
	replaced: AppliedTailor[];
	removed: AppliedTailor[];
	hasReplacedOrRemoved: boolean;
	hasNewCustom: boolean;
	useCurrentDraft: boolean;
	label: string;
	tooltip: string;
}

export function tailorIdentityKey(t: Pick<AppliedTailor, 'presetId' | 'customInstruction' | 'label'>): string {
	if (t.presetId) return `preset:${t.presetId}`;
	if (t.customInstruction) return `custom:${t.customInstruction.trim().toLowerCase()}`;
	return `label:${t.label.trim().toLowerCase()}`;
}

// Pure, shared recipe resolver used by both the Response Tailor UI preview and the
// /api/chat/tailor endpoint so what the UI shows matches what the model receives.
export function resolveTailorRecipe(opts: {
	inherited: readonly AppliedTailor[];
	originalInherited?: readonly AppliedTailor[];
	incoming: readonly IncomingTailor[];
	isViewingTailoredVersion?: boolean;
	reset?: boolean;
}): ResolvedTailorRecipe {
	const reset = Boolean(opts.reset);
	const baseInherited = reset ? [] : [...opts.inherited];
	const origInherited = opts.originalInherited ?? opts.inherited;

	// Deduplicate incoming selections (last wins within the same conflictGroup or identical key).
	const dedupIncoming: IncomingTailor[] = [];
	for (const raw of opts.incoming) {
		const key = tailorIdentityKey(raw);
		for (let i = dedupIncoming.length - 1; i >= 0; i--) {
			const prev = dedupIncoming[i];
			const sameKey = tailorIdentityKey(prev) === key;
			const sameConflict = Boolean(raw.conflictGroup && prev.conflictGroup === raw.conflictGroup);
			if (sameKey || sameConflict) dedupIncoming.splice(i, 1);
		}
		dedupIncoming.push(raw);
	}

	const incomingKeys = new Set(dedupIncoming.map(tailorIdentityKey));
	const incomingConflictGroups = new Set(
		dedupIncoming.map((t) => t.conflictGroup).filter((g): g is TailorConflictGroup => Boolean(g))
	);

	// Partition inherited tailors into surviving (`kept`) vs displaced (`replaced`).
	const kept: AppliedTailor[] = [];
	const replaced: AppliedTailor[] = [];
	for (const inh of baseInherited) {
		const key = tailorIdentityKey(inh);
		if (incomingKeys.has(key)) {
			// Re-selecting the same tailor promotes it into primary without counting as conflict replacement.
			continue;
		}
		if (inh.conflictGroup && incomingConflictGroups.has(inh.conflictGroup)) {
			replaced.push(inh);
			continue;
		}
		kept.push(inh);
	}

	// Track inherited items from the active version that were explicitly removed by the user.
	const keptKeys = new Set(kept.map(tailorIdentityKey));
	const replacedKeys = new Set(replaced.map(tailorIdentityKey));
	const removed: AppliedTailor[] = reset
		? []
		: origInherited.filter((t) => {
				const k = tailorIdentityKey(t);
				return !keptKeys.has(k) && !replacedKeys.has(k) && !incomingKeys.has(k);
			});

	// Renormalize step numbers cleanly so steps stay compact (1, 2, 3...) while
	// preserving simultaneous batches vs daisy-chained ordering.
	const distinctKeptSteps = [...new Set(kept.map((t) => t.step))].sort((a, b) => a - b);
	const stepMap = new Map<number, number>();
	distinctKeptSteps.forEach((s, idx) => stepMap.set(s, idx + 1));
	const normalizedKept: AppliedTailor[] = kept.map((t) => ({
		...t,
		step: stepMap.get(t.step) ?? 1
	}));

	const primaryStep = distinctKeptSteps.length + 1;
	const primary: AppliedTailor[] = dedupIncoming.map((t) => ({
		...(t.presetId ? { presetId: t.presetId } : {}),
		label: t.label,
		...(t.customInstruction ? { customInstruction: t.customInstruction } : {}),
		...(t.prompt ? { prompt: t.prompt } : {}),
		...(t.conflictGroup ? { conflictGroup: t.conflictGroup } : {}),
		step: primaryStep
	}));

	const all = [...normalizedKept, ...primary];
	const hasReplacedOrRemoved = replaced.length > 0 || removed.length > 0;
	const hasNewCustom = primary.some((t) => Boolean(t.customInstruction));
	const useCurrentDraft =
		Boolean(opts.isViewingTailoredVersion) && !reset && (!hasReplacedOrRemoved || hasNewCustom);

	return {
		kept: normalizedKept,
		primary,
		all,
		replaced,
		removed,
		hasReplacedOrRemoved,
		hasNewCustom,
		useCurrentDraft,
		label: formatRecipeLabel(all),
		tooltip: formatRecipeTooltip(all)
	};
}

export function formatRecipeLabel(tailors: readonly AppliedTailor[]): string {
	if (tailors.length === 0) return 'Original';
	const byStep = new Map<number, string[]>();
	for (const t of tailors) {
		const list = byStep.get(t.step) ?? [];
		list.push(t.label);
		byStep.set(t.step, list);
	}
	return [...byStep.entries()]
		.sort((a, b) => a[0] - b[0])
		.map(([, labels]) => labels.join(' + '))
		.join(' → ');
}

export function formatRecipeTooltip(tailors: readonly AppliedTailor[]): string {
	if (tailors.length === 0) return 'Original';
	const lines = [formatRecipeLabel(tailors)];
	const customs = tailors.filter((t) => t.customInstruction?.trim());
	for (const c of customs) {
		lines.push(`Custom: ${c.customInstruction!.trim()}`);
	}
	return lines.join('\n');
}

export function recipesEqual(a: readonly AppliedTailor[], b: readonly AppliedTailor[]): boolean {
	if (a.length !== b.length) return false;
	const keysA = new Set(a.map(tailorIdentityKey));
	if (keysA.size !== b.length) return false;
	return b.every((t) => keysA.has(tailorIdentityKey(t)));
}

export interface TailorInstructionItem {
	label: string;
	instruction: string;
}

export function buildTailorMessages(opts: {
	sourceContent: string;
	instruction?: string;
	kept?: readonly TailorInstructionItem[];
	primary?: readonly TailorInstructionItem[];
	currentDraft?: string;
	supersededLabels?: readonly string[];
	precedingUserPrompt?: string;
}): { role: 'system' | 'user'; content: string }[] {
	const kept = (opts.kept ?? []).filter((x) => x.instruction.trim());
	const primary = (opts.primary ?? []).filter((x) => x.instruction.trim());

	let instructionBlock: string;
	if (kept.length > 0 && primary.length > 0) {
		const primaryLines = primary.map((p) => `- [${p.label}]: ${p.instruction.trim()}`).join('\n');
		const keptLines = kept.map((k) => `- [${k.label}]: ${k.instruction.trim()}`).join('\n');
		instructionBlock =
			'Primary tailoring instruction(s) (HIGHEST PRIORITY — apply these now; if any minor tension arises with the preserved constraints below, these take precedence):\n' +
			primaryLines +
			'\n\nPreserved constraints from previous tailoring (MUST STILL BE STRICTLY FOLLOWED alongside the primary instruction above — do NOT undo or forget these):\n' +
			keptLines;
	} else {
		const equalList = primary.length > 0 ? primary : kept;
		if (equalList.length > 1) {
			const lines = equalList.map((item) => `- [${item.label}]: ${item.instruction.trim()}`).join('\n');
			instructionBlock =
				'Tailoring instructions (satisfy ALL of the following requirements equally — do not drop any requirement):\n' +
				lines;
		} else if (equalList.length === 1) {
			instructionBlock = `Tailoring instruction:\n${equalList[0].instruction.trim()}`;
		} else {
			instructionBlock = `Tailoring instruction:\n${(opts.instruction ?? '').trim()}`;
		}
	}

	const superseded = (opts.supersededLabels ?? []).filter(Boolean);
	const supersededNote =
		opts.currentDraft && superseded.length > 0
			? `\n\nSuperseded constraints removed by the user (do NOT carry these over from <current_version>): ${superseded.join(', ')}.`
			: '';

	const userParts: string[] = [];
	if (opts.precedingUserPrompt?.trim()) {
		userParts.push(
			`<context_user_prompt>\n${opts.precedingUserPrompt.trim().slice(0, 1500)}\n</context_user_prompt>`
		);
	}
	userParts.push(`<original_response>\n${opts.sourceContent}\n</original_response>`);
	if (opts.currentDraft?.trim() && opts.currentDraft !== opts.sourceContent) {
		userParts.push(`<current_version>\n${opts.currentDraft}\n</current_version>`);
	}

	return [
		{ role: 'system', content: `${TAILOR_SYSTEM_BASE}\n\n${instructionBlock}${supersededNote}` },
		{ role: 'user', content: userParts.join('\n\n') }
	];
}

// Mirror versions[activeVersion] onto top-level message fields, explicitly deleting
// stale reasoning/reasoningLevel/stats when absent on the target version.
export function applyActiveVersion(msg: Message): Message {
	if (!msg.versions || msg.versions.length === 0) return msg;
	const idx = Math.min(Math.max(msg.activeVersion ?? 0, 0), msg.versions.length - 1);
	const v = msg.versions[idx];
	msg.activeVersion = idx;
	msg.content = v.content;
	if (v.reasoning !== undefined) msg.reasoning = v.reasoning;
	else delete msg.reasoning;
	if (v.reasoningLevel !== undefined) msg.reasoningLevel = v.reasoningLevel;
	else delete msg.reasoningLevel;
	if (v.stats !== undefined) msg.stats = v.stats;
	else delete msg.stats;
	return msg;
}
