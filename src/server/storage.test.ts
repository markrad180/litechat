import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
	expandHome,
	getConfigPath,
	getConversationsDir,
	getDataDir,
	getDefaultDataDir,
	getFoldersPath,
	getModelCachePath,
	getStorageInfo,
	isStorageAvailable,
	readConfiguredDataDir,
	StorageError,
	switchStorage,
	validateCandidatePath
} from './storage.js';

describe('storage foundation', () => {
	let tmpRoot: string;
	let homeDir: string;
	let savedEnv: Record<string, string | undefined>;

	beforeEach(() => {
		savedEnv = {
			LITECHAT_HOME: process.env.LITECHAT_HOME,
			LITECHAT_CONFIG: process.env.LITECHAT_CONFIG,
			LITECHAT_DATA_DIR: process.env.LITECHAT_DATA_DIR,
			LITECHAT_DATA_ROOT: process.env.LITECHAT_DATA_ROOT,
			LITECHAT_FOLDERS: process.env.LITECHAT_FOLDERS
		};
		tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'litechat-storage-test-'));
		homeDir = path.join(tmpRoot, 'home');
		mkdirSync(homeDir, { recursive: true });
		process.env.LITECHAT_HOME = homeDir;
		delete process.env.LITECHAT_CONFIG;
		delete process.env.LITECHAT_DATA_DIR;
		delete process.env.LITECHAT_DATA_ROOT;
		delete process.env.LITECHAT_FOLDERS;
	});

	afterEach(() => {
		for (const [k, v] of Object.entries(savedEnv)) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
		rmSync(tmpRoot, { recursive: true, force: true });
	});

	it('expands ~ to user home directory', () => {
		expect(expandHome('~')).toBe(os.homedir());
		expect(expandHome('~/Drive/LiteChat')).toBe(path.join(os.homedir(), 'Drive/LiteChat'));
		expect(expandHome('/abs/path')).toBe('/abs/path');
	});

	it('defaults to <cwd>/data when no pointer file exists', () => {
		expect(readConfiguredDataDir()).toBeNull();
		expect(getDataDir()).toBe(getDefaultDataDir());
		expect(getConfigPath()).toBe(path.join(getDefaultDataDir(), 'config.json'));
		expect(getConversationsDir()).toBe(path.join(getDefaultDataDir(), 'conversations'));
		expect(getFoldersPath()).toBe(path.join(getDefaultDataDir(), 'folders.json'));
		expect(getModelCachePath()).toBe(path.join(homeDir, 'model-cache.json'));
		expect(isStorageAvailable()).toBe(true);
	});

	it('detects unavailable custom dataDir without creating it', () => {
		const missing = path.join(tmpRoot, 'unmounted-drive', 'LiteChat');
		writeFileSync(path.join(homeDir, 'storage.json'), JSON.stringify({ dataDir: missing }));
		expect(getDataDir()).toBe(path.resolve(missing));
		expect(isStorageAvailable()).toBe(false);
		expect(existsSync(missing)).toBe(false);
		const info = getStorageInfo();
		expect(info.isCustom).toBe(true);
		expect(info.available).toBe(false);
	});

	it('rejects forbidden candidate paths (root, home, litechatHome, file, nested)', () => {
		expect(validateCandidatePath('').valid).toBe(false);
		expect(validateCandidatePath(path.parse(tmpRoot).root).valid).toBe(false);
		expect(validateCandidatePath(os.homedir()).valid).toBe(false);
		expect(validateCandidatePath(homeDir).valid).toBe(false);
		expect(validateCandidatePath(path.join(homeDir, 'sub')).valid).toBe(false);

		const aFile = path.join(tmpRoot, 'file.txt');
		writeFileSync(aFile, 'hi');
		expect(validateCandidatePath(aFile).valid).toBe(false);

		// Nested inside current dataDir
		const currentDir = path.join(tmpRoot, 'current');
		mkdirSync(currentDir, { recursive: true });
		writeFileSync(path.join(homeDir, 'storage.json'), JSON.stringify({ dataDir: currentDir }));
		const nested = validateCandidatePath(path.join(currentDir, 'sub'));
		expect(nested.valid).toBe(false);
		expect(nested.nestedConflict).toBe(true);
	});

	it('copies only known LiteChat artifacts, skipping .tmp-* files and unrelated files', () => {
		const srcDir = path.join(tmpRoot, 'src');
		const destDir = path.join(tmpRoot, 'dest');
		mkdirSync(path.join(srcDir, 'conversations'), { recursive: true });
		writeFileSync(path.join(srcDir, 'config.json'), JSON.stringify({ servers: [], activeServerId: null }));
		writeFileSync(path.join(srcDir, 'folders.json'), JSON.stringify({ folders: [] }));
		writeFileSync(
			path.join(srcDir, 'conversations', 'c1.json'),
			JSON.stringify({ id: 'c1', title: 'Hi', messages: [{ role: 'user', content: 'hi' }] })
		);
		writeFileSync(path.join(srcDir, 'conversations', 'c1.json.tmp-123'), 'partial');
		writeFileSync(path.join(srcDir, 'unrelated.txt'), 'keep out');

		writeFileSync(path.join(homeDir, 'storage.json'), JSON.stringify({ dataDir: srcDir }));

		const res = switchStorage({ path: destDir, mode: 'copy' });
		expect(res.storage.dataDir).toBe(path.resolve(destDir));
		expect(res.storage.stats.conversationCount).toBe(1);
		expect(existsSync(path.join(destDir, 'config.json'))).toBe(true);
		expect(existsSync(path.join(destDir, 'folders.json'))).toBe(true);
		expect(existsSync(path.join(destDir, 'conversations', 'c1.json'))).toBe(true);
		expect(existsSync(path.join(destDir, 'conversations', 'c1.json.tmp-123'))).toBe(false);
		expect(existsSync(path.join(destDir, 'unrelated.txt'))).toBe(false);
		// Source remains untouched
		expect(existsSync(path.join(srcDir, 'config.json'))).toBe(true);
	});

	it('refuses copy/move with 409 when target already has LiteChat data', () => {
		const srcDir = path.join(tmpRoot, 'src');
		const destDir = path.join(tmpRoot, 'dest');
		mkdirSync(srcDir, { recursive: true });
		mkdirSync(destDir, { recursive: true });
		writeFileSync(path.join(destDir, 'config.json'), JSON.stringify({ servers: [], activeServerId: null }));
		writeFileSync(path.join(homeDir, 'storage.json'), JSON.stringify({ dataDir: srcDir }));

		expect(() => switchStorage({ path: destDir, mode: 'copy' })).toThrow(StorageError);
		try {
			switchStorage({ path: destDir, mode: 'copy' });
		} catch (e) {
			expect((e as StorageError).status).toBe(409);
		}
	});

	it('moves only known artifacts and preserves unrelated files in source', () => {
		const srcDir = path.join(tmpRoot, 'src');
		const destDir = path.join(tmpRoot, 'dest');
		mkdirSync(path.join(srcDir, 'conversations'), { recursive: true });
		writeFileSync(path.join(srcDir, 'config.json'), JSON.stringify({ servers: [], activeServerId: null }));
		writeFileSync(path.join(srcDir, 'unrelated.txt'), 'do not delete');
		writeFileSync(path.join(homeDir, 'storage.json'), JSON.stringify({ dataDir: srcDir }));

		switchStorage({ path: destDir, mode: 'move' });
		expect(existsSync(path.join(destDir, 'config.json'))).toBe(true);
		expect(existsSync(path.join(srcDir, 'config.json'))).toBe(false);
		expect(existsSync(path.join(srcDir, 'conversations'))).toBe(false);
		expect(existsSync(path.join(srcDir, 'unrelated.txt'))).toBe(true);
	});

	it('supports use-existing and reset modes', () => {
		const existingDir = path.join(tmpRoot, 'existing');
		mkdirSync(existingDir, { recursive: true });
		writeFileSync(path.join(existingDir, 'config.json'), JSON.stringify({ servers: [], activeServerId: null }));

		const switched = switchStorage({ path: existingDir, mode: 'use-existing' });
		expect(switched.storage.isCustom).toBe(true);
		expect(switched.storage.dataDir).toBe(path.resolve(existingDir));

		const reset = switchStorage({ mode: 'reset' });
		expect(reset.storage.isCustom).toBe(false);
		expect(reset.storage.dataDir).toBe(getDefaultDataDir());
		expect(JSON.parse(readFileSync(path.join(homeDir, 'storage.json'), 'utf8'))).toEqual({ dataDir: null });
	});
});
