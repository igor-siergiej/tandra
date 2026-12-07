import { describe, expect, it, mock } from 'bun:test';

import type { OpenRouterLlmClient, LlmResult } from '../OpenRouterLlmClient';
import { LlmRecipeParser } from './index';
import { parsedRecipeSchema } from './schema';

type CompleteArgs = Parameters<OpenRouterLlmClient['completeStructured']>[0];

const fakeClient = (impl: (args: CompleteArgs) => Promise<LlmResult<unknown>>) =>
    ({ completeStructured: mock(impl) }) as unknown as OpenRouterLlmClient;

const result = <T>(value: T): LlmResult<T> => ({
    value,
    meta: { operation: 'recipe.parse', model: 'm', attempts: 1, latencyMs: 1 },
});

describe('LlmRecipeParser', () => {
    it('throws 502 when the source is empty, without calling the client', async () => {
        const complete = mock(async () => result({}));
        const parser = new LlmRecipeParser({ completeStructured: complete } as unknown as OpenRouterLlmClient);

        await expect(parser.parse('   ')).rejects.toMatchObject({ status: 502 });
        expect(complete).not.toHaveBeenCalled();
    });

    it('calls the client with operation recipe.parse, the parsed-recipe schema and the source in the prompt', async () => {
        let seen: CompleteArgs | undefined;

        const client = fakeClient(async (args) => {
            seen = args;

            return result({
                title: 'Carbonara',
                ingredients: [{ name: 'spaghetti', quantity: 350, unit: 'g' }],
                instructions: ['Boil.'],
            });
        });

        const parsed = await new LlmRecipeParser(client).parse('{"@type":"Recipe"}');

        expect(seen?.operation).toBe('recipe.parse');
        expect(seen?.system).toContain('extract a single recipe');
        expect(seen?.prompt).toContain('{"@type":"Recipe"}');
        expect(seen?.schema).toBe(parsedRecipeSchema);
        expect(parsed).toEqual({
            title: 'Carbonara',
            ingredients: [{ name: 'spaghetti', quantity: 350, unit: 'g' }],
            instructions: ['Boil.'],
        });
    });

    it('propagates a client error unchanged', async () => {
        const client = fakeClient(async () => {
            throw Object.assign(new Error('LLM error: rate limited'), { status: 502 });
        });

        await expect(new LlmRecipeParser(client).parse('src')).rejects.toMatchObject({ status: 502 });
    });

    it('passes an explicit model and timeout through to the client', async () => {
        let seen: CompleteArgs | undefined;

        const client = fakeClient(async (args) => {
            seen = args;

            return result({ title: 'X', ingredients: [{ name: 'salt' }], instructions: [] });
        });

        await new LlmRecipeParser(client, { model: 'anthropic/claude-3-haiku', timeoutMs: 8000 }).parse('src');

        expect(seen?.model).toBe('anthropic/claude-3-haiku');
        expect(seen?.timeoutMs).toBe(8000);
    });
});
