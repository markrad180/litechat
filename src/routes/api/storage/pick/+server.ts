import { json } from '@sveltejs/kit';
import { pickFolder, StorageError } from '../../../../server/storage.js';

export async function POST() {
	try {
		return json(await pickFolder());
	} catch (e) {
		if (e instanceof StorageError) {
			return json({ error: e.message }, { status: e.status });
		}
		return json({ error: e instanceof Error ? e.message : 'Folder picker failed' }, { status: 500 });
	}
}
