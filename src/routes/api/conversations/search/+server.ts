import { json } from '@sveltejs/kit';
import { searchConversations } from '../../../../server/search.js';
import { getDataDir, isStorageAvailable } from '../../../../server/storage.js';

export async function GET({ url }: { url: URL }) {
	if (!isStorageAvailable()) {
		return json(
			{ error: 'Configured data folder is unavailable', code: 'STORAGE_UNAVAILABLE', dataDir: getDataDir() },
			{ status: 503 }
		);
	}
	const q = url.searchParams.get('q') ?? '';
	const starred = url.searchParams.get('starred') === 'true';
	const rawLimit = Number(url.searchParams.get('limit') ?? '50');
	const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.floor(rawLimit), 1), 100) : 50;
	return json(await searchConversations({ query: q, starred, limit }));
}
