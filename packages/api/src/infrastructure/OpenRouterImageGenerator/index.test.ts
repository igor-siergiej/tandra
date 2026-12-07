import { beforeEach, describe, expect, it, vi } from 'bun:test';

import { OpenRouterImageGenerator } from './index';

const mockSharpInstance = {
    resize: vi.fn(),
    webp: vi.fn(),
    withMetadata: vi.fn(),
    toBuffer: vi.fn(),
};

mockSharpInstance.resize.mockReturnValue(mockSharpInstance);

mockSharpInstance.webp.mockReturnValue(mockSharpInstance);

mockSharpInstance.withMetadata.mockReturnValue(mockSharpInstance);

const mockProcessImage = vi.fn();
const mockSharp = vi.fn().mockImplementation(() => mockSharpInstance);

// Injected rather than vi.mock'd: bun keeps module mocks alive for every other test file in the run.
const options = { processor: mockProcessImage, sharpFactory: mockSharp as never };

const inline = (buffer: Buffer) => ({ data: [{ b64_json: buffer.toString('base64'), media_type: 'image/png' }] });

describe('OpenRouterImageGenerator', () => {
    let generator: OpenRouterImageGenerator;

    beforeEach(() => {
        vi.clearAllMocks();
        generator = new OpenRouterImageGenerator('test-api-key', options);
        mockSharpInstance.resize.mockReturnValue(mockSharpInstance);
        mockSharpInstance.webp.mockReturnValue(mockSharpInstance);
        mockSharpInstance.withMetadata.mockReturnValue(mockSharpInstance);
    });

    describe('When apiKey is empty', () => {
        it('should throw an error', async () => {
            const generatorNoKey = new OpenRouterImageGenerator('', options);

            await expect(generatorNoKey.generateImage('test prompt')).rejects.toMatchObject({
                message: expect.stringContaining('AI is disabled'),
                status: 503,
                code: 'ai_disabled',
            });
        });
    });

    describe('When request options are provided', () => {
        it('should send prompt, model and params to the OpenRouter Image API', async () => {
            const processedBuffer = Buffer.from('processed-bytes');
            mockProcessImage.mockResolvedValue(processedBuffer);

            const fetchMock = vi.fn().mockResolvedValue({
                ok: true,
                json: vi.fn().mockResolvedValue(inline(Buffer.from('img'))),
            });

            global.fetch = fetchMock;

            const recipeGenerator = new OpenRouterImageGenerator('key', {
                model: 'black-forest-labs/flux-3-image-klein',
                resolution: '1K',
                outputFormat: 'jpeg',
                outputSize: 512,
                ...options,
            });

            await recipeGenerator.generateImage('a nice recipe');

            const [url, init] = fetchMock.mock.calls[0];
            expect(url).toBe('https://openrouter.ai/api/v1/images');
            expect(init.headers.Authorization).toBe('Bearer key');
            expect(JSON.parse(init.body)).toEqual({
                model: 'black-forest-labs/flux-3-image-klein',
                prompt: 'a nice recipe',
                n: 1,
                aspect_ratio: '1:1',
                output_format: 'jpeg',
                resolution: '1K',
            });
            expect(mockProcessImage).toHaveBeenCalledWith(expect.any(Buffer), undefined, 512);
        });

        it('should leave resolution out for a model configured without one', async () => {
            mockProcessImage.mockResolvedValue(Buffer.from('processed'));

            const fetchMock = vi.fn().mockResolvedValue({
                ok: true,
                json: vi.fn().mockResolvedValue(inline(Buffer.from('img'))),
            });

            global.fetch = fetchMock as unknown as typeof fetch;

            await generator.generateImage('apple');

            expect(JSON.parse(fetchMock.mock.calls[0][1].body)).not.toHaveProperty('resolution');
        });
    });

    describe('When the image API returns an error', () => {
        it('should throw a 502 error', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: false,
                text: vi.fn().mockResolvedValue('Unauthorized'),
            });

            await expect(generator.generateImage('test prompt')).rejects.toMatchObject({
                status: 502,
            });
        });
    });

    describe('When the provider echoes the prompt in its response', () => {
        // The prompt carries the item name; the privacy notice promises logs hold no list-item text.
        it('should keep the prompt out of the error message for an API error', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: false,
                status: 422,
                text: vi.fn().mockResolvedValue('invalid prompt: Dragonfruit Item Name'),
            }) as unknown as typeof fetch;

            const error = await generator.generateImage('Dragonfruit Item Name').catch((e: Error) => e);

            expect((error as Error).message).not.toContain('Dragonfruit');
            expect(error).toMatchObject({ status: 502 });
        });

        it('should keep the prompt out of the error message for an unusable response', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: vi.fn().mockResolvedValue({ prompt: 'Dragonfruit Item Name', data: [] }),
            }) as unknown as typeof fetch;

            const error = await generator.generateImage('Dragonfruit Item Name').catch((e: Error) => e);

            expect((error as Error).message).not.toContain('Dragonfruit');
            expect(error).toMatchObject({ status: 502 });
        });
    });

    describe('When response contains inline base64', () => {
        it('should decode base64 and process the image', async () => {
            const imageBuffer = Buffer.from('fake-image-bytes');
            const processedBuffer = Buffer.from('processed-bytes');
            mockProcessImage.mockResolvedValue(processedBuffer);

            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: vi.fn().mockResolvedValue(inline(imageBuffer)),
            });

            const result = await generator.generateImage('test prompt');

            expect(mockProcessImage).toHaveBeenCalledWith(imageBuffer, undefined, 256);
            expect(result.buffer).toEqual(processedBuffer);
            expect(result.contentType).toBe('image/webp');
        });
    });

    describe('When response contains a hosted URL', () => {
        it('should fetch the image from the URL and process it', async () => {
            const imageBuffer = Buffer.from('url-image-bytes');
            const processedBuffer = Buffer.from('processed-url-bytes');
            mockProcessImage.mockResolvedValue(processedBuffer);

            global.fetch = vi
                .fn()
                .mockResolvedValueOnce({
                    ok: true,
                    json: vi.fn().mockResolvedValue({
                        data: [{ url: 'https://storage.googleapis.com/openrouter-generated-media-us/v1/x.png' }],
                    }),
                })
                .mockResolvedValueOnce({
                    ok: true,
                    arrayBuffer: vi.fn().mockResolvedValue(imageBuffer.buffer),
                });

            const result = await generator.generateImage('test prompt');

            expect(result.contentType).toBe('image/webp');
            expect(result.buffer).toEqual(processedBuffer);
        });
    });

    describe('When URL fetch fails', () => {
        it('should throw a 502 error', async () => {
            global.fetch = vi
                .fn()
                .mockResolvedValueOnce({
                    ok: true,
                    json: vi.fn().mockResolvedValue({
                        data: [{ url: 'https://storage.googleapis.com/openrouter-generated-media-us/v1/x.png' }],
                    }),
                })
                .mockResolvedValueOnce({
                    ok: false,
                });

            await expect(generator.generateImage('test prompt')).rejects.toMatchObject({ status: 502 });
        });
    });

    describe('When response has no image', () => {
        it('should throw a 502 error', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: vi.fn().mockResolvedValue({ data: [{}] }),
            });

            await expect(generator.generateImage('test prompt')).rejects.toMatchObject({ status: 502 });
        });
    });

    describe('When response data is empty', () => {
        it('should throw a 502 error', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: vi.fn().mockResolvedValue({ data: [] }),
            });

            await expect(generator.generateImage('test prompt')).rejects.toMatchObject({ status: 502 });
        });
    });

    describe('When processImage fails', () => {
        it('should fallback to sharp webp conversion', async () => {
            const imageBuffer = Buffer.from('raw-bytes');
            const fallbackBuffer = Buffer.from('fallback-webp');
            mockProcessImage.mockRejectedValue(new Error('Sharp resize error'));
            mockSharpInstance.toBuffer.mockResolvedValue(fallbackBuffer);

            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: vi.fn().mockResolvedValue(inline(imageBuffer)),
            });

            const result = await generator.generateImage('test prompt');

            expect(result.contentType).toBe('image/webp');
            expect(result.buffer).toEqual(fallbackBuffer);
        });

        it('should fallback to original buffer when all processing fails', async () => {
            const imageBuffer = Buffer.from('raw-bytes');
            mockProcessImage.mockRejectedValue(new Error('Sharp resize error'));
            mockSharpInstance.toBuffer.mockRejectedValue(new Error('Sharp webp error'));

            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: vi.fn().mockResolvedValue(inline(imageBuffer)),
            });

            const result = await generator.generateImage('test prompt');

            expect(result.contentType).toBe('image/png');
            expect(result.buffer).toEqual(imageBuffer);
        });
    });
});
