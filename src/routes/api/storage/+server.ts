import { json } from '@sveltejs/kit';
import { getStorageInfo } from '../../../server/storage.js';

export function GET() {
	return json(getStorageInfo());
}
