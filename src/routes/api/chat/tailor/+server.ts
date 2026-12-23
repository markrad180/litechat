import { json } from '@sveltejs/kit';
import { activeServer, loadConfig, saveConfig } from '#lib/config.js';
import {
	applyActiveVersion,
	buildTailorMessages,
	findTailorPreset,
	getVersionTailors,
	resolveTailorRecipe,
	tailorIdentityKey,
	type IncomingTailor,
	type TailorInstructionItem
} from '#lib/tailors.js';
import type { AppliedTailor, Message, MessageVersion, ReasoningLevel } from '#lib/types.js';
import { clampReasoning, streamUpstream } from '../../../../server/agent.js';
import { getConversation, updateConversation } from '../../../../server/conversations.js';
import { getDataDir, isStorageAvailable } from '../../../../server/storage.js';

interface TailorRequest {
	conversationId: string;
	messageIndex: number;
	model: string;
	presetId?: string;
	presetIds?: string[];
	customInstruction?: string;
	keepTailors?: AppliedTailor[];
	reset?: boolean;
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
	if (
		!targetMsg ||
		targetMsg.role !== 'assistant' ||
		Boolean(targetMsg.tool_calls?.length) ||
		typeof targetMsg.content !== 'string' ||
		!targetMsg.content.trim()
	) {
		return json({ error: 'Target message is not a valid assistant response' }, { status: 400 });
	}
	if ((targetMsg.versions?.length ?? 0) >= 25) {
		return json({ error: 'Maximum of 25 tailored versions per message' }, { status: 400 });
	}

	const customTailors = cfg.customTailors ?? [];
	const hasVersions = Array.isArray(targetMsg.versions) && targetMsg.versions.length > 0;
	const activeVerIdx = hasVersions
		? Math.min(Math.max(targetMsg.activeVersion ?? 0, 0), targetMsg.versions!.length - 1)
		: 0;
	const originalContent = hasVersions ? targetMsg.versions![0].content : targetMsg.content;
	const activeVer = hasVersions ? targetMsg.versions![activeVerIdx] : null;
	const isViewingTailoredVersion = activeVerIdx > 0 && activeVer !== null;
	const originalInherited = isViewingTailoredVersion ? getVersionTailors(activeVer, customTailors) : [];

	const reset = Boolean(body.reset);
	let inherited: AppliedTailor[];
	if (reset) {
		inherited = [];
	} else if (Array.isArray(body.keepTailors)) {
		// Whitelist against the active version's actual inherited tailors so clients
		// can toggle off individual inherited items without injecting arbitrary prompts.
		const origByKey = new Map(originalInherited.map((t) => [tailorIdentityKey(t), t]));
		const seenKept = new Set<string>();
		inherited = [];
		for (const reqKept of body.keepTailors) {
			if (!reqKept || typeof reqKept !== 'object') continue;
			const key = tailorIdentityKey(reqKept);
			const match = origByKey.get(key);
			if (match && !seenKept.has(key)) {
				seenKept.add(key);
				inherited.push(match);
			}
		}
	} else {
		inherited = originalInherited;
	}

	const rawPresetIds: string[] = [];
	if (body.presetIds !== undefined) {
		if (!Array.isArray(body.presetIds)) {
			return json({ error: 'presetIds must be an array of strings' }, { status: 400 });
		}
		if (body.presetIds.length > 20) {
			return json({ error: 'At most 20 presets may be selected at once' }, { status: 400 });
		}
		for (const item of body.presetIds) {
			if (typeof item !== 'string' || !item.trim()) {
				return json({ error: 'Each presetId must be a non-empty string' }, { status: 400 });
			}
			rawPresetIds.push(item.trim());
		}
	} else if (typeof body.presetId === 'string' && body.presetId.trim()) {
		rawPresetIds.push(body.presetId.trim());
	}

	const incoming: IncomingTailor[] = [];
	for (const id of rawPresetIds) {
		const preset = findTailorPreset(id, customTailors);
		if (!preset) {
			return json({ error: `Unknown tailor preset "${id}"` }, { status: 400 });
		}
		incoming.push({
			presetId: preset.id,
			label: preset.label,
			prompt: preset.prompt,
			...(preset.conflictGroup ? { conflictGroup: preset.conflictGroup } : {})
		});
	}

	if (body.customInstruction !== undefined) {
		if (typeof body.customInstruction !== 'string') {
			return json({ error: 'customInstruction must be a string' }, { status: 400 });
		}
		const trimmed = body.customInstruction.trim();
		if (trimmed.length > 2000) {
			return json({ error: 'customInstruction must be 1–2000 characters' }, { status: 400 });
		}
		if (trimmed.length > 0) {
			incoming.push({
				label: 'Custom',
				customInstruction: trimmed,
				prompt: trimmed
			});
		} else if (rawPresetIds.length === 0 && !Array.isArray(body.keepTailors)) {
			return json({ error: 'customInstruction must be 1–2000 characters' }, { status: 400 });
		}
	}

	const recipe = resolveTailorRecipe({
		inherited,
		originalInherited,
		incoming,
		isViewingTailoredVersion,
		reset
	});

	if (recipe.all.length === 0) {
		return json({ error: 'Select at least one tailor preset or enter a custom instruction' }, { status: 400 });
	}

	const toInstructionItem = (t: AppliedTailor): TailorInstructionItem | null => {
		const livePrompt = t.presetId ? findTailorPreset(t.presetId, customTailors)?.prompt : undefined;
		const instruction = (t.customInstruction ?? livePrompt ?? t.prompt ?? '').trim();
		if (!instruction) return null;
		return { label: t.label, instruction };
	};

	const keptItems = recipe.kept.map(toInstructionItem).filter((x): x is TailorInstructionItem => x !== null);
	const primaryItems = recipe.primary.map(toInstructionItem).filter((x): x is TailorInstructionItem => x !== null);

	if (keptItems.length === 0 && primaryItems.length === 0) {
		return json({ error: 'No valid tailor instructions could be resolved' }, { status: 400 });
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
		sourceContent: originalContent,
		kept: keptItems,
		primary: primaryItems,
		currentDraft: recipe.useCurrentDraft ? targetMsg.content : undefined,
		supersededLabels: [...recipe.replaced, ...recipe.removed].map((t) => t.label),
		precedingUserPrompt
	});

	const singlePresetId = recipe.all.length === 1 ? recipe.all[0].presetId : undefined;
	const customTexts = recipe.all.map((t) => t.customInstruction?.trim()).filter((x): x is string => Boolean(x));
	const summaryCustom = customTexts.length > 0 ? customTexts.join(' → ') : undefined;
	const parentVersion = reset ? 0 : activeVerIdx;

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
							label: recipe.label,
							...(singlePresetId ? { presetId: singlePresetId } : {}),
							...(summaryCustom ? { customInstruction: summaryCustom } : {}),
							tailors: recipe.all,
							parentVersion,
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
