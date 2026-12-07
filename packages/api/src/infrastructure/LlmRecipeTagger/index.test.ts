import { describe, expect, it, mock } from 'bun:test';

import type { OpenRouterLlmClient, LlmResult } from '../OpenRouterLlmClient';
import { LlmRecipeTagger } from './index';
import { taggedRecipeSchema } from './schema';

type CompleteArgs = Parameters<OpenRouterLlmClient['completeStructured']>[0];

const fakeClient = (impl: (args: CompleteArgs) => Promise<LlmResult<unknown>>) =>
    ({ completeStructured: mock(impl) }) as unknown as OpenRouterLlmClient;

const result = <T>(value: T): LlmResult<T> => ({
    value,
    meta: { operation: 'recipe.tag', model: 'm', attempts: 1, latencyMs: 1 },
});

describe('LlmRecipeTagger', () => {
    it('calls the client with operation recipe.tag, the tagged-recipe schema and title/ingredients/instructions in the prompt', async () => {
        let seen: CompleteArgs | undefined;

        const client = fakeClient(async (args) => {
            seen = args;

            return result({ tags: ['pasta', 'egg', 'pork'] });
        });

        const tags = await new LlmRecipeTagger(client).generateTags(
            'Carbonara',
            [
                { id: '1', name: 'egg' },
                { id: '2', name: 'pancetta' },
            ],
            ['Boil pasta.']
        );

        expect(seen?.operation).toBe('recipe.tag');
        expect(seen?.system).toContain('core defining tags');
        expect(seen?.prompt).toContain('Carbonara');
        expect(seen?.prompt).toContain('egg, pancetta');
        expect(seen?.prompt).toContain('Boil pasta.');
        expect(seen?.schema).toBe(taggedRecipeSchema);
        expect(tags).toEqual(['pasta', 'egg', 'pork']);
    });

    it('defaults instructions to empty when omitted', async () => {
        let seen: CompleteArgs | undefined;

        const client = fakeClient(async (args) => {
            seen = args;

            return result({ tags: [] });
        });

        await new LlmRecipeTagger(client).generateTags('Toast', [{ id: '1', name: 'bread' }]);

        expect(seen?.prompt.endsWith('Instructions: ')).toBe(true);
    });

    it('propagates a client error unchanged', async () => {
        const client = fakeClient(async () => {
            throw Object.assign(new Error('LLM error: boom'), { status: 502 });
        });

        await expect(new LlmRecipeTagger(client).generateTags('Soup', [])).rejects.toMatchObject({ status: 502 });
    });

    it('passes an explicit model and timeout through to the client', async () => {
        let seen: CompleteArgs | undefined;

        const client = fakeClient(async (args) => {
            seen = args;

            return result({ tags: [] });
        });

        await new LlmRecipeTagger(client, { model: 'x/y', timeoutMs: 9000 }).generateTags('Soup', []);

        expect(seen?.model).toBe('x/y');
        expect(seen?.timeoutMs).toBe(9000);
    });
});
