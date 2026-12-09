import { json } from '@sveltejs/kit';
import { loadConfig, stripApiKeys } from '#lib/config.js';
import { isStorageAvailable, StorageError, switchStorage, type StorageSwitchMode } from '../../../../server/storage.js';

const VALID_MODES = new Set<StorageSwitchMode>(['use-existing', 'copy', 'move', 'fresh', 'reset']);

export async function POST({ request }: { request: Request }) {
	const body = (await request.json().catch(() => null)) as { path?: unknown; mode?: unknown } | null;
	if (!body || typeof body.mode !== 'string' || !VALID_MODES.has(body.mode as StorageSwitchMode)) {
		return json({ error: 'Invalid switch mode' }, { status: 400 });
	}
	try {
		const { storage } = switchStorage({
			path: typeof body.path === 'string' ? body.path : undefined,
			mode: body.mode as StorageSwitchMode
		});
		const config = isStorageAvailable() ? stripApiKeys(loadConfig()) : null;
		return json({ storage, config });
	} catch (e) {
		if (e instanceof StorageError) {
			return json({ error: e.message }, { status: e.status });
		}
		return json({ error: e instanceof Error ? e.message : 'Storage switch failed' }, { status: 500 });
	}
}
