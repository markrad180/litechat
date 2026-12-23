import { mkdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import { saveConfig } from '../../src/lib/config.js'; // relative + .js: Playwright's loader ignores the package import map
import { DATA_ROOT, ENV, FRAMES_DIR, HOME_DIR, MOCK_PORT } from './env.js';
import {
	CONTEXT,
	HERO_ANSWER,
	HERO_REASONING,
	HERO_TITLE,
	IMAGE_ANSWER,
	IMAGE_TITLE,
	MODELS,
	TAILORED_ANSWER
} from './content.js';

// A scripted mock model server for the README shots. It answers /v1/models with
// realistic model ids and streams canned demo replies picked by prompt keywords.

const HOST = '127.0.0.1';

function sse(res: http.ServerResponse, delta: Record<string, unknown>) {
	res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
}

// Split into small word groups so the stream looks like real token output.
function chunks(text: string, size = 2): string[] {
	const words = text.split(/(\s+)/);
	const out: string[] = [];
	for (let i = 0; i < words.length; i += size * 2) out.push(words.slice(i, i + size * 2).join(''));
	return out;
}

async function stream(res: http.ServerResponse, opts: { reasoning?: string; content: string; tick?: number }) {
	const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
	const tick = opts.tick ?? 20;
	res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
	if (opts.reasoning) {
		for (const c of chunks(opts.reasoning, 4)) {
			sse(res, { reasoning_content: c });
			await sleep(tick);
		}
	}
	for (const c of chunks(opts.content, 3)) {
		sse(res, { content: c });
		await sleep(tick);
	}
	res.write(
		`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 1843, completion_tokens: 312 } })}\n\n`
	);
	res.write('data: [DONE]\n\n');
	res.end();
}

export default async function globalSetup(): Promise<() => Promise<void>> {
	Object.assign(process.env, ENV); // saveConfig resolves paths from these
	rmSync(DATA_ROOT, { recursive: true, force: true });
	rmSync(HOME_DIR, { recursive: true, force: true });
	rmSync(FRAMES_DIR, { recursive: true, force: true });
	mkdirSync(DATA_ROOT, { recursive: true });
	mkdirSync(HOME_DIR, { recursive: true });

	const reasoning = Object.fromEntries(MODELS.map((m) => [m, ['none', 'low', 'medium', 'high']])) as Record<
		string,
		('none' | 'low' | 'medium' | 'high')[]
	>;
	saveConfig({
		servers: [
			{
				id: 'home',
				name: 'Home llama.cpp',
				baseUrl: `http://${HOST}:${MOCK_PORT}/v1`,
				apiKey: '',
				models: MODELS,
				modelContext: CONTEXT,
				vision: { 'qwen3-30b-a3b': true, 'gemma-3-27b-it': true },
				reasoning,
				lastModel: 'qwen3-30b-a3b'
			},
			{
				id: 'openrouter',
				name: 'OpenRouter',
				baseUrl: 'https://openrouter.ai/api/v1',
				apiKey: 'sk-or-demo',
				models: Array.from({ length: 342 }, (_, i) => `model-${i}`)
			},
			{
				id: 'litellm',
				name: 'Office LiteLLM',
				baseUrl: 'http://litellm.office.lan:4000/v1',
				apiKey: 'sk-demo',
				models: Array.from({ length: 12 }, (_, i) => `model-${i}`)
			}
		],
		activeServerId: 'home',
		theme: 'light',
		contextReserve: 0.11
	});

	const server = http.createServer((req, res) => {
		const url = req.url ?? '';
		if (req.method === 'GET' && url.startsWith('/v1/models')) {
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(JSON.stringify({ data: MODELS.map((id) => ({ id, max_model_len: CONTEXT[id] })) }));
			return;
		}
		if (req.method === 'POST' && url.startsWith('/v1/chat/completions')) {
			let body = '';
			req.on('data', (c) => (body += c));
			req.on('end', () => {
				let parsed: { stream?: boolean; messages?: unknown[] } = {};
				try {
					parsed = JSON.parse(body);
				} catch {
					/* empty */
				}
				const text = JSON.stringify(parsed.messages ?? []);
				if (!parsed.stream) {
					const title = text.includes('chart') ? IMAGE_TITLE : HERO_TITLE;
					res.writeHead(200, { 'content-type': 'application/json' });
					res.end(JSON.stringify({ choices: [{ message: { content: title } }], usage: { prompt_tokens: 10, completion_tokens: 4 } }));
					return;
				}
				if (text.includes('Tailoring instruction')) return void stream(res, { content: TAILORED_ANSWER, tick: 22 });
				if (text.includes('image_url')) return void stream(res, { content: IMAGE_ANSWER, tick: 22 });
				return void stream(res, { reasoning: HERO_REASONING, content: HERO_ANSWER });
			});
			return;
		}
		res.writeHead(404);
		res.end();
	});
	await new Promise<void>((resolve) => server.listen(MOCK_PORT, HOST, resolve));
	return async () => {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	};
}
