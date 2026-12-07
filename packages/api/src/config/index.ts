import { ConfigService, parsers } from '@imapps/api-utils';

const schema = {
    port: { parser: parsers.number, from: 'PORT' },
    betterAuthSecret: { parser: parsers.string, from: 'BETTER_AUTH_SECRET' },
    betterAuthUrl: { parser: parsers.string, from: 'BETTER_AUTH_URL' },
    googleClientId: { parser: parsers.string, from: 'GOOGLE_CLIENT_ID', optional: true },
    googleClientSecret: { parser: parsers.string, from: 'GOOGLE_CLIENT_SECRET', optional: true },
    connectionUri: { parser: parsers.string, from: 'CONNECTION_URI' },
    databaseName: { parser: parsers.string, from: 'DATABASE_NAME' },
    openRouterApiKey: { parser: parsers.string, from: 'OPENROUTER_API_KEY', optional: true },
    llmModel: { parser: parsers.string, from: 'LLM_MODEL', optional: true },
    imageModel: { parser: parsers.string, from: 'IMAGE_MODEL', optional: true },
    recipeImageModel: { parser: parsers.string, from: 'RECIPE_IMAGE_MODEL', optional: true },
    recipeImportLlmEnabled: { parser: parsers.boolean, from: 'RECIPE_IMPORT_LLM_ENABLED', optional: true },
    recipeImportLlmFirst: { parser: parsers.boolean, from: 'RECIPE_IMPORT_LLM_FIRST', optional: true },
    bucketName: { parser: parsers.string, from: 'BUCKET_NAME' },
    bucketAccessKey: { parser: parsers.string, from: 'BUCKET_ACCESS_KEY' },
    bucketSecretKey: { parser: parsers.string, from: 'BUCKET_SECRET_KEY' },
    bucketEndpoint: { parser: parsers.string, from: 'BUCKET_ENDPOINT' },
    vapidPublicKey: { parser: parsers.string, from: 'VAPID_PUBLIC_KEY', optional: true },
    vapidPrivateKey: { parser: parsers.string, from: 'VAPID_PRIVATE_KEY', optional: true },
    vapidSubject: { parser: parsers.string, from: 'VAPID_SUBJECT', optional: true },
    wikibooksUserAgent: { parser: parsers.string, from: 'WIKIBOOKS_USER_AGENT', optional: true },
    discoveryAdminUserIds: { parser: parsers.string, from: 'DISCOVERY_ADMIN_USER_IDS', optional: true },
    opensearchUrl: { parser: parsers.string, from: 'OPENSEARCH_URL', optional: true },
    // Alias the discovery index lives under (default `discovery-recipes`); lets several API instances share one engine.
    opensearchIndex: { parser: parsers.string, from: 'OPENSEARCH_INDEX', optional: true },
    // Comma-separated list of origins allowed to call the public read-only
    // /api/public/discover/* endpoints. The marketing site is the primary
    // consumer; localhost is included so the selfhost compose works out of
    // the box without a custom env var.
    publicDiscoverOrigins: {
        parser: parsers.string,
        from: 'PUBLIC_DISCOVER_ORIGINS',
        optional: true,
    },
} as const;

export const config = new ConfigService(schema);

/**
 * Snapshot of which AI features the api is wired to call. Used by the
 * `/api/features` endpoint to tell the web which controls to hide when the
 * server is self-hosted without OPENROUTER_API_KEY, which covers every AI feature.
 */
export interface AiFeaturesSummary {
    imageGeneration: boolean;
    recipeImport: boolean;
    ingredientSubstitutes: boolean;
    itemCategorisation: boolean;
    itemParse: boolean;
    recipeTagger: boolean;
}

/**
 * Pure helper: turn the env at call time into the feature flags the web
 * reads. Kept separate from `config` so tests can drive it without going
 * through the full ConfigService cache.
 */
export const aiFeaturesFromEnv = (env: NodeJS.ProcessEnv = process.env): AiFeaturesSummary => {
    const ai = (env.OPENROUTER_API_KEY ?? '').length > 0;

    return {
        imageGeneration: ai,
        recipeImport: ai,
        ingredientSubstitutes: ai,
        itemCategorisation: ai,
        itemParse: ai,
        recipeTagger: ai,
    };
};

/**
 * Snapshot of which auth features the api exposes. Used by `/api/features`
 * to tell the web which auth-related controls to surface (today only the
 * Google sign-in button).
 */
export interface AuthFeaturesSummary {
    googleSignIn: boolean;
}

/**
 * Pure helper: turn the env at call time into the auth feature flags the
 * web reads. Kept separate from `config` so tests can drive it without
 * going through the full ConfigService cache.
 */
export const authFeaturesFromEnv = (env: NodeJS.ProcessEnv = process.env): AuthFeaturesSummary => ({
    googleSignIn: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
});
