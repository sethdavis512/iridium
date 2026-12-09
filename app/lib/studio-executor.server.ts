import type { Executor, Query } from '@prisma/studio-core/data';

/** The slice of a pooled pg client the executor uses. */
export interface StudioPgClient {
    /** Postgres backend pid, used to cancel a query the browser abandoned. */
    processID?: number | null;
    query(text: string, values?: unknown[]): Promise<unknown>;
    release(): void;
}

/** The slice of a pg Pool the executor uses. */
export interface StudioPgPool {
    connect(): Promise<StudioPgClient>;
    query(text: string, values?: unknown[]): Promise<unknown>;
}

/**
 * Rows of a pg result. A query with several statements comes back as an
 * array of results; Studio expects the rows of the last one.
 */
function rowsOf(result: unknown): unknown[] {
    const last = Array.isArray(result) ? result.at(-1) : result;
    const rows = (last as { rows?: unknown[] } | undefined)?.rows;

    return rows ?? [];
}

/**
 * `search_path` for a query Studio scoped to a schema (the SQL editor),
 * built the way Studio's own postgres.js executor builds it.
 */
export function searchPathFor(schema: string): string {
    const quoted = `"${schema.replaceAll('"', '""')}"`;

    return schema === 'public' ? quoted : `${quoted}, public`;
}

async function inTransaction<T>(
    client: StudioPgClient,
    run: () => Promise<T>,
): Promise<T> {
    await client.query('BEGIN');
    try {
        const result = await run();
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    }
}

function runQuery(client: StudioPgClient, query: Query<unknown>) {
    return client.query(query.sql, [...query.parameters]);
}

/**
 * Prisma Studio's server-side `Executor` on node-postgres. Studio ships
 * executors for postgres.js and PGlite only; this is the same contract on
 * the `pg` driver the rest of the app uses, so Studio's pool gets the shared
 * timeouts from `pgPoolConfig()`.
 *
 * Every method answers `[error]` or `[null, rows]` and never throws. When
 * the request's `abortSignal` fires (the browser gave up on a search or the
 * admin pressed Cancel), the running statement is cancelled in Postgres
 * instead of holding its connection until `statement_timeout`.
 */
export function createPgExecutor(pool: StudioPgPool): Executor {
    async function withClient<T>(
        signal: AbortSignal | undefined,
        run: (client: StudioPgClient) => Promise<T>,
    ): Promise<[Error] | [null, T]> {
        let client: StudioPgClient | undefined;
        let cancel: (() => void) | undefined;

        try {
            client = await pool.connect();
            const pid = client.processID;

            if (signal && pid != null) {
                cancel = () => {
                    pool.query('select pg_cancel_backend($1)', [pid]).catch(
                        () => {},
                    );
                };
                if (signal.aborted) throw new Error('Query cancelled');
                signal.addEventListener('abort', cancel, { once: true });
            }

            return [null, await run(client)];
        } catch (error) {
            return [error instanceof Error ? error : new Error(String(error))];
        } finally {
            if (cancel) signal?.removeEventListener('abort', cancel);
            client?.release();
        }
    }

    return {
        execute(query, options) {
            const schema = options?.schema;

            return withClient(options?.abortSignal, async (client) => {
                if (!schema) return rowsOf(await runQuery(client, query));

                // set_config(..., true) lasts for the transaction only, so
                // the pooled connection keeps its own search_path.
                return inTransaction(client, async () => {
                    await client.query(
                        "select set_config('search_path', $1, true)",
                        [searchPathFor(schema)],
                    );
                    return rowsOf(await runQuery(client, query));
                });
            }) as never;
        },

        executeTransaction(queries, options) {
            return withClient(options?.abortSignal, (client) =>
                inTransaction(client, async () => {
                    const results: unknown[][] = [];
                    for (const query of queries) {
                        results.push(rowsOf(await runQuery(client, query)));
                    }
                    return results;
                }),
            ) as never;
        },
    };
}
