// The route tree, written out in code so it reads top to bottom.
//
//   /sign-in, /auth/verify, /privacy       public
//   /connect                               an agent asks to be let in; sees to signing in itself
//   (authed)                               must be signed in, else -> /sign-in
//     /onboarding                          only while the terms are not yet accepted
//     /workout/$sessionId                  terms accepted; full screen, dark, no menu (spec §2.1)
//     (shell)                              terms accepted, else -> /onboarding; AppShell frame
//       /, /plan, /plans, /plan/$planId, /plan/$planId/history,
//       /exercises, /exercises/$slug, /progress, /progress/months/$month, /settings, /settings/sounds, /rehab,
//       and only with agents switched on /agents, /agents/connect, /agents/activity, /agents/$connectionId, /settings/about
//
// Guards read `Me` through the query cache (`ensureQueryData`), so a guard and the screens
// share one request and one answer.
import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  type ErrorComponentProps,
  notFound,
  Outlet,
  redirect,
  type RouterHistory,
  type SearchSchemaInput,
  useParams,
  useRouter,
} from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { meQuery, providersQuery } from "./api/queries";
import { AppShell } from "./components/AppShell";
import { EmptyState } from "./components/EmptyState";
import { ErrorState } from "./components/ErrorState";
import { AboutScreen } from "./features/about/AboutScreen";
import { AgentScreen } from "./features/agents/AgentScreen";
import { ActivityScreen, AgentsScreen, ConnectSteps } from "./features/agents/AgentsScreen";
import { Onboarding } from "./features/auth/Onboarding";
import { SignIn } from "./features/auth/SignIn";
import { Verify } from "./features/auth/Verify";
import { ConnectScreen } from "./features/connect/ConnectScreen";
import {
  forgetRequest,
  isRequestId,
  keepRequest,
  keptRequest,
} from "./features/connect/pendingConnect";
import { ExerciseDetail } from "./features/exercises/ExerciseDetail";
import { ExerciseList } from "./features/exercises/ExerciseList";
import { LaterPlaceholder } from "./features/placeholders/Placeholders";
import { HistoryScreen } from "./features/plan/HistoryScreen";
import { PlanList } from "./features/plan/PlanList";
import { PlanHome, PlanScreen } from "./features/plan/PlanScreen";
import { PrivacyPage } from "./features/privacy/PrivacyPage";
import { MonthScreen } from "./features/progress/MonthScreen";
import { ProgressScreen } from "./features/progress/ProgressScreen";
import { type ProgressSearch, progressSearch } from "./features/progress/search";
import { SettingsScreen } from "./features/settings/SettingsScreen";
import { SoundsScreen } from "./features/settings/SoundsScreen";
import { TodayScreen } from "./features/today/TodayScreen";
import { WorkoutScreen } from "./features/workout/WorkoutScreen";

interface RouterContext {
  queryClient: QueryClient;
}

function RouteError({ reset }: ErrorComponentProps) {
  const { t } = useTranslation();
  const router = useRouter();
  return (
    <main className="route-message">
      <ErrorState
        headingLevel={1}
        body={t("errors.network")}
        onRetry={() => {
          reset();
          void router.invalidate();
        }}
      />
    </main>
  );
}

function NotFound() {
  const { t } = useTranslation();
  return (
    <main className="route-message">
      <EmptyState headingLevel={1} title={t("errors.not_found")} />
    </main>
  );
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
  errorComponent: RouteError,
  notFoundComponent: NotFound,
});

// ---- Public

const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/sign-in",
  beforeLoad: async ({ context }) => {
    if (await context.queryClient.ensureQueryData(meQuery)) throw redirect({ to: "/" });
  },
  component: SignIn,
});

const verifyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/auth/verify",
  component: Verify,
});

const privacyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/privacy",
  component: PrivacyPage,
});

/** What the address says, if it is text. Not yet whether it is an id or a code we know. */
const text = (value: unknown) => (typeof value === "string" ? value : undefined);

// An agent sends the person's browser here (`oauth/routes.py`). Its request is asked for only once
// someone is signed in and past the terms: until then it is nobody's, and its id would lie in the
// server's log. So it waits in this browser, and "/", where every way of signing in ends, comes
// back here with it.
const connectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/connect",
  validateSearch: (search: Record<string, unknown>): { request?: string; error?: string } => ({
    request: text(search.request),
    error: text(search.error),
  }),
  beforeLoad: async ({ context: { queryClient }, search: { request, error }, preload }) => {
    // Used now, or replaced by a newer one. Only pointing at a link here (or to "/") uses nothing.
    if (!preload) forgetRequest();
    if (!(await queryClient.ensureQueryData(providersQuery)).agents) throw notFound();
    const me = await queryClient.ensureQueryData(meQuery);
    if ((me && !me.needs_terms) || error !== undefined || !isRequestId(request)) return;
    if (!preload) keepRequest(request);
    throw redirect({ to: me ? "/onboarding" : "/sign-in" });
  },
  component: function Connect() {
    return <ConnectScreen {...connectRoute.useSearch()} />;
  },
});

// ---- Signed in

const authedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "authed",
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!me) throw redirect({ to: "/sign-in" });
    return { me };
  },
});

const onboardingRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/onboarding",
  beforeLoad: ({ context }) => {
    if (!context.me.needs_terms) throw redirect({ to: "/" });
  },
  component: Onboarding,
});

/** Every screen past onboarding needs the terms accepted. */
function requireTerms({ context }: { context: { me: { needs_terms: boolean } } }) {
  if (context.me.needs_terms) throw redirect({ to: "/onboarding" });
}

// The workout is a mode of its own: full screen, dark, without the menu (spec §2.1, §4).
const workoutRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/workout/$sessionId",
  beforeLoad: requireTerms,
  component: WorkoutScreen,
});

const shellRoute = createRoute({
  getParentRoute: () => authedRoute,
  id: "shell",
  beforeLoad: requireTerms,
  component: AppShell,
});

function shellPage<TPath extends string>(path: TPath, component: () => React.ReactNode) {
  return createRoute({ getParentRoute: () => shellRoute, path, component });
}

/** With agents switched off these addresses are not there, as the server's are not. */
async function requireAgents({ context: { queryClient } }: { context: RouterContext }) {
  if (!(await queryClient.ensureQueryData(providersQuery)).agents) throw notFound();
}

function agentsPage<TPath extends string>(path: TPath, component: () => React.ReactNode) {
  return createRoute({ getParentRoute: () => shellRoute, path, beforeLoad: requireAgents, component });
}

const activityRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/agents/activity",
  validateSearch: (search: Record<string, unknown>): { agent?: string } =>
    isRequestId(text(search.agent)) ? { agent: text(search.agent) } : {},
  beforeLoad: requireAgents,
  component: function Activity() {
    return <ActivityScreen agent={activityRoute.useSearch().agent} />;
  },
});

const shellPages = [
  createRoute({
    getParentRoute: () => shellRoute,
    path: "/",
    beforeLoad: async ({ context: { queryClient } }) => {
      const request = keptRequest();
      if (!request) return;
      // Without signal, or with agents switched off by now, there is nothing to answer there.
      const providers = await queryClient.ensureQueryData(providersQuery).catch(() => null);
      if (providers?.agents) throw redirect({ to: "/connect", search: { request }, replace: true });
    },
    component: TodayScreen,
  }),
  shellPage("/plan", PlanHome),
  shellPage("/plans", () => <PlanList />),
  createRoute({
    getParentRoute: () => shellRoute,
    path: "/plan/$planId",
    // The plan list opens the week at one of its days. `review`: with what agents changed open.
    validateSearch: (search: Record<string, unknown>): { day?: string; review?: true } => ({
      ...(typeof search.day === "string" && { day: search.day }),
      ...(search.review === true && { review: true }),
    }),
    component: PlanScreen,
  }),
  shellPage("/plan/$planId/history", HistoryScreen),
  shellPage("/exercises", ExerciseList),
  shellPage("/exercises/$slug", ExerciseDetail),
  createRoute({
    getParentRoute: () => shellRoute,
    path: "/progress",
    // A link may leave any of them out; the screen then has the defaults.
    validateSearch: (search: Partial<ProgressSearch> & SearchSchemaInput) =>
      progressSearch({ ...search }),
    component: ProgressScreen,
  }),
  shellPage("/progress/months/$month", MonthScreen),
  shellPage("/settings", SettingsScreen),
  shellPage("/settings/sounds", SoundsScreen),
  shellPage("/rehab", () => <LaterPlaceholder title="nav.rehab" body="placeholder.rehab" />),
  agentsPage("/agents", AgentsScreen),
  agentsPage("/settings/about", AboutScreen),
  agentsPage("/agents/connect", ConnectSteps),
  agentsPage("/agents/$connectionId", function OneAgent() {
    return <AgentScreen id={useParams({ from: "/authed/shell/agents/$connectionId" }).connectionId} />;
  }),
  activityRoute,
] as const;

const routeTree = rootRoute.addChildren([
  signInRoute,
  verifyRoute,
  privacyRoute,
  connectRoute,
  authedRoute.addChildren([
    onboardingRoute,
    workoutRoute,
    shellRoute.addChildren([...shellPages]),
  ]),
]);

export function createAppRouter(queryClient: QueryClient, history?: RouterHistory) {
  return createRouter({
    routeTree,
    history,
    context: { queryClient },
    defaultPreload: "intent",
    scrollRestoration: true,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
