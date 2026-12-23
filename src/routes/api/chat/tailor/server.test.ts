import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { saveConfig } from '#lib/config.js';
import { createConversation, getConversation, updateConversation } from '../../../../server/conversations.js';
import { POST as tailorPost } from './+server.js';
import { DELETE as versionDelete, PUT as versionPut } from '../../conversations/[id]/messages/[index]/version/+server.js';

function sseResponse(chunks: string[], usage?: { prompt_tokens: number; completion_tokens: number }) {
	const encoder = new TextEncoder();
	const stream = new ReadableStream({
		start(controller) {
			for (const c of chunks) {
				controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`));
			}
			if (usage) {
				controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [], usage })}\n\n`));
			}
			controller.enqueue(encoder.encode('data: [DONE]\n\n'));
			controller.close();
		}
	});
	return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
}

function captureFetch(chunks: string[], usage?: { prompt_tokens: number; completion_tokens: number }) {
	const bodies: Array<{ messages: Array<{ role: string; content: string }> }> = [];
	const fn = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
		if (init?.body && typeof init.body === 'string') {
			bodies.push(JSON.parse(init.body));
		}
		return sseResponse(chunks, usage);
	});
	vi.stubGlobal('fetch', fn);
	return { fn, bodies };
}

describe('POST /api/chat/tailor and version management', () => {
	let tmpDir: string;
	let savedConfigEnv: string | undefined;
	let savedDataDirEnv: string | undefined;

	beforeEach(() => {
		savedConfigEnv = process.env.LITECHAT_CONFIG;
		savedDataDirEnv = process.env.LITECHAT_DATA_DIR;
		tmpDir = mkdtempSync(path.join(os.tmpdir(), 'litechat-tailor-test-'));
		process.env.LITECHAT_CONFIG = path.join(tmpDir, 'config.json');
		process.env.LITECHAT_DATA_DIR = path.join(tmpDir, 'conversations');
		mkdirSync(process.env.LITECHAT_DATA_DIR, { recursive: true });
		saveConfig({
			servers: [
				{
					id: 's1',
					name: 'Local',
					baseUrl: 'http://127.0.0.1:9999/v1',
					apiKey: '',
					models: ['m1']
				}
			],
			activeServerId: 's1',
			theme: 'light'
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
		if (savedConfigEnv === undefined) delete process.env.LITECHAT_CONFIG;
		else process.env.LITECHAT_CONFIG = savedConfigEnv;
		if (savedDataDirEnv === undefined) delete process.env.LITECHAT_DATA_DIR;
		else process.env.LITECHAT_DATA_DIR = savedDataDirEnv;
		rmSync(tmpDir, { recursive: true, force: true });
	});

	it('streams a tailored version, preserves Original, supports chaining, switching, and deletion', async () => {
		const conv = await createConversation({ title: 'Test', model: 'm1' });
		await updateConversation(
			conv.id,
			{
				messages: [
					{ role: 'user', content: 'Explain gravity' },
					{
						role: 'assistant',
						content: 'Original verbose answer',
						reasoning: 'orig thought',
						reasoningLevel: 'medium',
						stats: { prompt: 5, completion: 10, wallMs: 200 }
					}
				]
			},
			false
		);
		const before = await getConversation(conv.id);

		// First tailor: Condense (no reasoning, has usage stats)
		const cap1 = captureFetch(['Short ', 'answer'], { prompt_tokens: 12, completion_tokens: 4 });

		const res1 = await tailorPost({
			request: new Request('http://localhost/api/chat/tailor', {
				method: 'POST',
				body: JSON.stringify({
					conversationId: conv.id,
					messageIndex: 1,
					model: 'm1',
					presetId: 'condense',
					reasoning: 'off'
				})
			})
		});
		expect(res1.status).toBe(200);
		const text1 = await res1.text();
		expect(text1).toContain('event: token');
		expect(text1).toContain('event: done');
		expect(cap1.bodies[0].messages[1].content).toContain('<original_response>\nOriginal verbose answer\n</original_response>');
		expect(cap1.bodies[0].messages[1].content).not.toContain('<current_version>');

		const after1 = await getConversation(conv.id);
		expect(after1.updatedAt).toBe(before.updatedAt); // touch: false
		const msg1 = after1.messages[1];
		expect(msg1.content).toBe('Short answer');
		expect(msg1.reasoning).toBeUndefined(); // cleared stale reasoning from Original
		expect(msg1.versions).toHaveLength(2);
		expect(msg1.versions?.[0].label).toBe('Original');
		expect(msg1.versions?.[0].content).toBe('Original verbose answer');
		expect(msg1.versions?.[0].reasoning).toBe('orig thought');
		expect(msg1.versions?.[1].label).toBe('Condense');
		expect(msg1.versions?.[1].parentVersion).toBe(0);
		expect(msg1.versions?.[1].tailors?.map((t) => t.presetId)).toEqual(['condense']);
		expect(msg1.activeVersion).toBe(1);

		// Chain second tailor (custom instruction) on top of active version -> hybrid passes Original + Current
		const cap2 = captureFetch(['Custom ', 'rewrite']);
		const res2 = await tailorPost({
			request: new Request('http://localhost/api/chat/tailor', {
				method: 'POST',
				body: JSON.stringify({
					conversationId: conv.id,
					messageIndex: 1,
					model: 'm1',
					customInstruction: 'Make it pirate speak'
				})
			})
		});
		expect(res2.status).toBe(200);
		await res2.text();

		// Verify 2-tier system prompt + hybrid Original & Current version
		expect(cap2.bodies[0].messages[0].content).toContain('Primary tailoring instruction(s)');
		expect(cap2.bodies[0].messages[0].content).toContain('Make it pirate speak');
		expect(cap2.bodies[0].messages[0].content).toContain('Preserved constraints from previous tailoring');
		expect(cap2.bodies[0].messages[0].content).toContain('[Condense]');
		expect(cap2.bodies[0].messages[1].content).toContain('<original_response>\nOriginal verbose answer\n</original_response>');
		expect(cap2.bodies[0].messages[1].content).toContain('<current_version>\nShort answer\n</current_version>');

		const after2 = await getConversation(conv.id);
		expect(after2.messages[1].versions).toHaveLength(3);
		expect(after2.messages[1].versions?.[2].label).toBe('Condense → Custom');
		expect(after2.messages[1].versions?.[2].customInstruction).toBe('Make it pirate speak');
		expect(after2.messages[1].versions?.[2].parentVersion).toBe(1);
		expect(after2.messages[1].content).toBe('Custom rewrite');

		// Switch back to Original (index 0) -> restores reasoning & stats
		const swRes = await versionPut({
			request: new Request('http://localhost/api/conversations/x/messages/1/version', {
				method: 'PUT',
				body: JSON.stringify({ activeVersion: 0 })
			}),
			params: { id: conv.id, index: '1' }
		});
		expect(swRes.status).toBe(200);
		const swConv = await swRes.json();
		expect(swConv.messages[1].content).toBe('Original verbose answer');
		expect(swConv.messages[1].reasoning).toBe('orig thought');
		expect(swConv.messages[1].activeVersion).toBe(0);

		// Reject deleting Original (v=0)
		const badDel = await versionDelete({
			request: new Request('http://localhost/api/conversations/x/messages/1/version?v=0', { method: 'DELETE' }),
			params: { id: conv.id, index: '1' },
			url: new URL('http://localhost/api/conversations/x/messages/1/version?v=0')
		});
		expect(badDel.status).toBe(400);

		// Delete v=1 (parent of v=2) -> remaps v=2 parentVersion to 0 and preserves its tailors
		const del1First = await versionDelete({
			request: new Request('http://localhost/api/conversations/x/messages/1/version?v=1', { method: 'DELETE' }),
			params: { id: conv.id, index: '1' },
			url: new URL('http://localhost/api/conversations/x/messages/1/version?v=1')
		});
		expect(del1First.status).toBe(200);
		const midConv = await del1First.json();
		expect(midConv.messages[1].versions).toHaveLength(2);
		expect(midConv.messages[1].versions[1].parentVersion).toBe(0);
		expect(midConv.messages[1].versions[1].label).toBe('Condense → Custom');

		// Delete remaining tailored version -> restores clean single-version shape
		const delLast = await versionDelete({
			request: new Request('http://localhost/api/conversations/x/messages/1/version?v=1', { method: 'DELETE' }),
			params: { id: conv.id, index: '1' },
			url: new URL('http://localhost/api/conversations/x/messages/1/version?v=1')
		});
		expect(delLast.status).toBe(200);
		const cleanConv = await delLast.json();
		expect(cleanConv.messages[1].content).toBe('Original verbose answer');
		expect(cleanConv.messages[1].versions).toBeUndefined();
		expect(cleanConv.messages[1].activeVersion).toBeUndefined();
	});

	it('supports multi-select equal co-requirements, conflict replacement from Original, drop, and reset', async () => {
		const conv = await createConversation({ title: 'Multi', model: 'm1' });
		await updateConversation(
			conv.id,
			{
				messages: [
					{ role: 'user', content: 'Explain HTTP caching' },
					{ role: 'assistant', content: 'Full original HTTP caching answer with rich details' }
				]
			},
			false
		);

		// 1. Multi-select Condense + Humanize in one batch -> equal co-requirements from Original
		const cap1 = captureFetch(['Condensed human version']);
		const res1 = await tailorPost({
			request: new Request('http://localhost/api/chat/tailor', {
				method: 'POST',
				body: JSON.stringify({
					conversationId: conv.id,
					messageIndex: 1,
					model: 'm1',
					presetIds: ['condense', 'humanize']
				})
			})
		});
		expect(res1.status).toBe(200);
		await res1.text();
		expect(cap1.bodies[0].messages[0].content).toContain('satisfy ALL of the following requirements equally');
		expect(cap1.bodies[0].messages[0].content).toContain('[Condense]');
		expect(cap1.bodies[0].messages[0].content).toContain('[Humanize]');
		expect(cap1.bodies[0].messages[1].content).not.toContain('<current_version>');

		const after1 = await getConversation(conv.id);
		expect(after1.messages[1].versions?.[1].label).toBe('Condense + Humanize');

		// 2. Daisy-chain Expand (conflicts with Condense) -> replaces Condense, keeps Humanize, compiles cleanly from Original ONLY
		const cap2 = captureFetch(['Expanded human version']);
		const res2 = await tailorPost({
			request: new Request('http://localhost/api/chat/tailor', {
				method: 'POST',
				body: JSON.stringify({
					conversationId: conv.id,
					messageIndex: 1,
					model: 'm1',
					presetIds: ['expand'],
					keepTailors: after1.messages[1].versions![1].tailors
				})
			})
		});
		expect(res2.status).toBe(200);
		await res2.text();
		expect(cap2.bodies[0].messages[0].content).toContain('Primary tailoring instruction(s)');
		expect(cap2.bodies[0].messages[0].content).toContain('[Expand]');
		expect(cap2.bodies[0].messages[0].content).toContain('Preserved constraints from previous tailoring');
		expect(cap2.bodies[0].messages[0].content).toContain('[Humanize]');
		expect(cap2.bodies[0].messages[0].content).not.toContain('[Condense]');
		// Must NOT send the condensed draft when Condense was replaced!
		expect(cap2.bodies[0].messages[1].content).toContain('Full original HTTP caching answer');
		expect(cap2.bodies[0].messages[1].content).not.toContain('<current_version>');

		const after2 = await getConversation(conv.id);
		expect(after2.messages[1].versions?.[2].label).toBe('Humanize → Expand');

		// 3. Daisy-chain additive Bullet on top of Humanize -> Expand -> keeps both & includes current draft
		const cap3 = captureFetch(['- Expanded human bullet']);
		const res3 = await tailorPost({
			request: new Request('http://localhost/api/chat/tailor', {
				method: 'POST',
				body: JSON.stringify({
					conversationId: conv.id,
					messageIndex: 1,
					model: 'm1',
					presetIds: ['bullet'],
					keepTailors: after2.messages[1].versions![2].tailors
				})
			})
		});
		expect(res3.status).toBe(200);
		await res3.text();
		expect(cap3.bodies[0].messages[0].content).toContain('[Bullet]');
		expect(cap3.bodies[0].messages[0].content).toContain('[Humanize]');
		expect(cap3.bodies[0].messages[0].content).toContain('[Expand]');
		expect(cap3.bodies[0].messages[1].content).toContain('<original_response>\nFull original HTTP caching answer');
		expect(cap3.bodies[0].messages[1].content).toContain('<current_version>\nExpanded human version\n</current_version>');

		const after3 = await getConversation(conv.id);
		expect(after3.messages[1].versions?.[3].label).toBe('Humanize → Expand → Bullet');

		// 4. Drop Bullet & Humanize (keep only Expand via keepTailors, empty presetIds) -> re-renders cleanly from Original
		const cap4 = captureFetch(['Pure expanded version']);
		const expandOnly = after3.messages[1].versions![3].tailors!.filter((t) => t.presetId === 'expand');
		const res4 = await tailorPost({
			request: new Request('http://localhost/api/chat/tailor', {
				method: 'POST',
				body: JSON.stringify({
					conversationId: conv.id,
					messageIndex: 1,
					model: 'm1',
					presetIds: [],
					keepTailors: expandOnly
				})
			})
		});
		expect(res4.status).toBe(200);
		await res4.text();
		expect(cap4.bodies[0].messages[1].content).not.toContain('<current_version>');
		const after4 = await getConversation(conv.id);
		expect(after4.messages[1].versions?.[4].label).toBe('Expand');

		// 5. Reset mode -> starts fresh from Original with TL;DR + Table
		const cap5 = captureFetch(['| Key | Value |\n|---|---|\n| Cache | Fast |']);
		const res5 = await tailorPost({
			request: new Request('http://localhost/api/chat/tailor', {
				method: 'POST',
				body: JSON.stringify({
					conversationId: conv.id,
					messageIndex: 1,
					model: 'm1',
					presetIds: ['tldr', 'table'],
					reset: true
				})
			})
		});
		expect(res5.status).toBe(200);
		await res5.text();
		expect(cap5.bodies[0].messages[0].content).toContain('[TL;DR]');
		expect(cap5.bodies[0].messages[0].content).toContain('[Table]');
		expect(cap5.bodies[0].messages[0].content).not.toContain('[Expand]');
		expect(cap5.bodies[0].messages[1].content).not.toContain('<current_version>');
		const after5 = await getConversation(conv.id);
		expect(after5.messages[1].versions?.[5].label).toBe('TL;DR + Table');
		expect(after5.messages[1].versions?.[5].parentVersion).toBe(0);
	});

	it('does not persist a new version when upstream produces empty content', async () => {
		const conv = await createConversation({ title: 'Empty abort', model: 'm1' });
		await updateConversation(
			conv.id,
			{
				messages: [
					{ role: 'user', content: 'Hi' },
					{ role: 'assistant', content: 'Original' }
				]
			},
			false
		);
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(sseResponse([])));
		const res = await tailorPost({
			request: new Request('http://localhost/api/chat/tailor', {
				method: 'POST',
				body: JSON.stringify({
					conversationId: conv.id,
					messageIndex: 1,
					model: 'm1',
					presetId: 'tldr'
				})
			})
		});
		expect(res.status).toBe(200);
		await res.text();
		const after = await getConversation(conv.id);
		expect(after.messages[1].content).toBe('Original');
		expect(after.messages[1].versions).toBeUndefined();
	});

	it('rejects tailoring intermediate assistant messages that carry tool_calls', async () => {
		const conv = await createConversation({ title: 'Tool step', model: 'm1' });
		await updateConversation(
			conv.id,
			{
				messages: [
					{ role: 'user', content: 'Check the weather' },
					{
						role: 'assistant',
						content: 'Let me search the web for that.',
						tool_calls: [{ id: 'c1', name: 'web_search', arguments: '{"query":"weather"}' }]
					},
					{ role: 'tool', tool_call_id: 'c1', name: 'web_search', content: 'Sunny 72F' },
					{ role: 'assistant', content: 'It is sunny and 72°F.' }
				]
			},
			false
		);
		const res = await tailorPost({
			request: new Request('http://localhost/api/chat/tailor', {
				method: 'POST',
				body: JSON.stringify({
					conversationId: conv.id,
					messageIndex: 1,
					model: 'm1',
					presetId: 'condense'
				})
			})
		});
		expect(res.status).toBe(400);
	});
});
