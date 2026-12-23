import { expect, test } from '@playwright/test';

const MOCK = 'http://127.0.0.1:9977';

async function setMockModels(state: { status?: number; data?: Record<string, unknown>[] }) {
	const res = await fetch(`${MOCK}/v1/mock-models`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(state)
	});
	expect(res.ok).toBe(true);
}

test('active server refreshes models on startup, handles empty/offline, and refreshes on server activation', async ({
	page
}) => {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(String(e)));
	page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

	// Snapshot the baseline e2e config so subsequent specs always see the clean seed.
	await page.goto('/');
	await expect(page.locator('.model-chip-label')).toHaveText('mock-1');
	const baselineConfig = await page.evaluate(async () => (await fetch('/api/config')).json());

	try {
		// 1. Server swaps its available models while app is closed -> next startup refreshes automatically.
		await setMockModels({ status: 200, data: [{ id: 'mock-2' }, { id: 'mock-3' }] });
		await page.reload();

		await expect(page.locator('.model-chip-label')).toHaveText('mock-2');
		await page.locator('.model-chip').click();
		await expect(page.locator('.model-row')).toHaveText(['mock-2', 'mock-3']);
		await page.keyboard.press('Escape');

		// 2. Server responds 200 with 0 models -> dropdown reflects live empty list.
		await setMockModels({ status: 200, data: [] });
		await page.reload();

		await expect(page.locator('.model-chip-label')).toHaveText('Choose model');
		await page.locator('.model-chip').click();
		await expect(page.locator('.model-row')).toHaveCount(0);
		await page.keyboard.press('Escape');

		// 3. Server is unreachable / failing on startup -> fails silently and keeps cached models.
		await setMockModels({ status: 200, data: [{ id: 'cached-model' }] });
		await page.reload();
		await expect(page.locator('.model-chip-label')).toHaveText('cached-model');

		await setMockModels({ status: 503, data: [] });
		await page.reload();
		await expect(page.locator('.model-chip-label')).toHaveText('cached-model');
		await expect(page.locator('.error-banner')).toHaveCount(0);

		// 4. Switching active server via Manage Servers ("Activate") refreshes the newly activated server's models.
		await page.evaluate(async (base) => {
			const cfg = await (await fetch('/api/config')).json();
			const servers = [
				...cfg.servers,
				{
					id: 'e2e-second',
					name: 'Second Mock',
					baseUrl: `${base}/v1`,
					apiKey: 'test',
					models: ['stale-second-model']
				}
			];
			await fetch('/api/config', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ servers })
			});
		}, MOCK);
		await setMockModels({ status: 200, data: [{ id: 'server1-only' }] });
		await page.reload();
		await expect(page.locator('.model-chip-label')).toHaveText('server1-only');

		await setMockModels({ status: 200, data: [{ id: 'live-second-model' }, { id: 'live-second-alt' }] });
		await page.getByRole('button', { name: 'Settings' }).click();
		await page.getByRole('button', { name: 'Manage servers' }).click();
		const secondTile = page.locator('.server-tile', { hasText: 'Second Mock' });
		await expect(secondTile).toBeVisible();
		await expect(secondTile).toContainText('1 model');
		await secondTile.getByRole('button', { name: 'Activate' }).click();
		// Tile model count updates reactively once background refresh finishes
		await expect(secondTile).toContainText('2 models');
		await page.getByRole('button', { name: 'Close servers' }).click();

		await expect(page.locator('.model-chip-label')).toHaveText('live-second-model');
		await page.locator('.model-chip').click();
		await expect(page.locator('.model-row')).toHaveText(['live-second-model', 'live-second-alt']);
		await page.keyboard.press('Escape');

		expect(errors).toEqual([]);
	} finally {
		await setMockModels({ status: 200, data: [{ id: 'mock-1' }] });
		await page.evaluate(async (cfg) => {
			await fetch('/api/config', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(cfg)
			});
		}, baselineConfig);
	}
});
