/**
 * /xray?mint=… for readers without a browser (search engines, X and Telegram previews, assistants such as Grok):
 * the same xray.html the app runs, with the coin's verdict and reasons written into the title, the description and
 * the page itself, read from north's check. The app replaces the text when it starts; a reader that runs no script
 * gets the summary. Any failure serves the plain page.
 */
const NORTH = "https://north.zooaiagency.com";
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$|^0x[0-9a-fA-F]{40}$/;
const WORD: Record<string, string> = { avoid: "Avoid", caution: "Caution", pass: "No red flags", unknown: "Not on our stream" };

interface Check {
  symbol?: string;
  verdict?: string;
  reasons?: string[];
  facts?: { ageMin?: number; graduated?: boolean } | null;
  odds?: { next?: { capUsd?: number; p?: number } | null } | null;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const usd = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}K` : `$${Math.round(n)}`);
const cap = (s: string) => s.replace(/^./, (x) => x.toUpperCase());

let shell: { at: number; html: string } | null = null;

async function page(origin: string): Promise<string> {
  if (shell && Date.now() - shell.at < 10 * 60_000) return shell.html;
  const r = await fetch(`${origin}/xray.html`, { signal: AbortSignal.timeout(4_000) });
  if (!r.ok) throw new Error(`xray.html ${r.status}`);
  shell = { at: Date.now(), html: await r.text() };
  return shell.html;
}

export function summaryOf(mint: string, c: Check) {
  const sym = (c.symbol ?? "").replace(/^\$/, "").slice(0, 24) || `${mint.slice(0, 4)}…${mint.slice(-4)}`;
  const word = WORD[c.verdict ?? "unknown"] ?? WORD.unknown!;
  const next = c.odds?.next;
  const young = (c.facts?.ageMin ?? Infinity) < 60;
  const odds = young && next?.p != null && next.capUsd ? `${Math.round(next.p * 1000) / 10}% chance to pass ${usd(next.capUsd)}` : null;
  const reasons = (c.reasons ?? []).slice(0, 5).map(cap);
  const head = [word, odds].filter(Boolean).join(", ");
  return {
    title: `$${sym} X-Ray: ${head} - ZOOAI`,
    description: `${head}. ${(reasons[0] ?? "No red flags on chain so far").replace(/[.!]?$/, ".")} Read straight from Solana.`.slice(0, 300),
    body: `<main style="max-width:720px;margin:48px auto;padding:0 20px;font:15px/1.6 system-ui,sans-serif;color:#c9cfcc">
<h1 style="font-size:28px;color:#fff;margin:0 0 8px">$${esc(sym)}: ${esc(head)}</h1>
<p style="color:#8a918e;margin:0 0 20px">${esc(mint)}</p>
${reasons.length ? `<ul>${reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : "<p>No red flags on chain so far. Not a call that it goes up.</p>"}
<p style="color:#8a918e">ZOOAI X-Ray reads the launch straight from Solana: the dev's record, the bundles, the first wallets and who funded them.</p>
</main>`,
  };
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const mint = url.searchParams.get("mint") ?? "";
  let html: string;
  try {
    html = await page(url.origin);
  } catch {
    return Response.redirect(`${url.origin}/xray.html${url.search}`, 302);
  }
  const headers = { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=0, s-maxage=300, stale-while-revalidate=86400" };
  // The plain page, when north could not answer: cached a few seconds only, so a restart is not kept for five minutes.
  const plain = () => new Response(html, { headers: { ...headers, "cache-control": "public, max-age=0, s-maxage=10" } });
  if (!MINT.test(mint)) return plain();
  try {
    const r = await fetch(`${NORTH}/v1/check/${mint}?peek=1`, { headers: { "user-agent": "zoo-page" }, signal: AbortSignal.timeout(5_000) });
    if (!r.ok) return plain();
    const s = summaryOf(mint, (await r.json()) as Check);
    const canonical = `https://zooaiagency.com/xray?mint=${mint}`;
    const out = html
      .replace(/<title>[^<]*<\/title>/, `<title>${esc(s.title)}</title>`)
      .replace(/(<meta\s+name="description"\s+content=")[^"]*"/, `$1${esc(s.description)}"`)
      .replace(/(<meta property="og:title" content=")[^"]*"/, `$1${esc(s.title)}"`)
      .replace(/(<meta name="twitter:title" content=")[^"]*"/, `$1${esc(s.title)}"`)
      .replace(/(<meta property="og:description" content=")[^"]*"/, `$1${esc(s.description)}"`)
      .replace(/(<meta name="twitter:description" content=")[^"]*"/, `$1${esc(s.description)}"`)
      .replace(/(<meta property="og:url" content=")[^"]*"/, `$1${canonical}"`)
      .replace("</head>", `<link rel="canonical" href="${canonical}" />\n</head>`)
      .replace('<div id="root"></div>', `<div id="root">${s.body}</div>`);
    return new Response(out, { headers });
  } catch {
    return plain();
  }
}
