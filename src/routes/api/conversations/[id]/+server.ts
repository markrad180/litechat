import { json } from '@sveltejs/kit';
import type { Conversation } from '#lib/types.js';
import { deleteConversation, getConversation, updateConversation } from '../../../../server/conversations.js';

function notFound() {
	return json({ error: 'Not found' }, { status: 404 });
}

export async function GET({ params }: { params: { id: string } }) {
	try {
		return json(await getConversation(params.id));
	} catch {
		return notFound();
	}
}

export async function PUT({ request, params }: { request: Request; params: { id: string } }) {
	let body: Record<string, unknown>;
	try {
		body = (await request.json()) as Record<string, unknown>;
		if (!body || typeof body !== 'object') return json({ error: 'Bad request' }, { status: 400 });
	} catch {
		return json({ error: 'Bad request' }, { status: 400 });
	}

	const touch = body.touch === undefined ? true : Boolean(body.touch);
	const patch: Partial<
		Pick<
			Conversation,
			'title' | 'model' | 'lastModel' | 'messages' | 'attachments' | 'webTools' | 'reasoning' | 'folderId' | 'pinned' | 'starred'
		>
	> = {};

	if (body.title !== undefined) {
		if (typeof body.title !== 'string') return json({ error: 'title must be a string' }, { status: 400 });
		const trimmed = body.title.trim();
		if (!trimmed || trimmed.length > 120) {
			return json({ error: 'title must be 1–120 characters' }, { status: 400 });
		}
		patch.title = trimmed;
	}
	if (body.model !== undefined) patch.model = body.model as Conversation['model'];
	if (body.lastModel !== undefined) patch.lastModel = body.lastModel as Conversation['lastModel'];
	if (body.messages !== undefined) patch.messages = body.messages as Conversation['messages'];
	if (body.attachments !== undefined) patch.attachments = body.attachments as Conversation['attachments'];
	if (body.webTools !== undefined) patch.webTools = body.webTools as Conversation['webTools'];
	if (body.reasoning !== undefined) patch.reasoning = body.reasoning as Conversation['reasoning'];

	if (body.folderId !== undefined) {
		if (body.folderId !== null && typeof body.folderId !== 'string') {
			return json({ error: 'folderId must be a string or null' }, { status: 400 });
		}
		patch.folderId = body.folderId;
	}
	if (body.pinned !== undefined) {
		if (typeof body.pinned !== 'boolean') {
			return json({ error: 'pinned must be a boolean' }, { status: 400 });
		}
		patch.pinned = body.pinned;
	}
	if (body.starred !== undefined) {
		if (typeof body.starred !== 'boolean') {
			return json({ error: 'starred must be a boolean' }, { status: 400 });
		}
		patch.starred = body.starred;
	}

	try {
		return json(await updateConversation(params.id, patch, touch));
	} catch (e) {
		return e instanceof Error && e.message.includes('not found')
			? notFound()
			: json({ error: 'Bad request' }, { status: 400 });
	}
}

export async function DELETE({ params }: { params: { id: string } }) {
	await deleteConversation(params.id);
	return json({ ok: true });
}
