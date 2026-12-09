import type { Message, TailorPreset } from './types.js';

export const TAILOR_SYSTEM_BASE =
	'You are rewriting an existing assistant response according to a specific tailoring instruction.\n' +
	'Rules:\n' +
	'- Preserve all factual accuracy, technical correctness, URLs, and code blocks unless the instruction explicitly asks to simplify them.\n' +
	'- Output ONLY the rewritten response. Do not include any preamble ("Sure, here is..."), sign-off, meta-commentary, or wrapping quotes.\n' +
	'- If a <context_user_prompt> block is provided, use it ONLY to resolve ambiguous references; do NOT re-answer it from scratch.';

export const BUILT_IN_TAILORS: readonly TailorPreset[] = [
	// --- Length & Clarity ---
	{
		id: 'condense',
		label: 'Condense',
		description: 'Shorter and tighter without losing substance',
		category: 'length',
		builtIn: true,
		prompt:
			'Condense this response by roughly 40–60%. Cut filler, redundancy, throat-clearing, and repetition while preserving every essential fact, caveat, and actionable detail. Keep formatting clean and scannable.'
	},
	{
		id: 'expand',
		label: 'Expand',
		description: 'More depth, examples, and context',
		category: 'length',
		builtIn: true,
		prompt:
			'Expand and elaborate on this response. Add deeper explanations of why and how, include concrete examples or edge cases where helpful, and flesh out terse points while preserving the original structure and intent.'
	},
	{
		id: 'tldr',
		label: 'TL;DR',
		description: '1–3 sentence executive summary',
		category: 'length',
		builtIn: true,
		prompt:
			'Distill this entire response into a crisp 1–3 sentence TL;DR capturing only the bottom-line answer and the single most important takeaway. No headings or lists.'
	},
	{
		id: 'eli5',
		label: 'ELI5',
		description: 'Simple, jargon-free explanation with analogies',
		category: 'length',
		builtIn: true,
		prompt:
			'Explain this response like I am 5 years old. Replace technical jargon with plain everyday words, use concrete relatable analogies from daily life, keep sentences short and clear, and preserve the core truth without talking down to the reader.'
	},
	// --- Format ---
	{
		id: 'paragraph',
		label: 'Paragraph',
		description: 'Natural, flowing prose paragraphs',
		category: 'format',
		builtIn: true,
		prompt:
			'Reformat this response into natural, well-structured prose paragraphs with smooth logical transitions. Convert bullet points and numbered lists into flowing sentences (keep fenced code blocks intact if present).'
	},
	{
		id: 'bullet',
		label: 'Bullet',
		description: 'Scannable Markdown bullet points',
		category: 'format',
		builtIn: true,
		prompt:
			'Restructure this response into concise, scannable Markdown bullet points. Group related points logically, use short bold lead-ins where they improve clarity, and keep each bullet focused on one clear idea.'
	},
	{
		id: 'table',
		label: 'Table',
		description: 'Structured Markdown table',
		category: 'format',
		builtIn: true,
		prompt:
			'Reorganize the core information, comparisons, options, or steps in this response into a clean, well-aligned Markdown table with descriptive column headers and concise cell values. Include at most one brief intro sentence if needed.'
	},
	{
		id: 'action-items',
		label: 'Action Items',
		description: 'Concrete next-step checklist',
		category: 'format',
		builtIn: true,
		prompt:
			'Extract the concrete, actionable next steps from this response as a Markdown task checklist (`- [ ] ...`). Start each item with a clear action verb, order steps logically, and omit background fluff.'
	},
	// --- Tone & Voice ---
	{
		id: 'humanize',
		label: 'Humanize',
		description: 'Natural human voice with AI tells removed',
		category: 'tone',
		builtIn: true,
		prompt:
			'Rewrite this response so it reads as genuinely human-written rather than AI-generated:\n' +
			'- Cut AI vocabulary clichés (e.g., delve, tapestry, leverage, multifaceted, underscore, navigate, realm, foster, beacon, testament, pivotal, seamless, robust, landscape, paradigm, embark, game-changer, comprehensive).\n' +
			'- Eliminate formulaic AI structures: no "It\'s not just X — it\'s Y" contrasts, no robotic filler transitions ("Furthermore,", "Moreover,", "In addition,", "It is worth noting that", "In conclusion,"), and no neat three-part parallel lists everywhere.\n' +
			'- Stop overusing em dashes (—), semicolons, and colons before every clause; use plain periods, commas, and parentheses naturally.\n' +
			'- Vary sentence length and rhythm organically: mix crisp short sentences with longer natural ones, use active voice, and use natural contractions where appropriate.\n' +
			'- Sound direct, grounded, and specific — never sycophantic, over-hedged, or breathlessly enthusiastic.\n' +
			'- Keep all factual content, technical accuracy, links, and code blocks completely intact.'
	},
	{
		id: 'professional',
		label: 'Professional',
		description: 'Polished tone for emails or docs',
		category: 'tone',
		builtIn: true,
		prompt:
			'Rewrite this response in a clear, polished, confident professional tone suitable for a work email, stakeholder update, or formal document. Remove casual slang and filler while keeping it crisp and direct — not stiff or overly wordy.'
	},
	{
		id: 'casual',
		label: 'Casual',
		description: 'Relaxed tone for Slack or chat',
		category: 'tone',
		builtIn: true,
		prompt:
			'Rewrite this response in a warm, relaxed, conversational tone suitable for Slack, team chat, or a quick message to a colleague. Keep it natural, approachable, and concise without losing accuracy.'
	}
];

export function buildTailorMessages(opts: {
	sourceContent: string;
	instruction: string;
	precedingUserPrompt?: string;
}): { role: 'system' | 'user'; content: string }[] {
	const userParts: string[] = [];
	if (opts.precedingUserPrompt?.trim()) {
		userParts.push(
			`<context_user_prompt>\n${opts.precedingUserPrompt.trim().slice(0, 1500)}\n</context_user_prompt>`
		);
	}
	userParts.push(`<assistant_response>\n${opts.sourceContent}\n</assistant_response>`);
	return [
		{ role: 'system', content: `${TAILOR_SYSTEM_BASE}\n\nTailoring instruction:\n${opts.instruction.trim()}` },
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
