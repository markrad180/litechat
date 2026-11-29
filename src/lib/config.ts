import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AppConfig, ModelCacheEntry, ModelCacheFile, ReasoningLevel, ServerConfig } from '#lib/types.js';

// Run from the project root: `npm run dev` or `node build`. LITECHAT_CONFIG
// overrides the path so tests point at a scratch file, never the user's config.
const CONFIG_PATH = process.env.LITECHAT_CONFIG ?? path.join(process.cwd(), 'data', 'config.json');
const LEGACY_PATH = path.join(process.cwd(), 'config.json');

// Bumped when the probing/capability logic changes in a way that invalidates cached
// results. A model-cache file carrying an older epoch is wiped on load (stale
// capabilities reset) while the main config — the user's servers and settings — is
// preserved. This is how an upgrade clears a user's stale model cache for them.
const CURRENT_MODEL_EPOCH = 1;

// Per-server fields that are re-derivable (from /models + on-demand probes) and live in
// the disposable model-cache file, not the main config.
const MODEL_CACHE_FIELDS = ['models', 'modelContext', 'vision', 'reasoning'] as const;

function cachePathOf(configPath: string): string {
	return configPath.replace(/\.json$/, '.model-cache.json');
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

// Read the model-cache file. A missing file, a corrupt file, or a stale epoch is a
// wipe (empty) — `dirty` signals the on-disk cache needs (re)writing.
function loadModelCacheFile(
	cachePath: string
): { byServer: ModelCacheFile['byServer']; dirty: boolean } {
	if (!existsSync(cachePath)) return { byServer: {}, dirty: true };
	let file: ModelCacheFile;
	try {
		file = JSON.parse(readFileSync(cachePath, 'utf8')) as ModelCacheFile;
	} catch {
		return { byServer: {}, dirty: true };
	}
	if (file.epoch !== CURRENT_MODEL_EPOCH) return { byServer: {}, dirty: true }; // stale → wipe
	return { byServer: file.byServer ?? {}, dirty: false };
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

export function loadConfig(configPath = CONFIG_PATH, legacyPath = LEGACY_PATH): AppConfig {
	const cachePath = cachePathOf(configPath);
	if (existsSync(configPath)) {
		let raw: unknown;
		try {
			raw = JSON.parse(readFileSync(configPath, 'utf8'));
		} catch (e) {
			throw new Error(
				`Cannot read ${configPath} (${e instanceof Error ? e.message : e}) — delete the file to reset`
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
			const servers = rawServers.map(({ contextReserve: _contextReserve, ...s }) => {
				const rec = s as unknown as Record<string, unknown>;
				for (const k of MODEL_CACHE_FIELDS)
					if (k in rec) {
						delete rec[k];
						strippedAny = true;
					}
				return s;
			});
			const cache = loadModelCacheFile(cachePath);
			const cfg: AppConfig = {
				// `models` is required on ServerConfig (seedModel indexes it); a wiped/
				// empty cache must still yield an array, never undefined.
				servers: servers.map((s) => {
					const entry = cache.byServer[s.id] ?? {};
					return { ...s, ...entry, models: entry.models ?? [] };
				}),
				activeServerId: typeof rec.activeServerId === 'string' ? rec.activeServerId : null,
				accent: typeof rec.accent === 'string' ? rec.accent : '',
				theme: rec.theme === 'dark' ? 'dark' : 'light',
				...(typeof rec.sidebarWidth === 'number' ? { sidebarWidth: rec.sidebarWidth } : {}),
				...(typeof rec.composerHeight === 'number' ? { composerHeight: rec.composerHeight } : {}),
				...(reserve !== undefined ? { contextReserve: reserve } : {})
			};
			// Persist the split once — legacy inline fields stripped and/or the cache was
			// missing/stale (wiped). Steady state (nothing stripped, cache fresh) is read-only.
			if (strippedAny || cache.dirty) saveConfig(cfg, configPath);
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

export function saveConfig(cfg: AppConfig, configPath = CONFIG_PATH): void {
	mkdirSync(path.dirname(configPath), { recursive: true });
	// Main config: identity/settings only — the re-derivable model-cache fields are split
	// out so an upgrade can wipe them without touching the user's servers and settings.
	const main: Record<string, unknown> = {
		...cfg,
		servers: cfg.servers.map((s) => {
			const out = { ...s } as unknown as Record<string, unknown>;
			for (const k of MODEL_CACHE_FIELDS) delete out[k];
			return out;
		})
	};
	writeFileSync(configPath, JSON.stringify(main, null, '\t'));
	// Model cache: the re-derivable per-model data, stamped with the current epoch.
	const cache: ModelCacheFile = {
		epoch: CURRENT_MODEL_EPOCH,
		byServer: Object.fromEntries(cfg.servers.map((s) => [s.id, modelCacheOf(s)]))
	};
	writeFileSync(cachePathOf(configPath), JSON.stringify(cache, null, '\t'));
}
