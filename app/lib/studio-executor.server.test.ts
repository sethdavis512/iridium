import { describe, expect, it, vi } from 'vitest';
import {
    createPgExecutor,
    searchPathFor,
    type StudioPgClient,
} from './studio-executor.server';

function fakePool(
    respond: (text: string) => unknown = () => ({ rows: [] }),
    processID: number | null = 42,
) {
    const statements: string[] = [];
    const release = vi.fn<() => void>();
    const client = {
        processID,
        query: vi.fn(async (text: string) => {
            statements.push(text);
            return respond(text);
        }),
        release,
    } satisfies StudioPgClient;
    const pool = {
        connect: vi.fn(async () => client),
        query: vi.fn(async () => ({ rows: [] })),
    };

    return { pool, client, statements };
}

const query = (sql: string, parameters: unknown[] = []) => ({
    sql,
    parameters,
});

describe('searchPathFor', () => {
    it('quotes the schema and keeps public as the fallback', () => {
        expect(searchPathFor('public')).toBe('"public"');
        expect(searchPathFor('billing')).toBe('"billing", public');
        expect(searchPathFor('we"ird')).toBe('"we""ird", public');
    });
});

describe('createPgExecutor', () => {
    it('returns the rows and releases the client', async () => {
        const { pool, client } = fakePool(() => ({ rows: [{ id: 1 }] }));

        const result = await createPgExecutor(pool).execute(
            query('select $1', [1]),
        );

        expect(result).toEqual([null, [{ id: 1 }]]);
        expect(client.query).toHaveBeenCalledWith('select $1', [1]);
        expect(client.release).toHaveBeenCalledOnce();
    });

    it('returns the rows of the last statement of a multi-statement query', async () => {
        const { pool } = fakePool(() => [{ rows: [] }, { rows: [{ n: 2 }] }]);

        const result = await createPgExecutor(pool).execute(query('a; b'));

        expect(result).toEqual([null, [{ n: 2 }]]);
    });

    it('answers with the error instead of throwing', async () => {
        const { pool, client } = fakePool(() => {
            throw new Error('relation "nope" does not exist');
        });

        const [error] = await createPgExecutor(pool).execute(query('x'));

        expect(error?.message).toBe('relation "nope" does not exist');
        expect(client.release).toHaveBeenCalledOnce();
    });

    it('answers with the error when no connection is available', async () => {
        const pool = {
            connect: vi.fn(async () => {
                throw new Error('timeout exceeded when trying to connect');
            }),
            query: vi.fn(),
        };

        const [error] = await createPgExecutor(pool).execute(query('x'));

        expect(error?.message).toMatch(/timeout/);
    });

    it('scopes search_path to a transaction when a schema is given', async () => {
        const { pool, statements } = fakePool();

        await createPgExecutor(pool).execute(query('select 1'), {
            schema: 'billing',
        });

        expect(statements).toEqual([
            'BEGIN',
            "select set_config('search_path', $1, true)",
            'select 1',
            'COMMIT',
        ]);
    });

    it('runs a transaction in order and returns one row set per query', async () => {
        const { pool, statements } = fakePool((text) => ({
            rows: text.startsWith('update') ? [{ sql: text }] : [],
        }));

        const result = await createPgExecutor(pool).executeTransaction!([
            query('update a'),
            query('update b'),
        ]);

        expect(result).toEqual([
            null,
            [[{ sql: 'update a' }], [{ sql: 'update b' }]],
        ]);
        expect(statements).toEqual(['BEGIN', 'update a', 'update b', 'COMMIT']);
    });

    it('rolls the whole transaction back when one query fails', async () => {
        const { pool, client, statements } = fakePool((text) => {
            if (text === 'update b') throw new Error('boom');
            return { rows: [] };
        });

        const [error] = await createPgExecutor(pool).executeTransaction!([
            query('update a'),
            query('update b'),
            query('update c'),
        ]);

        expect(error?.message).toBe('boom');
        expect(statements).toEqual([
            'BEGIN',
            'update a',
            'update b',
            'ROLLBACK',
        ]);
        expect(client.release).toHaveBeenCalledOnce();
    });

    it('cancels the backend when the request is aborted mid-query', async () => {
        const controller = new AbortController();
        const { pool } = fakePool(() => {
            controller.abort();
            return { rows: [] };
        });

        await createPgExecutor(pool).execute(query('select pg_sleep(60)'), {
            abortSignal: controller.signal,
        });

        expect(pool.query).toHaveBeenCalledWith(
            'select pg_cancel_backend($1)',
            [42],
        );
    });

    it('does not run a query for a request that is already aborted', async () => {
        const { pool, client } = fakePool();

        const [error] = await createPgExecutor(pool).execute(query('x'), {
            abortSignal: AbortSignal.abort(),
        });

        expect(error?.message).toBe('Query cancelled');
        expect(client.query).not.toHaveBeenCalled();
        expect(client.release).toHaveBeenCalledOnce();
    });
});
