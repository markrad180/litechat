import { describe, expect, it } from 'vitest';
import { applyActiveVersion, BUILT_IN_TAILORS, buildTailorMessages, TAILOR_SYSTEM_BASE } from './tailors.js';
import { toWire } from '../server/agent.js';
import type { Message } from './types.js';

describe('tailors', () => {
	it('defines all 11 built-in presets with unique ids', () => {
		expect(BUILT_IN_TAILORS).toHaveLength(11);
		const ids = BUILT_IN_TAILORS.map((p) => p.id);
		expect(new Set(ids).size).toBe(11);
		expect(ids).toContain('humanize');
		expect(ids).toContain('condense');
		expect(ids).toContain('action-items');
	});

	it('builds tailor messages with optional truncated preceding user prompt', () => {
		const msgs = buildTailorMessages({
			sourceContent: 'Original answer',
			instruction: 'Make it brief',
			precedingUserPrompt: 'A'.repeat(2000)
		});
		expect(msgs).toHaveLength(2);
		expect(msgs[0].role).toBe('system');
		expect(msgs[0].content).toContain(TAILOR_SYSTEM_BASE);
		expect(msgs[0].content).toContain('Make it brief');
		expect(msgs[1].role).toBe('user');
		expect(msgs[1].content).toContain('<context_user_prompt>');
		expect(msgs[1].content).toContain('<assistant_response>\nOriginal answer\n</assistant_response>');
		// User prompt truncated to 1500 chars
		expect(msgs[1].content).not.toContain('A'.repeat(1600));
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
