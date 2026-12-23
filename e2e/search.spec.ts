import { expect, test } from '@playwright/test';

test('chat search: multi-word precision, quoted phrases, typo rescue, Enter-to-open, and primary phrase jump', async ({
	page
}) => {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(String(e)));
	page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

	await page.goto('/');
	await expect(page.locator('.model-chip-label')).toHaveText('mock-1');

	const seededIds = await page.evaluate(async () => {
		const seed = async (title: string, messages: { role: string; content: string }[]) => {
			const c = await (
				await fetch('/api/conversations', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ title, model: 'mock-1' })
				})
			).json();
			await fetch(`/api/conversations/${c.id}`, {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ messages })
			});
			return c.id as string;
		};

		const filler = 'Introductory filler sentence for scrolling check. '.repeat(8);
		const idExact = await seed('Theme Settings', [
			{ role: 'user', content: 'Help with theme colors' },
			{
				role: 'assistant',
				content: `We start with dark colors briefly here. ${filler} Later you can toggle dark mode directly in settings.`
			}
		]);
		const idReordered = await seed('Color Tweaks', [
			{ role: 'user', content: 'Switch the mode to dark when night falls.' }
		]);
		const idNoise = await seed('Local Model Setup', [
			{ role: 'user', content: 'Run the local model inside a dark terminal window.' }
		]);
		const idRunes = await seed('Frontend Craft', [
			{ role: 'user', content: 'Svelte runes make reactivity explicit and simple.' }
		]);
		return [idExact, idReordered, idNoise, idRunes];
	});

	try {
		await page.reload();
		await expect(page.locator('.conv-list').getByText('Theme Settings')).toBeVisible({ timeout: 10_000 });

		const searchInput = page.locator('.search-input');

		// 1. Multi-word search excludes substring noise ("model") and ranks exact phrase first
		await searchInput.fill('dark mode');
		const hits = page.locator('.search-results .search-hit');
		await expect(hits).toHaveCount(2, { timeout: 10_000 });
		await expect(hits.nth(0)).toContainText('Theme Settings');
		await expect(hits.nth(0).locator('.search-snippet')).toContainText('dark mode');
		await expect(hits.nth(1)).toContainText('Color Tweaks');

		// 2. Quoted phrase strictly requires contiguous "dark mode"
		await searchInput.fill('"dark mode"');
		await expect(hits).toHaveCount(1, { timeout: 10_000 });
		await expect(hits.nth(0)).toContainText('Theme Settings');

		// 3. Single Enter press after results settle immediately opens the selected hit
		// and tags the exact phrase ("dark mode") as .search-jump-primary (not the earlier isolated "dark")
		await searchInput.press('Enter');
		const primaryMark = page.locator('.msg[data-msg-index="1"] .search-jump-primary');
		await expect(primaryMark).toBeVisible({ timeout: 5_000 });
		await expect(primaryMark).toHaveText('dark mode');

		// 4. Typo rescue shows the subtle "Closest matches" header and highlights the matched word
		await searchInput.fill('svlete runes');
		await expect(page.locator('.search-fuzzy-note')).toHaveText('Closest matches', { timeout: 10_000 });
		await expect(hits).toHaveCount(1);
		await expect(hits.nth(0)).toContainText('Frontend Craft');
		await expect(hits.nth(0).locator('.search-mark').first()).toContainText(/Svelte/i);

		await page.locator('.search-clear').click();
		expect(errors).toEqual([]);
	} finally {
		await page.evaluate(async (ids) => {
			for (const id of ids) {
				await fetch(`/api/conversations/${id}`, { method: 'DELETE' });
			}
		}, seededIds);
	}
});
