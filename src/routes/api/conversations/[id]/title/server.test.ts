import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { POST } from './+server.js';
import { saveConfig } from '#lib/config.js';

// Per-suite scratch config, set before this file's #lib/config import: sibling
// suites sharing one file would delete each other's config mid-test.
vi.hoisted(() => {
	process.env.LITECHAT_CONFIG = `${process.cwd()}/data/test-config-title.json`;
});
const configPath = process.env.LITECHAT_CONFIG!;
const convPath = path.join(process.cwd(), 'data', 'conversations', 'title-test.json');

function fixtureConversation(messages: unknown[]) {
	mkdirSync(path.dirname(convPath), { recursive: true }); // sibling suites may have deleted the dir
	writeFileSync(
		convPath,
		JSON.stringify({
			id: 'title-test',
			title: 'New chat',
			createdAt: 1,
			updatedAt: 1,
			messages
		})
	);
}

function writeCfg(active = true) {
	// No conversation model in the fixture — the title falls back to the active
	// server's models[0]. `models` lives in the disposable cache file now, so seed
	// through saveConfig (which writes main + cache) rather than the main file alone.
	saveConfig(
		{
			servers: [{ id: 's1', name: 'test', baseUrl: 'http://test/v1', apiKey: '', models: ['m1'] }],
			activeServerId: active ? 's1' : null,
			accent: '',
			theme: 'light'
		},
		configPath
	);
}

beforeAll(() => {
	writeCfg();
	fixtureConversation([
		{ role: 'user', content: 'How do I bake sourdough?' },
		{ role: 'assistant', content: 'Start with an active starter…' }
	]);
});
afterAll(() => {
	rmSync(configPath, { force: true });
	rmSync(configPath.replace(/\.json$/, '.model-cache.json'), { force: true });
	rmSync(configPath.replace(/\.json$/, '.secrets.enc'), { force: true });
	rmSync(configPath.replace(/\.json$/, '.secrets.key'), { force: true });
	rmSync(convPath, { force: true });
});

function mockCompletion(content: string) {
	vi.stubGlobal(
		'fetch',
		vi.fn().mockResolvedValue(
			new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })
		)
	);
}

describe('POST /api/conversations/:id/title', () => {
	it('names the chat from the model reply and persists it', async () => {
		mockCompletion('Sourdough baking basics');
		const res = await POST({ params: { id: 'title-test' } });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ title: 'Sourdough baking basics' });
		expect((JSON.parse(readFileSync(convPath, 'utf8')) as { title: string }).title).toBe(
			'Sourdough baking basics'
		);
	});

	it('strips wrapping quotes and collapses whitespace', async () => {
		mockCompletion('"Baking\nchat"\n');
		const res = await POST({ params: { id: 'title-test' } });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ title: 'Baking chat' });
	});

	it('400s when there is no user message to title', async () => {
		fixtureConversation([]);
		const res = await POST({ params: { id: 'title-test' } });
		expect(res.status).toBe(400);
	});

	it('400s when there is no active server', async () => {
		writeCfg(false);
		const res = await POST({ params: { id: 'title-test' } });
		expect(res.status).toBe(400);
	});
});
