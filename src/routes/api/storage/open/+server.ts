import { json } from '@sveltejs/kit';
import { openStorageFolder, StorageError } from '../../../../server/storage.js';

export async function POST() {
	try {
		await openStorageFolder();
		return json({ ok: true });
	} catch (e) {
		if (e instanceof StorageError) {
			return json({ error: e.message }, { status: e.status });
		}
		return json({ error: e instanceof Error ? e.message : 'Failed to open folder' }, { status: 500 });
	}
}
