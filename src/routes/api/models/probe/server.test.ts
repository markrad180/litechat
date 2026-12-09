import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { rmSync } from 'node:fs';
import { POST } from './+server.js';
import { loadConfig, saveConfig } from '#lib/config.js';
import type { ReasoningLevel, ServerConfig } from '#lib/types.js';

// Per-suite scratch config, set before this file's #lib/config import: sibling
// suites sharing one file would delete each other's config mid-test.
vi.hoisted(() => {
	process.env.LITECHAT_CONFIG = `${process.cwd()}/data/test-config-probe.json`;
});
const testConfig = process.env.LITECHAT_CONFIG!;
const cachePath = testConfig.replace(/\.json$/, '.model-cache.json');

// Seed through the real persistence layer so capabilities land in the disposable
// model-cache file (where loadConfig now reads them from), not the main config.
function writeCfg(reasoning?: Record<string, ReasoningLevel[]>, active = true) {
	const server: ServerConfig = { id: 's1', name: 'test', baseUrl: 'http://test/v1', apiKey: '', models: [] };
	if (reasoning) server.reasoning = reasoning;
	saveConfig({ servers: [server], activeServerId: active ? 's1' : null, accent: '', theme: 'light' }, testConfig);
}

function probeRequest(model = 'm1') {
	return new Request('http://localhost/api/models/probe', {
		method: 'POST',
		body: JSON.stringify({ model })
	});
}

// fetch mock returning one status per call, in order (one per effort probe).
// Only the status decides the set — effort probes never read the body.
function stubStatuses(...statuses: number[]) {
	const fetchMock = vi.fn((_url: string, _init?: RequestInit) => {
		const status = statuses[fetchMock.mock.calls.length - 1] ?? 500;
		return Promise.resolve(new Response(status === 200 ? '{}' : 'x', { status }));
	});
	vi.stubGlobal('fetch', fetchMock);
	return fetchMock;
}

beforeAll(() => writeCfg());
afterAll(() => {
	rmSync(testConfig, { force: true });
	rmSync(cachePath, { force: true });
	rmSync(testConfig.replace(/\.json$/, '.secrets.enc'), { force: true });
	rmSync(testConfig.replace(/\.json$/, '.secrets.key'), { force: true });
});

describe('POST /api/models/probe (reasoning effort set)', () => {
	it('records the exact accepted set, including non-monotonic holes', async () => {
		// The real-world case: a template that rejects 'high' while accepting
		// 'xhigh' — a max-based probe would record 'xhigh' and pass 'high' through.
		writeCfg();
		const fetchMock = stubStatuses(200, 400, 200, 200, 400); // xhigh, high (rejected), medium, low, none (rejected)
		const res = await POST({ request: probeRequest() });
		expect(await res.json()).toEqual({ model: 'm1', reasoning: ['xhigh', 'medium', 'low'] });
		expect(fetchMock).toHaveBeenCalledTimes(5); // every effort probed, no early stop
		const efforts = fetchMock.mock.calls.map((c) => JSON.parse((c[1] as RequestInit).body as string).reasoning_effort);
		expect(efforts).toEqual(['xhigh', 'high', 'medium', 'low', 'none']);
		expect(loadConfig().servers[0].reasoning).toEqual({ m1: ['xhigh', 'medium', 'low'] });
	});

	it('records an empty set when every effort is rejected', async () => {
		writeCfg();
		stubStatuses(400, 400, 400, 400, 400);
		const res = await POST({ request: probeRequest() });
		expect(await res.json()).toEqual({ model: 'm1', reasoning: [] });
		expect(loadConfig().servers[0].reasoning).toEqual({ m1: [] });
	});

	it('bails with null on a mid-probe 5xx (re-probed next time)', async () => {
		writeCfg();
		stubStatuses(400, 500, 200, 200, 200);
		const res = await POST({ request: probeRequest() });
		expect(await res.json()).toEqual({ model: 'm1', reasoning: null });
		expect(loadConfig().servers[0].reasoning).toBeUndefined();
	});

	it('never overwrites known entries (and doesn’t fetch)', async () => {
		writeCfg({ m1: ['high', 'medium'] });
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		const res = await POST({ request: probeRequest() });
		expect(await res.json()).toEqual({ model: 'm1', reasoning: ['high', 'medium'] });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('writes nothing on other 4xx, 5xx, or network failure', async () => {
		const impls: (() => Promise<Response>)[] = [
			() => Promise.resolve(new Response('auth', { status: 401 })),
			() => Promise.resolve(new Response('slow down', { status: 429 })),
			() => Promise.resolve(new Response('down', { status: 500 })),
			() => Promise.reject(new Error('ECONNREFUSED'))
		];
		for (const impl of impls) {
			writeCfg();
			vi.stubGlobal('fetch', vi.fn().mockImplementation(impl));
			const res = await POST({ request: probeRequest() });
			expect(await res.json()).toEqual({ model: 'm1', reasoning: null });
		}
		expect(loadConfig().servers[0].reasoning).toBeUndefined();
	});

	it('returns inconclusive nulls with no active server (and doesn’t fetch)', async () => {
		writeCfg(undefined, false);
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		const res = await POST({ request: probeRequest() });
		expect(await res.json()).toEqual({ model: 'm1', reasoning: null });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('400s without a model', async () => {
		const res = await POST({
			request: new Request('http://localhost/api/models/probe', {
				method: 'POST',
				body: JSON.stringify({})
			})
		});
		expect(res.status).toBe(400);
	});
});
