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
}

export interface ConversationMeta {
	id: string;
	title: string;
	updatedAt: number;
	model?: string;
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

export interface AppConfig {
	servers: ServerConfig[];
	activeServerId: string | null; // null = unconfigured (drives the server flow)
	accent?: string; // '' = unset (fall back to the CSS default)
	theme?: 'light' | 'dark'; // missing = light
	sidebarWidth?: number; // px, 180..480; missing = default 260
	composerHeight?: number; // px; 0/missing = auto-grow
	contextReserve?: number; // fraction of the context window reserved for output, 0..1 (default 0.11); universal, not per-server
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
