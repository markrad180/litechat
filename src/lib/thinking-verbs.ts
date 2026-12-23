import type { ThinkingVerbThemeId } from '#lib/types.js';

export interface ThinkingVerbTheme {
	id: ThinkingVerbThemeId;
	label: string;
	verbs: readonly string[];
}

export const THINKING_VERB_THEMES: readonly ThinkingVerbTheme[] = [
	{
		id: 'culinary',
		label: 'Kitchen & Culinary',
		verbs: [
			'Caramelizing',
			'Percolating',
			'Simmering',
			'Fermenting',
			'Marinating',
			'Flambéing',
			'Braising',
			'Whisking',
			'Kneading',
			'Proofing',
			'Sautéing',
			'Poaching',
			'Steeping',
			'Basting',
			'Deglazing',
			'Emulsifying',
			'Tempering',
			'Infusing',
			'Frothing',
			'Zesting'
		]
	},
	{
		id: 'science',
		label: 'Alchemy & Science',
		verbs: [
			'Alchemizing',
			'Distilling',
			'Transmuting',
			'Catalyzing',
			'Synthesizing',
			'Calibrating',
			'Crystallizing',
			'Ionizing',
			'Magnetizing',
			'Titrating',
			'Sublimating',
			'Condensing',
			'Polarizing',
			'Refracting',
			'Resonating',
			'Oscillating',
			'Quantumizing',
			'Harmonizing',
			'Extrapolating',
			'Triangulating'
		]
	},
	{
		id: 'craft',
		label: 'Craft & Music',
		verbs: [
			'Whittling',
			'Forging',
			'Sculpting',
			'Weaving',
			'Knitting',
			'Braiding',
			'Soldering',
			'Polishing',
			'Burnishing',
			'Lacquering',
			'Quilting',
			'Embossing',
			'Etching',
			'Tuning',
			'Improvising',
			'Composing',
			'Orchestrating',
			'Arpeggiating',
			'Strumming',
			'Crocheting'
		]
	},
	{
		id: 'exploration',
		label: 'Exploration',
		verbs: [
			'Spelunking',
			'Foraging',
			'Bushwhacking',
			'Stargazing',
			'Charting',
			'Navigating',
			'Prospecting',
			'Excavating',
			'Sleuthing',
			'Snooping',
			'Scouting',
			'Reconnoitering',
			'Wandering',
			'Meandering',
			'Snorkeling',
			'Surveying',
			'Wayfinding',
			'Diving',
			'Orbiting',
			'Teleporting'
		]
	},
	{
		id: 'whimsical',
		label: 'Whimsical & Brainy',
		verbs: [
			'Ruminating',
			'Cogitating',
			'Pondering',
			'Noodling',
			'Conjuring',
			'Bewitching',
			'Scheming',
			'Concocting',
			'Hatching',
			'Daydreaming',
			'Brainstorming',
			'Discombobulating',
			'Recombobulating',
			'Finagling',
			'Bamboozling',
			'Boondoggling',
			'Lollygagging',
			'Gallivanting',
			'Prestidigitating',
			'Contemplating'
		]
	},
	{
		id: 'nature',
		label: 'Nature & Gardening',
		verbs: [
			'Sprouting',
			'Pollinating',
			'Composting',
			'Photosynthesizing',
			'Germinating',
			'Blossoming',
			'Pruning',
			'Mulching',
			'Grafting',
			'Hibernating',
			'Migrating',
			'Burrowing',
			'Nesting',
			'Molting',
			'Metamorphosing',
			'Ripening',
			'Terracing',
			'Irrigating',
			'Cultivating',
			'Echolocating'
		]
	},
	{
		id: 'tech',
		label: 'Tech & Computing',
		verbs: [
			'Defragmenting',
			'Overclocking',
			'Compiling',
			'Bootstrapping',
			'Multiplexing',
			'Transcoding',
			'Spooling',
			'Degaussing',
			'Rasterizing',
			'Vectorizing',
			'Tokenizing',
			'Quantizing',
			'Pipelining',
			'Indexing',
			'Caching',
			'Parsing',
			'Refactoring',
			'Debugging',
			'Checksumming',
			'Backpropagating'
		]
	},
	{
		id: 'magic',
		label: 'Magic & Fantasy',
		verbs: [
			'Enchanting',
			'Divining',
			'Scrying',
			'Summoning',
			'Incanting',
			'Hexing',
			'Levitating',
			'Transfiguring',
			'Spellcrafting',
			'Runecasting',
			'Brewing',
			'Questing',
			'Delving',
			'Shapeshifting',
			'Necromancing',
			'Chronomancing',
			'Abjuring',
			'Banishing',
			'Meditating',
			'Channeling'
		]
	},
	{
		id: 'scifi',
		label: 'Space & Sci-Fi',
		verbs: [
			'Terraforming',
			'Hyperjumping',
			'Slingshotting',
			'Docking',
			'Decoupling',
			'Warping',
			'Scanning',
			'Igniting',
			'Pressurizing',
			'Cryofreezing',
			'Holographing',
			'Astrogating',
			'Starhopping',
			'Beaming',
			'Cloaking',
			'Tractoring',
			'Shielding',
			'Launching',
			'Reentering',
			'Colonizing'
		]
	},
	{
		id: 'games',
		label: 'Games & Acrobats',
		verbs: [
			'Juggling',
			'Tumbling',
			'Cartwheeling',
			'Somersaulting',
			'Balancing',
			'Checkmating',
			'Castling',
			'Bluffing',
			'Shuffling',
			'Speedrunning',
			'Leveling',
			'Sidequesting',
			'Dribbling',
			'Sprinting',
			'Vaulting',
			'Backflipping',
			'Moonwalking',
			'Limboing',
			'Pirouetting',
			'Riffing'
		]
	}
] as const;

export const ALL_THINKING_VERB_THEME_IDS: readonly ThinkingVerbThemeId[] = THINKING_VERB_THEMES.map((t) => t.id);

const VALID_THEME_SET = new Set<string>(ALL_THINKING_VERB_THEME_IDS);
const THEME_MAP = new Map<ThinkingVerbThemeId, readonly string[]>(
	THINKING_VERB_THEMES.map((t) => [t.id, t.verbs])
);

export function isThinkingVerbThemeId(value: unknown): value is ThinkingVerbThemeId {
	return typeof value === 'string' && VALID_THEME_SET.has(value);
}

export function normalizeThinkingVerbThemes(raw: unknown): ThinkingVerbThemeId[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const seen = new Set<ThinkingVerbThemeId>();
	const out: ThinkingVerbThemeId[] = [];
	for (const item of raw) {
		if (isThinkingVerbThemeId(item) && !seen.has(item)) {
			seen.add(item);
			out.push(item);
		}
	}
	return out.length > 0 ? out : undefined;
}

export function verbsForThemes(themes?: readonly ThinkingVerbThemeId[]): string[] {
	const activeIds = themes && themes.length > 0 ? themes.filter((id) => THEME_MAP.has(id)) : [];
	const ids = activeIds.length > 0 ? activeIds : ALL_THINKING_VERB_THEME_IDS;
	const out: string[] = [];
	for (const id of ids) {
		const list = THEME_MAP.get(id);
		if (list) out.push(...list);
	}
	return out;
}

export function pickThinkingVerb(
	themes?: readonly ThinkingVerbThemeId[],
	exclude?: string,
	rng: () => number = Math.random
): string {
	const pool = verbsForThemes(themes);
	if (pool.length === 0) return 'Thinking';
	if (pool.length === 1) return pool[0];
	const candidates = exclude ? pool.filter((v) => v !== exclude) : pool;
	const list = candidates.length > 0 ? candidates : pool;
	const idx = Math.min(list.length - 1, Math.max(0, Math.floor(rng() * list.length)));
	return list[idx];
}
