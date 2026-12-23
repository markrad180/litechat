import { json } from '@sveltejs/kit';
import type { FromFilter, HasFilter } from '#lib/search-filters.js';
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
	const folder = url.searchParams.get('folder') ?? undefined;
	const rawHas = url.searchParams.get('has');
	const has: HasFilter | undefined =
		rawHas === 'file' || rawHas === 'image' || rawHas === 'attachment' ? rawHas : undefined;
	const rawFrom = url.searchParams.get('from');
	const from: FromFilter | undefined =
		rawFrom === 'user' || rawFrom === 'assistant' ? rawFrom : undefined;
	const inTitle = url.searchParams.get('in') === 'title';
	const rawLimit = Number(url.searchParams.get('limit') ?? '50');
	const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.floor(rawLimit), 1), 100) : 50;
	return json(await searchConversations({ query: q, starred, folder, has, from, inTitle, limit }));
}
