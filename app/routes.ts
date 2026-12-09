import {
    type RouteConfig,
    index,
    layout,
    prefix,
    route,
} from '@react-router/dev/routes';

export default [
    layout('routes/layouts/marketing.tsx', [index('routes/landing.tsx')]),
    layout('routes/layouts/auth.tsx', [
        route('/login', 'routes/login.tsx'),
        route('/forgot-password', 'routes/forgot-password.tsx'),
        route('/reset-password', 'routes/reset-password.tsx'),
    ]),
    route('/logout', 'routes/logout.tsx'),
    route('/stop-impersonating', 'routes/stop-impersonating.tsx'),
    layout('routes/layouts/app.tsx', [
        route('/admin/studio', 'routes/admin-studio.tsx'),
        route('/dashboard', 'routes/dashboard.tsx'),
        route('/notes', 'routes/notes.tsx'),
        route('/settings', 'routes/settings.tsx'),
        route('/admin', 'routes/admin.tsx'),
        route('/chat', 'routes/chat.tsx', [
            index('routes/chat-index.tsx'),
            route(':threadId', 'routes/thread.tsx'),
        ]),
    ]),
    route('/healthcheck', 'routes/healthcheck.ts'),
    route('/robots.txt', 'routes/robots.ts'),
    route('/sitemap.xml', 'routes/sitemap.ts'),
    ...prefix('/api', [
        route('/studio', 'routes/api-studio.ts'),
        route('/auth/*', 'routes/api-auth.ts'),
        route('/chat', 'routes/api-chat.ts'),
        route('/theme', 'routes/api-theme.ts'),
        route('/test-mailbox', 'routes/api-test-mailbox.ts'),
        route('/test-role', 'routes/api-test-role.ts'),
    ]),
] satisfies RouteConfig;
