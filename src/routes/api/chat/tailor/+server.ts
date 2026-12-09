import { json } from '@sveltejs/kit';
import { activeServer, loadConfig, saveConfig } from '#lib/config.js';
import { applyActiveVersion, BUILT_IN_TAILORS, buildTailorMessages } from '#lib/tailors.js';
import type { Message, MessageVersion, ReasoningLevel } from '#lib/types.js';
import { clampReasoning, streamUpstream } from '../../../../server/agent.js';
import { getConversation, updateConversation } from '../../../../server/conversations.js';
import { getDataDir, isStorageAvailable } from '../../../../server/storage.js';

interface TailorRequest {
	conversationId: string;
	messageIndex: number;
	model: string;
	presetId?: string;
	customInstruction?: string;
	reasoning?: ReasoningLevel;
}

export async function POST({ request }: { request: Request }) {
	if (!isStorageAvailable()) {
		return json(
			{ error: 'Configured data folder is unavailable', code: 'STORAGE_UNAVAILABLE', dataDir: getDataDir() },
			{ status: 503 }
		);
	}

	let body: TailorRequest;
	try {
		body = (await request.json()) as TailorRequest;
	} catch {
		return json({ error: 'Invalid JSON body' }, { status: 400 });
	}

	const cfg = loadConfig();
	const endpoint = activeServer(cfg);
	if (!endpoint) {
		return json({ error: 'No active server — add one in the Servers panel' }, { status: 400 });
	}
	if (typeof body.model !== 'string' || !body.model.trim()) {
		return json({ error: 'model is required' }, { status: 400 });
	}
	if (typeof body.conversationId !== 'string' || !body.conversationId.trim()) {
		return json({ error: 'conversationId is required' }, { status: 400 });
	}
	if (!Number.isInteger(body.messageIndex) || body.messageIndex < 0) {
		return json({ error: 'messageIndex must be a non-negative integer' }, { status: 400 });
	}

	let conv;
	try {
		conv = await getConversation(body.conversationId);
	} catch {
		return json({ error: 'Conversation not found' }, { status: 404 });
	}

	const targetMsg = conv.messages[body.messageIndex];
	if (!targetMsg || targetMsg.role !== 'assistant' || typeof targetMsg.content !== 'string' || !targetMsg.content.trim()) {
		return json({ error: 'Target message is not a valid assistant response' }, { status: 400 });
	}
	if ((targetMsg.versions?.length ?? 0) >= 25) {
		return json({ error: 'Maximum of 25 tailored versions per message' }, { status: 400 });
	}

	let label: string;
	let instruction: string;
	let presetId: string | undefined;
	let customInstruction: string | undefined;

	if (body.presetId) {
		const preset =
			BUILT_IN_TAILORS.find((p) => p.id === body.presetId) ??
			(cfg.customTailors ?? []).find((p) => p.id === body.presetId);
		if (!preset) {
			return json({ error: `Unknown tailor preset "${body.presetId}"` }, { status: 400 });
		}
		label = preset.label;
		instruction = preset.prompt;
		presetId = preset.id;
	} else {
		const trimmed = typeof body.customInstruction === 'string' ? body.customInstruction.trim() : '';
		if (!trimmed || trimmed.length > 2000) {
			return json({ error: 'customInstruction must be 1–2000 characters' }, { status: 400 });
		}
		label = 'Custom';
		instruction = trimmed;
		customInstruction = trimmed;
	}

	let precedingUserPrompt: string | undefined;
	for (let i = body.messageIndex - 1; i >= 0; i--) {
		const m = conv.messages[i];
		if (m.role === 'user' && typeof m.content === 'string' && m.content.trim()) {
			precedingUserPrompt = m.content;
			break;
		}
	}

	const level = clampReasoning(body.reasoning, endpoint.reasoning?.[body.model]);
	const wireEffort =
		level === 'off' && endpoint.reasoning?.[body.model]?.includes('none')
			? 'none'
			: level && level !== 'off'
				? level
				: undefined;

	const messages = buildTailorMessages({
		sourceContent: targetMsg.content,
		instruction,
		precedingUserPrompt
	});

	const encoder = new TextEncoder();
	const ac = new AbortController();
	const t0 = Date.now();

	const stream = new ReadableStream({
		async start(controller) {
			const emit = (event: string, data: unknown) => {
				if (controller.desiredSize === null) return;
				try {
					controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
				} catch {
					/* reader gone */
				}
			};
			try {
				const res = await streamUpstream(
					endpoint,
					{
						model: body.model,
						messages,
						tools: [],
						...(wireEffort ? { reasoning_effort: wireEffort } : {}),
						stream_options: { include_usage: true },
						stream: true
					},
					emit,
					level,
					ac.signal
				);

				if (res.content.trim().length > 0) {
					const freshConv = await getConversation(body.conversationId);
					const freshTarget = freshConv.messages[body.messageIndex];
					if (freshTarget && freshTarget.role === 'assistant') {
						const existingVersions: MessageVersion[] =
							Array.isArray(freshTarget.versions) && freshTarget.versions.length > 0
								? [...freshTarget.versions]
								: [
										{
											content: typeof freshTarget.content === 'string' ? freshTarget.content : '',
											label: 'Original',
											...(freshTarget.reasoning ? { reasoning: freshTarget.reasoning } : {}),
											...(freshTarget.reasoningLevel ? { reasoningLevel: freshTarget.reasoningLevel } : {}),
											...(freshTarget.stats ? { stats: freshTarget.stats } : {}),
											...(freshConv.lastModel ? { model: freshConv.lastModel } : {}),
											createdAt: freshConv.updatedAt
										}
									];

						const newVersion: MessageVersion = {
							content: res.content,
							label,
							...(presetId ? { presetId } : {}),
							...(customInstruction ? { customInstruction } : {}),
							model: body.model,
							...(res.reasoning && level && level !== 'off'
								? { reasoning: res.reasoning, reasoningLevel: level }
								: {}),
							...(res.promptTokens || res.completionTokens
								? { stats: { prompt: res.promptTokens, completion: res.completionTokens, wallMs: Date.now() - t0 } }
								: {}),
							createdAt: Date.now()
						};

						const nextVersions = [...existingVersions, newVersion];
						const nextTarget: Message = {
							...freshTarget,
							versions: nextVersions,
							activeVersion: nextVersions.length - 1
						};
						applyActiveVersion(nextTarget);

						const nextMessages = freshConv.messages.map((m, idx) =>
							idx === body.messageIndex ? nextTarget : m
						);
						await updateConversation(body.conversationId, { messages: nextMessages }, false);

						if (newVersion.stats) emit('stats', newVersion.stats);
						if (!ac.signal.aborted) {
							emit('done', { activeVersion: nextTarget.activeVersion, versionsCount: nextVersions.length });
						}
					}
				} else if (!ac.signal.aborted) {
					emit('done', {});
				}
			} catch (e) {
				const message = e instanceof Error ? e.message : String(e);
				if (body.reasoning && /HTTP 4\d\d/.test(message)) {
					try {
						const latestCfg = loadConfig();
						const srv = activeServer(latestCfg);
						const carried =
							body.reasoning !== 'off' || (srv?.reasoning?.[body.model]?.includes('none') ?? false);
						if (srv && carried && srv.reasoning && body.model in srv.reasoning) {
							delete srv.reasoning[body.model];
							saveConfig(latestCfg);
						}
					} catch {
						/* ignore */
					}
				}
				emit('error', { message });
			} finally {
				try {
					controller.close();
				} catch {
					/* already closed */
				}
			}
		},
		cancel() {
			ac.abort();
		}
	});

	return new Response(stream, {
		headers: {
			'content-type': 'text/event-stream',
			'cache-control': 'no-cache',
			'connection': 'keep-alive'
		}
	});
}
