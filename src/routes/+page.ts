import type { PageLoad } from './$types';
import type { AppConfig, StorageInfo } from '#lib/types.js';
import { setTheme } from '#lib/theme.svelte.js';
import { setAccent } from '#lib/accent.svelte.js';

export const ssr = false;

// The on-disk config is the single source of truth for all settings. load() runs
// client-side (ssr = false) before the first render, so the stored theme/accent
// apply with no flash and no browser-storage cache.
export const load: PageLoad = async ({ fetch }) => {
	let storage: StorageInfo | null = null;
	try {
		const sRes = await fetch('/api/storage');
		if (sRes.ok) storage = (await sRes.json()) as StorageInfo;
	} catch {
		storage = null;
	}
	if (storage && !storage.available) {
		return { config: null, storage };
	}

	// A corrupt config.json 500s with an HTML body — don't brick the page:
	// fall through to the server flow, where a server can be added.
	let cfg: AppConfig;
	try {
		const res = await fetch('/api/config');
		if (!res.ok) return { config: null, storage };
		cfg = (await res.json()) as AppConfig;
	} catch {
		return { config: null, storage };
	}

	// One-time migration: prefs that used to live in browser localStorage are
	// seeded into the config once, then the legacy keys are dropped. (The server
	// can't read localStorage, so this runs here.)
	const migrated: Partial<AppConfig> = {};
	try {
		const lt = localStorage.getItem('theme');
		if (!cfg.theme && (lt === 'light' || lt === 'dark')) migrated.theme = lt;
		const la = localStorage.getItem('accent');
		if (!cfg.accent && la) migrated.accent = la;
	} catch {
		/* storage blocked */
	}
	if (Object.keys(migrated).length) {
		await fetch('/api/config', {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(migrated)
		}).catch(() => {});
		Object.assign(cfg, migrated);
	}
	try {
		for (const k of ['theme', 'accent', 'litechat.sidebarWidth', 'litechat.composerHeight'])
			localStorage.removeItem(k);
	} catch {
		/* storage blocked */
	}

	setTheme(cfg.theme === 'dark' ? 'dark' : 'light');
	setAccent(cfg.accent ?? '');

	return { config: cfg, storage };
};
