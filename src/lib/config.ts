import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isTailorConflictGroup } from './tailors.js';
import { normalizeThinkingVerbThemes } from './thinking-verbs.js';
import type {
	AppConfig,
	ModelCacheEntry,
	ModelCacheFile,
	ReasoningLevel,
	ServerConfig,
	TailorPreset
} from '#lib/types.js';
import {
	getConfigPath,
	getDataDir,
	getLitechatHome,
	getModelCachePath,
	loadApiKeys,
	saveApiKeys,
	writeJsonAtomicSync
} from '../server/storage.js';

// Run from the project root: `npm run dev` or `node build`. LITECHAT_CONFIG
// overrides the path so tests point at a scratch file, never the user's config.
const LEGACY_PATH = path.join(process.cwd(), 'config.json');

// Bumped when the probing/capability logic changes in a way that invalidates cached
// results. A model-cache file carrying an older epoch is wiped on load (stale
// capabilities reset) while the main config — the user's servers and settings — is
// preserved. This is how an upgrade clears a user's stale model cache for them.
const CURRENT_MODEL_EPOCH = 1;

// Per-server fields that are re-derivable (from /models + on-demand probes) and live in
// the disposable model-cache file, not the main config.
const MODEL_CACHE_FIELDS = ['models', 'modelContext', 'vision', 'reasoning'] as const;

function normalizeCustomTailors(raw: unknown): TailorPreset[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const seen = new Set<string>();
	const out: TailorPreset[] = [];
	for (const item of raw) {
		if (!item || typeof item !== 'object') continue;
		const rec = item as Record<string, unknown>;
		const id = typeof rec.id === 'string' ? rec.id.trim() : '';
		const label = typeof rec.label === 'string' ? rec.label.trim() : '';
		const prompt = typeof rec.prompt === 'string' ? rec.prompt.trim() : '';
		if (!id || !label || !prompt || label.length > 32 || prompt.length > 2000 || seen.has(id)) continue;
		const conflictGroup = isTailorConflictGroup(rec.conflictGroup) ? rec.conflictGroup : undefined;
		seen.add(id);
		out.push({ id, label, prompt, category: 'custom', ...(conflictGroup ? { conflictGroup } : {}) });
		if (out.length >= 50) break;
	}
	return out;
}

export const defaultConfig: AppConfig = {
	servers: [],
	activeServerId: null,
	accent: '',
	theme: 'light'
};

// v2 single-endpoint shape — recognized by a top-level baseUrl string.
interface LegacySingle {
	name?: string;
	baseUrl?: string;
	apiKey?: string;
	models?: string[];
	accent?: string;
	contextWindow?: number;
	contextReserve?: number;
	modelContext?: Record<string, number>;
	vision?: Record<string, boolean>;
	reasoning?: Record<string, ReasoningLevel[]>;
	theme?: 'light' | 'dark';
	sidebarWidth?: number;
	composerHeight?: number;
}

function hostOf(baseUrl: string): string {
	try {
		return new URL(baseUrl).host;
	} catch {
		return '';
	}
}

// v2 → v3: wrap the single endpoint in servers[]. The uuid is generated once and
// persisted, so a migrated file is never re-migrated (the Array.isArray(raw.servers)
// guard in loadConfig is the idempotency check). An unconfigured seed (empty
// baseUrl) migrates to zero servers.
function toServers(legacy: LegacySingle): AppConfig {
	const baseUrl = (typeof legacy.baseUrl === 'string' && legacy.baseUrl.trim()) || '';
	const server: ServerConfig | null = baseUrl
		? {
				id: randomUUID(),
				name: legacy.name?.trim() || hostOf(baseUrl) || 'Server',
				baseUrl,
				apiKey: legacy.apiKey ?? '',
				models: Array.isArray(legacy.models) ? legacy.models : [],
				...(legacy.modelContext ? { modelContext: legacy.modelContext } : {}),
				...(legacy.vision ? { vision: legacy.vision } : {}),
				...(legacy.reasoning ? { reasoning: legacy.reasoning } : {}),
				...(legacy.contextWindow !== undefined ? { contextWindow: legacy.contextWindow } : {})
			}
		: null;
	return {
		servers: server ? [server] : [],
		activeServerId: server ? server.id : null,
		accent: legacy.accent ?? '',
		theme: legacy.theme ?? 'light',
		// Reserve is universal (app-level), not per-server.
		...(legacy.contextReserve !== undefined ? { contextReserve: legacy.contextReserve } : {}),
		...(legacy.sidebarWidth !== undefined ? { sidebarWidth: legacy.sidebarWidth } : {}),
		...(legacy.composerHeight !== undefined ? { composerHeight: legacy.composerHeight } : {})
	};
}

interface LegacyEndpoint {
	id?: string;
	name?: string;
	baseUrl?: string;
	apiKey?: string;
	models?: string[];
}

// v1 → v2: pick the default endpoint out of the old repo-root config.json.
function v1ToSingle(legacy: { endpoints?: LegacyEndpoint[]; defaultEndpoint?: string }): LegacySingle {
	const pick = legacy.endpoints?.find((e) => e.id === legacy.defaultEndpoint) ?? legacy.endpoints?.[0];
	return {
		name: pick?.name ?? '',
		baseUrl: pick?.baseUrl ?? '',
		apiKey: pick?.apiKey ?? '',
		models: pick?.models ?? []
	};
}

export function activeServer(cfg: AppConfig): ServerConfig | null {
	return cfg.servers.find((s) => s.id === cfg.activeServerId) ?? null;
}

export function stripApiKeys(cfg: AppConfig): AppConfig {
	return { ...cfg, servers: cfg.servers.map(({ apiKey: _apiKey, ...rest }) => rest as ServerConfig) };
}

// Read the model-cache file. A missing file, a corrupt file, or a stale epoch is a
// wipe (empty) — `dirty` signals the on-disk cache needs (re)writing.
function loadModelCacheFile(
	cachePath: string
): { byServer: ModelCacheFile['byServer']; dirty: boolean } {
	let sourcePath = cachePath;
	let migrated = false;
	if (!existsSync(cachePath)) {
		const localCache = path.join(getLitechatHome(), 'model-cache.json');
		if (path.resolve(cachePath) === path.resolve(localCache)) {
			const legacyCache = path.join(getDataDir(), 'config.model-cache.json');
			if (existsSync(legacyCache)) {
				sourcePath = legacyCache;
				migrated = true;
			} else {
				return { byServer: {}, dirty: true };
			}
		} else {
			return { byServer: {}, dirty: true };
		}
	}
	let file: ModelCacheFile;
	try {
		file = JSON.parse(readFileSync(sourcePath, 'utf8')) as ModelCacheFile;
	} catch {
		return { byServer: {}, dirty: true };
	}
	if (file.epoch !== CURRENT_MODEL_EPOCH) return { byServer: {}, dirty: true }; // stale → wipe
	return { byServer: file.byServer ?? {}, dirty: migrated };
}

// Pull the re-derivable fields off a server into a cache entry.
function modelCacheOf(s: ServerConfig): ModelCacheEntry {
	const out: ModelCacheEntry = {};
	const rec = s as unknown as Record<string, unknown>;
	for (const k of MODEL_CACHE_FIELDS) {
		const v = rec[k];
		if (v !== undefined) (out as Record<string, unknown>)[k] = v;
	}
	return out;
}

export function loadConfig(configPath?: string, legacyPath = LEGACY_PATH): AppConfig {
	const resolvedConfigPath = configPath ?? getConfigPath();
	const cachePath = getModelCachePath(configPath);
	if (existsSync(resolvedConfigPath)) {
		let raw: unknown;
		try {
			raw = JSON.parse(readFileSync(resolvedConfigPath, 'utf8'));
		} catch (e) {
			throw new Error(
				`Cannot read ${resolvedConfigPath} (${e instanceof Error ? e.message : e}) — delete the file to reset`
			);
		}
		const rec = (raw ?? {}) as Record<string, unknown>;
		if (Array.isArray(rec.servers)) {
			// v3 — normalize. Servers may still carry inline cache fields from a
			// pre-split (legacy) file; drop them here, since the model-cache file is now
			// the source of truth for re-derivable data (and a stale-epoch cache is wiped).
			const rawServers = rec.servers as (ServerConfig & { contextReserve?: number })[];
			const reserve =
				typeof rec.contextReserve === 'number'
					? rec.contextReserve
					: rawServers.find((s) => typeof s.contextReserve === 'number')?.contextReserve;
			let strippedAny = false;
			let migratedSecrets = false;
			const storedKeys = loadApiKeys(configPath);
			const servers = rawServers.map(({ contextReserve: _contextReserve, ...s }) => {
				const rec = s as unknown as Record<string, unknown>;
				for (const k of MODEL_CACHE_FIELDS)
					if (k in rec) {
						delete rec[k];
						strippedAny = true;
					}
				if ('apiKey' in rec) {
					if (typeof rec.apiKey === 'string' && rec.apiKey) {
						storedKeys[s.id] = rec.apiKey;
						migratedSecrets = true;
					} else {
						// Strip empty legacy plaintext apiKey field too
						migratedSecrets = true;
					}
					delete rec.apiKey;
				}
				return s;
			});
			const cache = loadModelCacheFile(cachePath);
			const customTailors = normalizeCustomTailors(rec.customTailors);
			const thinkingVerbThemes = normalizeThinkingVerbThemes(rec.thinkingVerbThemes);
			const cfg: AppConfig = {
				// `models` is required on ServerConfig (seedModel indexes it); a wiped/
				// empty cache must still yield an array, never undefined.
				servers: servers.map((s) => {
					const entry = cache.byServer[s.id] ?? {};
					return { ...s, ...entry, apiKey: storedKeys[s.id] ?? '', models: entry.models ?? [] };
				}),
				activeServerId: typeof rec.activeServerId === 'string' ? rec.activeServerId : null,
				accent: typeof rec.accent === 'string' ? rec.accent : '',
				theme: rec.theme === 'dark' ? 'dark' : 'light',
				...(rec.threadWidth === 'narrow' || rec.threadWidth === 'fit' || rec.threadWidth === 'wide'
					? { threadWidth: rec.threadWidth }
					: {}),
				...(typeof rec.sidebarWidth === 'number' ? { sidebarWidth: rec.sidebarWidth } : {}),
				...(typeof rec.composerHeight === 'number' ? { composerHeight: rec.composerHeight } : {}),
				...(reserve !== undefined ? { contextReserve: reserve } : {}),
				...(customTailors !== undefined ? { customTailors } : {}),
				...(thinkingVerbThemes !== undefined ? { thinkingVerbThemes } : {})
			};
			// Persist the split once — legacy inline fields/plaintext keys stripped and/or cache missing/stale.
			if (strippedAny || migratedSecrets || cache.dirty) saveConfig(cfg, configPath);
			return cfg;
		}
		// v2 single-endpoint → wrap, persist the migrated shape, return it.
		const migrated = toServers(rec as LegacySingle);
		saveConfig(migrated, configPath);
		return migrated;
	}
	// v1 upgrade: one-time migration from the old repo-root config.json.
	// Code never deletes the user's file — it just stops reading it once migrated.
	if (existsSync(legacyPath)) {
		try {
			const migrated = toServers(v1ToSingle(JSON.parse(readFileSync(legacyPath, 'utf8'))));
			saveConfig(migrated, configPath);
			return migrated;
		} catch {
			// corrupt legacy file — fall through to a fresh seed (onboarding repairs)
		}
	}
	const seed = { ...defaultConfig };
	saveConfig(seed, configPath);
	return seed;
}

export function saveConfig(cfg: AppConfig, configPath?: string): void {
	const resolvedConfigPath = configPath ?? getConfigPath();
	const cachePath = getModelCachePath(configPath);
	// Main config: identity/settings only — re-derivable model-cache fields AND
	// API keys are split out (keys are encrypted locally in secrets.enc, never plaintext in config.json).
	const keys: Record<string, string> = {};
	const main: Record<string, unknown> = {
		...cfg,
		servers: cfg.servers.map((s) => {
			if (s.apiKey) keys[s.id] = s.apiKey;
			const out = { ...s } as unknown as Record<string, unknown>;
			for (const k of MODEL_CACHE_FIELDS) delete out[k];
			delete out.apiKey;
			return out;
		})
	};
	writeJsonAtomicSync(resolvedConfigPath, main);
	saveApiKeys(keys, configPath);
	// Model cache: the re-derivable per-model data, stamped with the current epoch.
	const cache: ModelCacheFile = {
		epoch: CURRENT_MODEL_EPOCH,
		byServer: Object.fromEntries(cfg.servers.map((s) => [s.id, modelCacheOf(s)]))
	};
	writeJsonAtomicSync(cachePath, cache);
}
