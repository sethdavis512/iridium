import { serializeError } from '@prisma/studio-core/data/bff';
import { z } from 'zod';

import { log } from '~/lib/logger.server';
import { rateLimit } from '~/lib/rate-limit.server';
import { readBodyWithLimit } from '~/lib/request-body.server';
import { getStudioExecutor, isStudioEnabled } from '~/lib/studio.server';
import { requireFreshAdmin } from '~/models/session.server';
import type { Route } from './+types/api-studio';

/** Request bodies over this size are rejected (413) before being parsed. */
const MAX_BODY_BYTES = 1_000_000;

/** Studio saves staged edits as one transaction; this bounds its size. */
const MAX_TRANSACTION_QUERIES = 500;

/** How much of each statement the audit log keeps. */
const AUDIT_SQL_LENGTH = 500;

const querySchema = z.object({
    sql: z.string().min(1),
    parameters: z.array(z.unknown()),
});

/**
 * The procedures of Prisma Studio's backend protocol that this endpoint
 * serves. Studio's Postgres adapter never sends `sequence` (MySQL only) and
 * works without `sql-lint` and `query-insights`; those answer 501 below.
 */
const requestSchema = z.discriminatedUnion('procedure', [
    z.object({
        procedure: z.literal('query'),
        query: querySchema,
        schema: z.string().max(128).optional(),
    }),
    z.object({
        procedure: z.literal('transaction'),
        queries: z.array(querySchema).min(1).max(MAX_TRANSACTION_QUERIES),
    }),
]);

const UNSUPPORTED_PROCEDURES = new Set([
    'sequence',
    'sql-lint',
    'query-insights',
]);

/** Studio shows a non-2xx response's body text to the admin as the error. */
function reject(message: string, status: number, headers?: HeadersInit) {
    return new Response(message, { status, headers });
}

/**
 * Backend for the embedded Prisma Studio at /admin/studio: runs the SQL
 * Studio's browser client sends and answers `[error, result]` tuples.
 *
 * This is arbitrary SQL execution, so the checks are layered. The session's
 * ADMIN role is read from the database on every request. A cross-site page
 * cannot reach it: the request must be same-origin JSON and no CORS headers
 * are sent. Every statement is written to the audit log (without parameter
 * values). The database role behind STUDIO_DATABASE_URL is the final
 * boundary; see "Embedded Prisma Studio" in CLAUDE.md.
 */
export async function action({ request }: Route.ActionArgs) {
    if (!isStudioEnabled) return reject('Not found', 404);

    if (request.method !== 'POST') {
        return reject('Method not allowed', 405, { Allow: 'POST' });
    }

    // Browsers send Sec-Fetch-Site on every request. A JSON content type
    // also forces a CORS preflight, which fails without CORS headers.
    const fetchSite = request.headers.get('sec-fetch-site');
    const isJson = request.headers
        .get('content-type')
        ?.toLowerCase()
        .startsWith('application/json');
    if ((fetchSite && fetchSite !== 'same-origin') || !isJson) {
        return reject('Forbidden', 403);
    }

    if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) {
        return reject('Request body too large', 413);
    }

    const admin = await requireFreshAdmin(request);

    const { success: withinLimit } = await rateLimit({
        key: `studio:${admin.id}`,
        maxRequests: 240,
        windowMs: 60_000,
    });
    if (!withinLimit) {
        return reject('Too many requests. Please wait a moment.', 429);
    }

    const body = await readBodyWithLimit(request, MAX_BODY_BYTES);
    if (body === null) return reject('Request body too large', 413);

    let json: unknown;
    try {
        json = JSON.parse(body);
    } catch {
        return reject('Invalid request body', 400);
    }

    const procedure = (json as { procedure?: unknown } | null)?.procedure;
    if (
        typeof procedure === 'string' &&
        UNSUPPORTED_PROCEDURES.has(procedure)
    ) {
        return reject(`Procedure "${procedure}" is not supported`, 501);
    }

    const parsed = requestSchema.safeParse(json);
    if (!parsed.success) return reject('Invalid request body', 400);

    const payload = parsed.data;
    const queries =
        payload.procedure === 'query' ? [payload.query] : payload.queries;

    log.info('studio_query', {
        adminId: admin.id,
        procedure: payload.procedure,
        statements: queries.map((query) => ({
            sql: query.sql.slice(0, AUDIT_SQL_LENGTH),
            parameterCount: query.parameters.length,
        })),
    });

    const executor = getStudioExecutor();
    const options = { abortSignal: request.signal };

    const [error, result] =
        payload.procedure === 'query'
            ? await executor.execute(payload.query, {
                  ...options,
                  schema: payload.schema,
              })
            : await executor.executeTransaction!(payload.queries, options);

    if (error) {
        log.warn('studio_query_failed', {
            adminId: admin.id,
            message: error.message,
        });
    }

    return Response.json([error ? serializeError(error) : null, result]);
}
