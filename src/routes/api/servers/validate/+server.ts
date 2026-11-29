import { json } from '@sveltejs/kit';
import { loadConfig } from '#lib/config.js';
import { parseModels } from '#lib/models.js';

// Pure test, no probing: fetch /models (the "validate a successful response" step)
// and read each model's vision from provider metadata. No completion calls — vision
// for unlabeled models stays unknown (optimistic send, learned from turn outcomes),
// so adding a large model list costs nothing. The caller (the Servers flow)
// persists via PUT /api/config. Body: { baseUrl, apiKey?, serverId? }.
export async function POST({ request }: { request: Request }) {
	const body = (await request.json().catch(() => ({}))) as { baseUrl?: string; apiKey?: string; serverId?: string };
	if (typeof body.baseUrl !== 'string' || !body.baseUrl.trim())
		return json({ error: 'baseUrl is required' }, { status: 400 });
	const stored = body.serverId ? loadConfig().servers.find((s) => s.id === body.serverId) : undefined;
	const apiKey = (typeof body.apiKey === 'string' && body.apiKey) || stored?.apiKey || '';
	const base = body.baseUrl.replace(/\/+$/, '');
	let parsed: { ids: string[]; context: Record<string, number>; vision: Record<string, boolean> };
	try {
		const res = await fetch(`${base}/models`, {
			headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
			signal: AbortSignal.timeout(10_000)
		});
		if (!res.ok) return json({ error: `Server returned HTTP ${res.status}` }, { status: 502 });
		parsed = parseModels(await res.json());
	} catch (e) {
		return json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
	}
	return json({ models: parsed.ids, modelContext: parsed.context, vision: parsed.vision });
}
