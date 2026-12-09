import { describe, expect, it } from 'vitest';
import { extractPastedFiles, formatPastedImageName } from './clipboard.js';

function mockDataTransfer(opts: {
	files?: File[];
	items?: { kind: string; file: File | null }[];
	plain?: string;
	types?: string[];
}): DataTransfer {
	const files = opts.files ?? [];
	const items = (opts.items ?? []).map((it) => ({
		kind: it.kind,
		getAsFile: () => it.file
	}));
	return {
		files: files as unknown as FileList,
		items: items as unknown as DataTransferItemList,
		types: opts.types ?? [],
		getData: (type: string) => (type === 'text/plain' ? (opts.plain ?? '') : '')
	} as unknown as DataTransfer;
}

describe('clipboard paste extraction', () => {
	const fixedNow = new Date(2026, 11, 8, 9, 5, 3); // 20261208-090503

	it('formats pasted image filenames deterministically', () => {
		expect(formatPastedImageName('image/png', fixedNow, 0)).toBe('pasted-image-20261208-090503.png');
		expect(formatPastedImageName('image/jpeg', fixedNow, 1)).toBe('pasted-image-20261208-090503-2.jpg');
		expect(formatPastedImageName('image/webp', fixedNow, 2)).toBe('pasted-image-20261208-090503-3.webp');
	});

	it('attaches OS screenshot (generic image/png with empty text/plain)', () => {
		const f = new File([new Uint8Array([1, 2, 3])], 'image.png', { type: 'image/png' });
		const dt = mockDataTransfer({ files: [f], plain: '', types: ['Files'] });
		const out = extractPastedFiles(dt, fixedNow);
		expect(out).toHaveLength(1);
		expect(out[0].name).toBe('pasted-image-20261208-090503.png');
		expect(out[0].type).toBe('image/png');
	});

	it('attaches copied Finder/Explorer file with real filename even when text/plain has filename', () => {
		const pdf = new File([new Uint8Array([4, 5])], 'report.pdf', { type: 'application/pdf' });
		const dt = mockDataTransfer({ files: [pdf], plain: 'report.pdf', types: ['text/plain', 'Files'] });
		const out = extractPastedFiles(dt, fixedNow);
		expect(out).toHaveLength(1);
		expect(out[0].name).toBe('report.pdf');
	});

	it('attaches browser Copy Image (text/html + generic image, empty text/plain)', () => {
		const img = new File([new Uint8Array([7, 8])], 'image.png', { type: 'image/png' });
		const dt = mockDataTransfer({ files: [img], plain: '', types: ['text/html', 'Files'] });
		const out = extractPastedFiles(dt, fixedNow);
		expect(out).toHaveLength(1);
		expect(out[0].name).toBe('pasted-image-20261208-090503.png');
	});

	it('ignores synthetic image when pasting Excel/Sheets rich HTML + text/plain', () => {
		const img = new File([new Uint8Array([9])], 'image.png', { type: 'image/png' });
		const dt = mockDataTransfer({
			files: [img],
			plain: 'A1\tB1\n1\t2',
			types: ['text/plain', 'text/html', 'Files']
		});
		expect(extractPastedFiles(dt, fixedNow)).toEqual([]);
	});

	it('handles multiple generic pasted images with unique suffixes via items fallback', () => {
		const i1 = new File([new Uint8Array([1])], 'blob', { type: 'image/png' });
		const i2 = new File([new Uint8Array([2])], 'image.jpeg', { type: 'image/jpeg' });
		const dt = mockDataTransfer({
			items: [
				{ kind: 'file', file: i1 },
				{ kind: 'file', file: i2 }
			],
			plain: '',
			types: ['Files']
		});
		const out = extractPastedFiles(dt, fixedNow);
		expect(out.map((f) => f.name)).toEqual([
			'pasted-image-20261208-090503.png',
			'pasted-image-20261208-090503-2.jpg'
		]);
	});
});
