import type { Executor } from '@prisma/studio-core/data';
import { Pool, types } from 'pg';

import { pgPoolConfig, POOL_MAX } from '~/lib/db-pool.server';
import { env } from '~/lib/env.server';
import { log } from '~/lib/logger.server';
import { onShutdown } from '~/lib/shutdown.server';
import { createPgExecutor } from '~/lib/studio-executor.server';

/**
 * The database the embedded Prisma Studio (/admin/studio) connects to, or
 * null when Studio is off.
 *
 * Studio runs whatever SQL an admin's browser sends, so the connection's
 * database role is the real permission boundary. Production therefore has
 * Studio off until STUDIO_DATABASE_URL is set, which is where a dedicated
 * least-privilege role goes. Outside production it falls back to
 * DATABASE_URL so Studio works with zero configuration.
 */
export function resolveStudioDatabaseUrl(values: {
    NODE_ENV: string;
    DATABASE_URL: string;
    STUDIO_DATABASE_URL?: string;
}): string | null {
    if (values.STUDIO_DATABASE_URL) return values.STUDIO_DATABASE_URL;

    return values.NODE_ENV === 'production' ? null : values.DATABASE_URL;
}

const studioDatabaseUrl = resolveStudioDatabaseUrl(env);

export const isStudioEnabled = studioDatabaseUrl !== null;

/** Postgres type OIDs for `date` and `timestamp` (without time zone). */
const WALL_CLOCK_TYPE_OIDS = new Set([1082, 1114]);

let executor: Executor | null = null;

/**
 * The executor behind /api/studio, on its own small pool opened on first
 * use. Call it from loader/action code only, never at module top level
 * (see "Graceful shutdown" in CLAUDE.md).
 */
export function getStudioExecutor(): Executor {
    if (!studioDatabaseUrl) throw new Error('Prisma Studio is not enabled');

    if (!executor) {
        const pool = new Pool({
            ...pgPoolConfig(studioDatabaseUrl, POOL_MAX.studio),
            // pg parses `date` and `timestamp` into JS Dates in the server's
            // time zone, and JSON then shifts them. Studio expects the text
            // Postgres sent. Scoped to this pool; Prisma's is untouched.
            types: {
                getTypeParser: ((oid: number, format?: 'text' | 'binary') =>
                    WALL_CLOCK_TYPE_OIDS.has(oid)
                        ? (value: string) => value
                        : types.getTypeParser(
                              oid,
                              format,
                          )) as typeof types.getTypeParser,
            },
        });
        // An idle client error with no listener crashes the process.
        pool.on('error', (error) => log.exception('studio_pool_error', error));
        onShutdown(() => pool.end());
        executor = createPgExecutor(pool);
    }

    return executor;
}
