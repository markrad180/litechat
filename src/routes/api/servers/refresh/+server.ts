import { json } from '@sveltejs/kit';
import { activeServer, loadConfig, saveConfig, stripApiKeys } from '#lib/config.js';
import { parseModels } from '#lib/models.js';
import type { ServerConfig } from '#lib/types.js';
import { getDataDir, isStorageAvailable } from '../../../../server/storage.js';

// Refresh a configured server's live /models list (defaults to the active server)
// and persist the updated model cache on disk.
// - Re-reads config after the network round-trip so concurrent settings/model writes
//   are never clobbered and a server deleted mid-flight is never resurrected.
// - Merges vision with existing entries winning (observed turn outcomes survive).
// - Returns 200 { refreshed: false, error } when the upstream server is unreachable
//   so background refreshes fail silently without browser console errors.
export async function POST({ request }: { request: Request }) {
	if (!isStorageAvailable()) {
		return json(
			{ error: 'Configured data folder is unavailable', code: 'STORAGE_UNAVAILABLE', dataDir: getDataDir() },
			{ status: 503 }
		);
	}

	const body = (await request.json().catch(() => ({}))) as { serverId?: string };
	const serverId = typeof body.serverId === 'string' ? body.serverId.trim() : '';
	const startDataDir = getDataDir();
	const cfg = loadConfig();
	const target: ServerConfig | null = serverId
		? (cfg.servers.find((s) => s.id === serverId) ?? null)
		: activeServer(cfg);

	if (!target) {
		return json({ error: 'Server not found' }, { status: 404 });
	}

	const base = target.baseUrl.replace(/\/+$/, '');
	let parsed: { ids: string[]; context: Record<string, number>; vision: Record<string, boolean> };
	try {
		const res = await fetch(`${base}/models`, {
			headers: target.apiKey ? { authorization: `Bearer ${target.apiKey}` } : {},
			signal: AbortSignal.timeout(10_000)
		});
		if (!res.ok) {
			return json({ refreshed: false, error: `Server returned HTTP ${res.status}` });
		}
		const payload: unknown = await res.json();
		if (
			typeof payload !== 'object' ||
			payload === null ||
			!Array.isArray((payload as { data?: unknown }).data)
		) {
			return json({ refreshed: false, error: 'Server returned an invalid /models response' });
		}
		parsed = parseModels(payload);
	} catch (e) {
		return json({ refreshed: false, error: e instanceof Error ? e.message : String(e) });
	}

	// Guard against storage folder switch or server deletion/edit while the fetch was in flight.
	if (!isStorageAvailable() || getDataDir() !== startDataDir) {
		return json({ refreshed: false, stale: true });
	}

	const freshCfg = loadConfig();
	const freshSrv = freshCfg.servers.find((s) => s.id === target.id);
	if (!freshSrv || freshSrv.baseUrl !== target.baseUrl) {
		return json({ refreshed: false, stale: true });
	}

	const nextModels = parsed.ids;
	const nextModelContext = parsed.context;
	const nextVision: Record<string, boolean> = {
		...parsed.vision,
		...(freshSrv.vision ?? {})
	};

	const changed =
		JSON.stringify(freshSrv.models) !== JSON.stringify(nextModels) ||
		JSON.stringify(freshSrv.modelContext ?? {}) !== JSON.stringify(nextModelContext) ||
		JSON.stringify(freshSrv.vision ?? {}) !== JSON.stringify(nextVision);

	const updatedSrv: ServerConfig = {
		...freshSrv,
		models: nextModels,
		modelContext: nextModelContext,
		vision: nextVision
	};
	const updatedCfg = {
		...freshCfg,
		servers: freshCfg.servers.map((s) => (s.id === target.id ? updatedSrv : s))
	};

	if (changed) {
		saveConfig(updatedCfg);
	}

	const stripped = stripApiKeys(updatedCfg);
	const strippedSrv = stripped.servers.find((s) => s.id === target.id)!;
	return json({ refreshed: true, server: strippedSrv, config: stripped });
}
