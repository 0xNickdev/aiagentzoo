import "./shell.css";
import { Menu, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { navigate, useRoute } from "../router";
import { ZOOAGENCY_CLAWPUMP_URL } from "../links";
import { LangSwitch, t } from "../i18n";
import { external, isOn, type Item, LINKS, linkProps, MORE } from "./SiteNav";
import { WalletChip, WalletPicker } from "./WalletChip";
import { CopyCa } from "./XRay/ZooCa";

/** The tools, in the order a trader uses them; Contests joins them here, the rest of SiteNav's More stays under More. */
const byHref = (href: string) => [...LINKS, ...MORE].find((i) => i.href === href)!;
const MAIN: Item[] = ["/xray", "/feed", "/radar", "/lab", "/contests"].map(byHref);
const REST: Item[] = MORE.filter((i) => !MAIN.includes(i));

/** The x-ray's chain stream state, as the x-ray last told it (null off the x-ray or before a coin is read). */
export type StreamState = { live: boolean } | null;
export const STREAM_EVENT = "zoo-stream";
/** Asks the x-ray to put the cursor in its search. */
export const SEARCH_EVENT = "zoo-search";

/** The search: on the x-ray the cursor goes into its box; anywhere else the x-ray opens with it focused. */
function openSearch(route: string) {
  if (route === "/xray") window.dispatchEvent(new Event(SEARCH_EVENT));
  else navigate("/xray?search=1");
}

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

function SearchButton({ route, className = "" }: { route: string; className?: string }) {
  return (
    <button
      type="button"
      onClick={() => openSearch(route)}
      className={`flex h-9 min-w-0 items-center gap-2 rounded-[8px] border border-line bg-night-surface px-2.5 text-left text-[12.5px] text-dim transition-colors hover:border-line-2 hover:text-fg-2 ${className}`}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className="flex-none text-faint">
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.5-3.5" />
      </svg>
      <span className="min-w-0 flex-1 truncate">
        <span className="hidden sm:inline">{t("Search coin, wallet")}</span>
        <span className="sm:hidden">{t("Search")}</span>
      </span>
      <kbd className="hidden flex-none sm:block rounded-[5px] border border-b-2 border-line-2 px-1 font-mono text-[10.5px] leading-4 text-dim">{isMac ? "⌘K" : "Ctrl K"}</kbd>
    </button>
  );
}

function Logo() {
  return (
    <a href="/" className="flex shrink-0 items-center gap-2 text-white" aria-label="ZOOAI AGENCY">
      <img src="/logo.svg" alt="ZOOAI" className="h-[15px] w-auto" />
      <span className="mt-px text-[11px] tracking-[0.22em] text-dim">AGENCY</span>
    </a>
  );
}

/** The sidebar's body, the same in the desktop sidebar and the phone drawer. `idp` keeps element ids unique. */
function NavBody({ route, stream, idp, onNav }: { route: string; stream: StreamState; idp: string; onNav?: () => void }) {
  const link = (l: Item) => {
    const on = isOn(l, route);
    return (
      <a
        key={l.href}
        href={l.href}
        {...linkProps(l.href)}
        onClick={onNav}
        aria-current={on ? "page" : undefined}
        className={`flex h-8 items-center justify-between gap-2 rounded-[7px] px-2.5 text-[13px] transition-colors ${on ? "bg-night-raised text-white" : "text-dim hover:bg-night-surface hover:text-fg-2"}`}
      >
        <span className="truncate">{t(l.label)}</span>
        {l.soonUntil && Date.now() < l.soonUntil ? (
          <span className="rounded-[4px] border border-line-2 px-1 text-[10px] leading-[14px] text-dim">{t("soon")}</span>
        ) : external(l.href) ? (
          <span className="text-faint" aria-hidden="true">↗</span>
        ) : null}
      </a>
    );
  };
  return (
    <>
      <nav className="grid gap-px" aria-label={t("Site")}>
        {MAIN.map(link)}
      </nav>
      <p className="mb-1.5 mt-5 px-2.5 text-[11.5px] text-faint" id={`${idp}-more`}>
        {t("More")}
      </p>
      <nav className="grid gap-px" aria-labelledby={`${idp}-more`}>
        {REST.map(link)}
      </nav>
      <div className="min-h-4 flex-1" />
      <WalletChip className="mb-3" />
      <div className="x-tokc">
        <div className="x-h">
          <span className="x-tk" />
          $ZOOAGENCY
        </div>
        <p>
          <a href="/token" onClick={onNav} className="hover:text-white">
            {t("Buybacks, holder perks and Pro: what it does")} →
          </a>
        </p>
        <CopyCa id={`${idp}-ca`} />
        <a className="x-buy" href={ZOOAGENCY_CLAWPUMP_URL} target="_blank" rel="noopener noreferrer">
          {t("Buy on ClawPump")}
        </a>
      </div>
      <div className="mt-3 flex items-center justify-between gap-2 px-1 text-[11.5px] text-faint">
        <span className="flex items-center gap-2">
          {stream && (
            <>
              <span className={`x-dot ${stream.live ? "" : "off"}`} aria-hidden="true" />
              {t("Chain stream")} {stream.live ? t("live") : t("paused")}
            </>
          )}
        </span>
        <LangSwitch compact className="!h-7 !px-2" />
      </div>
    </>
  );
}

/**
 * The frame of every page but the home: the tools in a left sidebar, the rest under More, $ZOOAGENCY at the foot.
 * Under 980px the sidebar folds into a top bar with a drawer that holds the same items.
 */
export default function AppShell({ children }: { children: ReactNode }) {
  const route = useRoute();
  const [open, setOpen] = useState(false);
  const [stream, setStream] = useState<StreamState>(null);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const on = (e: Event) => setStream((e as CustomEvent<StreamState>).detail);
    window.addEventListener(STREAM_EVENT, on);
    return () => window.removeEventListener(STREAM_EVENT, on);
  }, []);
  // The stream line belongs to the x-ray: it goes when the page does, and the drawer closes on any page change.
  useEffect(() => {
    if (route !== "/xray") setStream(null);
    setOpen(false);
  }, [route]);

  // ⌘K / Ctrl+K anywhere but the x-ray opens the x-ray's search; the x-ray handles its own.
  useEffect(() => {
    if (route === "/xray") return;
    const on = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        openSearch(route);
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [route]);

  // The drawer: Escape closes it and gives the focus back to the menu button; opening puts it on the first link.
  useEffect(() => {
    if (!open) return;
    drawer.current?.querySelector<HTMLElement>("a, button")?.focus();
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      menuBtn.current?.focus();
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);
  // Widened past the breakpoint with the drawer open: it would stay open but unseen.
  useEffect(() => {
    if (!open) return;
    const mq = window.matchMedia("(min-width: 980px)");
    const on = () => mq.matches && setOpen(false);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [open]);

  return (
    <div className="zs">
      <aside className="zs-side" aria-label={t("Site")}>
        <div className="mb-5 px-2.5 pt-0.5">
          <Logo />
        </div>
        <SearchButton route={route} className="mb-4 w-full" />
        <NavBody route={route} stream={stream} idp="zs" />
      </aside>

      <header className="zs-top">
        <Logo />
        {/* The x-ray has its own search box right under this bar. */}
        <span className="flex-1" />
        {route !== "/xray" && <SearchButton route={route} className="w-auto" />}
        <button
          ref={menuBtn}
          type="button"
          className="flex h-9 w-9 flex-none items-center justify-center rounded-[8px] border border-line text-white"
          aria-label={open ? t("Close menu") : t("Open menu")}
          aria-expanded={open}
          aria-controls="zs-drawer"
          onClick={() => setOpen((o) => !o)}
        >
          {open ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
        </button>
      </header>
      <div id="zs-drawer" ref={drawer} className="zs-drawer" hidden={!open}>
        {open && <NavBody route={route} stream={stream} idp="zs-m" onNav={() => setOpen(false)} />}
      </div>
      <WalletPicker />

      <div className="zs-main">{children}</div>
    </div>
  );
}
