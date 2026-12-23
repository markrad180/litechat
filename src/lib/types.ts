export type Role = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCall {
	id: string;
	name: string;
	arguments: string; // raw JSON string, as streamed by the model
}

// 'none' is wire-only: a probed reasoning_effort value that disables thinking,
// sent when the user picks 'off' — never a picker option.
export type ReasoningLevel = 'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'none';

export interface TurnStats {
	prompt: number; // prefill tokens (summed across tool rounds)
	completion: number; // decode tokens
	wallMs: number; // user hit send → turn complete
}

// OpenAI wire shape, verbatim — image content rides the model's vision support.
// Wire-only: persisted content is always a string; image blocks are rebuilt per
// turn onto the user message that carried the attachment (agent.ts).
export type ContentBlock =
	| { type: 'text'; text: string }
	| { type: 'image_url'; image_url: { url: string } }; // data: URI

export interface AttachmentMeta {
	id: string; // uuid; also the disk filename stem
	name: string; // original filename
	size: number; // bytes on disk
	mime: string; // browser-provided; informational
	isImage: boolean;
	state: 'ready' | 'error';
	error?: string; // user-facing reason, shown verbatim in the chip
	createdAt: number;
}

export type TailorCategory = 'length' | 'format' | 'tone' | 'style' | 'custom';
export type TailorConflictGroup = 'length' | 'format' | 'tone';

export interface TailorPreset {
	id: string; // built-in slug (e.g. 'humanize') or uuid for custom presets
	label: string; // trimmed, 1..32 chars
	description?: string; // short UI hint
	category?: TailorCategory;
	conflictGroup?: TailorConflictGroup; // mutually exclusive axis; undefined = freely stackable
	prompt: string; // trimmed, 1..2000 chars
	builtIn?: boolean;
}

export interface AppliedTailor {
	presetId?: string; // set for built-in or saved custom preset
	label: string; // display label (preset label, or 'Custom' for one-off)
	customInstruction?: string; // raw one-off custom text
	prompt?: string; // snapshot of resolved instruction (resilient if a custom preset is edited/deleted later)
	conflictGroup?: TailorConflictGroup;
	step: number; // 1-based daisy-chain turn; simultaneous selections share the same step
}

export interface TailorSubmitOptions {
	presetIds: string[];
	customInstruction?: string;
	keepTailors: AppliedTailor[];
	reset: boolean;
	label: string;
	resolvedTailors: AppliedTailor[];
	parentVersion: number;
}

export interface MessageVersion {
	content: string;
	label: string; // 'Original', preset label, 'Expand + Bullet', 'Bullet → Expand', etc.
	presetId?: string; // single-preset shorthand (backward compatible)
	customInstruction?: string; // one-off custom text (for hover tooltip & legacy compatibility)
	tailors?: AppliedTailor[]; // full active tailor stack for this version (absent on Original)
	parentVersion?: number; // index of version this was tailored from (0 = Original)
	model?: string;
	reasoning?: string;
	reasoningLevel?: ReasoningLevel;
	stats?: TurnStats;
	createdAt: number;
}

export interface Message {
	role: Role;
	// string everywhere persisted; ContentBlock[] is wire-only (images on the sending turn).
	content: string | ContentBlock[];
	name?: string; // tool name, when role === 'tool'
	tool_call_id?: string; // links a tool result to its assistant tool_call
	tool_calls?: ToolCall[];
	attachmentIds?: string[]; // attachments the model saw when this user message was sent
	reasoning?: string; // display-only thinking; never sent upstream (toWire strips it)
	reasoningLevel?: ReasoningLevel; // display-only: which level produced the thinking
	stats?: TurnStats; // display-only per-turn performance
	versions?: MessageVersion[]; // present only after first tailor; index 0 is ALWAYS Original
	activeVersion?: number; // index into versions[]; top-level content/reasoning/reasoningLevel/stats ALWAYS mirror versions[activeVersion]
}

// Client-side composer chip state: a file from picker/drag before (or during) the
// upload round-trip. key is a client uuid; meta appears once the server accepts it.
export interface PendingAttachment {
	key: string;
	name: string;
	size: number;
	status: 'uploading' | 'ready' | 'error';
	error?: string;
	isImage: boolean;
	meta?: AttachmentMeta;
}

export interface Folder {
	id: string; // uuid
	name: string; // trimmed, 1..80 chars
	parentId: string | null; // null = top-level (depth 1); max depth 3
	collapsed?: boolean; // default false
	createdAt: number;
	updatedAt: number;
}

export interface Conversation {
	id: string;
	title: string;
	createdAt: number;
	updatedAt: number;
	model?: string; // the model the chat is currently on (picker's last pick)
	lastModel?: string; // the model that generated the most recent assistant turn
	messages: Message[];
	attachments?: AttachmentMeta[]; // per-conversation; stuffed into context every turn
	webTools?: boolean; // web_search + web_fetch on/off; calculator is always available
	reasoning?: ReasoningLevel;
	folderId?: string | null; // null/undefined = unfiled root
	pinned?: boolean; // default false
	starred?: boolean; // default false
}

export interface ConversationMeta {
	id: string;
	title: string;
	updatedAt: number;
	model?: string;
	folderId?: string | null;
	pinned?: boolean;
	starred?: boolean;
}

export interface SearchHit {
	id: string;
	title: string;
	updatedAt: number;
	folderId?: string | null;
	folderPath?: string; // e.g. "Work / Q4"
	pinned?: boolean;
	starred?: boolean;
	matchType: 'title' | 'message';
	messageIndex?: number; // exact index in Conversation.messages (best match)
	matchingMessageIndices?: number[]; // all matching message indices in chronological order
	matchCount?: number; // total number of matching messages in this conversation
	snippet?: string; // ~120-char excerpt centered around best phrase/cluster match
	matchedAttachment?: string; // attachment filename when matched via attachment
	matchedTerms: string[]; // lowercased unique matched terms for safe client highlighting
	matchedPhrases?: string[]; // matched contiguous phrases for prioritized highlighting & jump scroll
	prefixTerms?: string[]; // terms matched as prefixes (word-start boundary only; others require whole word)
	fuzzy?: boolean; // true when hit came from typo-tolerant / relaxed fallback
	broad?: boolean; // true when hit relied on compound-suffix expansion
}

// One LLM server. Capability records are per-server: the same model id on two
// servers is probed and stored independently.
export interface ServerConfig {
	id: string; // uuid, generated once at add time; stable thereafter
	name: string; // tile label; falls back to the host of baseUrl
	baseUrl: string;
	apiKey: string; // '' = none
	models: string[]; // last successful /models fetch; offline picker cache
	contextWindow?: number; // whole-model ceiling (e.g. max_model_len); used when modelContext lacks the active model
	modelContext?: Record<string, number>; // per-model ceilings detected from /models
	vision?: Record<string, boolean>; // per-model vision from /models metadata + observed turns (never a probe); missing = unknown → optimistic
	reasoning?: Record<string, ReasoningLevel[]>; // per-model accepted efforts from the probe; [] = none; missing = unprobed
	lastModel?: string; // last model chosen in the picker for this server; restored on load
}

export type ThreadWidth = 'narrow' | 'fit' | 'wide';

export type ThinkingVerbThemeId =
	| 'culinary'
	| 'science'
	| 'craft'
	| 'exploration'
	| 'whimsical'
	| 'nature'
	| 'tech'
	| 'magic'
	| 'scifi'
	| 'games';

export interface AppConfig {
	servers: ServerConfig[];
	activeServerId: string | null; // null = unconfigured (drives the server flow)
	accent?: string; // '' = unset (fall back to the CSS default)
	theme?: 'light' | 'dark'; // missing = light
	threadWidth?: ThreadWidth; // missing = 'fit'
	sidebarWidth?: number; // px, 180..480; missing = default 260
	composerHeight?: number; // px; 0/missing = auto-grow
	contextReserve?: number; // fraction of the context window reserved for output, 0..1 (default 0.11); universal, not per-server
	customTailors?: TailorPreset[];
	thinkingVerbThemes?: ThinkingVerbThemeId[]; // missing = all themes enabled
}

export interface StorageInfo {
	dataDir: string;
	defaultDir: string;
	isCustom: boolean;
	available: boolean; // false when custom dataDir does not exist / is unmounted
	envOverride: boolean; // true if LITECHAT_DATA_ROOT / LITECHAT_CONFIG / LITECHAT_DATA_DIR is controlling paths
	pickerSupported: boolean;
	stats: {
		conversationCount: number;
		folderCount: number;
	};
}

export interface StorageInspectResult {
	resolvedPath: string;
	valid: boolean;
	reason?: string; // user-facing explanation when valid === false
	sameAsCurrent: boolean;
	nestedConflict: boolean;
	exists: boolean;
	canCreate: boolean;
	writable: boolean;
	existing: {
		hasConfig: boolean;
		hasFolders: boolean;
		conversationCount: number;
	};
}

// Re-derivable per-model data (from /models + on-demand probes). Persisted in a
// separate, disposable file so an upgrade can wipe it (stale capabilities) without
// touching the user's servers/settings. The in-memory ServerConfig still carries
// these fields merged in — only the persistence layer splits/merges them.
export interface ModelCacheEntry {
	models?: string[];
	modelContext?: Record<string, number>;
	vision?: Record<string, boolean>;
	reasoning?: Record<string, ReasoningLevel[]>;
}

export interface ModelCacheFile {
	epoch: number; // bumped in code when the probing logic changes; a stale epoch wipes the cache on load
	byServer: Record<string, ModelCacheEntry>;
}
