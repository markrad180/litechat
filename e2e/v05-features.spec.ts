import { expect, test } from '@playwright/test';

const RED_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';

test('v0.5.0 features: links, clipboard paste, folders, pin/star, search, tailoring, settings', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(String(e)));
	page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

	await page.goto('/');
	await expect(page.getByText('mock-1', { exact: true })).toBeVisible();

	// 1. Seed a conversation via API to test Links in New Tabs & Jump-to-Message Search
	const seeded = await page.evaluate(async () => {
		const c = await (
			await fetch('/api/conversations', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title: 'V05 Link & Search Chat', model: 'mock-1' })
			})
		).json();
		await fetch(`/api/conversations/${c.id}`, {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				messages: [
					{ role: 'user', content: 'First message' },
					{
						role: 'assistant',
						content:
							'Visit [Example Docs](https://example.com/docs) or [Bad](javascript:alert(1)). Unique token: quantum_pineapple_42.'
					}
				]
			})
		});
		return c.id as string;
	});

	await page.reload();
	await page.locator('.conv-list').getByText('V05 Link & Search Chat').click();

	// Verify markdown link attributes and XSS stripping
	const extLink = page.locator('.msg.assistant .md a', { hasText: 'Example Docs' });
	await expect(extLink).toBeVisible();
	await expect(extLink).toHaveAttribute('target', '_blank');
	await expect(extLink).toHaveAttribute('rel', 'noopener noreferrer');
	await expect(page.locator('.msg.assistant .md a', { hasText: 'Bad' })).toHaveCount(0);
	await expect(page.locator('.msg.assistant .md')).toContainText('Bad');

	// 2. Clipboard paste image into composer
	const ta = page.locator('.composer-card textarea');
	await ta.focus();
	await ta.evaluate((el, b64) => {
		const bin = atob(b64);
		const bytes = new Uint8Array(bin.length);
		for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
		const file = new File([bytes], 'image.png', { type: 'image/png' });
		const dt = new DataTransfer();
		dt.items.add(file);
		const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
		el.dispatchEvent(ev);
	}, RED_PNG_B64);

	await expect(page.locator('.composer-card .att-chip.ready')).toBeVisible({ timeout: 10_000 });
	await expect(page.locator('.composer-card .att-chip.ready .att-name')).toContainText(/^pasted-image-\d{8}-\d{6}\.png$/);
	// Clean up pasted chip
	await page.locator('.composer-card .att-x').click();
	await expect(page.locator('.composer-card .att-chip')).toHaveCount(0);

	// 3. Nested Folders + Context Menu + Pin & Star + Inline Rename
	await page.getByRole('button', { name: 'New folder' }).click();
	const folderInput = page.locator('.new-folder-row .inline-rename');
	await expect(folderInput).toBeVisible();
	await folderInput.fill('Work');
	await folderInput.press('Enter');
	await expect(page.locator('.folder-tree').getByText('Work', { exact: true })).toBeVisible();

	// Create subfolder Q4 inside Work
	const workRow = page.locator('.folder-row', { hasText: 'Work' });
	await workRow.hover();
	await workRow.getByRole('button', { name: 'More actions for folder Work' }).click();
	await page.locator('.ctx-menu').getByRole('menuitem', { name: 'New subfolder' }).click();
	const subInput = page.locator('.new-folder-row .inline-rename');
	await subInput.fill('Q4');
	await subInput.press('Enter');
	await expect(page.locator('.folder-tree').getByText('Q4', { exact: true })).toBeVisible();

	// Pin, Star, and Move chat to Q4 via context menu
	const convLi = page.locator('.conv-list li', { hasText: 'V05 Link & Search Chat' }).first();
	await convLi.hover();
	await convLi.getByRole('button', { name: 'More actions for V05 Link & Search Chat' }).click();
	await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Pin to top' }).click();
	await expect(page.locator('.pinned-section')).toBeVisible();

	await convLi.hover();
	await convLi.getByRole('button', { name: 'More actions for V05 Link & Search Chat' }).click();
	await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Star' }).click();

	await convLi.hover();
	await convLi.getByRole('button', { name: 'More actions for V05 Link & Search Chat' }).click();
	await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Move to folder' }).hover();
	await page.locator('.ctx-submenu').getByRole('menuitem', { name: 'Q4' }).click();

	// Pinned section shows folder breadcrumb "Work / Q4"
	await expect(page.locator('.pinned-section .conv-crumb')).toHaveText('Work / Q4');

	// Starred filter toggle
	await page.getByRole('button', { name: 'Filter starred chats' }).click();
	await expect(page.locator('.conv-list .star-dot')).toBeVisible();
	await page.getByRole('button', { name: 'Filter starred chats' }).click();

	// 4. Chat Search + safe <mark> + Jump-to-Message
	await page.locator('.new-btn').click();
	await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
	const searchInput = page.locator('.search-input');
	await expect(searchInput).toBeFocused();
	await searchInput.fill('quantum_pineapple_42');
	await expect(page.locator('.search-results .search-mark').first()).toContainText('quantum_pineapple_42', {
		timeout: 10_000
	});
	await page.locator('.search-results .search-hit').first().click();
	await expect(page.locator('.msg[data-msg-index="1"] .search-jump-mark').first()).toContainText('quantum_pineapple_42', {
		timeout: 5_000
	});
	await page.locator('.search-clear').click();

	// 5. Response Tailoring: Multi-select Response Tailor, conflict auto-swap, daisy-chain, Version Switch & Delete
	await page.locator('.msg[data-msg-index="1"] [aria-label="Tailor response"]').click();
	await expect(page.locator('.tailor-popover')).toBeVisible();
	await page.locator('.tailor-popover .tailor-pill', { hasText: 'Condense' }).click();
	await page.locator('.tailor-popover .tailor-pill', { hasText: 'Humanize' }).click();
	await expect(page.locator('.tailor-preview-chain')).toHaveText('Condense + Humanize');
	await page.locator('.tailor-run-btn').click();
	await expect(page.locator('.ver-count')).toHaveText('2/2', { timeout: 20_000 });
	await expect(page.locator('.ver-label')).toHaveText('Condense + Humanize');

	// Re-open on v2: verify inherited pills, conflict auto-swap, undo swap, and daisy-chained Custom tweak
	await page.locator('.msg[data-msg-index="1"] [aria-label="Tailor response"]').click();
	const condensePill = page.locator('.tailor-popover .tailor-pill', { hasText: 'Condense' });
	const expandPill = page.locator('.tailor-popover .tailor-pill', { hasText: 'Expand' });
	const humanizePill = page.locator('.tailor-popover .tailor-pill', { hasText: 'Humanize' });
	await expect(condensePill).toHaveClass(/inherited/);
	await expect(humanizePill).toHaveClass(/inherited/);

	// Clicking opposite (Expand) marks Condense as replaced without dropping Humanize
	await expandPill.click();
	await expect(expandPill).toHaveClass(/selected/);
	await expect(condensePill).toHaveClass(/replaced/);
	await expect(humanizePill).toHaveClass(/inherited/);
	await expect(page.locator('.tailor-preview-chain')).toHaveText('Humanize → Expand');
	await expect(page.locator('.tailor-preview-note')).toContainText('replaces Condense');

	// Toggling Expand back off restores Condense; then add a one-off Custom instruction
	await expandPill.click();
	await expect(condensePill).toHaveClass(/inherited/);
	await page.locator('.tailor-custom-input').fill('Make it rhyme');
	await expect(page.locator('.tailor-preview-chain')).toHaveText('Condense + Humanize → Custom');
	await page.locator('.tailor-run-btn').click();
	await expect(page.locator('.ver-count')).toHaveText('3/3', { timeout: 20_000 });
	await expect(page.locator('.ver-label')).toHaveText('Condense + Humanize → Custom');

	// Switch back to Original (1/3) and verify delete button is hidden on Original
	await page.getByRole('button', { name: 'Previous version' }).click();
	await expect(page.locator('.ver-count')).toHaveText('2/3');
	await page.getByRole('button', { name: 'Previous version' }).click();
	await expect(page.locator('.ver-count')).toHaveText('1/3');
	await expect(page.locator('.ver-label')).toHaveText('Original');
	await expect(page.locator('.ver-del')).toHaveCount(0);

	// Switch to 2/3 and delete it -> back to 2 versions
	await page.getByRole('button', { name: 'Next version' }).click();
	await page.getByRole('button', { name: 'Remove tailored version' }).click();
	await expect(page.locator('.ver-count')).toHaveText('1/2');

	// 6. Settings -> Tailors & Storage tabs
	await page.getByRole('button', { name: 'Settings' }).click();
	await page.locator('.settings-tabs').getByRole('button', { name: 'Tailors' }).click();
	await page.getByRole('button', { name: '+ Add custom tailor' }).click();
	await page.locator('.tailor-form input').fill('Haiku');
	await page.locator('.tailor-form textarea').fill('Rewrite as a 5-7-5 haiku.');
	await page.locator('.tailor-conflict-picker .tailor-pill', { hasText: 'Format' }).click();
	await page.locator('.tailor-form .btn-primary').click();
	await expect(page.locator('.tailor-list')).toContainText('Haiku');
	await expect(page.locator('.tailor-list')).toContainText('Replaces format');

	await page.locator('.settings-tabs').getByRole('button', { name: 'Storage' }).click();
	await expect(page.locator('.storage-path')).toBeVisible();
	await expect(page.locator('.modal-panel')).toContainText('overridden by environment variables');
	await page.getByRole('button', { name: 'Close settings' }).click();

	// Non-destructive folder delete of Q4 moves chat up to Work
	const q4Row = page.locator('.folder-row', { hasText: 'Q4' });
	await q4Row.hover();
	await q4Row.getByRole('button', { name: 'More actions for folder Q4' }).click();
	await page.locator('.ctx-menu').getByRole('menuitem', { name: 'Delete folder' }).click();
	await page.locator('.confirm-modal .btn-danger').click();
	await expect(page.locator('.pinned-section .conv-crumb')).toHaveText('Work');

	// Clean up seeded conversation
	await page.evaluate((id) => fetch(`/api/conversations/${id}`, { method: 'DELETE' }), seeded);

	expect(errors).toEqual([]);
});
