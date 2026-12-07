import type { Logger } from '@imapps/api-utils';
import { type ZodType, z } from 'zod';

const CHAT_COMPLETIONS_URL = 'https://openrouter.ai/api/v1/chat/completions';
const DEFAULT_MODEL = 'google/gemini-3.5-flash-lite';
const DEFAULT_TIMEOUT_MS = 15000;

// The longest reply (a parsed recipe) fits well inside this. Without a cap OpenRouter reserves the model's maximum
// output (65k tokens) against the balance and refuses the call with a 402 when the balance can't cover that.
const MAX_OUTPUT_TOKENS = 4096;

const fail = (message: string): Error => Object.assign(new Error(message), { status: 502 });

export interface CompleteStructuredOptions<T> {
    /** Identifies the call in logs, e.g. 'recipe.parse'. */
    operation: string;
    /**
     * The model's decoding is constrained to the JSON schema built from this, and the reply is parsed against it.
     * `.transform()` is honoured on the reply; the request carries the schema's input shape.
     */
    schema: ZodType<T>;
    system: string;
    prompt: string;
    /** OpenRouter model slug. Falls back to the client's configured model, then DEFAULT_MODEL. */
    model?: string;
    timeoutMs?: number;
}

export interface LlmResult<T> {
    value: T;
    meta: {
        operation: string;
        model: string;
        attempts: number;
        latencyMs: number;
    };
}

type Outcome = 'ok' | 'invalid' | 'error';

interface ChatCompletionResponse {
    choices?: { message?: { content?: string | null } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
}

interface LlmReply {
    text: string;
    promptTokens?: number;
    outputTokens?: number;
    costUsd?: number;
}

const toJsonSchema = (schema: ZodType): Record<string, unknown> => {
    // The input shape is what the model must produce; the schemas' catch/preprocess/transform steps are lenient
    // about it and have no JSON-schema form of their own. `$schema` is not part of the structured-output dialect.
    const { $schema: _dialect, ...jsonSchema } = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });

    return jsonSchema;
};

const errorBodySchema = z.object({ error: z.object({ message: z.string().min(1) }) });

const errorDetail = async (response: Response): Promise<string> => {
    let body: string;

    try {
        body = await response.text();
    } catch {
        return `HTTP ${response.status}`;
    }

    let json: unknown;

    try {
        json = JSON.parse(body);
    } catch {
        json = undefined;
    }

    const parsed = errorBodySchema.safeParse(json);

    return `HTTP ${response.status}: ${(parsed.success ? parsed.data.error.message : body).slice(0, 200)}`;
};

/** Text AI through OpenRouter's chat completions endpoint with strict JSON-schema structured output. */
export class OpenRouterLlmClient {
    constructor(
        private readonly apiKey: string,
        private readonly logger?: Logger,
        private readonly defaults: { model?: string } = {}
    ) {}

    async completeStructured<T>(opts: CompleteStructuredOptions<T>): Promise<LlmResult<T>> {
        if (!this.apiKey) {
            throw Object.assign(new Error('AI is disabled on this server (OPENROUTER_API_KEY is not set)'), {
                status: 503,
                code: 'ai_disabled',
            });
        }

        const model = opts.model ?? this.defaults.model ?? DEFAULT_MODEL;
        const started = Date.now();
        const jsonSchema = toJsonSchema(opts.schema);

        let reply: LlmReply;

        try {
            reply = await this.request(
                model,
                opts.system,
                opts.prompt,
                jsonSchema,
                opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
            );
        } catch (error) {
            this.log(opts, model, started, 'error');
            throw error;
        }

        let json: unknown;

        try {
            json = JSON.parse(reply.text);
        } catch {
            this.log(opts, model, started, 'invalid', reply);
            throw fail('LLM output was not valid JSON');
        }

        const parsed = opts.schema.safeParse(json);

        if (!parsed.success) {
            this.log(opts, model, started, 'invalid', reply);
            throw fail(
                `LLM output failed validation: ${parsed.error.issues
                    .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
                    .join('; ')}`
            );
        }

        const latencyMs = Date.now() - started;
        this.log(opts, model, started, 'ok', reply);

        return { value: parsed.data, meta: { operation: opts.operation, model, attempts: 1, latencyMs } };
    }

    private async request(
        model: string,
        system: string,
        prompt: string,
        jsonSchema: Record<string, unknown>,
        timeoutMs: number
    ): Promise<LlmReply> {
        let response: Response;

        try {
            response = await fetch(CHAT_COMPLETIONS_URL, {
                method: 'POST',
                signal: AbortSignal.timeout(timeoutMs),
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${this.apiKey}`,
                    'X-Title': 'Tandra',
                },
                body: JSON.stringify({
                    model,
                    max_tokens: MAX_OUTPUT_TOKENS,
                    messages: [
                        { role: 'system', content: system },
                        { role: 'user', content: prompt },
                    ],
                    response_format: {
                        type: 'json_schema',
                        json_schema: { name: 'reply', strict: true, schema: jsonSchema },
                    },
                    // Only route to providers that honour response_format, so the schema is never silently dropped.
                    provider: { require_parameters: true },
                }),
            });
        } catch (error) {
            throw fail(`OpenRouter request failed: ${(error as Error).message}`);
        }

        if (!response.ok) {
            throw fail(`OpenRouter error: ${await errorDetail(response)}`);
        }

        let data: ChatCompletionResponse;

        try {
            data = (await response.json()) as ChatCompletionResponse;
        } catch {
            throw fail('OpenRouter returned a non-JSON response body');
        }

        const text = data.choices?.[0]?.message?.content;

        if (!text) {
            throw fail('OpenRouter returned no text (blocked or empty reply)');
        }

        return {
            text,
            promptTokens: data.usage?.prompt_tokens,
            outputTokens: data.usage?.completion_tokens,
            costUsd: data.usage?.cost,
        };
    }

    private log(
        opts: CompleteStructuredOptions<unknown>,
        model: string,
        started: number,
        outcome: Outcome,
        reply?: LlmReply
    ): void {
        this.logger?.info('llm call', {
            operation: opts.operation,
            model,
            attempts: 1,
            latencyMs: Date.now() - started,
            outcome,
            promptChars: opts.prompt.length,
            outputChars: reply?.text.length ?? 0,
            promptTokens: reply?.promptTokens,
            outputTokens: reply?.outputTokens,
            costUsd: reply?.costUsd,
        });
    }
}
