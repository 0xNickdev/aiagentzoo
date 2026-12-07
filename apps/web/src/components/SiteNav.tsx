import { ChevronDown, Menu, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DOCS_URL, EXTENSION_URL } from "../links";
import { useRoute } from "../router";
import { RADAR_RELEASE_AT } from "../radarRelease";
import { LangSwitch, t as tr } from "../i18n";
import { TokenDot } from "./site/ZooToken";

export interface Item {
  label: string;
  href: string;
  /** Pages that light this item up besides its own. */
  also?: string[];
  /** Shown until this moment as a small "soon" tag. */
  soonUntil?: number;
}

/** The tools a trader comes for, always in sight, in the order they use them. */
export const LINKS: Item[] = [
  { label: "X-Ray", href: "/xray", also: ["/callers", "/volume"] },
  { label: "Radar", href: "/radar", soonUntil: RADAR_RELEASE_AT },
  { label: "Lab", href: "/lab" },
  { label: "Feed", href: "/feed" },
];
/** Everything else, under More: the project, the token and the ways in for builders. */
export const MORE: Item[] = [
  { label: "Contests", href: "/contests", also: ["/play"] },
  { label: "Roadmap", href: "/roadmap" },
  { label: "Token", href: "/token" },
  { label: "Extension", href: EXTENSION_URL },
  { label: "API", href: DOCS_URL, also: ["/x402", "/connect", "/stats"] },
];

export const external = (href: string) => href.startsWith("http");
/** The item lights up on its own page and on the pages listed under `also`. */
export const isOn = (i: Item, route: string) => route === i.href || !!i.also?.includes(route);
export const linkProps = (href: string) => (external(href) ? { target: "_blank", rel: "noopener noreferrer" } : {});

/** True once the page has scrolled under the bar, so its bottom edge can light up. */
function useScrolledUnder(): boolean {
  const [under, setUnder] = useState(false);
  useEffect(() => {
    const on = () => setUnder(window.scrollY > 4);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  return under;
}

/**
 * The site's top bar: glass over the page, the four tools a trader uses, the rest under More, and a plain link to
 * $ZOOAGENCY. The contract and the Buy button live on the home and token pages only: a tool people use to check other
 * coins should not sell its own on every page. `active` marks the page on documents outside the app router.
 */
import { WalletChip, WalletPicker } from "./WalletChip";

export default function SiteNav({ active }: { active?: string }) {
  const [open, setOpen] = useState(false);
  const appRoute = useRoute();
  const route = active ?? appRoute;
  const under = useScrolledUnder();
  const on = (i: Item) => isOn(i, route);
  const [more, setMore] = useState(false);
  const moreBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!more) return;
    const away = (e: PointerEvent) => !moreBox.current?.contains(e.target as Node) && setMore(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setMore(false);
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc);
    };
  }, [more]);
  const moreOn = MORE.some(on);

  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);

  return (
    <header className="glass-bar sticky top-0 z-40" data-under={under || open}>
      <nav className="mx-auto flex h-[60px] max-w-[1440px] items-center gap-5 px-4 sm:px-5" aria-label={tr("Site")}>
        <a href="/" className="flex shrink-0 items-center gap-2 text-white" aria-label="ZOOAI AGENCY">
          <img src="/logo.svg" alt="ZOOAI" className="h-[15px] w-auto" />
          <span className="mt-px text-[11px] tracking-[0.22em] text-dim">AGENCY</span>
        </a>
        <div className="hidden items-center gap-0.5 lg:flex">
          {LINKS.map((l) => (
            <a
              key={l.href}
              href={l.href}
              {...linkProps(l.href)}
              aria-current={on(l) ? "page" : undefined}
              className={`flex h-8 items-center whitespace-nowrap rounded-[7px] px-3 text-[13px] transition-colors ${on(l) ? "bg-night-raised text-white" : "text-dim hover:bg-night-surface hover:text-fg-2"}`}
            >
              {tr(l.label)}
              {l.soonUntil && Date.now() < l.soonUntil && <span className="ml-1.5 rounded-[4px] border border-line-2 px-1 text-[10px] leading-[14px] text-dim">{tr("soon")}</span>}
              {external(l.href) && <span className="ml-1 text-faint">↗</span>}
            </a>
          ))}
          <div ref={moreBox} className="relative">
            <button
              type="button"
              aria-expanded={more}
              aria-haspopup="true"
              onClick={() => setMore((m) => !m)}
              className={`flex h-8 items-center gap-1 whitespace-nowrap rounded-[7px] px-3 text-[13px] transition-colors ${moreOn || more ? "bg-night-raised text-white" : "text-dim hover:bg-night-surface hover:text-fg-2"}`}
            >
              {tr("More")}
              <ChevronDown size={14} className={`transition-transform ${more ? "rotate-180" : ""}`} aria-hidden="true" />
            </button>
            {more && (
              <div className="absolute left-0 top-10 z-50 min-w-[200px] rounded-[10px] border border-line-2 bg-night-raised p-1 shadow-[0_12px_32px_rgba(0,0,0,0.55)]">
                {MORE.map((l) => (
                  <a
                    key={l.href}
                    href={l.href}
                    {...linkProps(l.href)}
                    onClick={() => setMore(false)}
                    aria-current={on(l) ? "page" : undefined}
                    className={`flex h-9 items-center justify-between rounded-[7px] px-3 text-[13px] transition-colors ${on(l) ? "bg-night-surface text-white" : "text-fg-2 hover:bg-night-surface hover:text-white"}`}
                  >
                    {tr(l.label)}
                    {external(l.href) && <span className="text-faint">↗</span>}
                  </a>
                ))}
              </div>
            )}
          </div>
        </div>
        <span className="flex-1" />
        <div className="hidden items-center gap-2 lg:flex">
          <WalletChip />
          <LangSwitch compact />
          <a href="/token" aria-current={route === "/token" ? "page" : undefined} className="flex h-8 items-center gap-2 rounded-[7px] px-2.5 text-[12.5px] text-fg-2 transition-colors hover:bg-night-surface hover:text-white">
            <TokenDot className="!h-4 !w-4" />
            $ZOOAGENCY
          </a>
        </div>
        <button
          type="button"
          className="flex h-9 w-9 items-center justify-center rounded-[8px] border border-line text-white lg:hidden"
          aria-label={open ? tr("Close menu") : tr("Open menu")}
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? <X size={18} /> : <Menu size={18} />}
        </button>
      </nav>
      <WalletPicker />

      {open && (
        <div className="border-t border-line bg-night px-4 pb-5 pt-2 lg:hidden">
          <div className="grid">
            {[...LINKS, ...MORE].map((l) => (
              <a
                key={l.href}
                href={l.href}
                {...linkProps(l.href)}
                onClick={() => setOpen(false)}
                aria-current={on(l) ? "page" : undefined}
                className={`flex h-11 items-center justify-between border-b border-line text-[15px] ${on(l) ? "text-white" : "text-fg-2"}`}
              >
                <span>{tr(l.label)}
                {l.soonUntil && Date.now() < l.soonUntil && <span className="ml-2 rounded-[4px] border border-line-2 px-1 text-[10px] leading-[14px] text-dim">{tr("soon")}</span>}
                </span>
                {external(l.href) && <span className="text-faint">↗</span>}
              </a>
            ))}
          </div>
          <WalletChip className="mt-4" />
          <LangSwitch className="mt-4 w-fit" />
        </div>
      )}
    </header>
  );
}
