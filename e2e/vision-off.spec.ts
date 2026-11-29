import { expect, test } from '@playwright/test';
import { rmSync, writeFileSync } from 'node:fs';
import { VISION_OFF_FLAG } from './mock-upstream.js';

// The vision-off case, end to end: the model starts vision-capable; the upstream
// flips vision off; the next image send goes out optimistically and 4xxs — the
// app records the evidence (vision=false) with NO browser reload, so every later
// image attach is refused up front (docs unaffected) and the Vision pill drops.
// Deleting the active server then lands in the re-add flow.

const RED_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
const png = () => ({ name: 'A.png', mimeType: 'image/png', buffer: Buffer.from(RED_PNG, 'base64') });
// 32+ non-whitespace chars — extract() rejects shorter files as "no extractable text"
const notes = {
	name: 'notes.txt',
	mimeType: 'text/plain',
	buffer: Buffer.from('hello attachment — enough characters to clear the extraction minimum')
};

test('vision evidence: rejected image turn blocks later attaches, delete + re-add', async ({ page }) => {
	await page.goto('/');
	// baseline: the scratch config declares mock-1 vision-capable — the pill renders
	await expect(page.getByText('mock-1', { exact: true })).toBeVisible();
	await expect(page.locator('.vision-chip')).toHaveClass('vision-chip');

	// the upstream flips vision off; the image still attaches (optimistic) and
	// the turn 4xxs upstream — the friendly vision error surfaces
	writeFileSync(VISION_OFF_FLAG, '');
	await page.locator('.file-input').setInputFiles(png());
	await expect(page.locator('.att-chip.ready')).toBeVisible({ timeout: 10_000 });
	const ta = page.locator('.composer-card textarea');
	await ta.fill('What is this?');
	await ta.press('Enter');
	await expect(page.getByText(/may not support images/)).toBeVisible({ timeout: 20_000 });

	// evidence recorded — pill gone, and the next image attach is refused
	// outright while a doc in the same batch still stages
	await expect(page.locator('.vision-chip')).toHaveCount(0, { timeout: 10_000 });
	await page.locator('.file-input').setInputFiles([png(), notes]);
	await expect(page.getByText('Model “mock-1” rejected images before — remove the image or pick another model')).toBeVisible();
	await expect(page.locator('.att-chip.ready')).toBeVisible(); // the notes file
	expect(await page.locator('.att-chip').count()).toBe(1);
	await page.locator('.new-btn').click();

	// delete the active server → confirm → the required re-add flow → back in the shell
	await page.getByRole('button', { name: 'Settings' }).click();
	await page.getByRole('button', { name: 'Manage servers' }).click();
	await expect(page.getByText('Add a server')).toBeVisible(); // the “+” tile — the form is behind it
	await page.getByRole('button', { name: 'Delete', exact: true }).click(); // tile button (sidebar del buttons are "Delete …")
	await page.locator('.confirm-modal .btn-danger').click();
	await expect(page.getByText('Connect a model server')).toBeVisible();
	await page.locator('.server-flow input[placeholder="http://localhost:8080/v1"]').fill('http://127.0.0.1:9977/v1');
	await page.getByRole('button', { name: 'Add' }).click();
	// the new server auto-activated (nothing was active) and seeds the model picker
	await expect(page.locator('.server-flow')).toHaveCount(0);
	await expect(page.getByText('mock-1', { exact: true })).toBeVisible();
	rmSync(VISION_OFF_FLAG, { force: true });
});
