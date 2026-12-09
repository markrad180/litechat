import { describe, expect, it } from 'vitest';
import { renderMarkdown } from './md.js';

describe('renderMarkdown links', () => {
	it('renders http/https/mailto links with target="_blank" and rel="noopener noreferrer"', () => {
		const html = renderMarkdown('[Docs](https://example.com/a?b=1&c=2 "Read docs") and [Mail](mailto:hi@example.com)');
		expect(html).toContain(
			'<a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer" title="Read docs">Docs</a>'
		);
		expect(html).toContain('<a href="mailto:hi@example.com" target="_blank" rel="noopener noreferrer">Mail</a>');
	});

	it('keeps same-page hash anchors without target="_blank"', () => {
		const html = renderMarkdown('[Jump](#section-1)');
		expect(html).toContain('<a href="#section-1">Jump</a>');
		expect(html).not.toContain('target="_blank"');
	});

	it('strips dangerous protocols (javascript:, data:, vbscript:)', () => {
		const js = renderMarkdown('[Click](javascript:alert(1))');
		expect(js).not.toContain('<a');
		expect(js).toContain('Click');

		const data = renderMarkdown('[Data](data:text/html,<script>alert(1)</script>)');
		expect(data).not.toContain('<a');
		expect(data).toContain('Data');

		const vbs = renderMarkdown('[VBS](vbscript:msgbox(1))');
		expect(vbs).not.toContain('<a');
		expect(vbs).toContain('VBS');
	});

	it('wraps markdown tables in a scrollable .table-wrap container', () => {
		const html = renderMarkdown('| A | B |\n|---|---|\n| 1 | 2 |');
		expect(html).toContain('<div class="table-wrap"><table>');
		expect(html).toContain('</table></div>');
	});
});
