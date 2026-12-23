import { json } from '@sveltejs/kit';
import { loadConfig, saveConfig, stripApiKeys } from '#lib/config.js';
import { BUILT_IN_TAILOR_IDS, isTailorConflictGroup } from '#lib/tailors.js';
import { isThinkingVerbThemeId } from '#lib/thinking-verbs.js';
import type { AppConfig, ServerConfig, TailorPreset, ThinkingVerbThemeId } from '#lib/types.js';
import { getDataDir, isStorageAvailable } from '../../../server/storage.js';

function storageUnavailable() {
	return json(
		{ error: 'Configured data folder is unavailable', code: 'STORAGE_UNAVAILABLE', dataDir: getDataDir() },
		{ status: 503 }
	);
}

// Keys never cross the wire: GET strips them (the key is absent from the JSON),
// PUT inherits the stored key by server id, so the stripped round-trip can't
// wipe a key the client doesn't have.
export function GET() {
	if (!isStorageAvailable()) return storageUnavailable();
	return json(stripApiKeys(loadConfig()));
}

// Whole-config write: the client owns the servers list (add = append, delete =
// remove + fix activeServerId, select = set it, refresh = overwrite the
// record's models/modelContext/vision). Missing pieces fall back to the stored
// config, so a partial app-level patch can't wipe the server list or optional fields.
export async function PUT({ request }: { request: Request }) {
	if (!isStorageAvailable()) return storageUnavailable();
	const patch = (await request.json().catch(() => ({}))) as Partial<AppConfig>;
	const prev = loadConfig();
	const servers: ServerConfig[] = (Array.isArray(patch.servers) ? patch.servers : prev.servers).map((s) => {
		const stored = prev.servers.find((p) => p.id === s?.id);
		return {
			...s,
			// Key inheritance: the client sends '' (it never sees keys) — restore the stored one.
			apiKey: (typeof s.apiKey === 'string' && s.apiKey) || stored?.apiKey || ''
		};
	});

	let validatedTailors: TailorPreset[] | undefined = prev.customTailors;
	if (patch.customTailors !== undefined) {
		if (!Array.isArray(patch.customTailors)) {
			return json({ error: 'customTailors must be an array' }, { status: 400 });
		}
		if (patch.customTailors.length > 50) {
			return json({ error: 'customTailors may contain at most 50 items' }, { status: 400 });
		}
		const seen = new Set<string>();
		const normalized: TailorPreset[] = [];
		for (const item of patch.customTailors) {
			if (!item || typeof item !== 'object') {
				return json({ error: 'each custom tailor must be an object' }, { status: 400 });
			}
			const id = typeof item.id === 'string' ? item.id.trim() : '';
			const label = typeof item.label === 'string' ? item.label.trim() : '';
			const prompt = typeof item.prompt === 'string' ? item.prompt.trim() : '';
			if (!id) return json({ error: 'each custom tailor needs a non-empty id' }, { status: 400 });
			if (BUILT_IN_TAILOR_IDS.has(id)) {
				return json({ error: `custom tailor id "${id}" conflicts with a built-in preset` }, { status: 400 });
			}
			if (seen.has(id)) {
				return json({ error: `duplicate custom tailor id "${id}"` }, { status: 400 });
			}
			if (!label || label.length > 32) {
				return json({ error: 'custom tailor label must be 1–32 characters' }, { status: 400 });
			}
			if (!prompt || prompt.length > 2000) {
				return json({ error: 'custom tailor prompt must be 1–2000 characters' }, { status: 400 });
			}
			const rawConflict = (item as { conflictGroup?: unknown }).conflictGroup;
			if (rawConflict !== undefined && rawConflict !== '' && !isTailorConflictGroup(rawConflict)) {
				return json({ error: 'custom tailor conflictGroup must be "length", "format", or "tone"' }, { status: 400 });
			}
			const conflictGroup = isTailorConflictGroup(rawConflict) ? rawConflict : undefined;
			seen.add(id);
			normalized.push({ id, label, prompt, category: 'custom', ...(conflictGroup ? { conflictGroup } : {}) });
		}
		validatedTailors = normalized;
	}

	let validatedVerbThemes: ThinkingVerbThemeId[] | undefined = prev.thinkingVerbThemes;
	if (patch.thinkingVerbThemes !== undefined) {
		if (!Array.isArray(patch.thinkingVerbThemes)) {
			return json({ error: 'thinkingVerbThemes must be an array' }, { status: 400 });
		}
		const seen = new Set<ThinkingVerbThemeId>();
		const normalized: ThinkingVerbThemeId[] = [];
		for (const item of patch.thinkingVerbThemes) {
			if (!isThinkingVerbThemeId(item)) {
				return json({ error: `invalid thinkingVerbThemes entry "${String(item)}"` }, { status: 400 });
			}
			if (!seen.has(item)) {
				seen.add(item);
				normalized.push(item);
			}
		}
		if (normalized.length === 0) {
			return json({ error: 'thinkingVerbThemes must include at least one theme' }, { status: 400 });
		}
		validatedVerbThemes = normalized;
	}

	const sidebarWidth = patch.sidebarWidth !== undefined ? patch.sidebarWidth : prev.sidebarWidth;
	const composerHeight = patch.composerHeight !== undefined ? patch.composerHeight : prev.composerHeight;
	const contextReserve = patch.contextReserve !== undefined ? patch.contextReserve : prev.contextReserve;
	const threadWidth = patch.threadWidth !== undefined ? patch.threadWidth : prev.threadWidth;

	const next: AppConfig = {
		servers,
		activeServerId: patch.activeServerId === undefined ? (prev.activeServerId ?? null) : patch.activeServerId,
		accent: patch.accent !== undefined ? patch.accent : (prev.accent ?? ''),
		theme: patch.theme !== undefined ? patch.theme : (prev.theme ?? 'light'),
		...(threadWidth !== undefined ? { threadWidth } : {}),
		...(sidebarWidth !== undefined ? { sidebarWidth } : {}),
		...(composerHeight !== undefined ? { composerHeight } : {}),
		...(contextReserve !== undefined ? { contextReserve } : {}),
		...(validatedTailors !== undefined ? { customTailors: validatedTailors } : {}),
		...(validatedVerbThemes !== undefined ? { thinkingVerbThemes: validatedVerbThemes } : {})
	};
	for (const s of next.servers) {
		if (typeof s.id !== 'string' || !s.id.trim())
			return json({ error: 'each server needs a non-empty id' }, { status: 400 });
		if (typeof s.baseUrl !== 'string' || !s.baseUrl.trim())
			return json({ error: 'each server needs a non-empty baseUrl' }, { status: 400 });
	}
	if (new Set(next.servers.map((s) => s.id)).size !== next.servers.length)
		return json({ error: 'server ids must be unique' }, { status: 400 });
	if (next.activeServerId !== null && !next.servers.some((s) => s.id === next.activeServerId))
		return json({ error: 'activeServerId must be a server id or null' }, { status: 400 });
	if (next.theme !== 'light' && next.theme !== 'dark')
		return json({ error: 'theme must be "light" or "dark"' }, { status: 400 });
	if (next.threadWidth !== undefined && next.threadWidth !== 'narrow' && next.threadWidth !== 'fit' && next.threadWidth !== 'wide')
		return json({ error: 'threadWidth must be "narrow", "fit", or "wide"' }, { status: 400 });
	if (next.sidebarWidth !== undefined && (typeof next.sidebarWidth !== 'number' || next.sidebarWidth < 180 || next.sidebarWidth > 480))
		return json({ error: 'sidebarWidth must be a number between 180 and 480' }, { status: 400 });
	if (next.composerHeight !== undefined && (typeof next.composerHeight !== 'number' || next.composerHeight < 0))
		return json({ error: 'composerHeight must be a non-negative number' }, { status: 400 });
	if (next.contextReserve !== undefined && (typeof next.contextReserve !== 'number' || next.contextReserve < 0 || next.contextReserve > 0.9))
		return json({ error: 'contextReserve must be a number between 0 and 0.9' }, { status: 400 });
	saveConfig(next);
	return json(stripApiKeys(next));
}
