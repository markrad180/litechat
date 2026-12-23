// Scripted demo content for the README screenshots. Everything here is made up.

export const MODELS = ['qwen3-30b-a3b', 'gpt-oss-20b', 'gemma-3-27b-it', 'qwen3-coder-30b-a3b'];
export const CONTEXT: Record<string, number> = {
	'qwen3-30b-a3b': 40960,
	'gpt-oss-20b': 131072,
	'gemma-3-27b-it': 131072,
	'qwen3-coder-30b-a3b': 65536
};

export const PDF_NAME = 'Northwind-Q3-2026-Board-Report.pdf';
export const PDF_HTML = `<!doctype html><html><body style="font-family: Helvetica, Arial, sans-serif; padding: 48px; color: #1b2430">
<h1 style="color:#007fff">Northwind Outdoor Co.</h1>
<h2>Q3 2026 Board Report</h2>
<p>Revenue for the quarter was $48.2M, up 18% year over year, driven by the new trail-running line
($9.4M in its first full quarter, 31% ahead of plan) and continued growth in direct-to-consumer sales,
which reached 41% of total revenue. Gross margin improved to 46.1% (+2.3 pts).</p>
<p>EMEA expansion remains on track; the Rotterdam warehouse opens in November.</p>
<p>Risks: inventory rose to 112 days on hand (+27 days), mostly winter outerwear. Freight costs on
Asia-Europe lanes rose 14% quarter over quarter. The top three wholesale partners account for 22% of revenue.</p>
</body></html>`;

export const HERO_PROMPT = 'Summarize the key takeaways and flag any risks.';
export const HERO_TITLE = 'Q3 board report: key takeaways';

export const HERO_REASONING = `Reading Northwind's Q3 2026 board report: revenue $48.2M (+18% YoY), gross margin 46.1% (+2.3 pts), DTC 41%.
Trail-running line hit $9.4M (+31% vs plan). Rotterdam warehouse opens in November.
Risks: inventory rose to 112 days (+27d), freight up 14% QoQ, top-3 partners = 22% of revenue.
I'll summarize in a compact metrics table followed by the three key risks.`;

export const HERO_ANSWER = `Northwind had a **strong quarter**: revenue grew **18% YoY** on trail-running ($9.4M) and DTC (41%).

| Metric | Q3 2026 | vs. Q3 2025 |
|---|---|---|
| Revenue | $48.2M | +18% |
| Gross margin | 46.1% | +2.3 pts |
| Inventory days | 112 | +27 days |

**Risks to watch**
- **Inventory buildup:** 112 days on hand, mostly winter outerwear.
- **Freight & concentration:** Asia–Europe freight +14% QoQ; top 3 partners = 22% of revenue.`;

export const TAILORED_ANSWER = `**Q3 2026 highlights & risks:**

- **Revenue:** $48.2M (+18% YoY), led by the trail-running line ($9.4M, 31% ahead of plan).
- **Margin:** 46.1% gross margin (+2.3 pts) as direct-to-consumer reaches 41% of sales.
- **Expansion:** EMEA on track; Rotterdam warehouse opens in November.
- **Inventory risk:** 112 days on hand (+27 days), concentrated in winter outerwear.
- **Cost & partner risk:** Asia–Europe freight +14% QoQ; top 3 wholesale accounts = 22% of revenue.`;

export const IMAGE_NAME = 'weekly-active-users.png';
export const IMAGE_PROMPT = 'What stands out in this chart?';
export const IMAGE_TITLE = 'Weekly active users chart';
export const IMAGE_ANSWER = `A few things stand out:

1. **Steady growth through week 6**, from about 12k to 21k weekly active users (~12% a week).
2. **A sharp dip in week 7** down to ~15k (a 29% drop), lining up with a one-off disruption.
3. **A full recovery by week 9**, ending at a new high of ~26k.

The dip looks isolated rather than a trend — I'd annotate week 7 so readers don't misread it.`;

export const CHART_HTML = (() => {
	const vals = [12, 13.5, 15, 17, 19, 21, 15, 22, 26];
	const max = 28;
	const bars = vals
		.map((v, i) => {
			const h = (v / max) * 300;
			const x = 70 + i * 62;
			const fill = i === 6 ? '#f0a030' : '#007fff';
			return `<rect x="${x}" y="${340 - h}" width="40" height="${h}" rx="6" fill="${fill}"/>
<text x="${x + 20}" y="362" font-size="14" text-anchor="middle" fill="#55606e">W${i + 1}</text>
<text x="${x + 20}" y="${332 - h}" font-size="13" text-anchor="middle" fill="#1b2430">${v}k</text>`;
		})
		.join('');
	return `<!doctype html><html><body style="margin:0;background:#fff;font-family:Helvetica,Arial,sans-serif">
<svg width="640" height="400" xmlns="http://www.w3.org/2000/svg">
<text x="32" y="30" font-size="20" font-weight="700" fill="#1b2430">Weekly active users</text>
<line x1="56" y1="340" x2="620" y2="340" stroke="#c9d1db"/>${bars}
</svg></body></html>`;
})();

// Sidebar filler: folders and a handful of finished chats.
export const FOLDERS = [
	{ key: 'work', name: 'Work', parent: null },
	{ key: 'reports', name: 'Reports', parent: 'work' },
	{ key: 'learning', name: 'Learning', parent: null },
	{ key: 'personal', name: 'Personal', parent: null }
] as const;

export const SEED_CHATS: {
	title: string;
	folder?: (typeof FOLDERS)[number]['key'];
	pinned?: boolean;
	starred?: boolean;
	model: string;
	user: string;
	assistant: string;
	ageMin: number;
}[] = [
	{
		title: 'Kyoto trip in April',
		folder: 'personal',
		pinned: true,
		model: 'qwen3-30b-a3b',
		user: 'Plan a 4-day Kyoto itinerary for early April.',
		assistant: 'Early April is peak cherry-blossom season, so book early. **Day 1:** Higashiyama and Kiyomizu-dera at sunrise…',
		ageMin: 35
	},
	{
		title: 'Rust lifetimes, explained simply',
		folder: 'learning',
		starred: true,
		model: 'qwen3-coder-30b-a3b',
		user: 'Explain Rust lifetimes like I know TypeScript.',
		assistant: 'Think of a lifetime as a promise to the compiler about **how long a reference stays valid**…',
		ageMin: 110
	},
	{
		title: 'Weekly standup notes',
		folder: 'work',
		model: 'gpt-oss-20b',
		user: 'Turn these bullet notes into a standup update.',
		assistant: '**Yesterday:** shipped the onboarding flow. **Today:** pairing on the billing migration…',
		ageMin: 260
	},
	{
		title: 'Q2 revenue variance',
		folder: 'reports',
		model: 'qwen3-30b-a3b',
		user: 'Why did Q2 revenue miss the forecast?',
		assistant: 'The miss comes from two places: **wholesale timing** (~$1.1M slipped into July) and…',
		ageMin: 60 * 26
	},
	{
		title: 'Regex for ISO 8601 dates',
		model: 'qwen3-coder-30b-a3b',
		user: 'Regex that matches ISO 8601 dates?',
		assistant: '```regex\n^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$\n```',
		ageMin: 60 * 30
	},
	{
		title: 'Sourdough hydration math',
		folder: 'personal',
		model: 'gemma-3-27b-it',
		user: 'What hydration is 375g water to 500g flour?',
		assistant: 'That dough is at **75% hydration** (375 ÷ 500). Include the starter for the true number…',
		ageMin: 60 * 50
	},
	{
		title: 'Docker Compose for Postgres',
		folder: 'learning',
		model: 'qwen3-coder-30b-a3b',
		user: 'Minimal docker compose for Postgres 17 with a volume.',
		assistant: '```yaml\nservices:\n  db:\n    image: postgres:17\n```',
		ageMin: 60 * 75
	},
	{
		title: 'Mac Studio vs RTX 5090 for local LLMs',
		model: 'gpt-oss-20b',
		user: 'Mac Studio or an RTX 5090 box for running 70B models?',
		assistant: 'It depends on whether you care more about **memory capacity** or **tokens per second**…',
		ageMin: 60 * 120
	}
];
