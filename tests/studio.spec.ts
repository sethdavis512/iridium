import type { APIRequestContext, Page } from '@playwright/test';
import {
    test,
    expect,
    createAuthedContext,
    createFreshAdmin,
} from './fixtures';

const selectOne = {
    procedure: 'query',
    query: { sql: 'select 1 as one', parameters: [] },
};

function postStudio(request: APIRequestContext, data: unknown) {
    return request.post('/api/studio', { data });
}

/** Console errors, page errors, CSP violations and off-origin requests. */
function watchPage(page: Page, baseURL: string) {
    const problems: string[] = [];
    page.on('console', (msg) => {
        if (msg.type() === 'error') problems.push(msg.text());
    });
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('request', (request) => {
        const url = request.url();
        if (/^https?:/.test(url) && !url.startsWith(baseURL)) {
            problems.push(`off-origin request: ${url}`);
        }
    });

    return problems;
}

test.describe('Embedded Prisma Studio', () => {
    test('redirects logged-out users to login', async ({ page }) => {
        await page.goto('/admin/studio');

        await expect(page).toHaveURL(/\/login/);
    });

    test('blocks non-admin users from the page and the endpoint', async ({
        authedPage: page,
    }) => {
        await page.goto('/admin/studio');
        await expect(page.getByRole('alert')).toContainText('403');

        const response = await postStudio(page.request, selectOne);
        expect(response.status()).toBe(403);
    });

    test('rejects logged-out calls to the endpoint', async ({ request }) => {
        const response = await postStudio(request, selectOne);

        expect(response.status()).toBe(401);
    });

    test('admin opens Studio from the admin page and sees table rows', async ({
        browser,
    }, testInfo) => {
        const baseURL = testInfo.project.use.baseURL!;
        const context = await browser.newContext({ baseURL });
        const admin = await createFreshAdmin(
            context,
            baseURL,
            `studio-${testInfo.workerIndex}`,
        );
        const page = await context.newPage();
        const problems = watchPage(page, baseURL);

        await page.goto('/admin');
        await page.getByRole('link', { name: 'Database' }).click();
        await expect(page).toHaveURL(/\/admin\/studio/);
        await expect(
            page.getByRole('heading', { name: 'Database' }),
        ).toBeVisible();

        // Studio lists the tables it found, then loads rows through
        // /api/studio.
        const studio = page.locator('[data-slot="studio"]');
        await expect(studio.getByText('verification')).toBeVisible({
            timeout: 30_000,
        });
        await studio.getByText('SQL', { exact: true }).click();
        const editor = studio.locator('.cm-content');
        await editor.click();
        await page.keyboard.press('ControlOrMeta+A');
        await page.keyboard.type(
            `select email from "user" where email = '${admin.email}'`,
        );
        await studio.getByRole('button', { name: 'Run SQL' }).click();
        await expect(studio.getByText('1 row(s) returned')).toBeVisible();
        // Exact match: the result cell, not the statement in the editor.
        await expect(
            studio.getByText(admin.email, { exact: true }),
        ).toBeVisible();

        expect(problems).toEqual([]);
        await context.close();
    });

    test('endpoint runs queries and atomic transactions for admins', async ({
        browser,
    }, testInfo) => {
        const baseURL = testInfo.project.use.baseURL!;
        const context = await browser.newContext({ baseURL });
        await createFreshAdmin(
            context,
            baseURL,
            `studio-api-${testInfo.workerIndex}`,
        );

        const query = await postStudio(context.request, {
            procedure: 'query',
            query: {
                // A timestamp without time zone must come back as the text
                // Postgres sent, not shifted through a JS Date.
                sql: "select $1::int as n, timestamp '2026-01-02 03:04:05' as at",
                parameters: [7],
            },
        });
        expect(query.status()).toBe(200);
        expect(await query.json()).toEqual([
            null,
            [{ n: 7, at: '2026-01-02 03:04:05' }],
        ]);

        const failed = await postStudio(context.request, {
            procedure: 'query',
            query: { sql: 'select * from no_such_table', parameters: [] },
        });
        const [error] = await failed.json();
        expect(error.message).toContain('no_such_table');

        // The second statement fails, so the first must roll back.
        const email = `studio-rollback-${Date.now()}@iridium.test`;
        const transaction = await postStudio(context.request, {
            procedure: 'transaction',
            queries: [
                {
                    sql: 'update "user" set bio = $1 where email = $2 returning id',
                    parameters: ['changed', 'alice@iridium.test'],
                },
                { sql: 'select * from no_such_table', parameters: [email] },
            ],
        });
        expect((await transaction.json())[0]).not.toBeNull();
        const check = await postStudio(context.request, {
            procedure: 'query',
            query: {
                sql: 'select count(*)::int as n from "user" where bio = $1 and email = $2',
                parameters: ['changed', 'alice@iridium.test'],
            },
        });
        expect(await check.json()).toEqual([null, [{ n: 0 }]]);

        await context.close();
    });

    test('endpoint refuses cross-site, non-JSON and unknown requests', async ({
        browser,
    }, testInfo) => {
        const baseURL = testInfo.project.use.baseURL!;
        const context = await browser.newContext({ baseURL });
        await createFreshAdmin(
            context,
            baseURL,
            `studio-guard-${testInfo.workerIndex}`,
        );
        const { request } = context;

        const crossSite = await request.post('/api/studio', {
            data: selectOne,
            headers: { 'Sec-Fetch-Site': 'cross-site' },
        });
        expect(crossSite.status()).toBe(403);

        // A form post is what a cross-site page can send without preflight.
        const form = await request.post('/api/studio', {
            form: { procedure: 'query' },
        });
        expect(form.status()).toBe(403);

        const get = await request.get('/api/studio');
        expect(get.ok()).toBe(false);

        const lint = await postStudio(request, {
            procedure: 'sql-lint',
            sql: 'select 1',
        });
        expect(lint.status()).toBe(501);

        const invalid = await postStudio(request, { procedure: 'query' });
        expect(invalid.status()).toBe(400);

        await context.close();
    });

    test('a demoted admin loses the endpoint on the next request', async ({
        browser,
    }, testInfo) => {
        const baseURL = testInfo.project.use.baseURL!;
        const context = await browser.newContext({ baseURL });
        const admin = await createFreshAdmin(
            context,
            baseURL,
            `studio-demote-${testInfo.workerIndex}`,
        );
        expect((await postStudio(context.request, selectOne)).status()).toBe(
            200,
        );

        // No new sign-in: the session cookie still caches the ADMIN role.
        const other = await createAuthedContext(browser, baseURL);
        await other.request.post('/api/test-role', {
            form: { email: admin.email, role: 'USER' },
        });
        await other.close();

        expect((await postStudio(context.request, selectOne)).status()).toBe(
            403,
        );
        await context.close();
    });
});
