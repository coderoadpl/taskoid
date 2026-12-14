import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { Button, CssBaseline } from '@mui/material';
import { QueryClientProvider } from '@tanstack/react-query';
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  redirect,
  RouterProvider,
} from '@tanstack/react-router';

import { PageColumn } from './components/layout/PageColumn.js';
import { ErrorBoundary } from './components/ui/ErrorBoundary.js';
import { initWebObservability, reportError } from './observability.js';
import { queryClient } from './query-client.js';
import { initializeDocumentLocale, LocaleProvider, useI18n } from './i18n/locale.js';
import { renderRootErrorFallback, RouteErrorFallback } from './RootErrorFallback.js';
import { BoardRoute } from './routes/board.js';
import { EpicRoute } from './routes/epic.js';
import { EpicsRoute } from './routes/epics.js';
import { ForgotPasswordRoute } from './routes/forgot-password.js';
import { InboxRoute } from './routes/inbox.js';
import { LoginRoute } from './routes/login.js';
import { buildBannerLine } from './lib/build-info.js';
import { MembersRoute } from './routes/members.js';
import { OverviewRoute } from './routes/overview.js';
import { PortfolioRoute } from './routes/portfolio.js';
import { AppLayout } from './AppLayout.js';
import { RegisterRoute } from './routes/register.js';
import { ResetPasswordRoute, resetPasswordSearchSchema } from './routes/reset-password.js';
import { DomainsRoute } from './routes/settings-domains.js';
import { StaffSettingsRoute } from './routes/settings-staff.js';
import { SettingsRoute } from './routes/settings.js';
import { TeamBoardRoute } from './routes/team-board.js';
import { TodayRoute } from './routes/today.js';
import { TodosRoute } from './routes/todos.js';
import { TasksRoute, tasksSearchSchema } from './routes/tasks.js';
import { commentsPageRedirect, inspectorSearchSchema } from './features/inspector/search.js';
import { UpcomingRoute } from './routes/upcoming.js';
import { ThemeModeProvider } from './theme-mode.js';

/** Dev-only, lazy so the devtools chunk never reaches the production bundle. */
const ReactQueryDevtools = lazy(() =>
  import('@tanstack/react-query-devtools').then((module) => ({
    default: module.ReactQueryDevtools,
  })),
);

const rootRoute = createRootRoute({ component: Outlet });

// The bare root redirects into the authenticated app; `/app` is the single
// authenticated home (US-015). Keeping `/` as a redirect means any old bookmark
// or deep link to the origin still lands somewhere sensible.
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  beforeLoad: () => {
    throw redirect({ to: '/app' });
  },
});
const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  component: LoginRoute,
});
const registerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/register',
  component: RegisterRoute,
});

const forgotPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/forgot-password',
  component: ForgotPasswordRoute,
});
// The provider's reset callback validates the token and redirects here with it
// (or with `error=INVALID_TOKEN`), so the search is parsed at the route edge.
const resetPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reset-password',
  component: ResetPasswordRoute,
  validateSearch: resetPasswordSearchSchema,
});

// The authenticated layout owns `/app/*`: it guards auth, redirects anonymous
// visitors to `/login`, and renders the active child through its `Outlet`.
const appLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/app',
  component: AppLayout,
  validateSearch: inspectorSearchSchema,
});
const appIndexRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/',
  component: TodosRoute,
});
const boardRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: 'board',
  component: BoardRoute,
});
const teamBoardRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: 'team-board',
  component: TeamBoardRoute,
});
const membersRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: 'members',
  component: MembersRoute,
});
const settingsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: 'settings',
  component: SettingsRoute,
});
const settingsStaffRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: 'settings/staff',
  component: StaffSettingsRoute,
});
const settingsDomainsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: 'settings/domains',
  component: DomainsRoute,
});

const tasksRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: 'tasks',
  component: TasksRoute,
  validateSearch: tasksSearchSchema,
});

const commentsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: 'tasks/$taskRef/comments',
  beforeLoad: ({ params }) => {
    throw redirect({ to: '/app/tasks', search: commentsPageRedirect(params.taskRef), replace: true });
  },
});

const inboxRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: 'inbox',
  component: InboxRoute,
});

const todayRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: 'today',
  component: TodayRoute,
});

const upcomingRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: 'upcoming',
  component: UpcomingRoute,
});

const epicsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: 'epics',
  component: EpicsRoute,
});

const epicRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: 'epics/$epicRef',
  component: EpicRoute,
});

const overviewRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: 'overview',
  component: OverviewRoute,
});

const portfolioRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: 'portfolio',
  component: PortfolioRoute,
});

const RouteNotFound = () => {
  const { t } = useI18n();
  return (
    <PageColumn title={t('pageNotFound')}>
      <Button component={Link} to="/app" variant="outlined">{t('backToWorkspace')}</Button>
    </PageColumn>
  );
};

const router = createRouter({
  defaultNotFoundComponent: RouteNotFound,
  defaultErrorComponent: RouteErrorFallback,
  routeTree: rootRoute.addChildren([
    indexRoute,
    loginRoute,
    registerRoute,
    forgotPasswordRoute,
    resetPasswordRoute,
    appLayoutRoute.addChildren([
      appIndexRoute,
      inboxRoute,
      todayRoute,
      upcomingRoute,
      tasksRoute,
      commentsRoute,
      epicsRoute,
      epicRoute,
      overviewRoute,
      portfolioRoute,
      boardRoute,
      teamBoardRoute,
      membersRoute,
      settingsRoute,
      settingsStaffRoute,
      settingsDomainsRoute,
    ]),
  ]),
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

console.info(buildBannerLine());
initWebObservability();
initializeDocumentLocale();

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element');

createRoot(container).render(
  <StrictMode>
    <ThemeModeProvider>
      <CssBaseline />
      <LocaleProvider>
        <ErrorBoundary fallback={renderRootErrorFallback} onError={reportError}>
          <QueryClientProvider client={queryClient}>
            <RouterProvider router={router} />
            {import.meta.env.DEV ? (
              <Suspense fallback={null}>
                <ReactQueryDevtools />
              </Suspense>
            ) : null}
          </QueryClientProvider>
        </ErrorBoundary>
      </LocaleProvider>
    </ThemeModeProvider>
  </StrictMode>,
);
