import { Suspense, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import {
  Routes,
  Route,
  useLocation,
  useParams,
  useSearchParams,
  Navigate
} from 'react-router';

import { Box, Flex, Spinner, Center } from "@/compat/ui";
import { AuthProvider } from "./auth/AuthContext";
import { useAuth } from "./auth/useAuth";
import Login from "./pages/Login";
import AuthCallback from "./pages/AuthCallback";
import DashboardPage from "./pages/DashboardPage";
import Watchlists from "./pages/Watchlists";
import Portfolios from "./pages/Portfolios";
import AnalysisList from "./pages/AnalysisList";
import Analysis from "./pages/Analysis";
import RunView from "./pages/RunView";
import Stock from "./pages/Stock";
import Group from "./pages/Group";
import Opportunities from "./pages/Opportunities";
import Settings from "./pages/Settings";
import NotFound from "./pages/NotFound";
import Privacy from "./pages/Privacy";
import Terms from "./pages/Terms";
import ThankYou from "./pages/ThankYou";
import NavBar from "./components/NavBar";
import Footer from "./components/Footer";
import ApiKeySetupDialog from "./components/ApiKeySetupDialog";
import RunWatcher from "./components/RunWatcher";
import { MotionConfig } from "motion/react";
import { Toaster } from "./components/ui/toaster";
// Workspace — icon rail (Agents / Knowledge) + the section content.
import ConsoleLayout from "./pages/console/ConsoleLayout";
import ScheduledAgents from "./pages/console/ScheduledAgents";
import PluginLibrary from "./pages/console/PluginLibrary";
import AgentLibrary from "./pages/console/AgentLibrary";
import AgentForm from "./pages/console/AgentForm";
import AgentDetail from "./pages/console/AgentDetail";
import SkillInPlace from "./pages/console/SkillInPlace";
import PluginDetail from "./pages/plugins/PluginDetail";

// App is usable without a sign-in — no auth gate, no redirect to /login.
function Protected({ children }: { children: ReactNode }) {
  return <div style={{ height: "100%" }}>{children}</div>;
}

function Dashboard() {
  return (
    <div style={{ height: "100%" }}>
      <DashboardPage />
    </div>
  );
}

function PageFallback() {
  return (
    <Center minH="60vh">
      <Spinner size="lg" />
    </Center>
  );
}

function UnknownRoute() {
  const { user, loading } = useAuth();
  if (loading) return <PageFallback />;
  return user ? <Navigate to="/" replace /> : <NotFound />;
}

/** Old agent editor URLs open the workspace (agents are gone → plugins). */
function AgentRedirect() {
  return <Navigate to="/workspace" replace />;
}

/** Old run-result URLs → /research/:id (same result page). */
function LegacyRunResultRedirect() {
  const { id } = useParams();
  return <Navigate to={`/research/${encodeURIComponent(id ?? "")}`} replace />;
}

/** The old workflow-run URL → the one run view (/research/:id resolves it). */
function WorkflowRedirect() {
  const { id } = useParams();
  return <Navigate to={`/research/${encodeURIComponent(id ?? "")}`} replace />;
}

/** Old /runs URLs → /research (query string rides along). */
function LegacyRunsRedirect() {
  const location = useLocation();
  return (
    <Navigate
      to={location.pathname.replace(/^\/runs/, "/research") + location.search}
      replace
    />
  );
}

/** /new-run and /analysis fold into the Runs page's New-run tab — the query
 *  string rides along, so ?symbol=, ?group= and ?agent= still preset the
 *  form. Scheduling moved to the workspace's Schedule drawer. */
function NewRunRedirect() {
  const [sp] = useSearchParams();
  const next = new URLSearchParams(sp);
  next.set("tab", "new-run");
  return <Navigate to={`/research?${next.toString()}`} replace />;
}

/** The Agents path serves two drawers: Manage by default, Schedule with
 *  ?tab=schedule — the same address either way, so the rail never moves. */
function AgentsRoute() {
  const [sp] = useSearchParams();
  return sp.get("tab") === "schedule" ? <ScheduledAgents /> : <AgentLibrary />;
}

/** Old /plugins/:id URLs → the workspace's knowledge detail (same page).
 *  The query travels too: ?skill=<id> is how a skill link lands on its file. */
function PluginRedirect() {
  const { id } = useParams();
  const { search } = useLocation();
  return <Navigate to={`/workspace/knowledge/${encodeURIComponent(id ?? "")}${search}`} replace />;
}

/** Old /console URLs → /workspace, keeping the sub-path and query. */
function ConsoleLegacyRedirect() {
  const location = useLocation();
  return (
    <Navigate
      to={location.pathname.replace(/^\/console/, "/workspace") + location.search}
      replace
    />
  );
}

/** Old /my-workspace URLs → /workspace (and any deeper path). */
function MyWorkspaceRedirect() {
  const location = useLocation();
  return (
    <Navigate
      to={location.pathname.replace(/^\/my-workspace/, "/workspace") + location.search}
      replace
    />
  );
}

const PUBLIC_PATHS = ["/login", "/privacy", "/terms", "/thank-you", "/auth/callback"];

function AppRoutes() {
  const location = useLocation();
  const locationPath = location.pathname;
  const { user } = useAuth();

  // The route container is the scroller (window stays fixed) — without this
  // the next page inherits the previous scroll offset, and a shorter page
  // clamps straight to its bottom.
  const scrollRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo(0, 0);
    // Route change → focus the main landmark: the new page is announced and
    // keyboard users start at its content instead of the nav. Tagged first:
    // this focus is scripted, not a keyboard stop, so the ring stays off it
    // — an accent outline around the whole page reads as a stray line under
    // the navbar rather than as focus.
    el.dataset.routeFocus = "";
    el.focus({ preventScroll: true });
  }, [locationPath]);

  useEffect(() => {
    const getTitle = (path: string) => {
      // One name per concept (same words as the nav): New Run / Runs / Workspace.
      if (path === "/login") return "Sign in";
      if (path === "/") return "Dashboard";
      if (path === "/new-run" || path === "/new-analysis" || path === "/analysis") return "New Run";
      if (path === "/research" || path === "/analysis-list") return "Research";
      if (path === "/watchlists") return "Watchlist";
      if (path === "/portfolios") return "Portfolios";
      if (path === "/opportunities" || path === "/explore" || path === "/sectors") return "Opportunities";
      if (path.startsWith("/research/") || path.startsWith("/analysis-result/")) return "Run Result";
      if (path.startsWith("/plugins/")) return "Knowledge";
      if (path === "/settings") return "Settings";
      if (path.startsWith("/workspace/agents")) return "Agents";
      if (path.startsWith("/workspace/knowledge")) return "Knowledge";
      if (path === "/workspace" || path.startsWith("/workspace/")) return "Workspace";
      return "Relativity";
    };

    // /stock/ owns its own tab title — the ticker's live quote (the page
    // fetches it), not a static "Stock | Relativity".
    if (locationPath.startsWith("/stock/")) return;
    const title = getTitle(locationPath);
    document.title = title === "Relativity" ? "Relativity" : `${title} | Relativity`;
  }, [locationPath, user]);

  const isLogin = locationPath === "/login";
  const isConsole = locationPath.startsWith("/workspace") || locationPath.startsWith("/plugins");
  const isPublicPage = PUBLIC_PATHS.includes(locationPath);
  // The new run page owns the whole viewport — no footer under it.
  // "/" is always footerless: DashboardPage renders its own.
  // /research (+ result) keep the old /analysis* footerless behavior.
  const isAnalysisPage =
    locationPath.startsWith("/analysis") ||
    locationPath === "/new-run" ||
    locationPath === "/research" ||
    locationPath.startsWith("/research/") ||
    locationPath === "/" ||
    locationPath === "/watchlists" ||
    locationPath === "/portfolios" ||
    locationPath.startsWith("/agent/");
  const showNav = !isLogin;
  // Remove footer from analysis result page (and analysis-related pages as requested)
  const showFooter = showNav && !isPublicPage && !isConsole && !isAnalysisPage && locationPath !== "/settings" && !locationPath.startsWith("/stock") && !locationPath.startsWith("/group") && locationPath !== "/opportunities" && locationPath !== "/explore" && locationPath !== "/sectors";

  return (
    <Flex direction="column" h="100dvh" overflow="hidden">
      {/* First tab stop on every page — the audit's "first 5 stops are the
          data-source chips" defect. */}
      <a
        href="#main-content"
        // Drop the route-change marker so handing focus to <main> rings here —
        // this stop IS a keyboard one.
        onClick={() => { delete scrollRef.current?.dataset.routeFocus; }}
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[2000] focus:rounded-[2px] focus:border focus:border-[var(--hairline)] focus:bg-[var(--surface-panel)] focus:px-3 focus:py-2 focus:font-[family-name:var(--font-body)] focus:text-sm focus:text-[var(--ink-primary)]"
      >
        Skip to content
      </a>
      {user && locationPath !== "/settings" && <ApiKeySetupDialog key={user.id} user={user} />}
      {user && <RunWatcher />}
      {showNav && <NavBar />}

        {/* One natural page scroller for every route — no inner scroll boxes.
            This is the app's single <main> landmark (the console's inner
            container is a plain div so there is never a second one). */}
        <Box as="main" id="main-content" ref={scrollRef} tabIndex={-1} w="100%" flex={1} overflowY="auto" overflowX="hidden" paddingX={0} style={{ position: "relative" }}>
              {/* Width cap shared with the NavBar's mast (max-w-[1400px]
                  there) so page content and navbar content stay aligned on
                  every page. */}
              <div key={isConsole ? "console" : location.pathname} style={{ height: "100%", maxWidth: "var(--page-w)", margin: "0 auto", paddingLeft: "1.5rem", paddingRight: "1.5rem" }}>
                <Suspense fallback={<PageFallback />}>
                  <Routes location={location}>
                    <Route path="/login" element={<Login />} />
                    <Route path="/auth/callback" element={<AuthCallback />} />
                    <Route path="/" element={<Dashboard />} />
                    <Route path="/watchlists" element={<Watchlists />} />
                    <Route path="/portfolios" element={<Portfolios />} />
                    {/* Legacy URLs → their new homes. */}
                    <Route path="/runs/*" element={<LegacyRunsRedirect />} />
                    <Route path="/new-analysis" element={<Navigate to="/new-run" replace />} />
                    <Route path="/analysis-list" element={<Navigate to="/research" replace />} />
                    <Route path="/analysis-result/:id" element={<LegacyRunResultRedirect />} />
                    <Route path="/analysis-result" element={<Navigate to="/research" replace />} />
                    <Route path="/agents" element={<Navigate to="/workspace" replace />} />
                    <Route path="/agent" element={<Navigate to="/workspace" replace />} />
                    <Route path="/agent/builder" element={<AgentRedirect />} />
                    <Route path="/agent/builder/:id" element={<AgentRedirect />} />
                    <Route path="/agent/new" element={<AgentRedirect />} />
                    <Route path="/agent/:id" element={<AgentRedirect />} />
                    <Route path="/plugins" element={<Navigate to="/workspace/knowledge" replace />} />
                    <Route
                      path="/research"
                      element={
                        <Protected>
                          <AnalysisList />
                        </Protected>
                      }
                    />
                    <Route
                      path="/research/:id"
                      element={
                        <Protected>
                          <RunView />
                        </Protected>
                      }
                    />
                    {/* The old workflow-run URL folds into the one run view. */}
                    <Route
                      path="/research/workflows/:id"
                      element={
                        <Protected>
                          <WorkflowRedirect />
                        </Protected>
                      }
                    />
                    <Route
                      path="/new-run"
                      element={
                        <Protected>
                          <NewRunRedirect />
                        </Protected>
                      }
                    />
                    <Route
                      path="/analysis"
                      element={
                        <Protected>
                          <NewRunRedirect />
                        </Protected>
                      }
                    />
                    <Route
                      path="/analysis/:id"
                      element={
                        <Protected>
                          <Analysis />
                        </Protected>
                      }
                    />
                    <Route path="/stock/:symbol" element={<Stock />} />
                    <Route path="/group/:key" element={<Group />} />
                    <Route path="/opportunities" element={<Opportunities />} />
                    {/* The old feed URLs fold into Opportunities. */}
                    <Route path="/explore" element={<Navigate to="/opportunities" replace />} />
                    <Route path="/sectors" element={<Navigate to="/opportunities" replace />} />
                    <Route
                      path="/settings"
                      element={
                        <Protected>
                          <Settings />
                        </Protected>
                      }
                    />
                    <Route path="/privacy" element={<Privacy />} />
                    <Route path="/terms" element={<Terms />} />
                    <Route path="/thank-you" element={<ThankYou />} />
                    <Route path="/index.html" element={<Navigate to="/" replace />} />
                    {/* Workspace — the icon rail (Agents / Knowledge) + content. */}
                    <Route
                      path="/workspace"
                      element={
                        <Protected>
                          <ConsoleLayout />
                        </Protected>
                      }
                    >
                      <Route index element={<Navigate to="/workspace/agents" replace />} />
                      <Route path="agents" element={<AgentsRoute />} />
                      <Route path="agents/new" element={<AgentForm />} />
                      <Route path="agents/:id/edit" element={<AgentForm />} />
                      <Route path="agents/:id" element={<AgentDetail />} />
                      <Route path="knowledge" element={<PluginLibrary />} />
                      <Route path="knowledge/:id" element={<PluginDetail />} />
                      <Route path="knowledge/:pluginId/:skillId" element={<SkillInPlace />} />
                      <Route path="knowledge/:pluginId/:skillId" element={<SkillInPlace />} />
                    </Route>
                    {/* Plugin detail — old /plugins/:id URLs redirect in. */}
                    <Route path="/plugins/:id" element={<PluginRedirect />} />
                    {/* Old /console and /my-workspace URLs keep working. */}
                    <Route path="/console" element={<Navigate to="/workspace" replace />} />
                    <Route path="/console/*" element={<ConsoleLegacyRedirect />} />
                    <Route path="/my-workspace" element={<Navigate to="/workspace" replace />} />
                    <Route path="/my-workspace/*" element={<MyWorkspaceRedirect />} />
                    <Route path="*" element={<UnknownRoute />} />
                  </Routes>
                </Suspense>
              </div>
        </Box>

      {showFooter && <Footer />}
      <Toaster />
    </Flex>
  );
}

function App() {
  return (
    <AuthProvider>
      <MotionConfig reducedMotion="user">
        <AppRoutes />
      </MotionConfig>
    </AuthProvider>
  )
}

export default App
