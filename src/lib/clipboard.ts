const GENERIC_IMAGE_NAME = /^(image|blob)(\.[a-z0-9]+)?$/i;
const MIME_EXT: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/webp': 'webp',
	'image/gif': 'gif'
};

export function formatPastedImageName(mime: string, now = new Date(), index = 0): string {
	const pad = (n: number) => String(n).padStart(2, '0');
	const stamp =
		`${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
		`${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
	const ext = MIME_EXT[mime.toLowerCase()] ?? 'png';
	return index === 0 ? `pasted-image-${stamp}.${ext}` : `pasted-image-${stamp}-${index + 1}.${ext}`;
}

export function extractPastedFiles(data: DataTransfer | null, now = new Date()): File[] {
	if (!data) return [];
	let raw: File[] = [];
	if (data.files && data.files.length > 0) {
		raw = Array.from(data.files);
	} else if (data.items && data.items.length > 0) {
		for (const item of Array.from(data.items)) {
			if (item.kind === 'file') {
				const f = item.getAsFile();
				if (f) raw.push(f);
			}
		}
	}
	if (raw.length === 0) return [];

	// Mixed-clipboard heuristic:
	// - Copying cells from Excel/Sheets or rich web text puts text/plain + text/html + a synthetic generic image/png.
	//   → Return [] so normal text paste runs.
	// - Copying files in Finder/Explorer has NO text/html (or non-image/real-named files) → Attach files!
	// - Right-click "Copy Image" in a browser has empty text/plain → Attach image!
	// - OS screenshot has empty text/plain → Attach image!
	const plain = data.getData('text/plain').trim();
	const hasHtml = Array.from(data.types ?? []).includes('text/html');
	const allGenericImages = raw.every(
		(f) => f.type.startsWith('image/') && (!f.name || GENERIC_IMAGE_NAME.test(f.name))
	);
	if (plain.length > 0 && hasHtml && allGenericImages) return [];

	let genericIdx = 0;
	return raw.map((f) => {
		if (f.type.startsWith('image/') && (!f.name || GENERIC_IMAGE_NAME.test(f.name))) {
			const name = formatPastedImageName(f.type, now, genericIdx++);
			return new File([f], name, { type: f.type, lastModified: f.lastModified || now.getTime() });
		}
		return f;
	});
}
