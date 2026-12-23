import { expect, test } from '@playwright/test';

test('sync banner: no false trigger after auto-title; real external edit shows banner and Reload works', async ({
	page
}) => {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(String(e)));
	page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

	await page.goto('/');
	await expect(page.locator('.model-chip-label')).toHaveText('mock-1');

	// 1. Send first message in a new chat -> triggers background auto-titling
	const ta = page.locator('.composer-card textarea');
	await ta.fill('Sync banner regression check');
	await ta.press('Enter');
	await expect(page.getByText('tok29')).toBeVisible({ timeout: 20_000 });
	await expect(page.locator('.conv-list').getByText('E2E: Sync banner regression c')).toBeVisible({
		timeout: 15_000
	});

	const convId = await page.evaluate(() => location.hash.slice(1));
	expect(convId).toBeTruthy();

	try {
		// Focus refresh must NOT show the external-update banner after our own auto-title
		const focusSync = page.waitForResponse(
			(r) => r.url().endsWith('/api/conversations') && r.request().method() === 'GET'
		);
		await page.evaluate(() => window.dispatchEvent(new Event('focus')));
		await focusSync;
		await expect(page.locator('.sync-banner')).toHaveCount(0);

		// 2. Real external edit on disk -> focus shows banner, and Reload pulls the new message in
		await page.reload();
		await expect(page.getByText('tok29')).toBeVisible({ timeout: 10_000 });

		await page.evaluate(async (id) => {
			const cur = await (await fetch(`/api/conversations/${id}`)).json();
			await fetch(`/api/conversations/${id}`, {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					messages: [...cur.messages, { role: 'assistant', content: 'External sync update from another device' }]
				})
			});
		}, convId);

		await page.evaluate(() => window.dispatchEvent(new Event('focus')));
		const banner = page.locator('.sync-banner');
		await expect(banner).toBeVisible({ timeout: 10_000 });
		await banner.getByRole('button', { name: 'Reload' }).click();

		await expect(page.getByText('External sync update from another device')).toBeVisible({ timeout: 10_000 });
		await expect(banner).toHaveCount(0);
		expect(errors).toEqual([]);
	} finally {
		if (convId) {
			await page.evaluate((id) => fetch(`/api/conversations/${id}`, { method: 'DELETE' }), convId);
		}
	}
});
