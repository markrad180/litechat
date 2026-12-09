import { json } from '@sveltejs/kit';
import { clearStorageData, StorageError } from '../../../../server/storage.js';

export function POST() {
	try {
		return json(clearStorageData());
	} catch (e) {
		if (e instanceof StorageError) {
			return json({ error: e.message }, { status: e.status });
		}
		return json({ error: e instanceof Error ? e.message : 'Failed to clear local storage' }, { status: 500 });
	}
}
