import { describe, expect, it, vi } from 'vitest';

vi.mock('~/lib/env.server', () => ({
    env: {
        NODE_ENV: 'test',
        DATABASE_URL: 'postgresql://localhost/app',
    },
}));

import { resolveStudioDatabaseUrl } from './studio.server';

const DATABASE_URL = 'postgresql://app@db/app';
const STUDIO_DATABASE_URL = 'postgresql://studio@db/app';

describe('resolveStudioDatabaseUrl', () => {
    it('is off in production until STUDIO_DATABASE_URL is set', () => {
        expect(
            resolveStudioDatabaseUrl({ NODE_ENV: 'production', DATABASE_URL }),
        ).toBeNull();
    });

    it('uses STUDIO_DATABASE_URL in production', () => {
        expect(
            resolveStudioDatabaseUrl({
                NODE_ENV: 'production',
                DATABASE_URL,
                STUDIO_DATABASE_URL,
            }),
        ).toBe(STUDIO_DATABASE_URL);
    });

    it('falls back to DATABASE_URL outside production', () => {
        for (const NODE_ENV of ['development', 'test']) {
            expect(resolveStudioDatabaseUrl({ NODE_ENV, DATABASE_URL })).toBe(
                DATABASE_URL,
            );
        }
    });

    it('prefers STUDIO_DATABASE_URL outside production too', () => {
        expect(
            resolveStudioDatabaseUrl({
                NODE_ENV: 'development',
                DATABASE_URL,
                STUDIO_DATABASE_URL,
            }),
        ).toBe(STUDIO_DATABASE_URL);
    });
});
