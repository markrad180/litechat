import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { chromium, expect, test, type Page } from '@playwright/test';
import {
	CHART_HTML,
	FOLDERS,
	HERO_PROMPT,
	HERO_TITLE,
	IMAGE_NAME,
	IMAGE_PROMPT,
	IMAGE_TITLE,
	PDF_HTML,
	PDF_NAME,
	SEED_CHATS
} from './content.js';
import { DATA_ROOT, FRAMES_DIR, OUT_DIR, ROOT } from './env.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const THEMES = ['light', 'dark'] as const;
type Theme = (typeof THEMES)[number];

test.use({ deviceScaleFactor: 2 });

// Still: 2× PNG → lossy WebP (visually crisp for UI, a fraction of the bytes).
async function still(page: Page, name: string, clip?: { x: number; y: number; width: number; height: number }) {
	await sleep(350); // let transitions settle
	const png = path.join(FRAMES_DIR, `${name}.png`);
	await page.screenshot({ path: png, clip });
	execFileSync('cwebp', ['-quiet', '-q', '86', '-m', '6', '-sharp_yuv', png, '-o', path.join(OUT_DIR, `${name}.webp`)]);
}

// Real files for the demo: a PDF and a chart PNG, rendered by a throwaway browser.
async function makeAssets(): Promise<{ pdf: Buffer; chart: Buffer }> {
	const browser = await chromium.launch();
	const page = await browser.newPage({ viewport: { width: 640, height: 400 } });
	await page.setContent(PDF_HTML);
	const pdf = await page.pdf({ format: 'Letter' });
	await page.setContent(CHART_HTML);
	const chart = await page.screenshot({ clip: { x: 0, y: 0, width: 640, height: 400 } });
	await browser.close();
	return { pdf, chart };
}

async function seed(page: Page) {
	await page.evaluate(
		async ({ folders, chats }) => {
			const post = (url: string, body: unknown) =>
				fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
			const ids: Record<string, string> = {};
			for (const f of folders) ids[f.key] = (await post('/api/folders', { name: f.name, parentId: f.parent ? ids[f.parent] : null })).id;
			for (const c of [...chats].sort((a, b) => b.ageMin - a.ageMin)) {
				const conv = await post('/api/conversations', { title: c.title, model: c.model });
				await fetch(`/api/conversations/${conv.id}`, {
					method: 'PUT',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						messages: [
							{ role: 'user', content: c.user },
							{ role: 'assistant', content: c.assistant, model: c.model }
						],
						lastModel: c.model,
						folderId: c.folder ? ids[c.folder] : null,
						pinned: !!c.pinned,
						starred: !!c.starred
					})
				});
			}
		},
		{ folders: FOLDERS, chats: SEED_CHATS }
	);

	// Backdate seeded conversations on disk so the sidebar shows varied timestamps instead of "now".
	const ageByTitle = new Map(SEED_CHATS.map((c) => [c.title, c.ageMin]));
	const convDir = path.join(DATA_ROOT, 'conversations');
	const now = Date.now();
	for (const file of readdirSync(convDir).filter((f) => f.endsWith('.json'))) {
		const full = path.join(convDir, file);
		const conv = JSON.parse(readFileSync(full, 'utf8')) as { title: string; createdAt: number; updatedAt: number };
		const ageMin = ageByTitle.get(conv.title);
		if (ageMin !== undefined) {
			const ts = now - ageMin * 60_000;
			conv.createdAt = ts;
			conv.updatedAt = ts;
			writeFileSync(full, JSON.stringify(conv, null, '\t'), 'utf8');
		}
	}
}

async function deleteByTitle(page: Page, titles: string[]) {
	await page.evaluate(async (titles) => {
		const list = (await (await fetch('/api/conversations')).json()) as { id: string; title: string }[];
		for (const c of list) if (titles.includes(c.title)) await fetch(`/api/conversations/${c.id}`, { method: 'DELETE' });
	}, titles);
}

async function setTheme(page: Page, theme: Theme) {
	await page.evaluate(
		(theme) => fetch('/api/config', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ theme }) }),
		theme
	);
	await page.goto('/');
	await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
	// Reset model selection in case a previous shot switched to gemma-3-27b-it.
	const label = page.locator('.model-chip-label');
	if ((await label.textContent())?.trim() !== 'qwen3-30b-a3b') {
		await page.locator('.model-chip').click();
		await page.locator('.model-row', { hasText: 'qwen3-30b-a3b' }).click();
	}
	await expect(label).toHaveText('qwen3-30b-a3b');
}

// Hero: drop a PDF → ask about it → the answer streams. Frames are grabbed
// continuously at CSS (1×) scale and stitched into a ~7s animated WebP.
async function hero(page: Page, theme: Theme, pdf: Buffer) {
	const dir = path.join(FRAMES_DIR, `hero-${theme}`);
	mkdirSync(dir, { recursive: true });
	const frames: { t: number; buf: Buffer }[] = [];
	let capturing = true;
	const loop = (async () => {
		while (capturing) {
			const t = Date.now();
			frames.push({ t, buf: await page.screenshot({ scale: 'css' }) });
			await sleep(Math.max(0, 85 - (Date.now() - t)));
		}
	})();

	await sleep(500);
	await page.evaluate(
		({ b64, name }) => {
			const bin = atob(b64);
			const bytes = new Uint8Array(bin.length);
			for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
			const dt = new DataTransfer();
			dt.items.add(new File([bytes], name, { type: 'application/pdf' }));
			(window as unknown as { __dt: DataTransfer }).__dt = dt;
			document.querySelector('.shell')!.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true }));
		},
		{ b64: pdf.toString('base64'), name: PDF_NAME }
	);
	await expect(page.locator('.drop-overlay')).toBeVisible();
	await sleep(650);
	await page.evaluate(() => {
		const dt = (window as unknown as { __dt: DataTransfer }).__dt;
		document.querySelector('.shell')!.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
	});
	await expect(page.locator('.composer-card .att-chip.ready')).toBeVisible({ timeout: 15_000 });
	await sleep(300);
	const ta = page.locator('.composer-card textarea');
	await ta.pressSequentially(HERO_PROMPT, { delay: 20 });
	await sleep(220);
	await ta.press('Enter');
	await expect(page.locator('[aria-label="Assistant is working"]')).toBeVisible();
	await expect(page.locator('[aria-label="Assistant is working"]')).toBeHidden({ timeout: 30_000 });
	await expect(page.locator('.conv-list').getByText(HERO_TITLE)).toBeVisible({ timeout: 10_000 });
	await sleep(300);
	capturing = false;
	await loop;

	const args = ['-loop', '0', '-mixed', '-m', '4'];
	frames.forEach((f, i) => {
		const file = path.join(dir, `${String(i).padStart(4, '0')}.png`);
		writeFileSync(file, f.buf);
		const next = frames[i + 1];
		const d = next ? next.t - f.t : 2400; // hold the finished answer before looping
		args.push('-d', String(d), '-lossy', '-q', '74', file);
	});
	args.push('-o', path.join(OUT_DIR, `hero-${theme}.webp`));
	execFileSync('img2webp', args);
}

// Response Tailor: run Condense + Bullet to create v2 (‹ 2/2 ›), then re-open
// the Response Tailor on v2 so both the active presets and the version switcher are visible.
async function tailor(page: Page, theme: Theme) {
	const msg = page.locator('.msg.assistant').last();
	await msg.hover();
	await msg.locator('[aria-label="Tailor response"]').click();
	const pop = page.locator('.tailor-popover');
	await expect(pop).toBeVisible();
	await pop.locator('.tailor-pill', { hasText: 'Condense' }).click();
	await pop.locator('.tailor-pill', { hasText: 'Bullet' }).click();
	await expect(page.locator('.tailor-preview-chain')).toHaveText('Condense + Bullet');
	await page.locator('.tailor-run-btn').click();
	await expect(page.locator('.ver-count')).toHaveText('2/2', { timeout: 20_000 });

	// Re-open the Response Tailor on v2 so Condense + Bullet AND ‹ 2/2 › show together.
	await msg.hover();
	await msg.locator('[aria-label="Tailor response"]').click();
	await expect(pop).toBeVisible();
	await page.mouse.move(5, 5);
	await still(page, `tailor-${theme}`);
	await page.keyboard.press('Escape');
	await expect(pop).toBeHidden();
}

async function imageChat(page: Page, theme: Theme, chart: Buffer) {
	await page.locator('.new-btn').click();
	await page.locator('.model-chip').click();
	await page.locator('.model-row', { hasText: 'gemma-3-27b-it' }).click();
	await page.locator('.file-input').setInputFiles({ name: IMAGE_NAME, mimeType: 'image/png', buffer: chart });
	await expect(page.locator('.composer-card .att-chip.ready')).toBeVisible({ timeout: 15_000 });
	const ta = page.locator('.composer-card textarea');
	await ta.fill(IMAGE_PROMPT);
	await ta.press('Enter');
	await expect(page.locator('[aria-label="Assistant is working"]')).toBeHidden({ timeout: 30_000 });
	await expect(page.locator('.conv-list').getByText(IMAGE_TITLE)).toBeVisible({ timeout: 10_000 });
	await page.mouse.move(5, 5);
	await still(page, `vision-${theme}`);
}

async function servers(page: Page, theme: Theme) {
	await page.getByRole('button', { name: 'Settings' }).click();
	await page.getByRole('button', { name: 'Manage servers' }).click();
	await expect(page.locator('.server-tile.active')).toBeVisible();
	await page.mouse.move(5, 5);
	// Crop excess vertical empty space below the 2×2 server grid.
	await still(page, `servers-${theme}`, { x: 0, y: 0, width: 1280, height: 540 });
	await page.getByRole('button', { name: 'Close servers' }).click();
}

async function storage(page: Page, theme: Theme) {
	// Show a cloud-synced folder instead of the scratch path this run really uses.
	await page.route('**/api/storage', async (route) => {
		const response = await route.fetch();
		const json = await response.json();
		Object.assign(json, {
			dataDir: '~/Library/Mobile Documents/com~apple~CloudDocs/LiteChat',
			isCustom: true,
			envOverride: false,
			pickerSupported: true
		});
		await route.fulfill({ response, json });
	});
	await page.getByRole('button', { name: 'Settings' }).click();
	await page.locator('.settings-tabs').getByRole('button', { name: 'Storage' }).click();
	await expect(page.locator('.storage-path')).toContainText('CloudDocs');
	await page.mouse.move(5, 5);
	await still(page, `storage-${theme}`);
	await page.getByRole('button', { name: 'Close settings' }).click();
	await page.unroute('**/api/storage');
}

function exportStaticIcons() {
	copyFileSync(path.join(ROOT, 'src', 'lib', 'assets', 'favicon.svg'), path.join(OUT_DIR, 'logo.svg'));
	if (process.platform === 'darwin') {
		const icns = path.join(ROOT, 'LiteChat.app', 'Contents', 'Resources', 'LiteChat.icns');
		execFileSync('sips', ['-s', 'format', 'png', '-z', '160', '160', icns, '--out', path.join(OUT_DIR, 'app-icon.png')]);
	}
}

test('README screenshots and hero animation', async ({ page }) => {
	rmSync(FRAMES_DIR, { recursive: true, force: true });
	mkdirSync(FRAMES_DIR, { recursive: true });
	mkdirSync(OUT_DIR, { recursive: true });
	exportStaticIcons();
	const { pdf, chart } = await makeAssets();

	await page.goto('/');
	await seed(page);

	for (const theme of THEMES) {
		await deleteByTitle(page, [HERO_TITLE, IMAGE_TITLE]);
		await setTheme(page, theme);
		await hero(page, theme, pdf);
		await tailor(page, theme);
		await imageChat(page, theme, chart);
		await servers(page, theme);
		await storage(page, theme);
	}
});
