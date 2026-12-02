import { legacyErrorHandler, type RequestVariables } from '@imapps/api-utils/hono';
import type { Context, Env } from 'hono';

// Not the logging factory: it records raw request paths, which include legacy list titles and item image names.
export const errorHandler = <E extends Env>(err: Error, c: Context<E>): Response =>
    // SAFETY: the no-logger handler only calls c.json and never reads request variables, so any env is safe.
    legacyErrorHandler(err, c as unknown as Context<RequestVariables>);
