import path from 'node:path';

// Shared paths/ports for the README screenshot run. Everything lives under
// data/ (git-ignored) and is wiped at the start of each run.
export const ROOT = process.cwd();
export const DEV_PORT = 5198;
export const MOCK_PORT = 8181;
export const DATA_ROOT = path.join(ROOT, 'data', 'readme-shots');
export const HOME_DIR = path.join(ROOT, 'data', 'readme-shots-home');
export const OUT_DIR = path.join(ROOT, 'docs', 'assets');
export const FRAMES_DIR = path.join(ROOT, 'data', 'readme-shots-frames');

export const ENV: Record<string, string> = {
	LITECHAT_DATA_ROOT: DATA_ROOT,
	LITECHAT_HOME: HOME_DIR
};
