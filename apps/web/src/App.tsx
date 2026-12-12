import { lazy, Suspense, useEffect } from "react";
import SiteNav from "./components/SiteNav";
import AppShell from "./components/AppShell";
import SiteFooter from "./components/site/SiteFooter";
import Home from "./pages/Home";
import { type Route, TITLES, useRoute } from "./router";
import { t } from "./i18n";

const XRay = lazy(() => import("./components/XRay"));
const Feed = lazy(() => import("./components/Feed"));
const Contests = lazy(() => import("./pages/Contests"));
const Connect = lazy(() => import("./components/Connect"));
const Stats = lazy(() => import("./components/Stats"));
const X402 = lazy(() => import("./components/X402"));
const Callers = lazy(() => import("./components/Callers"));
const Volume = lazy(() => import("./components/Volume"));
const Roadmap = lazy(() => import("./pages/Roadmap"));
const Token = lazy(() => import("./pages/Token"));
const Radar = lazy(() => import("./components/Radar"));
const RadarLedger = lazy(() => import("./components/RadarLedger"));
const Lab = lazy(() => import("./pages/Lab"));

const PAGES: Record<Route, React.ComponentType> = {
  "/": Home,
  "/xray": XRay,
  "/feed": Feed,
  "/contests": Contests,
  "/play": Contests,
  "/connect": Connect,
  "/stats": Stats,
  "/x402": X402,
  "/callers": Callers,
  "/volume": Volume,
  "/roadmap": Roadmap,
  "/token": Token,
  "/radar": Radar,
  "/radar/record": RadarLedger,
  "/lab": Lab,
};

export default function App() {
  const route = useRoute();
  const Page = PAGES[route];
  useEffect(() => {
    document.title = t(TITLES[route]);
  }, [route]);

  const body = (
    <>
      {/* At least a screen tall, so the footer never floats up the page. */}
      <main key={route} className="min-h-screen">
        {/* Every page but the home loads on demand, so the first screen carries only what it shows. */}
        <Suspense fallback={null}>
          <Page />
        </Suspense>
      </main>
      <SiteFooter />
    </>
  );
  // The home keeps its own top bar; every other page sits in the shell with the tools in a left sidebar.
  if (route === "/")
    return (
      <>
        <SiteNav />
        {body}
      </>
    );
  return <AppShell>{body}</AppShell>;
}
