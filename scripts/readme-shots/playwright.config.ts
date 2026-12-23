import { defineConfig } from '@playwright/test';
import { DEV_PORT, ENV, ROOT } from './env.js';

// Regenerates the README screenshots and hero animation into docs/assets/.
// Run with `npm run readme:shots`. Uses its own scratch data folder and a
// scripted mock model server, so it never touches your real chats or servers.
export default defineConfig({
	testDir: '.',
	testMatch: 'shots.spec.ts',
	timeout: 180_000,
	retries: 0,
	workers: 1,
	reporter: 'list',
	globalSetup: './mock.ts',
	use: {
		baseURL: `http://localhost:${DEV_PORT}`,
		headless: true,
		viewport: { width: 1280, height: 800 }
	},
	webServer: {
		command: `npx vite dev --port ${DEV_PORT} --strictPort`,
		cwd: ROOT, // webServer defaults to this config's folder; vite must run from the project root
		env: ENV,
		port: DEV_PORT, // socket check, so an HTTP(S)_PROXY in the environment can't confuse it
		reuseExistingServer: false,
		timeout: 60_000
	}
});
