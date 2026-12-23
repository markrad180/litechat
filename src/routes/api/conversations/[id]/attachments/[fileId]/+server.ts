import { json } from '@sveltejs/kit';
import { getConversation, updateConversation } from '../../../../../../server/conversations.js';
import { deleteAttachment, readAttachmentBytes } from '../../../../../../server/attachments.js';

async function find(params: { id: string; fileId: string }) {
	try {
		const conv = await getConversation(params.id);
		const meta = (conv.attachments ?? []).find((a) => a.id === params.fileId);
		return meta ? { conv, meta } : null;
	} catch {
		return null;
	}
}

function contentDisposition(name: string) {
	// RFC 6266: the plain filename must be latin1-safe, so strip anything that
	// isn't; filename* carries the full name for browsers that honor it.
	const fallback = name.replace(/[^\x20-\x7e]/g, '').replace(/"/g, '');
	return `inline; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export async function GET({ params }: { params: { id: string; fileId: string } }) {
	const hit = await find(params);
	if (!hit) return json({ error: 'Attachment not found' }, { status: 404 });
	const bytes = await readAttachmentBytes(params.id, hit.meta);
	if (!bytes) return json({ error: 'Attachment file is missing on disk' }, { status: 404 });
	return new Response(Buffer.from(bytes), {
		headers: {
			'content-type': hit.meta.mime,
			'content-disposition': contentDisposition(hit.meta.name),
			'cache-control': 'no-cache'
		}
	});
}

export async function DELETE({ params }: { params: { id: string; fileId: string } }) {
	const hit = await find(params);
	if (!hit) return json({ error: 'Attachment not found' }, { status: 404 });
	await deleteAttachment(params.id, hit.meta);
	const updated = await updateConversation(params.id, {
		attachments: (hit.conv.attachments ?? []).filter((a) => a.id !== params.fileId)
	});
	return json({ ok: true, updatedAt: updated.updatedAt });
}
