import { describe, expect, it } from 'vitest';
import {
	applyActiveVersion,
	BUILT_IN_TAILORS,
	buildTailorMessages,
	formatRecipeLabel,
	getVersionTailors,
	recipesEqual,
	resolveTailorRecipe,
	TAILOR_SYSTEM_BASE
} from './tailors.js';
import { toWire } from '../server/agent.js';
import type { AppliedTailor, Message, TailorPreset } from './types.js';

describe('tailors', () => {
	it('defines all 11 built-in presets with unique ids, categories, and conflict groups', () => {
		expect(BUILT_IN_TAILORS).toHaveLength(11);
		const ids = BUILT_IN_TAILORS.map((p) => p.id);
		expect(new Set(ids).size).toBe(11);

		const byId = new Map(BUILT_IN_TAILORS.map((p) => [p.id, p]));
		expect(byId.get('condense')?.conflictGroup).toBe('length');
		expect(byId.get('expand')?.conflictGroup).toBe('length');
		expect(byId.get('tldr')?.conflictGroup).toBe('length');
		expect(byId.get('paragraph')?.conflictGroup).toBe('format');
		expect(byId.get('bullet')?.conflictGroup).toBe('format');
		expect(byId.get('table')?.conflictGroup).toBe('format');
		expect(byId.get('action-items')?.conflictGroup).toBe('format');
		expect(byId.get('professional')?.conflictGroup).toBe('tone');
		expect(byId.get('casual')?.conflictGroup).toBe('tone');

		// Style modifiers are stackable (no conflictGroup)
		expect(byId.get('humanize')?.category).toBe('style');
		expect(byId.get('humanize')?.conflictGroup).toBeUndefined();
		expect(byId.get('eli5')?.category).toBe('style');
		expect(byId.get('eli5')?.conflictGroup).toBeUndefined();

		// TL;DR supports pairing with format presets
		expect(byId.get('tldr')?.prompt).not.toContain('No headings or lists');
	});

	it('resolves simultaneous multi-select recipes with equal step and intra-batch conflict handling', () => {
		const recipe = resolveTailorRecipe({
			inherited: [],
			incoming: [
				{ presetId: 'condense', label: 'Condense', conflictGroup: 'length' },
				{ presetId: 'expand', label: 'Expand', conflictGroup: 'length' },
				{ presetId: 'bullet', label: 'Bullet', conflictGroup: 'format' },
				{ presetId: 'humanize', label: 'Humanize' },
				{ presetId: 'eli5', label: 'ELI5' }
			]
		});
		// Expand wins over Condense within the same batch
		expect(recipe.all.map((t) => t.presetId)).toEqual(['expand', 'bullet', 'humanize', 'eli5']);
		expect(recipe.all.every((t) => t.step === 1)).toBe(true);
		expect(recipe.kept).toHaveLength(0);
		expect(recipe.primary).toHaveLength(4);
		expect(recipe.label).toBe('Expand + Bullet + Humanize + ELI5');
		expect(recipe.useCurrentDraft).toBe(false);
	});

	it('allows TL;DR + Bullet, Professional + Humanize, and ELI5 + Condense without conflict', () => {
		const r1 = resolveTailorRecipe({
			inherited: [],
			incoming: [
				{ presetId: 'tldr', label: 'TL;DR', conflictGroup: 'length' },
				{ presetId: 'bullet', label: 'Bullet', conflictGroup: 'format' }
			]
		});
		expect(r1.label).toBe('TL;DR + Bullet');
		expect(r1.replaced).toHaveLength(0);

		const r2 = resolveTailorRecipe({
			inherited: [],
			incoming: [
				{ presetId: 'professional', label: 'Professional', conflictGroup: 'tone' },
				{ presetId: 'humanize', label: 'Humanize' }
			]
		});
		expect(r2.label).toBe('Professional + Humanize');

		const r3 = resolveTailorRecipe({
			inherited: [],
			incoming: [
				{ presetId: 'condense', label: 'Condense', conflictGroup: 'length' },
				{ presetId: 'eli5', label: 'ELI5' }
			]
		});
		expect(r3.label).toBe('Condense + ELI5');
	});

	it('daisy-chains compatible tailors with 2-tier step progression and hybrid current draft', () => {
		const v1Tailors: AppliedTailor[] = [
			{ presetId: 'bullet', label: 'Bullet', conflictGroup: 'format', step: 1 }
		];
		const recipe = resolveTailorRecipe({
			inherited: v1Tailors,
			originalInherited: v1Tailors,
			incoming: [{ presetId: 'expand', label: 'Expand', conflictGroup: 'length' }],
			isViewingTailoredVersion: true
		});
		expect(recipe.kept.map((t) => t.presetId)).toEqual(['bullet']);
		expect(recipe.primary.map((t) => t.presetId)).toEqual(['expand']);
		expect(recipe.kept[0].step).toBe(1);
		expect(recipe.primary[0].step).toBe(2);
		expect(recipe.label).toBe('Bullet → Expand');
		expect(recipe.replaced).toHaveLength(0);
		expect(recipe.useCurrentDraft).toBe(true);
	});

	it('auto-replaces conflicting inherited tailors and falls back to clean Original source', () => {
		const v1Tailors: AppliedTailor[] = [
			{ presetId: 'condense', label: 'Condense', conflictGroup: 'length', step: 1 },
			{ presetId: 'humanize', label: 'Humanize', step: 1 }
		];
		const recipe = resolveTailorRecipe({
			inherited: v1Tailors,
			originalInherited: v1Tailors,
			incoming: [{ presetId: 'expand', label: 'Expand', conflictGroup: 'length' }],
			isViewingTailoredVersion: true
		});
		expect(recipe.replaced.map((t) => t.presetId)).toEqual(['condense']);
		expect(recipe.kept.map((t) => t.presetId)).toEqual(['humanize']);
		expect(recipe.primary.map((t) => t.presetId)).toEqual(['expand']);
		expect(recipe.label).toBe('Humanize → Expand');
		// Because Condense was superseded and no custom tweak was added, compile cleanly from Original
		expect(recipe.useCurrentDraft).toBe(false);
	});

	it('uses current draft when adding a Custom tweak even if a preset was replaced', () => {
		const v1Tailors: AppliedTailor[] = [
			{ presetId: 'condense', label: 'Condense', conflictGroup: 'length', step: 1 }
		];
		const recipe = resolveTailorRecipe({
			inherited: v1Tailors,
			originalInherited: v1Tailors,
			incoming: [
				{ presetId: 'expand', label: 'Expand', conflictGroup: 'length' },
				{ label: 'Custom', customInstruction: 'Focus on caching' }
			],
			isViewingTailoredVersion: true
		});
		expect(recipe.replaced.map((t) => t.presetId)).toEqual(['condense']);
		expect(recipe.hasNewCustom).toBe(true);
		expect(recipe.useCurrentDraft).toBe(true);
	});

	it('tracks manually removed inherited tailors and supports custom preset conflict groups', () => {
		const v1Tailors: AppliedTailor[] = [
			{ presetId: 'casual', label: 'Casual', conflictGroup: 'tone', step: 1 },
			{ presetId: 'bullet', label: 'Bullet', conflictGroup: 'format', step: 1 }
		];
		// Drop Bullet, keep Casual, add custom preset that replaces Tone
		const recipe = resolveTailorRecipe({
			inherited: [v1Tailors[0]],
			originalInherited: v1Tailors,
			incoming: [{ presetId: 'exec-memo', label: 'Exec Memo', conflictGroup: 'tone' }],
			isViewingTailoredVersion: true
		});
		expect(recipe.replaced.map((t) => t.presetId)).toEqual(['casual']);
		expect(recipe.removed.map((t) => t.presetId)).toEqual(['bullet']);
		expect(recipe.all.map((t) => t.presetId)).toEqual(['exec-memo']);
		expect(recipe.useCurrentDraft).toBe(false);
	});

	it('respects reset mode by ignoring inherited tailors and compiling from Original', () => {
		const v1Tailors: AppliedTailor[] = [
			{ presetId: 'bullet', label: 'Bullet', conflictGroup: 'format', step: 1 }
		];
		const recipe = resolveTailorRecipe({
			inherited: v1Tailors,
			originalInherited: v1Tailors,
			incoming: [{ presetId: 'table', label: 'Table', conflictGroup: 'format' }],
			isViewingTailoredVersion: true,
			reset: true
		});
		expect(recipe.kept).toHaveLength(0);
		expect(recipe.replaced).toHaveLength(0);
		expect(recipe.removed).toHaveLength(0);
		expect(recipe.label).toBe('Table');
		expect(recipe.useCurrentDraft).toBe(false);
	});

	it('upgrades legacy MessageVersion fields via getVersionTailors', () => {
		const customPresets: TailorPreset[] = [
			{ id: 'c1', label: 'Exec', prompt: 'Exec voice', category: 'custom', conflictGroup: 'tone' }
		];
		const fromLegacyPreset = getVersionTailors(
			{ content: 'x', label: 'Condense', presetId: 'condense', createdAt: 1 },
			customPresets
		);
		expect(fromLegacyPreset).toHaveLength(1);
		expect(fromLegacyPreset[0].conflictGroup).toBe('length');

		const fromLegacyCustom = getVersionTailors(
			{ content: 'x', label: 'Custom', customInstruction: 'Be witty', createdAt: 1 },
			customPresets
		);
		expect(fromLegacyCustom).toHaveLength(1);
		expect(fromLegacyCustom[0].customInstruction).toBe('Be witty');

		expect(recipesEqual(fromLegacyPreset, [{ presetId: 'condense', label: 'Condense', step: 2 }])).toBe(true);
		expect(formatRecipeLabel([])).toBe('Original');
	});

	it('builds tailor messages for single, equal multi-select, and 2-tier chained hybrid requests', () => {
		// Single instruction with truncated user prompt
		const single = buildTailorMessages({
			sourceContent: 'Original answer',
			instruction: 'Make it brief',
			precedingUserPrompt: 'A'.repeat(2000)
		});
		expect(single).toHaveLength(2);
		expect(single[0].role).toBe('system');
		expect(single[0].content).toContain(TAILOR_SYSTEM_BASE);
		expect(single[0].content).toContain('Make it brief');
		expect(single[1].content).toContain('<context_user_prompt>');
		expect(single[1].content).toContain('<original_response>\nOriginal answer\n</original_response>');
		expect(single[1].content).not.toContain('<current_version>');
		expect(single[1].content).not.toContain('A'.repeat(1600));

		// Equal co-requirements (simultaneous multi-select)
		const equal = buildTailorMessages({
			sourceContent: 'Original answer',
			primary: [
				{ label: 'Expand', instruction: 'Add depth' },
				{ label: 'Bullet', instruction: 'Use bullets' }
			]
		});
		expect(equal[0].content).toContain('satisfy ALL of the following requirements equally');
		expect(equal[0].content).toContain('[Expand]: Add depth');
		expect(equal[0].content).toContain('[Bullet]: Use bullets');

		// Daisy-chained 2-tier priority with hybrid current draft & superseded note
		const chained = buildTailorMessages({
			sourceContent: 'Original answer',
			currentDraft: '- Bullet 1\n- Bullet 2',
			kept: [{ label: 'Bullet', instruction: 'Use bullets' }],
			primary: [{ label: 'Expand', instruction: 'Add depth' }],
			supersededLabels: ['Condense']
		});
		expect(chained[0].content).toContain('Primary tailoring instruction(s)');
		expect(chained[0].content).toContain('Preserved constraints from previous tailoring');
		expect(chained[0].content).toContain('Superseded constraints removed by the user');
		expect(chained[0].content).toContain('Condense');
		expect(chained[1].content).toContain('<original_response>\nOriginal answer\n</original_response>');
		expect(chained[1].content).toContain('<current_version>\n- Bullet 1\n- Bullet 2\n</current_version>');
	});

	it('applyActiveVersion mirrors active version and deletes stale reasoning/stats', () => {
		const msg: Message = {
			role: 'assistant',
			content: 'V2',
			reasoning: 'thought v2',
			reasoningLevel: 'high',
			stats: { prompt: 10, completion: 20, wallMs: 500 },
			versions: [
				{ content: 'V1', label: 'Original', createdAt: 1 },
				{
					content: 'V2',
					label: 'Humanize',
					reasoning: 'thought v2',
					reasoningLevel: 'high',
					stats: { prompt: 10, completion: 20, wallMs: 500 },
					createdAt: 2
				}
			],
			activeVersion: 0
		};

		applyActiveVersion(msg);
		expect(msg.content).toBe('V1');
		expect(msg.reasoning).toBeUndefined();
		expect(msg.reasoningLevel).toBeUndefined();
		expect(msg.stats).toBeUndefined();
	});

	it('toWire strips versions and activeVersion from assistant messages', () => {
		const wire = toWire([
			{
				role: 'assistant',
				content: 'Tailored',
				versions: [
					{ content: 'Original', label: 'Original', createdAt: 1 },
					{ content: 'Tailored', label: 'Condense', createdAt: 2 }
				],
				activeVersion: 1
			}
		]);
		expect(wire[0]).toEqual({ role: 'assistant', content: 'Tailored' });
		expect('versions' in wire[0]).toBe(false);
		expect('activeVersion' in wire[0]).toBe(false);
	});
});
