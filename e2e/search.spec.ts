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
		const idBurger = await seed('Dinner Ideas', [
			{ role: 'user', content: 'Let us make a smash burger tonight.' },
			{ role: 'assistant', content: 'Great idea, start with 80/20 ground beef.' },
			{ role: 'user', content: 'Should I toast the burger buns?' },
			{ role: 'assistant', content: 'Yes, buttered brioche makes the best cheeseburger.' }
		]);
		const idCheeseburger = await seed('Cheeseburger Notes', [
			{ role: 'user', content: 'Try smoked gouda on your cheeseburger.' }
		]);
		return [idExact, idReordered, idNoise, idRunes, idBurger, idCheeseburger];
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
		await expect(page.locator('.search-match-bar .smb-count')).toHaveText('1 / 1');

		// 4. Typo rescue shows the subtle "Closest matches" header and highlights the matched word
		await searchInput.fill('svlete runes');
		await expect(page.locator('.search-fuzzy-note')).toHaveText('Closest matches', { timeout: 10_000 });
		await expect(hits).toHaveCount(1);
		await expect(hits.nth(0)).toContainText('Frontend Craft');
		await expect(hits.nth(0).locator('.search-mark').first()).toContainText(/Svelte/i);

		// 5. Compound suffix matching (`burger` -> `cheeseburger`), Related matches divider, and multi-match stepping
		await searchInput.fill('burger');
		await expect(hits).toHaveCount(2, { timeout: 10_000 });
		await expect(hits.nth(0)).toContainText('Dinner Ideas');
		await expect(hits.nth(0)).toContainText('3 matches');
		await expect(page.locator('.search-section-divider')).toHaveText('Related matches');
		await expect(hits.nth(1)).toContainText('Cheeseburger Notes');

		// Clicking multi-match chat opens floating match navigator and steps cleanly through all 3 matching messages
		await hits.nth(0).click();
		const matchBar = page.locator('.search-match-bar');
		await expect(matchBar).toBeVisible({ timeout: 5_000 });
		await expect(matchBar.locator('.smb-count')).toHaveText(/^[1-3] \/ 3$/);
		const initialLabel = await matchBar.locator('.smb-count').innerText();
		await matchBar.getByRole('button', { name: 'Next match' }).click();
		await expect(matchBar.locator('.smb-count')).not.toHaveText(initialLabel);
		await matchBar.getByRole('button', { name: 'Close match navigator' }).click();
		await expect(matchBar).toHaveCount(0);

		// 6. Filter popover syncs with typed operators (`from:assistant`)
		await page.getByRole('button', { name: 'Search filters' }).click();
		await page.locator('.search-filter-popover').getByRole('button', { name: 'Assistant' }).click();
		await expect(searchInput).toHaveValue('from:assistant burger');
		await expect(hits).toHaveCount(1, { timeout: 10_000 });
		await expect(hits.nth(0)).toContainText('Dinner Ideas');

		await page.locator('.search-clear').click();

		// 7. Regression: clearing search and switching chats never leaves stale highlighted user prompt text
		await searchInput.fill('cheeseburger');
		await expect(hits).toHaveCount(2, { timeout: 10_000 });
		await hits.nth(0).click();
		await expect(page.locator('.msg[data-msg-index="0"] .search-jump-mark').first()).toContainText(/cheeseburger/i);
		await page.locator('.search-clear').click();
		await page.locator('.conv-list .title', { hasText: 'Frontend Craft' }).click();
		await expect(page.locator('.msg[data-msg-index="0"] .content')).toContainText('Svelte runes');
		await expect(page.locator('.msg[data-msg-index="0"] .content')).not.toContainText(/cheeseburger/i);

		expect(errors).toEqual([]);
	} finally {
		await page.evaluate(async (ids) => {
			for (const id of ids) {
				await fetch(`/api/conversations/${id}`, { method: 'DELETE' });
			}
		}, seededIds);
	}
});
