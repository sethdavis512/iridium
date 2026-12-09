import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createStudioBFFClient } from '@prisma/studio-core/data/bff';
import { createPostgresAdapter } from '@prisma/studio-core/data/postgres-core';
import { Studio } from '@prisma/studio-core/ui';
import '@prisma/studio-core/ui/index.css';

// Studio's launch ping to checkpoint.prisma.io is switched off: the CSP's
// connect-src would block it anyway, and this keeps the console clean. The
// dev server's pre-bundled Studio reads the flag from this global; the
// production bundle gets it from `define` in vite.config.ts.
(globalThis as { __env__?: Record<string, string> }).__env__ = {
    ...(globalThis as { __env__?: Record<string, string> }).__env__,
    CHECKPOINT_DISABLE: '1',
};

/**
 * Tokens Studio shares with this app (both follow the shadcn naming). Studio
 * redeclares them on its own root, so the app's values are read from the
 * page and passed in. The `-foreground` variants of destructive/warning are
 * left out: here they are text colors, in Studio they sit on a filled badge.
 */
const SHARED_TOKENS = [
    'background',
    'foreground',
    'card',
    'card-foreground',
    'popover',
    'popover-foreground',
    'primary',
    'primary-foreground',
    'secondary',
    'secondary-foreground',
    'muted',
    'muted-foreground',
    'accent',
    'accent-foreground',
    'destructive',
    'border',
    'input',
    'ring',
    'success',
    'warning',
    'info',
] as const;

type ThemeSnapshot = { isDark: boolean; variables: Record<string, string> };

let snapshot: ThemeSnapshot | null = null;

function readTheme(): ThemeSnapshot {
    const root = document.documentElement;
    const styles = getComputedStyle(root);
    const read = (name: string) => styles.getPropertyValue(name).trim();

    const variables: Record<string, string> = {};
    for (const token of SHARED_TOKENS) {
        const value = read(`--${token}`);
        if (value) variables[`--${token}`] = value;
    }

    // Studio-only surfaces, derived so the frame matches the app instead of
    // keeping Prisma's greys.
    const background = variables['--background'];
    const foreground = variables['--foreground'];
    if (background && foreground) {
        const tint = (percent: number) =>
            `color-mix(in srgb, ${foreground} ${percent}%, ${background})`;
        variables['--canvas'] = tint(3);
        variables['--sidebar'] = tint(3);
        variables['--sidebar-active'] = tint(8);
    }
    if (variables['--border']) {
        variables['--border-weak'] = variables['--border'];
    }

    variables['--font-family-sans'] = getComputedStyle(
        document.body,
    ).fontFamily;
    const mono = read('--default-mono-font-family');
    if (mono) variables['--font-family-monospace'] = mono;

    return { isDark: root.classList.contains('dark'), variables };
}

/** Re-reads the tokens whenever root.tsx flips the `dark` class. */
function subscribe(onChange: () => void) {
    const observer = new MutationObserver(() => {
        snapshot = null;
        onChange();
    });
    observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class'],
    });

    return () => observer.disconnect();
}

function getSnapshot(): ThemeSnapshot {
    snapshot ??= readTheme();

    return snapshot;
}

/**
 * The embedded Prisma Studio, wired to /api/studio and themed from the
 * app's tokens. Browser-only: Studio cannot be imported or rendered on the
 * server, so this module is only ever reached through `lazy()` after mount
 * (see routes/admin-studio.tsx). Its parent needs a definite height.
 *
 * Studio renders in a React root of its own, outside the app's StrictMode:
 * under StrictMode's development double-mount its SQL editor never finishes
 * a run (prisma/studio#1563).
 */
export default function StudioPanel() {
    const hostRef = useRef<HTMLDivElement>(null);
    const rootRef = useRef<Root | null>(null);

    const adapter = useMemo(() => {
        const client = createStudioBFFClient({ url: '/api/studio' });

        // Only the procedures /api/studio serves. Without `lintSql`, the
        // SQL editor lints with EXPLAIN through `execute` instead of
        // probing an endpoint that answers 501.
        return createPostgresAdapter({
            executor: {
                execute: client.execute,
                executeTransaction: client.executeTransaction,
            },
        });
    }, []);
    const { isDark, variables } = useSyncExternalStore(subscribe, getSnapshot);
    // The values already belong to the active mode, so both slots get them.
    const theme = useMemo(
        () => ({ light: variables, dark: variables }),
        [variables],
    );

    useEffect(() => {
        // A fresh element per root: StrictMode re-runs this effect, and a
        // container cannot be handed to createRoot twice.
        const container = document.createElement('div');
        container.className = 'h-full';
        hostRef.current?.append(container);
        const root = createRoot(container);
        rootRef.current = root;

        return () => {
            rootRef.current = null;
            // React refuses to unmount a root while it is still committing.
            queueMicrotask(() => {
                root.unmount();
                container.remove();
            });
        };
    }, []);

    useEffect(() => {
        rootRef.current?.render(
            <Studio
                adapter={adapter}
                theme={theme}
                themeMode={isDark ? 'dark' : 'light'}
            />,
        );
    }, [adapter, theme, isDark]);

    return <div ref={hostRef} className="h-full" />;
}
