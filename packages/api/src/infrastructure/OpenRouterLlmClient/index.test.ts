import { afterEach, describe, expect, it } from 'bun:test';

import type { Logger } from '@imapps/api-utils';
import { z } from 'zod';

import { substitutesSchema } from '../LlmIngredientSubstituter/schema';
import { categorySchema } from '../LlmItemCategoriser/schema';
import { spokenItemsSchema } from '../LlmItemTextParser/schema';
import { recipeEstimateSchema } from '../LlmRecipeEstimator/schema';
import { extractedRecipeSchema } from '../LlmRecipeExtractor/schema';
import { parsedRecipeSchema } from '../LlmRecipeParser/schema';
import { taggedRecipeSchema } from '../LlmRecipeTagger/schema';
import { OpenRouterLlmClient } from './index';

const originalFetch = globalThis.fetch;

const stubFetch = (impl: (url: string, init?: RequestInit) => Promise<Response>) => {
    globalThis.fetch = ((u: string | URL | Request, init?: RequestInit) => impl(String(u), init)) as typeof fetch;
};

const chatReply = (content: string | null) =>
    Response.json({
        id: 'gen-1',
        model: 'google/gemini-3.5-flash-lite',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.00002 },
    });

interface JsonSchema {
    type?: string;
    properties: Record<string, JsonSchema>;
    required: string[];
    enum?: string[];
}

interface RequestBody {
    model?: string;
    max_tokens?: number;
    messages?: { role: string; content: string }[];
    response_format?: { type?: string; json_schema?: { name?: string; strict?: boolean; schema?: JsonSchema } };
    provider?: { require_parameters?: boolean };
    temperature?: number;
}

interface Captured {
    url: string;
    headers: Headers;
    body: RequestBody;
}

const capture = (reply: () => Response = () => chatReply('{"title":"Hi","count":3}')) => {
    const requests: Captured[] = [];

    stubFetch(async (url, init) => {
        requests.push({ url, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? '{}')) });

        return reply();
    });

    return requests;
};

/** The JSON schema the request constrains decoding with. */
const requestedSchema = (body: RequestBody): JsonSchema => {
    const sent = body.response_format?.json_schema?.schema;

    if (!sent) throw new Error('request carries no JSON schema in response_format');

    return sent;
};

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

const schema = z.object({ title: z.string(), count: z.number() });

const call = (
    client: OpenRouterLlmClient,
    overrides: Partial<Parameters<OpenRouterLlmClient['completeStructured']>[0]> = {}
) => client.completeStructured({ operation: 'test.op', schema, system: 'SYS', prompt: 'PROMPT', ...overrides });

describe('LLM client: OpenRouter structured output', () => {
    afterEach(() => {
        globalThis.fetch = originalFetch;
    });

    describe('provider and model', () => {
        it('calls OpenRouter chat completions with the default google/gemini-3.5-flash-lite model', async () => {
            const requests = capture();

            const result = await call(new OpenRouterLlmClient('secret'));

            expect(requests).toHaveLength(1);
            expect(requests[0]?.url).toBe(OPENROUTER_URL);
            expect(requests[0]?.body.model).toBe('google/gemini-3.5-flash-lite');
            expect(result.meta.model).toBe('google/gemini-3.5-flash-lite');
        });

        it('uses the configured model (the LLM_MODEL override) instead of the default', async () => {
            const requests = capture();

            const result = await call(new OpenRouterLlmClient('secret', undefined, { model: 'openai/gpt-5-mini' }));

            expect(requests[0]?.body.model).toBe('openai/gpt-5-mini');
            expect(result.meta.model).toBe('openai/gpt-5-mini');
        });

        it('lets a per-call model beat the configured one', async () => {
            const requests = capture();

            await call(new OpenRouterLlmClient('secret', undefined, { model: 'openai/gpt-5-mini' }), {
                model: 'google/gemini-3.5-flash-lite',
            });

            expect(requests[0]?.body.model).toBe('google/gemini-3.5-flash-lite');
        });

        it('authenticates with a bearer token, not in the URL', async () => {
            const requests = capture();

            await call(new OpenRouterLlmClient('secret-key-123'));

            expect(requests[0]?.headers.get('authorization')).toBe('Bearer secret-key-123');
            expect(requests[0]?.url).not.toContain('secret-key-123');
        });

        it('sends the system prompt and the prompt as system and user messages', async () => {
            const requests = capture();

            await call(new OpenRouterLlmClient('secret'));

            expect(requests[0]?.body.messages).toEqual([
                { role: 'system', content: 'SYS' },
                { role: 'user', content: 'PROMPT' },
            ]);
        });

        it('only routes to providers that honour response_format and sends no temperature', async () => {
            const requests = capture();

            await call(new OpenRouterLlmClient('secret'));

            expect(requests[0]?.body.provider).toEqual({ require_parameters: true });
            expect(requests[0]?.body).not.toHaveProperty('temperature');
        });

        it('caps the output tokens so OpenRouter does not reserve the model maximum against the balance', async () => {
            const requests = capture();

            await call(new OpenRouterLlmClient('secret'));

            expect(requests[0]?.body.max_tokens).toBe(4096);
        });
    });

    describe('native JSON-schema mode generated from the Zod schema', () => {
        it('asks for strict json_schema output built from the Zod schema', async () => {
            const requests = capture();

            await call(new OpenRouterLlmClient('secret'));

            const body = requests[0]?.body ?? {};
            expect(body.response_format?.type).toBe('json_schema');
            expect(body.response_format?.json_schema?.strict).toBe(true);
            expect(body.response_format?.json_schema?.schema).not.toHaveProperty('$schema');

            const sent = requestedSchema(body);
            expect(String(sent.type).toLowerCase()).toBe('object');
            expect(Object.keys(sent.properties).sort()).toEqual(['count', 'title']);
            expect(String(sent.properties.title.type).toLowerCase()).toBe('string');
            expect(['number', 'integer']).toContain(String(sent.properties.count.type).toLowerCase());
            expect([...sent.required].sort()).toEqual(['count', 'title']);
        });

        it('follows the Zod schema: enums, optional fields and arrays reach the provider', async () => {
            const requests = capture(() => chatReply('{"label":"a","tags":["x"]}'));

            const rich = z.object({
                label: z.enum(['a', 'b']),
                tags: z.array(z.string()),
                note: z.string().optional(),
            });

            await call(new OpenRouterLlmClient('secret'), { schema: rich });

            const sent = requestedSchema(requests[0]?.body ?? {});
            expect(sent.properties.label.enum).toEqual(['a', 'b']);
            expect(String(sent.properties.tags.type).toLowerCase()).toBe('array');
            expect([...sent.required].sort()).toEqual(['label', 'tags']);
        });

        it('sends no schema that differs between two schemas: each call carries its own', async () => {
            const replies = ['{"title":"Hi","count":3}', '{"other":"x"}'];
            let n = 0;
            const requests = capture(() => chatReply(replies[n++] ?? '{}'));

            await call(new OpenRouterLlmClient('secret'));
            await call(new OpenRouterLlmClient('secret'), { schema: z.object({ other: z.string() }) });

            expect(Object.keys(requestedSchema(requests[0]?.body ?? {}).properties).sort()).toEqual(['count', 'title']);
            expect(Object.keys(requestedSchema(requests[1]?.body ?? {}).properties)).toEqual(['other']);
        });

        it('still applies the schema .transform() to the provider reply', async () => {
            const requests = capture(() => chatReply('{"title":"  padded  "}'));

            const trim = z.object({ title: z.string() }).transform((v) => ({ title: v.title.trim() }));

            const result = await call(new OpenRouterLlmClient('secret'), { schema: trim });

            expect(result.value).toEqual({ title: 'padded' });
            expect(requestedSchema(requests[0]?.body ?? {}).properties.title).toBeDefined();
        });

        const cases: [string, z.ZodType, string[]][] = [
            ['recipe.extract', extractedRecipeSchema, ['title', 'ingredients', 'instructions']],
            ['recipe.parse', parsedRecipeSchema, ['title', 'ingredients', 'instructions']],
            ['recipe.tag', taggedRecipeSchema, ['tags']],
            ['ingredient.substitute', substitutesSchema, ['substitutes']],
            ['recipe.estimate', recipeEstimateSchema, ['prepTime', 'cookTime', 'servings', 'difficulty']],
            ['item.categorise', categorySchema, ['category']],
            ['item.parse-speech', spokenItemsSchema, ['items']],
        ];

        for (const [operation, realSchema, properties] of cases) {
            it(`builds an object JSON schema from the real ${operation} schema (transforms, catch, preprocess)`, async () => {
                const requests = capture(() => chatReply('{}'));

                // The reply may or may not satisfy the schema; only the request matters here.
                await call(new OpenRouterLlmClient('secret'), { operation, schema: realSchema }).catch(() => undefined);

                expect(requests).toHaveLength(1);

                const sent = requestedSchema(requests[0]?.body ?? {});
                expect(String(sent?.type).toLowerCase()).toBe('object');
                expect(Object.keys(sent.properties).sort()).toEqual([...properties].sort());
            });
        }

        it('constrains the estimate difficulty to the enum the Zod schema allows', async () => {
            const requests = capture(() => chatReply('{"difficulty":"easy"}'));

            const result = await call(new OpenRouterLlmClient('secret'), { schema: recipeEstimateSchema });

            expect(requestedSchema(requests[0]?.body ?? {}).properties.difficulty.enum).toEqual([
                'easy',
                'medium',
                'hard',
            ]);
            expect(result.value).toEqual({ difficulty: 'easy' });
        });

        it('constrains the item category to the shared ITEM_CATEGORIES enum', async () => {
            const requests = capture(() => chatReply('{"category":"bakery"}'));

            const result = await call(new OpenRouterLlmClient('secret'), { schema: categorySchema });

            const sent = requestedSchema(requests[0]?.body ?? {});
            expect(sent.properties.category.enum).toContain('bakery');
            expect(result.value).toEqual({ category: 'bakery' });
        });
    });

    describe('reply handling without brace slicing or validation retries', () => {
        it('returns the validated value and reports a single attempt', async () => {
            capture(() => chatReply('{"title":"Hi","count":3}'));

            const result = await call(new OpenRouterLlmClient('secret'));

            expect(result.value).toEqual({ title: 'Hi', count: 3 });
            expect(result.meta).toMatchObject({ operation: 'test.op', attempts: 1 });
            expect(typeof result.meta.latencyMs).toBe('number');
        });

        it('does not slice a JSON object out of prose: a reply with surrounding text is a 502', async () => {
            const requests = capture(() => chatReply('Sure! Here it is: {"title":"x","count":1} Enjoy.'));

            await expect(call(new OpenRouterLlmClient('secret'))).rejects.toMatchObject({ status: 502 });
            expect(requests).toHaveLength(1);
        });

        it('does not slice a JSON object out of a code fence', async () => {
            const requests = capture(() => chatReply('```json\n{"title":"x","count":1}\n```'));

            await expect(call(new OpenRouterLlmClient('secret'))).rejects.toMatchObject({ status: 502 });
            expect(requests).toHaveLength(1);
            expect(requests[0]?.url).toBe(OPENROUTER_URL);
        });

        it('does not re-prompt when the reply is not JSON: one paid call, then 502', async () => {
            const requests = capture(() => chatReply('not json at all'));

            await expect(call(new OpenRouterLlmClient('secret'))).rejects.toMatchObject({ status: 502 });
            expect(requests).toHaveLength(1);
        });

        it('does not re-prompt when the JSON fails the schema: one paid call, then 502', async () => {
            const requests = capture(() => chatReply('{"title":"x","count":"many"}'));

            await expect(call(new OpenRouterLlmClient('secret'))).rejects.toMatchObject({ status: 502 });
            expect(requests).toHaveLength(1);
        });

        it('never feeds validation issues back into a second prompt, even when asked for more attempts', async () => {
            const requests = capture(() => chatReply('{"title":"x","count":"many"}'));

            await call(new OpenRouterLlmClient('secret'), { maxAttempts: 3 } as never).catch(() => undefined);

            expect(requests).toHaveLength(1);
        });

        it('throws 502 when the reply has no choices', async () => {
            const requests = capture(() => Response.json({ choices: [] }));

            await expect(call(new OpenRouterLlmClient('secret'))).rejects.toMatchObject({ status: 502 });
            expect(requests).toHaveLength(1);
            expect(requests[0]?.url).toBe(OPENROUTER_URL);
        });

        it('throws 502 when the choice carries no content (e.g. blocked by a content filter)', async () => {
            const requests = capture(() => chatReply(null));

            await expect(call(new OpenRouterLlmClient('secret'))).rejects.toMatchObject({ status: 502 });
            expect(requests).toHaveLength(1);
            expect(requests[0]?.url).toBe(OPENROUTER_URL);
        });
    });

    describe('errors and plumbing', () => {
        it('names OPENROUTER_API_KEY in the disabled message', async () => {
            const requests = capture();

            await expect(call(new OpenRouterLlmClient(''))).rejects.toMatchObject({
                status: 503,
                code: 'ai_disabled',
                message: expect.stringContaining('OPENROUTER_API_KEY'),
            });
            expect(requests).toHaveLength(0);
        });

        it('surfaces the OpenRouter error message, e.g. when the key is out of credits', async () => {
            capture(() => Response.json({ error: { code: 402, message: 'Insufficient credits' } }, { status: 402 }));

            const error = await call(new OpenRouterLlmClient('secret')).catch((e: Error) => e);

            expect(error).toMatchObject({ status: 502, message: 'OpenRouter error: HTTP 402: Insufficient credits' });
        });

        it('throws 502 on a non-OK response without retrying, bounding the message', async () => {
            const requests = capture(() => new Response('x'.repeat(5000), { status: 429 }));

            const error = await call(new OpenRouterLlmClient('secret')).catch((e: Error) => e);

            expect(error).toMatchObject({ status: 502 });
            expect((error as Error).message.length).toBeLessThan(260);
            expect(requests).toHaveLength(1);
            expect(requests[0]?.url).toBe(OPENROUTER_URL);
        });

        it('throws 502 when a 200 response has a non-JSON body', async () => {
            const requests = capture(() => new Response('<html>gateway</html>', { status: 200 }));

            await expect(call(new OpenRouterLlmClient('secret'))).rejects.toMatchObject({ status: 502 });
            expect(requests).toHaveLength(1);
            expect(requests[0]?.url).toBe(OPENROUTER_URL);
        });

        it('throws 502 when fetch rejects, without retrying', async () => {
            const urls: string[] = [];

            stubFetch(async (url) => {
                urls.push(url);
                throw new TypeError('network down');
            });

            await expect(call(new OpenRouterLlmClient('secret'))).rejects.toMatchObject({ status: 502 });
            expect(urls).toHaveLength(1);
            expect(urls[0]).toBe(OPENROUTER_URL);
        });

        it('aborts at timeoutMs and throws 502', async () => {
            const urls: string[] = [];

            stubFetch((url, init) => {
                urls.push(url);

                const { promise, reject } = Promise.withResolvers<Response>();

                init?.signal?.addEventListener('abort', () => {
                    reject(new DOMException('aborted', 'AbortError'));
                });

                return promise;
            });

            await expect(call(new OpenRouterLlmClient('secret'), { timeoutMs: 20 })).rejects.toMatchObject({
                status: 502,
            });
            expect(urls).toHaveLength(1);
            expect(urls[0]).toBe(OPENROUTER_URL);
        });

        it('logs exactly once per call with outcome ok, the model and the cost', async () => {
            capture();
            const logs: unknown[][] = [];

            const logger = {
                info: (...a: unknown[]) => {
                    logs.push(a);
                },
            } as unknown as Logger;

            await call(new OpenRouterLlmClient('secret', logger));

            expect(logs).toHaveLength(1);
            expect(logs[0]?.[1]).toMatchObject({
                outcome: 'ok',
                model: 'google/gemini-3.5-flash-lite',
                attempts: 1,
                costUsd: 0.00002,
            });
        });

        it('logs outcome invalid once, after a single call, when the reply is not valid for the schema', async () => {
            const requests = capture(() => chatReply('{"title":1}'));
            const logs: unknown[][] = [];

            const logger = {
                info: (...a: unknown[]) => {
                    logs.push(a);
                },
            } as unknown as Logger;

            await call(new OpenRouterLlmClient('secret', logger)).catch(() => undefined);

            expect(requests).toHaveLength(1);
            expect(logs).toHaveLength(1);
            expect(logs[0]?.[1]).toMatchObject({ outcome: 'invalid', model: 'google/gemini-3.5-flash-lite' });
        });
    });
});
