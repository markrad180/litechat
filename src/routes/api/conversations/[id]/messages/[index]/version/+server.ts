import { json } from '@sveltejs/kit';
import { applyActiveVersion } from '#lib/tailors.js';
import type { Message } from '#lib/types.js';
import { getConversation, updateConversation } from '../../../../../../../server/conversations.js';
import { getDataDir, isStorageAvailable } from '../../../../../../../server/storage.js';

function storageUnavailable() {
	return json(
		{ error: 'Configured data folder is unavailable', code: 'STORAGE_UNAVAILABLE', dataDir: getDataDir() },
		{ status: 503 }
	);
}

export async function PUT({ request, params }: { request: Request; params: { id: string; index: string } }) {
	if (!isStorageAvailable()) return storageUnavailable();
	const msgIdx = Number(params.index);
	if (!Number.isInteger(msgIdx) || msgIdx < 0) {
		return json({ error: 'Invalid message index' }, { status: 400 });
	}
	const body = (await request.json().catch(() => null)) as { activeVersion?: unknown } | null;
	if (!body || typeof body.activeVersion !== 'number' || !Number.isInteger(body.activeVersion)) {
		return json({ error: 'activeVersion must be an integer' }, { status: 400 });
	}

	let conv;
	try {
		conv = await getConversation(params.id);
	} catch {
		return json({ error: 'Conversation not found' }, { status: 404 });
	}

	const target = conv.messages[msgIdx];
	if (!target || !Array.isArray(target.versions) || target.versions.length === 0) {
		return json({ error: 'Message has no versions' }, { status: 400 });
	}
	if (body.activeVersion < 0 || body.activeVersion >= target.versions.length) {
		return json({ error: 'activeVersion out of range' }, { status: 400 });
	}

	const nextTarget: Message = { ...target, activeVersion: body.activeVersion };
	applyActiveVersion(nextTarget);
	const nextMessages = conv.messages.map((m, i) => (i === msgIdx ? nextTarget : m));
	const updated = await updateConversation(params.id, { messages: nextMessages }, false);
	return json(updated);
}

export async function DELETE({
	request,
	params,
	url
}: {
	request: Request;
	params: { id: string; index: string };
	url: URL;
}) {
	if (!isStorageAvailable()) return storageUnavailable();
	const msgIdx = Number(params.index);
	if (!Number.isInteger(msgIdx) || msgIdx < 0) {
		return json({ error: 'Invalid message index' }, { status: 400 });
	}

	let versionIndex: number;
	const qv = url.searchParams.get('v');
	if (qv !== null) {
		versionIndex = Number(qv);
	} else {
		const body = (await request.json().catch(() => null)) as { versionIndex?: unknown } | null;
		versionIndex = typeof body?.versionIndex === 'number' ? body.versionIndex : NaN;
	}

	if (!Number.isInteger(versionIndex)) {
		return json({ error: 'versionIndex must be an integer' }, { status: 400 });
	}
	if (versionIndex === 0) {
		return json({ error: 'Original version cannot be deleted' }, { status: 400 });
	}

	let conv;
	try {
		conv = await getConversation(params.id);
	} catch {
		return json({ error: 'Conversation not found' }, { status: 404 });
	}

	const target = conv.messages[msgIdx];
	if (!target || !Array.isArray(target.versions) || target.versions.length === 0) {
		return json({ error: 'Message has no versions' }, { status: 400 });
	}
	if (versionIndex < 1 || versionIndex >= target.versions.length) {
		return json({ error: 'versionIndex out of range' }, { status: 400 });
	}

	const deletedParent = target.versions[versionIndex]?.parentVersion;
	const nextVersions = target.versions
		.filter((_, i) => i !== versionIndex)
		.map((v) => {
			if (v.parentVersion === undefined) return v;
			if (v.parentVersion === versionIndex) {
				const copy = { ...v };
				if (deletedParent !== undefined) copy.parentVersion = deletedParent;
				else delete copy.parentVersion;
				return copy;
			}
			if (v.parentVersion > versionIndex) {
				return { ...v, parentVersion: v.parentVersion - 1 };
			}
			return v;
		});
	const nextTarget: Message = { ...target, versions: nextVersions };

	if (nextVersions.length === 1) {
		nextTarget.activeVersion = 0;
		applyActiveVersion(nextTarget);
		delete nextTarget.versions;
		delete nextTarget.activeVersion;
	} else {
		const prevActive = target.activeVersion ?? 0;
		nextTarget.activeVersion =
			prevActive === versionIndex
				? versionIndex - 1
				: prevActive > versionIndex
					? prevActive - 1
					: prevActive;
		applyActiveVersion(nextTarget);
	}

	const nextMessages = conv.messages.map((m, i) => (i === msgIdx ? nextTarget : m));
	const updated = await updateConversation(params.id, { messages: nextMessages }, false);
	return json(updated);
}
