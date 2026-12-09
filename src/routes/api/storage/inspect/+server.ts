import { json } from '@sveltejs/kit';
import { validateCandidatePath } from '../../../../server/storage.js';

export async function POST({ request }: { request: Request }) {
	const body = (await request.json().catch(() => null)) as { path?: unknown } | null;
	if (!body || typeof body.path !== 'string') {
		return json({ error: 'path must be a string' }, { status: 400 });
	}
	return json(validateCandidatePath(body.path));
}
