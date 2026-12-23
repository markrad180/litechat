import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { rmSync } from 'node:fs';
import { POST } from './+server.js';
import { loadConfig, saveConfig } from '#lib/config.js';
import type { AppConfig } from '#lib/types.js';

vi.hoisted(() => {
	process.env.LITECHAT_CONFIG = `${process.cwd()}/data/test-config-refresh.json`;
});
const configPath = process.env.LITECHAT_CONFIG!;

function refreshRequest(body: Record<string, unknown> = {}) {
	return new Request('http://localhost/api/servers/refresh', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
}

function seedConfig(cfg: AppConfig) {
	saveConfig(cfg, configPath);
}

beforeEach(() => {
	vi.unstubAllGlobals();
	seedConfig({
		servers: [
			{
				id: 'srv-a',
				name: 'Server A',
				baseUrl: 'http://srv-a/v1/',
				apiKey: 'secret-a',
				models: ['old-1'],
				modelContext: { 'old-1': 4096 },
				vision: { 'old-1': true, 'new-2': false },
				reasoning: { 'old-1': ['medium', 'high'] },
				lastModel: 'old-1',
				contextWindow: 16384
			},
			{
				id: 'srv-b',
				name: 'Server B',
				baseUrl: 'http://srv-b/v1',
				apiKey: 'secret-b',
				models: ['b-old']
			}
		],
		activeServerId: 'srv-a',
		theme: 'dark',
		accent: '#007fff'
	});
});

afterAll(() => {
	vi.unstubAllGlobals();
	rmSync(configPath, { force: true });
	rmSync(configPath.replace(/\.json$/, '.model-cache.json'), { force: true });
	rmSync(configPath.replace(/\.json$/, '.secrets.enc'), { force: true });
	rmSync(configPath.replace(/\.json$/, '.secrets.key'), { force: true });
});

describe('POST /api/servers/refresh', () => {
	it('refreshes the active server by default, merges vision, preserves capabilities/keys, and persists', async () => {
		const fetchMock = vi.fn().mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					data: [
						{ id: 'new-1', max_model_len: 32768, capabilities: { vision: true } },
						// Metadata claims vision: true for new-2, but observed false in stored vision must win
						{ id: 'new-2', context_length: 8192, capabilities: { vision: true } }
					]
				}),
				{ status: 200 }
			)
		);
		vi.stubGlobal('fetch', fetchMock);

		const res = await POST({ request: refreshRequest() });
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.refreshed).toBe(true);
		expect(body.server.id).toBe('srv-a');
		expect(body.server.apiKey).toBeUndefined();
		expect(body.server.models).toEqual(['new-1', 'new-2']);
		expect(body.server.modelContext).toEqual({ 'new-1': 32768, 'new-2': 8192 });
		// Existing vision entries win; metadata fills gaps
		expect(body.server.vision).toEqual({ 'new-1': true, 'new-2': false, 'old-1': true });
		expect(body.server.reasoning).toEqual({ 'old-1': ['medium', 'high'] });
		expect(body.server.lastModel).toBe('old-1');

		// Upstream call normalized trailing slash and passed stored bearer key
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(fetchMock.mock.calls[0][0]).toBe('http://srv-a/v1/models');
		const headers = (fetchMock.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
		expect(headers.authorization).toBe('Bearer secret-a');

		// Persisted on disk with API keys intact and sibling servers untouched
		const persisted = loadConfig(configPath);
		const srvA = persisted.servers.find((s) => s.id === 'srv-a')!;
		const srvB = persisted.servers.find((s) => s.id === 'srv-b')!;
		expect(srvA.models).toEqual(['new-1', 'new-2']);
		expect(srvA.modelContext).toEqual({ 'new-1': 32768, 'new-2': 8192 });
		expect(srvA.vision).toEqual({ 'new-1': true, 'new-2': false, 'old-1': true });
		expect(srvA.reasoning).toEqual({ 'old-1': ['medium', 'high'] });
		expect(srvA.apiKey).toBe('secret-a');
		expect(srvB.models).toEqual(['b-old']);
		expect(srvB.apiKey).toBe('secret-b');
	});

	it('refreshes an explicit serverId even when it is not the active server', async () => {
		const fetchMock = vi.fn().mockResolvedValueOnce(
			new Response(JSON.stringify({ data: [{ id: 'b-new-1' }, { id: 'b-new-2' }] }), { status: 200 })
		);
		vi.stubGlobal('fetch', fetchMock);

		const res = await POST({ request: refreshRequest({ serverId: 'srv-b' }) });
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.refreshed).toBe(true);
		expect(body.server.id).toBe('srv-b');
		expect(body.server.models).toEqual(['b-new-1', 'b-new-2']);
		expect(fetchMock.mock.calls[0][0]).toBe('http://srv-b/v1/models');

		const persisted = loadConfig(configPath);
		expect(persisted.servers.find((s) => s.id === 'srv-a')!.models).toEqual(['old-1']);
		expect(persisted.servers.find((s) => s.id === 'srv-b')!.models).toEqual(['b-new-1', 'b-new-2']);
	});

	it('clears cached models when upstream returns HTTP 200 with an empty model list', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ object: 'list', data: [] }), { status: 200 }))
		);

		const res = await POST({ request: refreshRequest() });
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.refreshed).toBe(true);
		expect(body.server.models).toEqual([]);
		expect(loadConfig(configPath).servers.find((s) => s.id === 'srv-a')!.models).toEqual([]);
	});

	it('fails silently (200 refreshed:false) and preserves cached models on upstream HTTP error', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('down', { status: 503 })));

		const res = await POST({ request: refreshRequest() });
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.refreshed).toBe(false);
		expect(body.error).toContain('503');
		expect(loadConfig(configPath).servers.find((s) => s.id === 'srv-a')!.models).toEqual(['old-1']);
	});

	it('fails silently and preserves cached models on network error', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('ECONNREFUSED')));

		const res = await POST({ request: refreshRequest() });
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.refreshed).toBe(false);
		expect(body.error).toContain('ECONNREFUSED');
		expect(loadConfig(configPath).servers.find((s) => s.id === 'srv-a')!.models).toEqual(['old-1']);
	});

	it('fails silently and preserves cached models when upstream returns a malformed 200 body', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ error: 'loading' }), { status: 200 }))
		);

		const res = await POST({ request: refreshRequest() });
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.refreshed).toBe(false);
		expect(loadConfig(configPath).servers.find((s) => s.id === 'srv-a')!.models).toEqual(['old-1']);
	});

	it('returns 404 when serverId is unknown or no active server is set', async () => {
		const resUnknown = await POST({ request: refreshRequest({ serverId: 'missing' }) });
		expect(resUnknown.status).toBe(404);

		seedConfig({ servers: [], activeServerId: null, theme: 'light' });
		const resNone = await POST({ request: refreshRequest() });
		expect(resNone.status).toBe(404);
	});

	it('preserves concurrent config writes and never resurrects a deleted server', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockImplementationOnce(async () => {
				// Simulate concurrent theme + lastModel change while /models is in flight
				const cur = loadConfig(configPath);
				saveConfig(
					{
						...cur,
						theme: 'light',
						servers: cur.servers.map((s) => (s.id === 'srv-a' ? { ...s, lastModel: 'new-1' } : s))
					},
					configPath
				);
				return new Response(JSON.stringify({ data: [{ id: 'new-1' }] }), { status: 200 });
			})
		);

		const res = await POST({ request: refreshRequest() });
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.refreshed).toBe(true);
		const persisted = loadConfig(configPath);
		expect(persisted.theme).toBe('light');
		expect(persisted.servers.find((s) => s.id === 'srv-a')!.lastModel).toBe('new-1');
		expect(persisted.servers.find((s) => s.id === 'srv-a')!.models).toEqual(['new-1']);

		// Now simulate deleting srv-a while /models is in flight
		vi.stubGlobal(
			'fetch',
			vi.fn().mockImplementationOnce(async () => {
				const cur = loadConfig(configPath);
				saveConfig(
					{
						...cur,
						servers: cur.servers.filter((s) => s.id !== 'srv-a'),
						activeServerId: 'srv-b'
					},
					configPath
				);
				return new Response(JSON.stringify({ data: [{ id: 'ghost' }] }), { status: 200 });
			})
		);

		const resDeleted = await POST({ request: refreshRequest({ serverId: 'srv-a' }) });
		expect(resDeleted.status).toBe(200);
		const bodyDeleted = await resDeleted.json();
		expect(bodyDeleted.refreshed).toBe(false);
		expect(bodyDeleted.stale).toBe(true);
		expect(loadConfig(configPath).servers.some((s) => s.id === 'srv-a')).toBe(false);
	});
});
