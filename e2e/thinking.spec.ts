import { expect, test } from '@playwright/test';
import { THINKING_VERB_THEMES } from '../src/lib/thinking-verbs.js';

const CULINARY_VERBS = new Set(THINKING_VERB_THEMES.find((t) => t.id === 'culinary')!.verbs);

test('thinking block: scroll-away + Latest re-lock during stream, close while streaming + status badge, theme settings, and Latest when finished', async ({
	page
}) => {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(String(e)));
	page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

	await page.goto('/');
	await expect(page.locator('.model-chip-label')).toHaveText('mock-1');

	// Narrow thinking status themes to Kitchen & Culinary only via Settings -> Visual
	await page.getByRole('button', { name: 'Settings' }).click();
	await page.locator('.settings-tabs').getByRole('button', { name: 'Visual' }).click();
	const themeGroup = page.locator('.verb-themes-grid');
	await expect(themeGroup.locator('.verb-theme-chip')).toHaveCount(10);
	for (const theme of THINKING_VERB_THEMES) {
		if (theme.id === 'culinary') continue;
		await themeGroup.getByRole('button', { name: theme.label, exact: true }).click();
	}
	const culinaryChip = themeGroup.getByRole('button', { name: 'Kitchen & Culinary', exact: true });
	await expect(culinaryChip).toHaveAttribute('aria-pressed', 'true');
	// Clicking the sole remaining active theme must keep it active (minimum 1)
	await culinaryChip.click();
	await expect(culinaryChip).toHaveAttribute('aria-pressed', 'true');
	await page.getByRole('button', { name: 'Close settings' }).click();

	const ta = page.locator('.composer-card textarea');
	await ta.fill('THINK_LONG');
	await ta.press('Enter');

	const liveMsg = page.locator('.msg.live');
	const details = liveMsg.locator('details.thinking');
	const pre = details.locator('.thinking-body pre');
	const latestBtn = details.locator('.thinking-latest');
	const thinkingBadge = liveMsg.locator('.thinking-badge');

	// Starts open while streaming and overflows 240px after ~18 lines
	await expect(details).toHaveAttribute('open', '');
	await expect(pre).toContainText('Reasoning step 20:', { timeout: 10_000 });

	// Expanded thinking box -> collapsed status badge is hidden; auto-following -> Latest chip is hidden
	await expect(thinkingBadge).toHaveCount(0);
	await expect(latestBtn).toHaveCount(0);

	// 1. Scroll up inside the thinking box -> unlocks auto-follow and shows Latest
	await pre.evaluate((el) => {
		el.scrollTop = 0;
		el.dispatchEvent(new Event('scroll'));
	});
	await expect(latestBtn).toBeVisible();
	// Wait for several more reasoning tokens and confirm we stayed scrolled away (not yanked back)
	await expect(pre).toContainText('Reasoning step 28:', { timeout: 10_000 });
	const scrollWhileUnpinned = await pre.evaluate((el) => el.scrollTop);
	expect(scrollWhileUnpinned).toBeLessThan(20);

	// 2. Click Latest -> returns to bottom, hides Latest, and re-locks auto-follow
	await latestBtn.click();
	await expect(latestBtn).toHaveCount(0, { timeout: 5_000 });
	await expect(pre).toContainText('Reasoning step 36:', { timeout: 10_000 });
	const distAfterRelock = await pre.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
	expect(distAfterRelock).toBeLessThan(12);

	// 3. Click the Thinking pill while still streaming -> closes, STAYS closed, and shows a Culinary status verb next to Assistant
	await details.locator('summary.thinking-pill').click();
	await expect(details).not.toHaveAttribute('open', '');
	await expect(thinkingBadge).toBeVisible();
	const badgeText = (await thinkingBadge.locator('.thinking-verb').textContent())?.trim() ?? '';
	expect(badgeText.endsWith('…')).toBe(true);
	expect(CULINARY_VERBS.has(badgeText.slice(0, -1))).toBe(true);

	await expect(pre).toContainText('Reasoning step 46:', { timeout: 10_000 });
	await expect(details).not.toHaveAttribute('open', '');
	await expect(thinkingBadge).toBeVisible();

	// 4. Wait for the turn to finish -> badge gone, test Latest on persisted (non-streaming) thinking block
	await expect(page.getByText('Final answer after thinking.')).toBeVisible({ timeout: 20_000 });
	await expect(page.locator('.thinking-badge')).toHaveCount(0);

	const doneDetails = page.locator('.msg.assistant:not(.live) details.thinking').last();
	const donePre = doneDetails.locator('.thinking-body pre');
	const doneLatest = doneDetails.locator('.thinking-latest');

	await expect(doneDetails).not.toHaveAttribute('open', '');
	await doneDetails.locator('summary.thinking-pill').click();
	await expect(doneDetails).toHaveAttribute('open', '');

	// Long finished thinking block starts at top -> Latest appears and jumps to very end
	await expect(doneLatest).toBeVisible({ timeout: 5_000 });
	await doneLatest.click();
	await expect(doneLatest).toHaveCount(0, { timeout: 5_000 });
	const doneDist = await donePre.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
	expect(doneDist).toBeLessThan(12);

	// Scrolling back up inside finished thinking block brings Latest back
	await donePre.evaluate((el) => {
		el.scrollTop = 0;
		el.dispatchEvent(new Event('scroll'));
	});
	await expect(doneLatest).toBeVisible();

	// Restore all themes via "Select all" and clean up test conversation
	await page.getByRole('button', { name: 'Settings' }).click();
	await page.locator('.settings-tabs').getByRole('button', { name: 'Visual' }).click();
	await page.locator('.verb-themes-all').click();
	await expect(page.locator('.verb-themes-count')).toContainText('All 10 active');
	await page.getByRole('button', { name: 'Close settings' }).click();

	const convId = await page.evaluate(() => location.hash.slice(1));
	if (convId) {
		await page.evaluate((id) => fetch(`/api/conversations/${id}`, { method: 'DELETE' }), convId);
	}

	expect(errors).toEqual([]);
});

test('thinking status badge re-appears with a new verb (and hides caret) when model thinks again after tool + output', async ({
	page
}) => {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(String(e)));
	page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

	await page.goto('/');
	await expect(page.locator('.model-chip-label')).toHaveText('mock-1');

	const ta = page.locator('.composer-card textarea');
	await ta.fill('THINK_TOOL_RETHINK');
	await ta.press('Enter');

	const liveMsg = page.locator('.msg.live');
	const details = liveMsg.locator('details.thinking');
	const thinkingBadge = liveMsg.locator('.thinking-badge');

	// Collapse round-1 thinking and capture the first verb
	await expect(details).toHaveAttribute('open', '');
	await details.locator('summary.thinking-pill').click();
	await expect(thinkingBadge).toBeVisible();
	const firstVerb = (await thinkingBadge.locator('.thinking-verb').textContent())?.trim() ?? '';
	expect(firstVerb.endsWith('…')).toBe(true);

	// Wait for post-tool interim output + round-2 thinking to kick in:
	// collapsed state must persist through the tool call, blinking caret must hide,
	// and a DIFFERENT thinking verb must appear next to Assistant
	await expect(liveMsg.locator('.thinking-body pre')).toContainText('Post-output rethink 3', { timeout: 10_000 });
	await expect(details).not.toHaveAttribute('open', '');
	await expect(liveMsg.locator('.caret')).toHaveCount(0);
	await expect(thinkingBadge).toBeVisible();
	const secondVerb = (await thinkingBadge.locator('.thinking-verb').textContent())?.trim() ?? '';
	expect(secondVerb.endsWith('…')).toBe(true);
	expect(secondVerb).not.toBe(firstVerb);

	// Expanding the thinking block mid-rethink hides the verb badge immediately
	await details.locator('summary.thinking-pill').click();
	await expect(details).toHaveAttribute('open', '');
	await expect(thinkingBadge).toHaveCount(0);

	// Turn finishes with final answer and clears badge
	await expect(page.getByText('Final verified answer is 4.')).toBeVisible({ timeout: 15_000 });
	await expect(page.locator('.thinking-badge')).toHaveCount(0);

	// Intermediate tool-call message must not show Copy or Tailor buttons; final answer must show both
	const intermediateMsg = page.locator('.msg.assistant', { hasText: 'Checking with calculator...' });
	await expect(intermediateMsg).toBeVisible();
	await expect(intermediateMsg.locator('[aria-label="Copy response"]')).toHaveCount(0);
	await expect(intermediateMsg.locator('[aria-label="Tailor response"]')).toHaveCount(0);

	const finalMsg = page.locator('.msg.assistant', { hasText: 'Final verified answer is 4.' });
	await expect(finalMsg.locator('[aria-label="Copy response"]')).toHaveCount(1);
	await expect(finalMsg.locator('[aria-label="Tailor response"]')).toHaveCount(1);

	const convId = await page.evaluate(() => location.hash.slice(1));
	if (convId) {
		await page.evaluate((id) => fetch(`/api/conversations/${id}`, { method: 'DELETE' }), convId);
	}

	expect(errors).toEqual([]);
});
