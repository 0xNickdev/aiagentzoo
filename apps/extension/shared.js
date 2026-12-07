// Shared by the popup, the content scripts and the background worker: where the zoo lives, how a verdict looks, how to find a token in text.
var ZOO = (() => {
  const SITE = "https://zooaiagency.com";
  const BOT = "https://t.me/zooaiagency_bot";
  const TONE = {
    avoid: { get label() { return t("AVOID"); }, color: "#ff8a7e", badge: "!!", badgeBg: "#d9584b" },
    caution: { get label() { return t("CAUTION"); }, color: "#ffc27a", badge: "!", badgeBg: "#b8913f" },
    pass: { get label() { return t("NO RED FLAGS"); }, color: "#a6e3b4", badge: "ok", badgeBg: "#3f8f55" },
    unknown: { get label() { return t("NOT ON THE STREAM"); }, color: "#d9d8d3", badge: "", badgeBg: "#444" },
    // Clean so far while its launch is still read back from the chain: the launch can still turn it red.
    reading: { get label() { return t("READING ITS LAUNCH"); }, color: "#d9d8d3", badge: "…", badgeBg: "#444" },
  };
  const VENUE = { "pump.fun": "pump.fun", launchlab: "Raydium LaunchLab", dbc: "Meteora" };
  /** A Solana address (base58, 32 to 44 characters). The zoo reads Solana only. */
  const ADDR = /(?<![0-9A-Za-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![0-9A-Za-z])/g;
  /** Every token or wallet address in a piece of text. */
  const addresses = (text) => [...new Set(String(text || "").match(ADDR) || [])];
  /** The explorer for a wallet. */
  const explorer = (a) => `https://solscan.io/account/${a}`;
  const explorerName = () => "Solscan";
  /** The odds model's chance to be alive tomorrow, as a percent: the same rounding as the site. */
  const oddsPct = (p) => {
    const v = p * 100;
    return v >= 10 ? String(Math.round(v)) : v >= 0.1 ? v.toFixed(1) : v > 0 ? v.toFixed(2) : "0";
  };
  /** The average launch's chance to be alive tomorrow, when the node does not send one. Same as the site. */
  const AVG_RUN = 0.027;
  /** "0.1% alive" for a check with odds, null without. */
  const alive = (c) => (c?.odds && typeof c.odds.run === "number" ? t("{p}% alive", { p: oddsPct(c.odds.run) }) : null);
  const pct = (x) => (x >= 0.1 ? `${Math.round(x * 100)}%` : x > 0 ? `${(x * 100).toFixed(1)}%` : "0%");
  const short = (a) => `${a.slice(0, 4)}…${a.slice(-4)}`;
  const secs = (s) => (s === null || s === undefined ? "-" : s < 120 ? `${s}s` : `${Math.round(s / 60)}m`);
  const mins = (m) => (m < 60 ? t("{n} min", { n: m }) : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`);
  const ago = (at) => {
    const m = Math.max(0, Math.round((Date.now() - at) / 60000));
    return m < 1 ? t("now") : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
  };
  const sym = (s) => String(s || "?").replace(/^\$+/, "");
  const ask = (msg) => new Promise((res) => chrome.runtime.sendMessage(msg, (r) => res(chrome.runtime.lastError ? { error: t("The extension restarted. Reload the page.") } : r)));
  return { SITE, BOT, TONE, VENUE, addresses, explorer, explorerName, oddsPct, AVG_RUN, alive, pct, short, secs, mins, ago, sym, ask };
})();

// English and Simplified Chinese. Strings are keyed by their English text: t("Alert me"). A string without a
// translation stays English. Chinese when the browser is Chinese, unless the popup's EN / 中文 switch saved a choice.
var ZOO_LANG = /^zh/i.test((typeof navigator !== "undefined" && navigator.language) || "") ? "zh" : "en";
var ZOO_LANG_READY = (async () => {
  try {
    const v = await chrome.storage.local.get("lang");
    if (v.lang === "en" || v.lang === "zh") ZOO_LANG = v.lang;
  } catch {
    /* storage unavailable: the browser's language stands */
  }
  return ZOO_LANG;
})();
try {
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === "local" && ch.lang && (ch.lang.newValue === "en" || ch.lang.newValue === "zh")) ZOO_LANG = ch.lang.newValue;
  });
} catch {
  /* not in an extension context */
}
function lang() {
  return ZOO_LANG;
}
var ZH = {
  "a wallet that pays another dev": "一个给另一个开发者打钱的钱包",
  "the wallet that paid the dev": "给开发者打钱的那个钱包",
  "a wallet that launched {n} coins and dumped {d}": "一个发过 {n} 个币、砸了 {d} 个的钱包",
  "{k} wallets that launched {n} coins and dumped {d}": "{k} 个钱包，共发过 {n} 个币、砸了 {d} 个",
  "the wallet of {x}, a KOL on Kolscan": "Kolscan 上 KOL {x} 的钱包",
  "KOL wallets on Kolscan: {x}": "Kolscan 上的 KOL 钱包：{x}",
  "a wallet that paid {n} other devs": "一个给 {n} 个其他开发者打过钱的钱包",
  "{k} wallets that pay other devs": "{k} 个给其他开发者打钱的钱包",
  "a wallet in cabal #{c}": "团伙 #{c} 里的一个钱包",
  "wallets in {n} cabals": "属于 {n} 个团伙的钱包",
  "Where the SOL went: ": "SOL 去了哪里：",
  "the dev's SOL leads to {p}.": "开发者的 SOL 最终流向：{p}。",
  "Transfers, not owners.": "只是转账，不代表钱包归属。",
  // verdicts
  AVOID: "避开",
  CAUTION: "谨慎",
  "NO RED FLAGS": "目前没有红旗",
  "READING ITS LAUNCH": "正在读取发币记录",
  "NOT ON THE STREAM": "不在数据流里",
  CLEAR: "无红旗",
  VERDICT: "判定",
  "LIVE READ": "实时读取",
  "STREAM BEHIND": "数据流延迟",
  // shared
  "The extension restarted. Reload the page.": "扩展已重启，请刷新页面。",
  "Something went wrong.": "出错了。",
  now: "刚刚",
  "{n} min": "{n} 分钟",
  copied: "已复制",
  copy: "复制",
  home: "主页",
  // background
  "Ten full x-rays a minute on the free tier. Try again in a minute.": "免费版每分钟 10 次完整 X 光，请一分钟后再试。",
  "Not a Solana launch the stream saw in the last two days (pump.fun, LaunchLab, Meteora).": "不是数据流在过去两天里看到的 Solana 新币（pump.fun、LaunchLab、Meteora）。",
  "Solana only: paste a Solana token or wallet address.": "仅支持 Solana：请粘贴 Solana 代币或钱包地址。",
  "{p}% alive": "{p}% 存活",
  tomorrow: "明天",
  "{p}% alive tomorrow": "明天仍存活的概率 {p}%",
  "chance to be alive tomorrow": "明天仍存活的概率",
  "average launch {a}%": "平均新币 {a}%",
  ODDS: "存活概率",
  "at 5 min": "第 5 分钟读数",
  "early read": "早期读数",
  "Too many lookups this minute. Try again in a minute.": "这一分钟查询太多了，请一分钟后再试。",
  "Our node did not answer. Try again in a minute.": "我们的节点没有响应，请一分钟后再试。",
  "This wallet did not launch, snipe or fund a launch the stream saw in the last two days.": "过去两天里，这个钱包没有发过、狙过或资助过数据流看到的币。",
  "X-Ray this token": "X 光查看这个币",
  "the dev sold": "开发者卖了",
  rugger: "跑路钱包",
  whale: "巨鲸",
  dev: "开发者",
  exchange: "交易所",
  "new wallet": "新钱包",
  "the pool was drained": "池子被抽干了",
  "it graduated": "已毕业",
  "a whale bought": "巨鲸买入",
  // popup
  "token or wallet address, or a link": "代币或钱包地址，或链接",
  "X-ray": "X 光",
  "See who you're buying from.": "看清你在跟谁买。",
  "Open a Solana token on pump.fun, DexScreener, gmgn, Axiom, Photon or BullX: the verdict and its odds show up on the page.": "在 pump.fun、DexScreener、gmgn、Axiom、Photon 或 BullX 打开一个 Solana 币：判定和存活概率会直接显示在页面上。",
  "On X, token addresses in posts get a verdict chip.": "在 X 上，帖子里的代币地址旁会出现判定标签。",
  "Anywhere: select an address, right click, X-Ray this token.": "任何地方：选中地址，右键，X 光查看这个币。",
  "ALERTS ON": "提醒已开",
  RECENT: "最近",
  "SERIAL DUMPERS": "连环砸盘",
  BUILDERS: "建设者",
  "48 hours": "48 小时",
  "read from public chain data · not financial advice · ": "数据来自公开的链上记录 · 不构成投资建议 · ",
  "our token": "我们的代币",
  "read from public chain data · not financial advice": "数据来自公开的链上记录 · 不构成投资建议",
  "Paste a Solana token or wallet address, or a link.": "粘贴一个 Solana 代币或钱包地址，或链接。",
  "since {t}": "{t} 起",
  "Stop alerts": "关闭提醒",
  "Open its page": "打开它的页面",
  "dumped {a} of {b}": "{b} 个砸了 {a} 个",
  "{g} graduated · {d} dumped": "{g} 个毕业 · {d} 个砸盘",
  Language: "语言",
  // pill and chip
  "ZOOAI X-Ray: click to open, drag to move": "ZOOAI X 光：点击打开，拖动移动",
  "site ↗": "网站 ↗",
  minimize: "收起",
  // panel
  "dev's own wallet": "开发者自己的钱包",
  "sniper ring": "狙击团伙",
  "serial sniper": "职业狙击手",
  "launch block": "开盘区块",
  "first 5 s": "前 5 秒",
  "{n} wallets in the first 5 seconds": "前 5 秒有 {n} 个钱包",
  LAUNCH: "开盘",
  "{w} · {k} · in at {a}s · took {b} · holds {c} · {x}": "{w} · {k} · 第 {a} 秒买入 · 拿走 {b} · 持有 {c} · {x}",
  "still in": "仍持有",
  "sold out after {s}": "{s} 后清仓",
  "Copy the token address": "复制代币地址",
  "Track record: {g} of this dev's {n} launches grew and still hold liquidity, and it has not dumped them.": "往绩：这个开发者的 {n} 个币里有 {g} 个涨起来且仍有流动性，它也没有砸过这些币。",
  "the dev": "开发者",
  "{a} of {b} dumped": "{b} 个砸了 {a} 个",
  "first launch": "第一次发币",
  "never bought their own": "没买过自己的币",
  "sold {p}% of their bag": "卖出了 {p}% 的筹码",
  "who paid the dev": "谁给开发者打的钱",
  "tracing…": "追踪中…",
  "no transfer found": "没找到转账",
  "an exchange": "交易所",
  "{x} launcher": "{x} 发射钱包",
  "withdrawn from {x}": "从 {x} 提的币",
  "pays for every launch there, ties no one": "给那里每个发射打钱，连不上谁",
  "{x}'s launcher: it pays for every creator launched through {x}, so it ties no one together.": "{x} 的发射钱包：通过 {x} 发射的每个创建者它都打钱，所以不能把谁和谁连起来。",
  "{n} other devs": "另外 {n} 个开发者",
  "only this dev": "只有这个开发者",
  "funds everyone, ties no one": "给所有人打钱，连不上谁",
  "{n} dumps in 48h": "48 小时内砸盘 {n} 次",
  "dev's own wallets": "开发者自己的钱包",
  "keep sniping this dev": "一直在狙这个开发者的币",
  "rings · serial": "团伙 · 职业",
  "snipers in the first seconds": "头几秒的狙击手",
  "The first 5 seconds": "开盘前 5 秒",
  "{n} wallets": "{n} 个钱包",
  "took ": "拿走 ",
  " of supply": " 的供应",
  "still hold ": "仍持有 ",
  "sold out": "已清仓",
  WALLET: "钱包",
  WHO: "身份",
  TOOK: "拿走",
  OUT: "离场",
  in: "持有",
  "+{n} more on the full X-Ray ↗": "完整 X 光里还有 {n} 个 ↗",
  "Nobody bought before it was visible.": "在它出现在页面上之前没人买。",
  "Alert me": "提醒我",
  "Alerts on ✓": "提醒已开 ✓",
  "{t} old": "已上线 {t}",
  graduated: "已毕业",
  "Mayhem Mode": "Mayhem 模式",
  "Who is behind it": "背后是谁",
  "Who holds it": "谁在持有",
  "top 10": "前 10",
  "largest {p}%": "最大钱包 {p}%",
  "dev holds": "开发者持有",
  "bundlers hold": "捆绑钱包持有",
  "first 5 s hold": "前 5 秒钱包持有",
  "dev's crew holds": "开发者团伙持有",
  "curve / pool": "曲线 / 池子",
  "tap to open": "点击打开",
  "Full X-Ray ↗": "完整 X 光 ↗",
  "Alerts in the Telegram bot": "在 Telegram 机器人里收提醒",
  "A track record: {g} of its {n} launches grew and still hold liquidity, and it has not dumped them.": "有往绩：它的 {n} 个币里有 {g} 个涨起来且仍有流动性，它也没有砸过这些币。",
  "A serial dumper: launched {n} tokens in two days and dumped {d} of them, usually {m} min after launch.": "连环砸盘：两天发了 {n} 个币，砸了 {d} 个，通常在发币 {m} 分钟后。",
  "Pays for other devs: funded {n} launch wallets the zoo traced, with {d} dumps between them in two days.": "给别的开发者打钱：资助了 {n} 个已追踪到的发币钱包，两天内它们一共砸盘 {d} 次。",
  "A sniper: bought {n} launches in their first seconds in two days and sold out of {s}, usually {t} after buying.": "狙击手：两天里在开盘头几秒买了 {n} 个币，清仓了 {s} 个，通常在买入 {t} 后。",
  "A dev whose launches graduated and who has not dumped one in two days.": "这个开发者的币有毕业的，两天内一个都没砸过。",
  "Launched {n} in two days, dumped {d}.": "两天发了 {n}，砸了 {d} 个。",
  "1 token": "1 个币",
  "{n} tokens": "{n} 个币",
  "An exchange or a router: it funds everyone, so it ties no one together.": "交易所或路由钱包：它给所有人打钱，所以不能把谁和谁连起来。",
  "Seen in the first seconds of {n} launches in two days.": "两天里在 {n} 个币开盘的头几秒出现过。",
  DEV: "开发者",
  "FIRST-SECOND BUYER": "头几秒买家",
  "PAYS FOR DEVS": "给开发者打钱",
  "EXCHANGE OR ROUTER": "交易所或路由",
  "solscan ↗": "solscan ↗",
  "As a dev": "作为开发者",
  launched: "发币",
  "{n} in 24h": "24 小时内 {n} 个",
  dumped: "砸盘",
  "usually after {m} min": "通常在 {m} 分钟后",
  "{n} still live": "{n} 个仍在",
  "Open its X-Ray": "打开它的 X 光",
  "{t} · {n} buyers": "{t} · {n} 个买家",
  "dumped after {m} min": "{m} 分钟后砸盘",
  "dev holding": "开发者仍持有",
  "and {n} more in two days": "两天内还有 {n} 个",
  "Who paid for it": "谁出的钱",
  "Not traced yet. It is queued: open this again in a minute.": "还没追踪到。已排队：一分钟后再打开看看。",
  "No funding transfer in the dev's recent history.": "开发者最近的记录里没有资金转入。",
  "funded by": "资金来自",
  "It paid for {n} other devs too, with {d} dumps between them in two days.": "它还给另外 {n} 个开发者打过钱，两天内它们一共砸盘 {d} 次。",
  "It paid for no other dev the zoo traced.": "没追踪到它给别的开发者打过钱。",
  "Keeps buying its launches": "一直买它的币",
  "A wallet in the first seconds of most of one dev's launches is usually that dev's own.": "一个钱包如果在某个开发者大部分币开盘的头几秒都出现，通常就是这个开发者自己的。",
  "{n} of its {m} launches": "它的 {m} 个币里有 {n} 个",
  "Accounts its tokens link to": "它的币关联的账号",
  "Typed in by whoever launched the token: a lead to who is behind it, not proof.": "由发币的人自己填写：是找出背后是谁的线索，不是证据。",
  "{n} launches · {d} fast dumps": "{n} 个币 · {d} 次快速砸盘",
  "As a first-second buyer": "作为头几秒买家",
  sniped: "狙过",
  launches: "个币",
  "sold out of": "清仓了",
  "out after": "离场用时",
  usually: "通常",
  "dev ": "开发者 ",
  "1 launch": "1 个币",
  "{n} launches": "{n} 个币",
  "Devs it paid for": "它资助的开发者",
  "{n} launched · {d} dumped": "发了 {n} 个 · 砸了 {d} 个",
  "Full page ↗": "完整页面 ↗",
  "Solscan ↗": "Solscan ↗",
};
/** Translates an English string; `{name}` placeholders are filled from `vars`. */
function t(en, vars) {
  const s = ZOO_LANG === "zh" ? (ZH[en] ?? en) : en;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s;
}
// The chain's own phrases, written by the nodes in English. Same patterns and wording as the site (apps/web/src/i18n.tsx).
var ZOO_CHAIN = [
  [/^creator sold (\d+)% after (\d+)(s| min| h)$/, (m) => `开发者 ${m[2]}${m[3] === "s" ? " 秒" : m[3] === " h" ? " 小时" : " 分钟"}后卖出 ${m[1]}%`],
  [/^pool drained to ([\d.]+) SOL after graduation$/, (m) => `毕业后池子被抽到只剩 ${m[1]} SOL`],
  [/^wallet's (\d+)(?:st|nd|rd|th) launch today$/, (m) => `该钱包今天第 ${m[1]} 次发币`],
  [/^\+([\d.]+) SOL buy after graduation$/, (m) => `毕业后 +${m[1]} SOL 大单买入`],
  [/^\+([\d.]+) SOL buy$/, (m) => `+${m[1]} SOL 大单买入`],
  [/^graduated$/, () => "已毕业"],
  [/^new launch$/, () => "新币上线"],
  [/^creator sold (\d+)% of their bag$/, (m) => `开发者卖出了 ${m[1]}% 的筹码`],
  [/^creator launched (\d+) tokens today$/, (m) => `开发者今天发了 ${m[1]} 个币`],
  [/^bundled: (\d+) wallets took (\d+)% of supply in the launch block$/, (m) => `捆绑：开盘区块 ${m[1]} 个钱包吃走 ${m[2]}% 的供应`],
  [/^no socials$/, () => "没有社交媒体"],
  [/^sells outnumber buys 3:1$/, () => "卖单是买单的 3 倍"],
  [/^volume 50x liquidity$/, () => "交易量是流动性的 50 倍"],
  [/^copies the ticker of (.+)$/, (m) => `抄袭 ${m[1]} 的代号`],
  [/^the creator (?:has )?sold (\d+)% of their own bag$/, (m) => `开发者已卖出自己 ${m[1]}% 的筹码`],
  [/^this creator dumped (\d+) of their (\d+) launches in 48 hours(?:, usually (\d+) min after launch)?$/, (m) => `这个开发者 48 小时内 ${m[2]} 个币砸了 ${m[1]} 个${m[3] ? `，通常在发币 ${m[3]} 分钟后` : ""}`],
  [/^the creator launched (\d+) tokens in the last 24 hours$/, (m) => `开发者过去 24 小时发了 ${m[1]} 个币`],
  [/^the wallet that funded this creator also funded (\d+) other launchers?; they dumped (\d+) of their (\d+) launches in 48 hours$/, (m) => `给这个开发者打钱的钱包还资助了另外 ${m[1]} 个发币号；它们 48 小时内 ${m[3]} 个币砸了 ${m[2]} 个`],
  [/^the wallet that funded this creator also funded (\d+) other launchers? the zoo has traced$/, (m) => `给这个开发者打钱的钱包还资助了另外 ${m[1]} 个已追踪到的发币号`],
  [/^(\d+) wallets bought (\d+)% of the supply in the launch block$/, (m) => `开盘区块里 ${m[1]} 个钱包买走了 ${m[2]}% 的供应`],
  [/^(\d+) wallets that bought in the first 5 seconds still hold (\d+)% of the supply$/, (m) => `前 5 秒买入的 ${m[1]} 个钱包仍持有 ${m[2]}% 的供应`],
  [/^(\d+) of the wallets in the first 5 seconds keep sniping this creator's other launches: they are the creator's own wallets$/, (m) => `前 5 秒的钱包里有 ${m[1]} 个一直在狙这个开发者的其他币：它们就是开发者自己的小号`],
  [/^(\d+) of the first-second wallets have sniped launches together before: one operator$/, (m) => `前几秒的钱包里有 ${m[1]} 个以前一起狙过币：同一个操盘手`],
  [/^(\d+) serial snipers got in first: wallets that buy launches in the first seconds to sell to whoever comes next$/, (m) => `${m[1]} 个职业狙击手抢在最前面：开盘几秒就买，卖给后来的人`],
  [/^graduated, but the pool is down to ([\d.]+) SOL$/, (m) => `已毕业，但池子只剩 ${m[1]} SOL`],
  [/^(\d+) hours old and the curve is back where it opened: nobody is holding it$/, (m) => `已发币 ${m[1]} 小时，内盘回到起点：没人拿着`],
  [/^the top 5 buyers took (\d+)% of all buying$/, (m) => `前五买家占了全部买入的 ${m[1]}%`],
  [/^not a launch from pump\.fun, Raydium LaunchLab or Meteora in the last two days, so there is no chain record to check$/, () => "不是过去两天里在 pump.fun、Raydium LaunchLab 或 Meteora 上发的币，所以没有链上记录可查"],
  [/^the (X account|X community|Telegram group) this token links to \((.+)\) is also on (\d+) other launch(?:es)? from the last 48 hours; their dev sold within 5 minutes on (\d+)$/, (m) => `这个币关联的${m[1] === "Telegram group" ? " Telegram 群" : m[1] === "X community" ? " X 社区" : " X 账号"}（${m[2]}）在过去 48 小时还出现在另外 ${m[3]} 个币上，其中 ${m[4]} 个的开发者 5 分钟内就卖了`],
  [/^nobody has bought it$/, () => "还没人买"],
  [/^only (\d+) wallets have bought it$/, (m) => `只有 ${m[1]} 个钱包买过`],
  [/^only 1 wallet has bought it$/, () => "只有 1 个钱包买过"],
  [/^dumped (\d+) min after launch$/, (m) => `开盘 ${m[1]} 分钟后砸盘`],
  [/^sells outnumber buys (\d+) to (\d+)$/, (m) => `卖单多于买单：${m[1]} 比 ${m[2]}`],
  [/^at least (\d+)% of the trading is wallets selling back what they just bought: volume, not holders$/, (m) => `至少 ${m[1]}% 的成交是钱包刚买就卖回：这是刷量，不是持有者`],
  [/^a bot bought and sold it in the same transaction (\d+) times to keep it on the front page$/, (m) => `机器人在同一笔交易里买了又卖 ${m[1]} 次，为了挂在首页`],
  [/^one wallet holds (\d+)% of the supply$/, (m) => `一个钱包持有 ${m[1]}% 的供应`],
  [/^(\d+) of its (\d+) biggest buyers were paid from (the dev's own wallet|one wallet up to (\d+) hops back|one wallet) and took (\d+)% of the supply; they still hold (\d+)%$/, (m) => `最大的 ${m[2]} 个买家里有 ${m[1]} 个的资金来自${m[3] === "the dev's own wallet" ? "开发者自己的钱包" : m[4] ? `同一个钱包（最多往上 ${m[4]} 跳）` : "同一个钱包"}，买走了 ${m[5]}% 的供应，现在还持有 ${m[6]}%`],
  [/^the money of its (\d+) biggest buyers was traced up to (\d+) hops back: no one wallet paid enough of them to flag(?: \((\d+) had no funding to follow\))?$/, (m) => `最大的 ${m[1]} 个买家的资金已往上追溯最多 ${m[2]} 跳：没有一个钱包资助了足够多的买家，不构成警告${m[3] ? `（其中 ${m[3]} 个没有可追溯的资金来源）` : ""}`],
  [/^the funding of (\d+) of its (\d+) biggest buyers could not be read this time, so the one-wallet check is incomplete: check again in a minute$/, (m) => `最大的 ${m[2]} 个买家里有 ${m[1]} 个的资金来源这次没能读取，同一钱包检查不完整：一分钟后再查一次`],
  [/^the funding of (\d+) of its (\d+) biggest buyers is too far back in a long history to read, so the one-wallet check is incomplete$/, (m) => `最大的 ${m[2]} 个买家里有 ${m[1]} 个的历史太长，读不到最初的资金来源，同一钱包检查不完整`],
  [/^the money trail of its biggest buyers took too long to read this time, so the one-wallet check is not in this answer: check again in a minute$/, () => "这次追溯最大买家的资金用时太久，本次结果不含同一钱包检查：一分钟后再查一次"],
  [/^one wallet can still freeze any holder's tokens: a frozen wallet cannot sell$/, () => "仍有一个钱包可以冻结任何持有者的代币：被冻结的钱包无法卖出"],
  [/^one wallet can move or burn any holder's tokens without asking: a permanent delegate$/, () => "有一个钱包可以不经同意转走或销毁任何持有者的代币：永久代理"],
  [/^one wallet can pause every transfer of it: while paused nobody can sell$/, () => "有一个钱包可以暂停所有转账：暂停期间谁也卖不了"],
  [/^a new holder's tokens start frozen until the token's authority thaws them$/, () => "新持有者的代币一开始就是冻结的，要等代币权限方解冻"],
  [/^it cannot be transferred, so it cannot be sold$/, () => "这个代币不能转账，所以也不能卖出"],
  [/^the supply is not fixed: one wallet can still mint more$/, () => "供应不固定：仍有一个钱包可以增发"],
  [/^a program of the creator's choosing runs on every transfer and can refuse a sell: a transfer hook$/, () => "每次转账都会运行开发者指定的程序，它可以拒绝卖出：转账钩子"],
  [/^every transfer pays a ([\d.]+)% fee to the token's authority$/, (m) => `每次转账都要向代币权限方支付 ${m[1]}% 的手续费`],
  [/^(.+) issues it and keeps the rights to mint and freeze it, as a stablecoin issuer does: said, not scored$/, (m) => `${m[1]} 发行它并保留增发和冻结的权限，稳定币发行方都这样：仅作说明，不计分`],
  [/^the 10 largest wallets hold (\d+)% of the supply$/, (m) => `前十大钱包持有 ${m[1]}% 的供应`],
  [/^the creator never sold: they locked ([\d.]+)% of the supply in a token locker until its date$/, (m) => `开发者从未卖出：他把 ${m[1]}% 的供应锁进了锁仓合约，直到解锁日`],
  [/^the creator never sold: the bag left their wallet, and ([\d.]+)% of the supply is locked in a token locker until its date$/, (m) => `开发者从未卖出：筹码离开了钱包，${m[1]}% 的供应锁在锁仓合约中直到解锁日`],
  [/^the creator no longer holds any of it, but never sold on the curve: the bag moved to other wallets$/, () => "开发者已经不持有，但从没在内盘卖过：筹码转去了别的钱包"],
  [/^this wallet launched (\d+) tokens in 24 hours: launch spam, not a project$/, (m) => `这个钱包 24 小时内发了 ${m[1]} 个币：批量刷币，不是项目`],
  [/^volume farm: over the last (\d+) h, (\d+) wallets that buy and sell back about as much did (\d+)% of the ([\d.]+) SOL traded$/, (m) => `刷量：过去 ${m[1]} 小时，${m[2]} 个来回买卖量相近的钱包贡献了 ${m[4]} SOL 成交额中的 ${m[3]}%`],
  [/^its launch is being read back from the chain: the verdict can change within a minute, when its first wallets and bundles are in$/, () => "正在从链上回读发币记录：首批钱包和捆绑读入后，结论可能在一分钟内改变"],
  [/^just launched: no red flags yet, so check again before adding$/, () => "刚刚发币：暂无危险信号，加仓前再查一次"],
  [/^launches like this one ran (\d+)x more often than the average launch: the people around it do rug things, yet it may still run, so the risk is getting out in time$/, (m) => `同类发币上涨的概率是平均的 ${m[1]} 倍：它周围的人在做跑路的事，但它仍可能上涨，风险在于能否及时离场`],
  [/^just launched: more can show up, check again before adding$/, () => "刚刚发币：还可能出现更多信号，加仓前再查一次"],
  [/^only (\d+) min old: no red flags yet, so check again before adding$/, (m) => `才发币 ${m[1]} 分钟：暂无危险信号，加仓前再查一次`],
  [/^only (\d+) min old: more can show up, check again before adding$/, (m) => `才发币 ${m[1]} 分钟：还可能出现更多信号，加仓前再查一次`],
  [/^(\d+) wallets have bought in: with a crowd like that, .*$/, (m) => `已有 ${m[1]} 个钱包买入：人这么多时，开发者卖出、砸盘记录、捆绑和开发者自己的狙击钱包是大多数发币的常态，所以这里只是警告，不决定结论`],
  [/^this dev sells early, yet (\d+)% of their last (\d+) launches went past \$20K(?: \(usual peak (\$[\d.]+[KM])\))?: .*$/, (m) => `这个开发者习惯早卖，但他最近 ${m[2]} 次发币中有 ${m[1]}% 涨过 $20K${m[3] ? `（通常峰值 ${m[3]}）` : ""}：快速卖出是他的套路，风险在于能否及时离场，而不是跑路`],
  [/^launched in Mayhem Mode: .*$/, () => "Mayhem 模式发币：供应 20 亿，前 24 小时 pump.fun 自己的机器人在交易，所以成交量里有一部分是它"],
  [/^pass means .*$/, () => "通过只代表链上没看到开发者砸盘、捆绑、开发者小号、狙击手囤货、连环发币或内盘归零，不代表会涨"],
  [/^who funded the creator is not traced yet: it is queued$/, () => "还没追踪到谁给开发者打的钱：已排队"],
  [/^holders could not be read from (Solana) right now$/, (m) => `暂时无法从 ${m[1]} 读取持币者`],
  [/^the chain stream is down right now: .*$/, () => "链上数据流暂时中断：结果可能不是最新的"],
];
/** A reason or note from the node, in the reader's language when the pattern is known; anything else passes through. */
function tChain(text) {
  const s = String(text ?? "");
  if (ZOO_LANG !== "zh") return s;
  for (const [re, fn] of ZOO_CHAIN) {
    const m = s.match(re);
    if (m) return fn(m);
  }
  return s;
}
