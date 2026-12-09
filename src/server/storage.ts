import { execFile, execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	promises as fs,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	unlinkSync,
	writeFileSync
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { StorageInfo, StorageInspectResult } from '../lib/types.js';

// IMPORTANT: Zero runtime `#lib/*` imports in this file so Playwright's TS loader
// can import `src/lib/config.js` → `../server/storage.js` without package import maps.

export type StorageSwitchMode = 'use-existing' | 'copy' | 'move' | 'fresh' | 'reset';

export class StorageError extends Error {
	status: number;
	constructor(message: string, status: number) {
		super(message);
		this.name = 'StorageError';
		this.status = status;
	}
}

const KNOWN_FILES = ['config.json', 'folders.json'] as const;
const KNOWN_DIRS = ['conversations'] as const;

const switchListeners: (() => void)[] = [];
export function onStorageSwitch(fn: () => void): void {
	switchListeners.push(fn);
}

export function writeJsonAtomicSync(dest: string, data: unknown): void {
	mkdirSync(path.dirname(dest), { recursive: true });
	const tmp = `${dest}.tmp-${randomUUID()}`;
	writeFileSync(tmp, JSON.stringify(data, null, '\t'), 'utf8');
	renameSync(tmp, dest);
}

export async function writeJsonAtomic(dest: string, data: unknown): Promise<void> {
	await fs.mkdir(path.dirname(dest), { recursive: true });
	const tmp = `${dest}.tmp-${randomUUID()}`;
	await fs.writeFile(tmp, JSON.stringify(data, null, '\t'), 'utf8');
	await fs.rename(tmp, dest);
}

export function expandHome(p: string): string {
	if (p === '~') return os.homedir();
	if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
	return p;
}

export function getLitechatHome(): string {
	return process.env.LITECHAT_HOME ? path.resolve(process.env.LITECHAT_HOME) : path.join(os.homedir(), '.litechat');
}

export function getPointerPath(): string {
	return path.join(getLitechatHome(), 'storage.json');
}

export function getDefaultDataDir(): string {
	return path.join(process.cwd(), 'data');
}

export function readConfiguredDataDir(): string | null {
	const pointerPath = getPointerPath();
	if (!existsSync(pointerPath)) return null;
	try {
		const raw = JSON.parse(readFileSync(pointerPath, 'utf8')) as { dataDir?: unknown };
		if (typeof raw?.dataDir === 'string') {
			const trimmed = raw.dataDir.trim();
			if (trimmed) return path.resolve(expandHome(trimmed));
		}
		return null;
	} catch {
		return null;
	}
}

export function hasEnvPathOverride(): boolean {
	return Boolean(
		process.env.LITECHAT_DATA_ROOT ||
			process.env.LITECHAT_CONFIG ||
			process.env.LITECHAT_DATA_DIR ||
			process.env.LITECHAT_FOLDERS
	);
}

export function getDataDir(): string {
	if (process.env.LITECHAT_DATA_ROOT) return path.resolve(process.env.LITECHAT_DATA_ROOT);
	if (hasEnvPathOverride()) return getDefaultDataDir();
	return readConfiguredDataDir() ?? getDefaultDataDir();
}

export function getConfigPath(): string {
	return process.env.LITECHAT_CONFIG ? path.resolve(process.env.LITECHAT_CONFIG) : path.join(getDataDir(), 'config.json');
}

export function getModelCachePath(explicitConfigPath?: string): string {
	if (explicitConfigPath) return explicitConfigPath.replace(/\.json$/, '.model-cache.json');
	if (process.env.LITECHAT_CONFIG) return path.resolve(process.env.LITECHAT_CONFIG).replace(/\.json$/, '.model-cache.json');
	return path.join(getLitechatHome(), 'model-cache.json');
}

export function getSecretsPath(explicitConfigPath?: string): string {
	if (explicitConfigPath) return explicitConfigPath.replace(/\.json$/, '.secrets.enc');
	if (process.env.LITECHAT_CONFIG) return path.resolve(process.env.LITECHAT_CONFIG).replace(/\.json$/, '.secrets.enc');
	return path.join(getLitechatHome(), 'secrets.enc');
}

function getSecretKeyPath(explicitConfigPath?: string): string {
	if (explicitConfigPath) return explicitConfigPath.replace(/\.json$/, '.secrets.key');
	if (process.env.LITECHAT_CONFIG) return path.resolve(process.env.LITECHAT_CONFIG).replace(/\.json$/, '.secrets.key');
	return path.join(getLitechatHome(), '.key');
}

function tryChmod600(filePath: string): void {
	try {
		chmodSync(filePath, 0o600);
	} catch {
		/* Windows / unsupported fs */
	}
}

function loadOrCreateSecretKey(keyPath: string): Buffer {
	if (existsSync(keyPath)) {
		try {
			const hex = readFileSync(keyPath, 'utf8').trim();
			const buf = Buffer.from(hex, 'hex');
			if (buf.length === 32) return buf;
		} catch {
			/* regenerate */
		}
	}
	const key = randomBytes(32);
	mkdirSync(path.dirname(keyPath), { recursive: true });
	const tmp = `${keyPath}.tmp-${randomUUID()}`;
	writeFileSync(tmp, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
	renameSync(tmp, keyPath);
	tryChmod600(keyPath);
	return key;
}

export function loadApiKeys(explicitConfigPath?: string): Record<string, string> {
	const secretsPath = getSecretsPath(explicitConfigPath);
	if (!existsSync(secretsPath)) return {};
	const keyPath = getSecretKeyPath(explicitConfigPath);
	if (!existsSync(keyPath)) return {};
	try {
		const key = Buffer.from(readFileSync(keyPath, 'utf8').trim(), 'hex');
		if (key.length !== 32) return {};
		const payload = JSON.parse(readFileSync(secretsPath, 'utf8')) as {
			v?: number;
			iv?: string;
			tag?: string;
			data?: string;
		};
		if (payload.v !== 1 || !payload.iv || !payload.tag || !payload.data) return {};
		const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(payload.iv, 'hex'));
		decipher.setAuthTag(Buffer.from(payload.tag, 'hex'));
		const plain = Buffer.concat([
			decipher.update(Buffer.from(payload.data, 'hex')),
			decipher.final()
		]).toString('utf8');
		const parsed = JSON.parse(plain) as Record<string, unknown>;
		const out: Record<string, string> = {};
		for (const [k, v] of Object.entries(parsed)) {
			if (typeof v === 'string' && v) out[k] = v;
		}
		return out;
	} catch {
		return {};
	}
}

export function saveApiKeys(keys: Record<string, string>, explicitConfigPath?: string): void {
	const clean: Record<string, string> = {};
	for (const [k, v] of Object.entries(keys)) {
		if (typeof v === 'string' && v) clean[k] = v;
	}
	const secretsPath = getSecretsPath(explicitConfigPath);
	const keyPath = getSecretKeyPath(explicitConfigPath);
	const key = loadOrCreateSecretKey(keyPath);
	const iv = randomBytes(12);
	const cipher = createCipheriv('aes-256-gcm', key, iv);
	const encrypted = Buffer.concat([cipher.update(JSON.stringify(clean), 'utf8'), cipher.final()]);
	const tag = cipher.getAuthTag();
	const payload = {
		v: 1,
		iv: iv.toString('hex'),
		tag: tag.toString('hex'),
		data: encrypted.toString('hex')
	};
	mkdirSync(path.dirname(secretsPath), { recursive: true });
	const tmp = `${secretsPath}.tmp-${randomUUID()}`;
	writeFileSync(tmp, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
	renameSync(tmp, secretsPath);
	tryChmod600(secretsPath);
}

export function getConversationsDir(): string {
	return process.env.LITECHAT_DATA_DIR
		? path.resolve(process.env.LITECHAT_DATA_DIR)
		: path.join(getDataDir(), 'conversations');
}

export function getFoldersPath(): string {
	return process.env.LITECHAT_FOLDERS
		? path.resolve(process.env.LITECHAT_FOLDERS)
		: path.join(getDataDir(), 'folders.json');
}

export function isStorageAvailable(): boolean {
	if (hasEnvPathOverride()) return true;
	const custom = readConfiguredDataDir();
	if (!custom) return true;
	try {
		return existsSync(custom) && statSync(custom).isDirectory();
	} catch {
		return false;
	}
}

function tryRealpath(p: string): string {
	const resolved = path.resolve(p);
	try {
		if (existsSync(resolved)) return realpathSync(resolved);
		const missing: string[] = [];
		let cur = resolved;
		while (!existsSync(cur)) {
			const parent = path.dirname(cur);
			if (parent === cur) return resolved;
			missing.unshift(path.basename(cur));
			cur = parent;
		}
		return path.join(realpathSync(cur), ...missing);
	} catch {
		return resolved;
	}
}

function isSubPath(parent: string, child: string): boolean {
	const rel = path.relative(parent, child);
	return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function canWriteDir(dir: string): boolean {
	const probe = path.join(dir, `.litechat-write-test-${randomUUID()}`);
	try {
		writeFileSync(probe, '', 'utf8');
		unlinkSync(probe);
		return true;
	} catch {
		try {
			if (existsSync(probe)) unlinkSync(probe);
		} catch {
			/* ignore */
		}
		return false;
	}
}

function countConversationsInDir(convDir: string): number {
	if (!existsSync(convDir)) return 0;
	try {
		if (!statSync(convDir).isDirectory()) return 0;
		const entries = readdirSync(convDir);
		let count = 0;
		for (const f of entries) {
			if (!f.endsWith('.json') || f.includes('.tmp-')) continue;
			try {
				const raw = JSON.parse(readFileSync(path.join(convDir, f), 'utf8')) as { messages?: unknown[] };
				if (Array.isArray(raw?.messages) && raw.messages.length > 0) count++;
			} catch {
				/* skip corrupt */
			}
		}
		return count;
	} catch {
		return 0;
	}
}

function countFoldersInFile(foldersPath: string): number {
	if (!existsSync(foldersPath)) return 0;
	try {
		const raw = JSON.parse(readFileSync(foldersPath, 'utf8')) as { folders?: unknown[] };
		return Array.isArray(raw?.folders) ? raw.folders.length : 0;
	} catch {
		return 0;
	}
}

let cachedLinuxPicker: 'zenity' | 'kdialog' | null | undefined;
function detectLinuxPicker(): 'zenity' | 'kdialog' | null {
	if (cachedLinuxPicker !== undefined) return cachedLinuxPicker;
	if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
		cachedLinuxPicker = null;
		return null;
	}
	for (const cmd of ['zenity', 'kdialog'] as const) {
		try {
			execFileSync('which', [cmd], { stdio: 'ignore' });
			cachedLinuxPicker = cmd;
			return cmd;
		} catch {
			/* try next */
		}
	}
	cachedLinuxPicker = null;
	return null;
}

export function isPickerSupported(): boolean {
	if (process.platform === 'darwin' || process.platform === 'win32') return true;
	if (process.platform === 'linux') return detectLinuxPicker() !== null;
	return false;
}

let picking = false;
export async function pickFolder(): Promise<{ path?: string; cancelled: boolean }> {
	if (!isPickerSupported()) {
		throw new StorageError('Native folder picker is not supported on this system', 501);
	}
	if (picking) {
		throw new StorageError('Folder picker is already open', 409);
	}
	picking = true;
	try {
		if (process.platform === 'darwin') {
			return await new Promise((resolve, reject) => {
				execFile(
					'osascript',
					['-e', 'POSIX path of (choose folder with prompt "Choose LiteChat data folder")'],
					{ timeout: 120_000 },
					(err, stdout, stderr) => {
						if (err) {
							const msg = `${stderr ?? ''} ${err.message ?? ''}`;
							if (msg.includes('-128') || msg.includes('User canceled')) {
								resolve({ cancelled: true });
								return;
							}
							reject(new StorageError(`Folder picker failed: ${err.message}`, 500));
							return;
						}
						const p = stdout.trim();
						if (!p) resolve({ cancelled: true });
						else resolve({ path: path.resolve(p), cancelled: false });
					}
				);
			});
		}
		if (process.platform === 'win32') {
			return await new Promise((resolve, reject) => {
				execFile(
					'powershell.exe',
					[
						'-NoProfile',
						'-STA',
						'-Command',
						"Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = 'Choose LiteChat data folder'; if ($d.ShowDialog() -eq 'OK') { Write-Output $d.SelectedPath }"
					],
					{ timeout: 120_000 },
					(err, stdout) => {
						if (err) {
							reject(new StorageError(`Folder picker failed: ${err.message}`, 500));
							return;
						}
						const p = stdout.trim();
						if (!p) resolve({ cancelled: true });
						else resolve({ path: path.resolve(p), cancelled: false });
					}
				);
			});
		}
		const tool = detectLinuxPicker();
		if (tool === 'zenity') {
			return await new Promise((resolve, reject) => {
				execFile(
					'zenity',
					['--file-selection', '--directory', '--title=Choose LiteChat data folder'],
					{ timeout: 120_000 },
					(err, stdout) => {
						if (err) {
							if ((err as { code?: unknown }).code === 1) {
								resolve({ cancelled: true });
								return;
							}
							reject(new StorageError(`Folder picker failed: ${err.message}`, 500));
							return;
						}
						const p = stdout.trim();
						if (!p) resolve({ cancelled: true });
						else resolve({ path: path.resolve(p), cancelled: false });
					}
				);
			});
		}
		if (tool === 'kdialog') {
			return await new Promise((resolve, reject) => {
				execFile('kdialog', ['--getexistingdirectory', os.homedir()], { timeout: 120_000 }, (err, stdout) => {
					if (err) {
						if ((err as { code?: unknown }).code === 1) {
							resolve({ cancelled: true });
							return;
						}
						reject(new StorageError(`Folder picker failed: ${err.message}`, 500));
						return;
					}
					const p = stdout.trim();
					if (!p) resolve({ cancelled: true });
					else resolve({ path: path.resolve(p), cancelled: false });
				});
			});
		}
		throw new StorageError('Native folder picker is not supported on this system', 501);
	} finally {
		picking = false;
	}
}

export function validateCandidatePath(rawPath: string): StorageInspectResult {
	const trimmed = rawPath.trim();
	if (!trimmed) {
		return {
			resolvedPath: '',
			valid: false,
			reason: 'Enter a folder path',
			sameAsCurrent: false,
			nestedConflict: false,
			exists: false,
			canCreate: false,
			writable: false,
			existing: { hasConfig: false, hasFolders: false, conversationCount: 0 }
		};
	}

	const resolved = path.resolve(expandHome(trimmed));
	const baseResult: StorageInspectResult = {
		resolvedPath: resolved,
		valid: false,
		sameAsCurrent: false,
		nestedConflict: false,
		exists: false,
		canCreate: false,
		writable: false,
		existing: { hasConfig: false, hasFolders: false, conversationCount: 0 }
	};

	const rootDir = path.parse(resolved).root;
	if (resolved === rootDir) {
		return { ...baseResult, reason: 'Cannot use filesystem root as data folder' };
	}
	const homeReal = tryRealpath(os.homedir());
	const targetReal = tryRealpath(resolved);
	if (targetReal === homeReal) {
		return { ...baseResult, reason: 'Choose a subfolder instead of your home directory' };
	}
	const litechatHomeReal = tryRealpath(getLitechatHome());
	if (targetReal === litechatHomeReal || isSubPath(litechatHomeReal, targetReal)) {
		return { ...baseResult, reason: 'Cannot use LiteChat’s internal machine-local folder' };
	}

	const currentReal = tryRealpath(getDataDir());
	const sameAsCurrent = targetReal === currentReal;
	const nestedConflict =
		!sameAsCurrent && (isSubPath(currentReal, targetReal) || isSubPath(targetReal, currentReal));

	const exists = existsSync(resolved);
	if (exists) {
		let isDir = false;
		try {
			isDir = statSync(resolved).isDirectory();
		} catch {
			isDir = false;
		}
		if (!isDir) {
			return { ...baseResult, exists: true, sameAsCurrent, nestedConflict, reason: 'Path is a file, not a folder' };
		}
		const writable = canWriteDir(resolved);
		const hasConfig = existsSync(path.join(resolved, 'config.json'));
		const hasFolders = existsSync(path.join(resolved, 'folders.json'));
		const conversationCount = countConversationsInDir(path.join(resolved, 'conversations'));
		if (!writable) {
			return {
				resolvedPath: resolved,
				valid: false,
				reason: 'Folder is not writable',
				sameAsCurrent,
				nestedConflict,
				exists: true,
				canCreate: false,
				writable: false,
				existing: { hasConfig, hasFolders, conversationCount }
			};
		}
		return {
			resolvedPath: resolved,
			valid: !nestedConflict,
			...(nestedConflict ? { reason: 'Folder cannot be inside or contain the current data folder' } : {}),
			sameAsCurrent,
			nestedConflict,
			exists: true,
			canCreate: false,
			writable: true,
			existing: { hasConfig, hasFolders, conversationCount }
		};
	}

	// Walk up parent directories to find the nearest existing ancestor
	let ancestor = path.dirname(resolved);
	while (!existsSync(ancestor)) {
		const next = path.dirname(ancestor);
		if (next === ancestor) break;
		ancestor = next;
	}
	let ancestorWritable = false;
	try {
		ancestorWritable = existsSync(ancestor) && statSync(ancestor).isDirectory() && canWriteDir(ancestor);
	} catch {
		ancestorWritable = false;
	}

	return {
		resolvedPath: resolved,
		valid: ancestorWritable && !nestedConflict,
		...(!ancestorWritable
			? { reason: 'Parent folder does not exist or is not writable' }
			: nestedConflict
				? { reason: 'Folder cannot be inside or contain the current data folder' }
				: {}),
		sameAsCurrent,
		nestedConflict,
		exists: false,
		canCreate: ancestorWritable,
		writable: ancestorWritable,
		existing: { hasConfig: false, hasFolders: false, conversationCount: 0 }
	};
}

export function getStorageInfo(): StorageInfo {
	const dataDir = getDataDir();
	const defaultDir = getDefaultDataDir();
	const envOverride = hasEnvPathOverride();
	const configured = envOverride ? null : readConfiguredDataDir();
	const isCustom = configured !== null && tryRealpath(configured) !== tryRealpath(defaultDir);
	const available = isStorageAvailable();
	const conversationCount = available ? countConversationsInDir(getConversationsDir()) : 0;
	const folderCount = available ? countFoldersInFile(getFoldersPath()) : 0;
	return {
		dataDir,
		defaultDir,
		isCustom,
		available,
		envOverride,
		pickerSupported: isPickerSupported(),
		stats: {
			conversationCount,
			folderCount
		}
	};
}

function copyDirSkippingTmp(srcDir: string, destDir: string): void {
	mkdirSync(destDir, { recursive: true });
	for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
		if (entry.name.includes('.tmp-')) continue;
		const srcPath = path.join(srcDir, entry.name);
		const destPath = path.join(destDir, entry.name);
		if (entry.isDirectory()) {
			copyDirSkippingTmp(srcPath, destPath);
		} else if (entry.isFile()) {
			copyFileSync(srcPath, destPath);
		}
	}
}

function writePointer(dataDir: string | null): void {
	const pointerPath = getPointerPath();
	if (dataDir === null || tryRealpath(dataDir) === tryRealpath(getDefaultDataDir())) {
		writeJsonAtomicSync(pointerPath, { dataDir: null });
	} else {
		writeJsonAtomicSync(pointerPath, { dataDir: path.resolve(dataDir) });
	}
}

let switching = false;
export function switchStorage(opts: { path?: string; mode: StorageSwitchMode }): { storage: StorageInfo } {
	if (hasEnvPathOverride()) {
		throw new StorageError('Storage location is overridden by environment variables', 400);
	}
	if (switching) {
		throw new StorageError('A storage switch is already in progress', 409);
	}
	switching = true;
	try {
		if (opts.mode === 'reset') {
			writePointer(null);
			for (const fn of switchListeners) fn();
			return { storage: getStorageInfo() };
		}

		if (typeof opts.path !== 'string' || !opts.path.trim()) {
			throw new StorageError('Enter a folder path', 400);
		}

		const inspected = validateCandidatePath(opts.path);
		if (!inspected.valid && !(opts.mode === 'use-existing' && inspected.sameAsCurrent && inspected.writable)) {
			throw new StorageError(inspected.reason ?? 'Invalid target folder', 400);
		}

		const target = inspected.resolvedPath;
		const source = getDataDir();

		if (opts.mode === 'use-existing') {
			if (!inspected.exists || !inspected.writable) {
				throw new StorageError('Target folder must exist and be writable', 400);
			}
			writePointer(target);
		} else if (opts.mode === 'fresh') {
			mkdirSync(target, { recursive: true });
			writePointer(target);
		} else if (opts.mode === 'copy' || opts.mode === 'move') {
			if (inspected.sameAsCurrent || inspected.nestedConflict) {
				throw new StorageError('Cannot copy or move into the same or nested folder', 400);
			}
			if (inspected.existing.hasConfig || inspected.existing.conversationCount > 0) {
				throw new StorageError(
					'Target folder already contains LiteChat data. Choose "Load existing data" instead.',
					409
				);
			}
			mkdirSync(target, { recursive: true });

			const srcHadConfig = existsSync(path.join(source, 'config.json'));
			for (const file of KNOWN_FILES) {
				const srcFile = path.join(source, file);
				if (existsSync(srcFile)) {
					copyFileSync(srcFile, path.join(target, file));
				}
			}
			for (const dir of KNOWN_DIRS) {
				const srcSub = path.join(source, dir);
				if (existsSync(srcSub) && statSync(srcSub).isDirectory()) {
					copyDirSkippingTmp(srcSub, path.join(target, dir));
				}
			}

			if (opts.mode === 'move' && srcHadConfig && !existsSync(path.join(target, 'config.json'))) {
				throw new StorageError('Verification failed: config.json was not copied to target', 500);
			}

			writePointer(target);

			if (opts.mode === 'move') {
				for (const file of KNOWN_FILES) {
					const srcFile = path.join(source, file);
					if (existsSync(srcFile)) rmSync(srcFile, { force: true });
				}
				for (const dir of KNOWN_DIRS) {
					const srcSub = path.join(source, dir);
					if (existsSync(srcSub)) rmSync(srcSub, { recursive: true, force: true });
				}
			}
		} else {
			throw new StorageError(`Unknown switch mode: ${String(opts.mode)}`, 400);
		}

		for (const fn of switchListeners) fn();
		return { storage: getStorageInfo() };
	} finally {
		switching = false;
	}
}

export async function openStorageFolder(): Promise<void> {
	if (!isStorageAvailable()) {
		throw new StorageError('Configured data folder is unavailable', 503);
	}
	const dir = getDataDir();
	if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
	const cmd =
		process.platform === 'darwin'
			? 'open'
			: process.platform === 'win32'
				? 'explorer.exe'
				: 'xdg-open';
	await new Promise<void>((resolve, reject) => {
		execFile(cmd, [dir], { timeout: 10_000 }, (err) => {
			// explorer.exe often exits with code 1 even when opening successfully
			if (err && process.platform !== 'win32') {
				reject(new StorageError(`Could not open folder: ${err.message}`, 500));
				return;
			}
			resolve();
		});
	});
}

export function clearStorageData(): { storage: StorageInfo } {
	if (!isStorageAvailable()) {
		throw new StorageError('Configured data folder is unavailable', 503);
	}
	const convDir = getConversationsDir();
	const foldersFile = getFoldersPath();
	if (existsSync(convDir)) rmSync(convDir, { recursive: true, force: true });
	mkdirSync(convDir, { recursive: true });
	if (existsSync(foldersFile)) rmSync(foldersFile, { force: true });
	for (const fn of switchListeners) fn();
	return { storage: getStorageInfo() };
}
