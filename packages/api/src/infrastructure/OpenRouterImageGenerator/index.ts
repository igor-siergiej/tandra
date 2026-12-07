import sharp from 'sharp';

import type { ImageGenerator } from '../../domain/ImageService/types';
import { processImage } from '../imageProcessor';

const IMAGES_URL = 'https://openrouter.ai/api/v1/images';
const DEFAULT_MODEL = 'black-forest-labs/flux-3-image-klein';
const FETCH_TIMEOUT_MS = 30_000;

export interface OpenRouterImageGeneratorOptions {
    /** OpenRouter image model slug. */
    model?: string;
    /** OpenRouter resolution tier (e.g. `768`, `1K`); omitted for models without a `resolution` parameter. */
    resolution?: string;
    outputFormat?: 'jpeg' | 'png';
    outputSize?: number;
    processor?: typeof processImage;
    sharpFactory?: typeof sharp;
}

interface ImagesResponse {
    data?: Array<{ b64_json?: string; url?: string }>;
}

const fail = (message: string): Error => Object.assign(new Error(message), { status: 502 });

/** Square images through OpenRouter's Image API, re-encoded to a small WebP. */
export class OpenRouterImageGenerator implements ImageGenerator {
    private readonly model: string;
    private readonly resolution: string | undefined;
    private readonly outputFormat: 'jpeg' | 'png';
    private readonly outputSize: number;
    private readonly processor: typeof processImage;
    private readonly sharpFactory: typeof sharp;

    constructor(
        private readonly apiKey: string,
        options: OpenRouterImageGeneratorOptions = {}
    ) {
        this.model = options.model ?? DEFAULT_MODEL;
        this.resolution = options.resolution;
        this.outputFormat = options.outputFormat ?? 'png';
        this.outputSize = options.outputSize ?? 256;
        this.processor = options.processor ?? processImage;
        this.sharpFactory = options.sharpFactory ?? sharp;
    }

    async generateImage(prompt: string): Promise<{ buffer: Buffer; contentType: string }> {
        if (!this.apiKey) {
            throw Object.assign(new Error('AI is disabled on this server (OPENROUTER_API_KEY is not set)'), {
                status: 503,
                code: 'ai_disabled',
            });
        }

        // No response_format: the image comes back inline as base64, avoiding a second fetch.
        const response = await fetch(IMAGES_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${this.apiKey}`,
                'X-Title': 'Tandra',
            },
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            body: JSON.stringify({
                model: this.model,
                prompt,
                n: 1,
                aspect_ratio: '1:1',
                output_format: this.outputFormat,
                ...(this.resolution ? { resolution: this.resolution } : {}),
            }),
        });

        if (!response.ok) {
            // The response body can echo the prompt, which carries the item name, so it stays out of the message.
            throw fail(`OpenRouter image API error: HTTP ${response.status}`);
        }

        const data = (await response.json()) as ImagesResponse;
        const image = data.data?.[0];
        let originalBuffer: Buffer;

        if (image?.b64_json) {
            originalBuffer = Buffer.from(image.b64_json, 'base64');
        } else if (image?.url) {
            const imageResponse = await fetch(image.url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });

            if (!imageResponse.ok) {
                throw fail('Failed to download the generated image');
            }

            originalBuffer = Buffer.from(await imageResponse.arrayBuffer());
        } else {
            throw fail('Invalid image generation response: no image in the response');
        }

        // Process the image: convert to WebP, resize, and compress
        let processedBuffer: Buffer;
        let finalContentType = 'image/webp';

        try {
            processedBuffer = await this.processor(originalBuffer, undefined, this.outputSize);
        } catch {
            // Fallback: try to at least convert to WebP without resizing
            try {
                processedBuffer = await this.sharpFactory(originalBuffer)
                    .webp({ quality: 85 })
                    .withMetadata({})
                    .toBuffer();
                finalContentType = 'image/webp';
            } catch {
                processedBuffer = originalBuffer;
                finalContentType = 'image/png';
            }
        }

        return {
            buffer: processedBuffer,
            contentType: finalContentType,
        };
    }
}
