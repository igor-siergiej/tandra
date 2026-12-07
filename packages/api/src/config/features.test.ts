import { describe, expect, it } from 'bun:test';

import { aiFeaturesFromEnv, authFeaturesFromEnv } from './index';

describe('aiFeaturesFromEnv', () => {
    it('reports every feature as off when no AI key is set', () => {
        expect(aiFeaturesFromEnv({} as NodeJS.ProcessEnv)).toEqual({
            imageGeneration: false,
            recipeImport: false,
            ingredientSubstitutes: false,
            itemCategorisation: false,
            itemParse: false,
            recipeTagger: false,
        });
    });

    it('turns every AI feature on when OPENROUTER_API_KEY is set', () => {
        expect(aiFeaturesFromEnv({ OPENROUTER_API_KEY: 'demo-key' } as NodeJS.ProcessEnv)).toEqual({
            imageGeneration: true,
            recipeImport: true,
            ingredientSubstitutes: true,
            itemCategorisation: true,
            itemParse: true,
            recipeTagger: true,
        });
    });

    it('ignores the retired FAL_KEY and GEMINI_API_KEY', () => {
        const features = aiFeaturesFromEnv({ FAL_KEY: 'old', GEMINI_API_KEY: 'old' } as NodeJS.ProcessEnv);
        expect(Object.values(features).every((on) => on === false)).toBe(true);
    });
});

describe('authFeaturesFromEnv', () => {
    it('reports Google as off when neither Google client var is set', () => {
        expect(authFeaturesFromEnv({} as NodeJS.ProcessEnv)).toEqual({ googleSignIn: false });
    });

    it('reports Google as off when only one of the two Google vars is set', () => {
        expect(authFeaturesFromEnv({ GOOGLE_CLIENT_ID: 'id' } as NodeJS.ProcessEnv)).toEqual({
            googleSignIn: false,
        });
        expect(authFeaturesFromEnv({ GOOGLE_CLIENT_SECRET: 'secret' } as NodeJS.ProcessEnv)).toEqual({
            googleSignIn: false,
        });
    });

    it('reports Google as on only when both Google vars are set', () => {
        expect(
            authFeaturesFromEnv({
                GOOGLE_CLIENT_ID: 'id',
                GOOGLE_CLIENT_SECRET: 'secret',
            } as NodeJS.ProcessEnv)
        ).toEqual({ googleSignIn: true });
    });
});
