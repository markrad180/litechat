import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { GET, PUT } from './+server.js';
import { loadConfig } from '#lib/config.js';

// Per-suite scratch config, set before this file's #lib/config import: sibling
// suites sharing one file would delete each other's config mid-test.
vi.hoisted(() => {
	process.env.LITECHAT_CONFIG = `${process.cwd()}/data/test-config-config.json`;
});
const configPath = process.env.LITECHAT_CONFIG!;

function writeCfg(cfg: unknown) {
	writeFileSync(configPath, JSON.stringify(cfg));
}
function readCfg() {
	return JSON.parse(readFileSync(configPath, 'utf8'));
}
function put(body: unknown) {
	return PUT({
		request: new Request('http://localhost/api/config', { method: 'PUT', body: JSON.stringify(body) })
	});
}

beforeAll(() => {
	writeCfg({ servers: [], activeServerId: null, accent: '', theme: 'light' });
});
afterAll(() => {
	rmSync(configPath, { force: true });
	rmSync(configPath.replace(/\.json$/, '.model-cache.json'), { force: true });
	rmSync(configPath.replace(/\.json$/, '.secrets.enc'), { force: true });
	rmSync(configPath.replace(/\.json$/, '.secrets.key'), { force: true });
});

describe('GET /api/config', () => {
	it('strips apiKeys from every server', async () => {
		writeCfg({
			servers: [
				{ id: 'a', name: 'A', baseUrl: 'http://a/v1', apiKey: 'secret-a', models: [] },
				{ id: 'b', name: 'B', baseUrl: 'http://b/v1', apiKey: 'secret-b', models: [] }
			],
			activeServerId: 'a'
		});
		const cfg = await (await GET()).json();
		expect(cfg.servers.map((s: { apiKey?: string }) => s.apiKey)).toEqual([undefined, undefined]);
		expect(cfg.servers[0].name).toBe('A');
		expect(cfg.activeServerId).toBe('a');
	});
});

describe('PUT /api/config', () => {
	it('inherits stored apiKeys by server id (the stripped round-trip)', async () => {
		writeCfg({
			servers: [{ id: 'a', name: 'A', baseUrl: 'http://a/v1', apiKey: 'secret-a', models: [] }],
			activeServerId: 'a'
		});
		// the client never sees keys, so it round-trips ''
		const res = await put({
			servers: [{ id: 'a', name: 'A', baseUrl: 'http://a/v1', apiKey: '', models: ['m1'] }],
			activeServerId: 'a'
		});
		expect(res.status).toBe(200);
		expect(((await res.json()).servers[0] as { apiKey?: string }).apiKey).toBeUndefined();
		// API keys are encrypted locally in secrets.enc, never written in plaintext to config.json
		expect(readCfg().servers[0].apiKey).toBeUndefined();
		expect(loadConfig().servers[0].apiKey).toBe('secret-a');
		// `models` is a re-derivable field split into the disposable cache file, so
		// read it back through the merged view, not the raw main config.
		expect(loadConfig().servers[0].models).toEqual(['m1']);
	});

	it('stores a new key for a new server id (encrypted at rest)', async () => {
		const res = await put({
			servers: [{ id: 'new', name: 'N', baseUrl: 'http://n/v1', apiKey: 'k', models: [] }],
			activeServerId: 'new'
		});
		expect(res.status).toBe(200);
		expect(readCfg().servers[0].apiKey).toBeUndefined();
		expect(loadConfig().servers[0].apiKey).toBe('k');
	});

	it('400s on a dangling activeServerId', async () => {
		const res = await put({
			servers: [{ id: 'a', name: 'A', baseUrl: 'http://a/v1', apiKey: '', models: [] }],
			activeServerId: 'gone'
		});
		expect(res.status).toBe(400);
	});

	it('400s on an empty baseUrl', async () => {
		const res = await put({
			servers: [{ id: 'a', name: 'A', baseUrl: '   ', apiKey: '', models: [] }],
			activeServerId: null
		});
		expect(res.status).toBe(400);
	});

	it('keeps app-level field validation', async () => {
		expect((await put({ servers: [], activeServerId: null, theme: 'nope' })).status).toBe(400);
		expect((await put({ servers: [], activeServerId: null, sidebarWidth: 100 })).status).toBe(400);
		expect((await put({ servers: [], activeServerId: null, composerHeight: -1 })).status).toBe(400);
		expect((await put({ servers: [], activeServerId: null, theme: 'dark' })).status).toBe(200);
	});

	it('preserves optional fields on partial PUT', async () => {
		const initial = await put({
			servers: [],
			activeServerId: null,
			sidebarWidth: 320,
			composerHeight: 140,
			contextReserve: 0.2,
			customTailors: [{ id: 'my-style', label: 'My Style', prompt: 'Rewrite nicely' }]
		});
		expect(initial.status).toBe(200);

		// Partial theme-only update must NOT drop sidebarWidth, composerHeight, contextReserve, or customTailors
		const patched = await put({ theme: 'light' });
		expect(patched.status).toBe(200);
		const body = await patched.json();
		expect(body.theme).toBe('light');
		expect(body.sidebarWidth).toBe(320);
		expect(body.composerHeight).toBe(140);
		expect(body.contextReserve).toBe(0.2);
		expect(body.customTailors).toEqual([
			{ id: 'my-style', label: 'My Style', prompt: 'Rewrite nicely', category: 'custom' }
		]);
	});

	it('validates customTailors entries and rejects built-in id collisions', async () => {
		expect(
			(await put({ customTailors: [{ id: 'humanize', label: 'Dup', prompt: 'Nope' }] })).status
		).toBe(400);
		expect(
			(await put({ customTailors: [{ id: 'x', label: '   ', prompt: 'Ok' }] })).status
		).toBe(400);
		expect(
			(await put({ customTailors: [{ id: 'x', label: 'Ok', prompt: '' }] })).status
		).toBe(400);
		expect(
			(
				await put({
					customTailors: [{ id: 'x', label: 'Ok', prompt: 'Go', conflictGroup: 'invalid' as never }]
				})
			).status
		).toBe(400);

		const ok = await put({
			customTailors: [{ id: 'exec', label: 'Exec', prompt: 'Executive tone', conflictGroup: 'tone' }]
		});
		expect(ok.status).toBe(200);
		const body = await ok.json();
		expect(body.customTailors).toEqual([
			{ id: 'exec', label: 'Exec', prompt: 'Executive tone', category: 'custom', conflictGroup: 'tone' }
		]);
	});

	it('validates and preserves thinkingVerbThemes (requiring at least one valid theme)', async () => {
		expect((await put({ thinkingVerbThemes: [] })).status).toBe(400);
		expect((await put({ thinkingVerbThemes: ['not-a-theme'] })).status).toBe(400);
		expect((await put({ thinkingVerbThemes: 'culinary' })).status).toBe(400);

		const saved = await put({ thinkingVerbThemes: ['culinary', 'scifi', 'culinary'] });
		expect(saved.status).toBe(200);
		expect((await saved.json()).thinkingVerbThemes).toEqual(['culinary', 'scifi']);

		// Partial update preserves thinkingVerbThemes
		const patched = await put({ theme: 'dark' });
		expect(patched.status).toBe(200);
		expect((await patched.json()).thinkingVerbThemes).toEqual(['culinary', 'scifi']);
		expect(loadConfig(configPath).thinkingVerbThemes).toEqual(['culinary', 'scifi']);
	});
});
