import { lazy, Suspense, useSyncExternalStore } from 'react';
import { isRouteErrorResponse, Link, useRouteError } from 'react-router';
import { ArrowLeftIcon } from 'lucide-react';
import { APP_NAME } from '~/config';
import { isStudioEnabled } from '~/lib/studio.server';
import { authMiddleware } from '~/middleware/auth';
import { requireAdmin } from '~/models/session.server';
import { PageHeader } from '~/components/PageHeader';
import { Spinner } from '~/components/Spinner';
import { FormAlert } from '~/components/forms/FormAlert';
import { Button } from '~/components/ui/button';
import type { Route } from './+types/admin-studio';

export const middleware: Route.MiddlewareFunction[] = [authMiddleware];

// Studio is browser-only: importing it in Node fails, so the server never
// evaluates this chunk (see StudioPanel).
const StudioPanel = lazy(() => import('~/components/StudioPanel'));

export async function loader({ request }: Route.LoaderArgs) {
    await requireAdmin(request);

    if (!isStudioEnabled) {
        throw new Response('Not found', { status: 404 });
    }

    return null;
}

const noopSubscribe = () => () => {};

/** False on the server and during hydration, true once mounted. */
function useIsClient() {
    return useSyncExternalStore(
        noopSubscribe,
        () => true,
        () => false,
    );
}

export default function AdminStudioRoute() {
    const isClient = useIsClient();
    const loading = (
        <div className="flex h-full items-center justify-center">
            <Spinner size="md" label="Loading database studio" />
        </div>
    );

    return (
        <>
            <title>{`Database | ${APP_NAME}`}</title>
            <meta
                name="description"
                content="Browse and edit the application database."
            />
            <div className="flex min-h-0 flex-1 flex-col">
                <div className="p-4">
                    <PageHeader
                        title="Database"
                        action={
                            <Button
                                variant="outline"
                                render={<Link to="/admin" />}
                            >
                                <ArrowLeftIcon aria-hidden="true" />
                                Users
                            </Button>
                        }
                    >
                        <p className="text-muted-foreground text-sm">
                            Edits here run directly against the database and
                            skip the app&apos;s rules, such as soft deletes.
                        </p>
                    </PageHeader>
                </div>
                <div
                    className="border-border min-h-0 flex-1 border-t"
                    data-slot="studio"
                >
                    {isClient ? (
                        <Suspense fallback={loading}>
                            <StudioPanel />
                        </Suspense>
                    ) : (
                        loading
                    )}
                </div>
            </div>
        </>
    );
}

export function ErrorBoundary() {
    const error = useRouteError();

    const message = isRouteErrorResponse(error)
        ? `${error.status} ${
              typeof error.data === 'string' ? error.data : error.statusText
          }`
        : 'Experiencing technical difficulties. Please try again later.';

    return <FormAlert message={message} />;
}
