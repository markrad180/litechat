import { json } from '@sveltejs/kit';
import { deleteFolder, FolderError, updateFolder } from '../../../../server/folders.js';
import { getDataDir, isStorageAvailable } from '../../../../server/storage.js';

function storageUnavailable() {
	return json(
		{ error: 'Configured data folder is unavailable', code: 'STORAGE_UNAVAILABLE', dataDir: getDataDir() },
		{ status: 503 }
	);
}

export async function PUT({ request, params }: { request: Request; params: { id: string } }) {
	if (!isStorageAvailable()) return storageUnavailable();
	const body = (await request.json().catch(() => null)) as {
		name?: string;
		parentId?: string | null;
		collapsed?: boolean;
	} | null;
	if (!body) return json({ error: 'Invalid JSON body' }, { status: 400 });
	try {
		const updated = await updateFolder(params.id, body);
		return json(updated);
	} catch (e) {
		if (e instanceof FolderError) return json({ error: e.message }, { status: e.status });
		return json({ error: 'Failed to update folder' }, { status: 500 });
	}
}

export async function DELETE({ params }: { params: { id: string } }) {
	if (!isStorageAvailable()) return storageUnavailable();
	try {
		return json(await deleteFolder(params.id));
	} catch (e) {
		if (e instanceof FolderError) return json({ error: e.message }, { status: e.status });
		return json({ error: 'Failed to delete folder' }, { status: 500 });
	}
}
