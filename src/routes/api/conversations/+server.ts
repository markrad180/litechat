import { json } from '@sveltejs/kit';
import { createConversation, listConversations } from '../../../server/conversations.js';
import { getDataDir, isStorageAvailable } from '../../../server/storage.js';

function storageUnavailable() {
	return json(
		{ error: 'Configured data folder is unavailable', code: 'STORAGE_UNAVAILABLE', dataDir: getDataDir() },
		{ status: 503 }
	);
}

export async function GET() {
	if (!isStorageAvailable()) return storageUnavailable();
	return json(await listConversations());
}

export async function POST({ request }: { request: Request }) {
	if (!isStorageAvailable()) return storageUnavailable();
	return json(await createConversation(await request.json()), { status: 201 });
}
