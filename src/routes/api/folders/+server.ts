import { json } from '@sveltejs/kit';
import { createFolder, FolderError, listFolders } from '../../../server/folders.js';
import { getDataDir, isStorageAvailable } from '../../../server/storage.js';

function storageUnavailable() {
	return json(
		{ error: 'Configured data folder is unavailable', code: 'STORAGE_UNAVAILABLE', dataDir: getDataDir() },
		{ status: 503 }
	);
}

export async function GET() {
	if (!isStorageAvailable()) return storageUnavailable();
	return json(await listFolders());
}

export async function POST({ request }: { request: Request }) {
	if (!isStorageAvailable()) return storageUnavailable();
	const body = (await request.json().catch(() => null)) as { name?: string; parentId?: string | null } | null;
	if (!body) return json({ error: 'Invalid JSON body' }, { status: 400 });
	try {
		const folder = await createFolder({ name: body.name ?? '', parentId: body.parentId ?? null });
		return json(folder, { status: 201 });
	} catch (e) {
		if (e instanceof FolderError) return json({ error: e.message }, { status: e.status });
		return json({ error: 'Failed to create folder' }, { status: 500 });
	}
}
