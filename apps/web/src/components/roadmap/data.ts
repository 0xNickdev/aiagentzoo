import { OLD_BURIED, OLD_SHIPPED } from "./ledger";

/** One plan, in one file. Shipped means a commit, cut means a reason. Edit this file and the page follows. */
export const UPDATED = "2026-12-08";
export const REPO = "https://github.com/0xNickdev/aiagentzoo";
const commit = (h: string) => ({ label: h, href: `${REPO}/commit/${h}` });

export interface Proof {
  label: string;
  href: string;
}
export interface Shipped {
  id: string;
  date: string;
  title: string;
  text: string;
  why?: string;
  proof: Proof[];
  zh?: { title?: string; text?: string; why?: string };
  /** What the 20 Nov rebuild did to it, when it did anything. */
  cut?: string;
  cutZh?: string;
  /** A milestone rather than a build: no commit behind it. */
  milestone?: boolean;
}
export interface Buried {
  id: string;
  date: string;
  title: string;
  text: string;
  reason: string;
  zh?: { title?: string; text?: string; reason?: string };
}
export interface Planned {
  id: string;
  when?: string;
  whenZh?: string;
  title: string;
  text: string;
  zh: { title: string; text: string };
}

const NEW_SHIPPED: Shipped[] = [
  {
    id: "real-volume",
    date: "2026-11-15",
    title: "Real volume",
    text: "PumpSwap's biggest pools read from their own transactions: who opened each, SOL in and out, and how many trades only passed a bag around.",
    proof: [commit("5a9a114"), commit("d0a2482")],
    zh: { title: "真实成交量", text: "直接从交易里读 PumpSwap 最大的池子：谁开的池，进出多少 SOL，有多少笔交易只是左手倒右手。" },
  },
  {
    id: "final",
    date: "2026-11-19",
    title: "Best Consumer App on Solana",
    text: "Final 8 at Solana Hackathon 2026, run by Encode Club, and the Best Consumer App award. The prize is a place in the accelerator, not cash.",
    proof: [],
    milestone: true,
    zh: { title: "Solana 最佳消费级应用", text: "进入 Encode Club 主办的 Solana Hackathon 2026 八强，并获最佳消费级应用奖。奖励是加速器名额，不是现金。" },
  },
  {
    id: "rebuild",
    date: "2026-11-20",
    title: "One product",
    text: "The site rebuilt around the x-ray: a dashboard x-ray, a new home, and both contests graded against the odds model. Everything that was not the x-ray left.",
    why: "A month of building left a zoo of pages. Traders opened one of them.",
    proof: [commit("9c3f5ef"), commit("836d595"), commit("cc5175f")],
    zh: { title: "一个产品", text: "网站围绕透视重建：仪表盘式透视、新首页，两个竞赛都以赔率模型为准。不属于透视的都移除了。", why: "一个月的开发留下了一整园的页面，交易者只打开其中一个。" },
  },
  {
    id: "extension-07",
    date: "2026-11-20",
    title: "Extension 0.7",
    text: "Solana only, with the verdict and the odds where the score used to be.",
    proof: [commit("5ac6f4d")],
    zh: { title: "扩展 0.7", text: "只支持 Solana，用结论和赔率取代了原来的分数。" },
  },
  {
    id: "crowd",
    date: "2026-11-21",
    title: "A crowd changes the verdict",
    text: "With 30 or more buyers in, a dev selling, a dump record, late bundles and the dev's own snipers warn instead of deciding. What traps a holder still reads avoid.",
    why: "Almost every coin with a crowd read avoid, including the ones that ran. A label that never changes ranks nothing.",
    proof: [commit("d5596a9")],
    zh: { title: "人多了，结论就不同", text: "买家达到 30 个以上时，开发者卖出、砸盘记录、后期捆绑和开发者自己的狙击手只作提醒，不再直接定论。会困住持有者的问题仍然判为避开。", why: "几乎所有有人气的币都被判为避开，包括后来大涨的。一个永远不变的标签排不出任何先后。" },
  },
  {
    id: "dev-record",
    date: "2026-11-21",
    title: "A dev's record with its dates",
    text: "A long record says since which day it is counted, and a coin that graduated in its first second is no longer read as launch spam.",
    proof: [commit("17a3678")],
    zh: { title: "带日期的开发者记录", text: "较长的记录会写明从哪一天算起；第一秒就毕业的币不再被当成刷发射。" },
  },
  {
    id: "token-page",
    date: "2026-11-22",
    title: "The token page",
    text: "What $ZOOAGENCY does today and once Pro opens, every buyback on ClawPump with its transaction, and what the token is not.",
    proof: [commit("17e2fb5")],
    zh: { title: "代币页面", text: "$ZOOAGENCY 现在能做什么、Pro 上线后做什么，ClawPump 上每一笔回购及其交易，以及它不是什么。" },
  },
  {
    id: "buyback-guard",
    date: "2026-11-22",
    title: "A buyback checked before it is signed",
    text: "Jupiter's transaction is run dry before the hot wallet signs it: one signer, no more SOL out than the buy and its fees, at least the quote's minimum back.",
    proof: [commit("eb14d64")],
    zh: { title: "签名前先检查回购", text: "热钱包签名前先模拟 Jupiter 的交易：只有一个签名者，流出的 SOL 不超过买入加手续费，收到的不少于报价下限。" },
  },
  {
    id: "claims",
    date: "2026-11-24",
    title: "What a token claims, checked",
    text: "The GitHub, X and Telegram a token links to, checked both ways: do they name the token back, how old they are, renamed or not, a paid DexScreener profile, thirty days of commits. Holders can have the linked code read against what the token says it does.",
    proof: [commit("b30d378"), commit("dc2f249"), commit("239749a"), commit("d501205")],
    zh: { title: "核对代币的说法", text: "代币链接的 GitHub、X 和 Telegram 双向核对：它们是否反过来提到这个币、账号多老、是否改过名、DexScreener 资料是否付费、近三十天的提交。持有者可以让我们把链接的代码和代币的说法对照着读。" },
  },
  {
    id: "old-coins",
    date: "2026-11-26",
    title: "Coins we did not see launch",
    text: "A coin that launched before we watched is read back from the chain when asked, then followed live: on pump.fun's curve, on PumpSwap after graduation, and in Raydium AMM v4 and CPMM pools.",
    proof: [commit("9b77147"), commit("b93acec"), commit("a54c1ea")],
    zh: { title: "我们没看到发射的币", text: "在我们开始监听之前发射的币，被查询时会从链上回读，然后实时跟踪：pump.fun 内盘、毕业后的 PumpSwap，以及 Raydium AMM v4 和 CPMM 池。" },
  },
  {
    id: "fees",
    date: "2026-11-26",
    title: "Creator fees per coin",
    text: "What each coin paid its creator, from pump.fun's curve and PumpSwap's events, and the fees still unclaimed across the creator's coins.",
    proof: [commit("4d7d9ea"), commit("4396a4e")],
    zh: { title: "每个币的创作者费用", text: "每个币付给创作者的费用，来自 pump.fun 内盘和 PumpSwap 事件，以及创作者名下所有币尚未领取的费用。" },
  },
  {
    id: "operators",
    date: "2026-11-26",
    title: "One operator behind many launch wallets",
    text: "Launch wallets tied on chain, by the same funder, SOL sent between them or the same rare early snipers, so a dev's new wallet carries the old ones' record.",
    proof: [commit("424a6cc"), commit("d02c726")],
    zh: { title: "多个发射钱包背后的同一操盘者", text: "在链上关联发射钱包：同一个出资人、彼此转过 SOL、或共享少见的早期狙击手，这样开发者的新钱包也带着旧钱包的记录。" },
  },
  {
    id: "radar-live",
    date: "2026-11-27",
    title: "Runner radar opens",
    text: "The frozen models score live coins at every five-minute mark. The /radar page, signals for holders in Telegram, and every graded pick since the freeze at /v1/radar/record.",
    proof: [commit("2f8339c"), commit("9fae123"), commit("5d28c49"), commit("8a4bd2c")],
    zh: { title: "黑马雷达上线", text: "冻结的模型在每个五分钟节点给实时代币打分。/radar 页面、持有者的 Telegram 信号，以及冻结以来每个评过分的选择，见 /v1/radar/record。" },
  },
  {
    id: "graduations",
    date: "2026-11-27",
    title: "Meteora and LaunchLab graduations",
    text: "A coin graduating from Meteora's curve into DAMM v2, or migrating from LaunchLab to Raydium, keeps trading as the same coin, its new pool followed.",
    proof: [commit("2182bc0"), commit("19139b6")],
    zh: { title: "Meteora 和 LaunchLab 毕业", text: "从 Meteora 内盘毕业到 DAMM v2、或从 LaunchLab 迁移到 Raydium 的币，仍作为同一个币继续交易，并跟踪它的新池子。" },
  },
  {
    id: "confirm20",
    date: "2026-11-28",
    title: "Confirmed at minute 20",
    text: "A radar pick is confirmed only if it is up 20% since minute five and the dev sold under half, with hard stops on token rights, a top 10 over 60%, a dev over 10% and bundlers over 30%.",
    proof: [commit("9dead15"), commit("c3e1d9e")],
    zh: { title: "第 20 分钟确认", text: "雷达选中的币，只有比第五分钟上涨 20% 且开发者卖出不到一半才会确认；代币权限、前十持仓超过 60%、开发者超过 10%、捆绑者超过 30% 时直接否决。" },
  },
  {
    id: "wallets",
    date: "2026-11-28",
    title: "Any Solana wallet",
    text: "Sign in and buy with Phantom, Solflare, Backpack, OKX, Jupiter, Coinbase, Trust or any standard wallet.",
    proof: [commit("9816ceb")],
    zh: { title: "支持任意 Solana 钱包", text: "可用 Phantom、Solflare、Backpack、OKX、Jupiter、Coinbase、Trust 或任何标准钱包登录和购买。" },
  },
  {
    id: "first-buyers",
    date: "2026-11-29",
    title: "Who paid the first buyers",
    text: "The first buyers' funding traced three hops back, the wallet they meet at named, and the snipers who took earlier launches together, with how those launches ended.",
    proof: [commit("a473cdc"), commit("1223ed9")],
    zh: { title: "谁给第一批买家打的钱", text: "把第一批买家的资金向上追三层，点名他们汇合的钱包，以及曾一起狙击过早先发射的狙击手和那些发射的结局。" },
  },
  {
    id: "terminal",
    date: "2026-11-30",
    title: "The x-ray as a terminal",
    text: "Minute candles from our own stream, live, with radar and funder marks on the chart, the trade bar under it, and search by ticker.",
    proof: [commit("f4eb7c2"), commit("b04b578"), commit("224bc55"), commit("2a3d9a8")],
    zh: { title: "透视变成交易终端", text: "用我们自己的数据流画实时分钟 K 线，图上标出雷达和出资人，下方是交易栏，并可按代号搜索。" },
  },
  {
    id: "ladder",
    date: "2026-12-01",
    title: "The odds ladder",
    text: "After minute five, the chance a coin passes about $20K, $50K and $100K, from three models with a held-out AUC of 0.82 to 0.85.",
    proof: [commit("9b00031")],
    zh: { title: "赔率阶梯", text: "第五分钟后，代币突破约 2 万、5 万和 10 万美元的概率，来自三个模型，留出集 AUC 为 0.82 到 0.85。" },
  },
  {
    id: "lab",
    date: "2026-12-02",
    title: "The Odds Lab",
    text: "Every launch's minute-five odds graded on CoinGecko's candles, where they were wrong, a screener and a strategy replay after costs. Anyone with a CoinGecko key can re-check a sample in two minutes.",
    proof: [commit("86aff58"), commit("04be40e"), commit("8a5df13"), commit("eba9db9")],
    zh: { title: "赔率实验室", text: "每个发射第五分钟的赔率都用 CoinGecko K 线评分，标出错在哪里，附筛选器和扣除成本后的策略回放。任何有 CoinGecko 密钥的人两分钟内就能抽样复核。" },
  },
  {
    id: "mcp",
    date: "2026-12-02",
    title: "A pre-trade check for agents",
    text: "An MCP server at /mcp: a trading agent asks before it buys and gets our verdict and odds, with copy farms named.",
    proof: [commit("1fd5f35"), commit("d42dd4f")],
    zh: { title: "给智能体的交易前检查", text: "位于 /mcp 的 MCP 服务：交易智能体买入前先问，得到我们的结论和赔率，并点名复制农场。" },
  },
  {
    id: "webhooks",
    date: "2026-12-02",
    title: "Radar webhooks",
    text: "Holders get every radar candidate and confirmation sent to their own URL, signed, with a test button and each delivery's state.",
    proof: [commit("fb5b5fa"), commit("78adf50")],
    zh: { title: "雷达 Webhook", text: "持有者可把每个雷达候选和确认推送到自己的地址，带签名，可测试，并显示每次推送的状态。" },
  },
  {
    id: "security",
    date: "2026-12-03",
    title: "A security pass",
    text: "Rate limits keyed on an address the client cannot forge, a wallet's watchlist readable by its owner only, and Jupiter's swap instructions checked before signing.",
    proof: [commit("24f34aa"), commit("aaf9ca3")],
    zh: { title: "安全加固", text: "限流按客户端无法伪造的地址计算，钱包的关注列表只有本人能读，签名前检查 Jupiter 的兑换指令。" },
  },
  {
    id: "check-v7",
    date: "2026-12-03",
    title: "Check v7",
    text: "A stable code beside every reason, so bots can act on it, and an unseen coin's deep read held to 9 seconds.",
    proof: [commit("abdf2a7")],
    zh: { title: "检查 v7", text: "每条理由旁都有固定代码，方便机器人处理；未见过的币深度读取限制在 9 秒内。" },
  },
  {
    id: "odds-curve",
    date: "2026-12-05",
    title: "Odds after minute five",
    text: "From minute 10 to 30, the odds from where the curve stands now beside what minute five said, checked out of time on the Lab's candles. A chance, not a buy signal.",
    proof: [commit("b11db91")],
    zh: { title: "第五分钟之后的赔率", text: "第 10 到 30 分钟，按内盘当前位置给出赔率，并列出第五分钟的判断；已在实验室 K 线上做过时间外检验。这是概率，不是买入信号。" },
  },
  {
    id: "shell",
    date: "2026-12-07",
    title: "A new shell and a Trades tab",
    text: "One sidebar for every page, and a Trades tab on the x-ray with the coin's last trades from our own stream, each wallet tagged dev, bundle, serial or ring.",
    proof: [commit("e6d4056"), commit("2afa9fe")],
    zh: { title: "新框架和成交标签页", text: "所有页面共用一个侧栏；透视新增成交标签页，显示我们数据流里的最新成交，每个钱包标注开发者、捆绑、惯犯或团伙。" },
  },
  {
    id: "cto",
    date: "2026-12-07",
    title: "Community takeovers",
    text: "DexScreener's approved takeovers read every five minutes, with our record of when the dev sold. The x-ray says whether a profile was paid after the dev sold out.",
    proof: [commit("eeefb32")],
    zh: { title: "社区接管", text: "每五分钟读取 DexScreener 批准的社区接管，并附上我们记录的开发者卖出时间。透视会说明资料是否在开发者清仓后才付费。" },
  },
  {
    id: "radar-field",
    date: "2026-12-07",
    title: "The radar against the field",
    text: "Each confirmed pick measured against every coin alive at minute 20. On 7 Dec, 37% of confirmed picks doubled from minute 20, against 0.8% of all coins alive then.",
    proof: [commit("656f4c5")],
    zh: { title: "雷达对比全部代币", text: "每个确认的选择都和第 20 分钟时所有存活的币对比。12 月 7 日：确认的选择有 37% 从第 20 分钟翻倍，同期存活的币只有 0.8%。" },
  },
  {
    id: "minute-one",
    date: "2026-12-07",
    title: "A minute-one model, frozen",
    text: "A model that reads a coin's first minute, frozen with its hash published, to be graded forward on launches from 8 Dec.",
    proof: [commit("b5015b4")],
    zh: { title: "冻结第一分钟模型", text: "一个读取代币第一分钟的模型，已冻结并公开哈希，将用 12 月 8 日起的发射做前瞻评分。" },
  },
  {
    id: "older-pools",
    date: "2026-12-07",
    title: "Volume farms and Meteora pools",
    text: "Older coins get a volume farm label when wallets buying and selling back did half the SOL, and coins living in Meteora DLMM and DAMM v2 pools are read and followed.",
    proof: [commit("8769714"), commit("93ebf8f")],
    zh: { title: "刷量农场和 Meteora 池", text: "老币中若来回买卖的钱包贡献了一半 SOL，会被标为刷量农场；在 Meteora DLMM 和 DAMM v2 池里交易的币也会被读取和跟踪。" },
  },
  {
    id: "accelerator",
    date: "2026-12-07",
    title: "Encode Club x Solana accelerator",
    text: "The program started on 7 Dec, with eight teams in the cohort.",
    proof: [],
    milestone: true,
    zh: { title: "Encode Club x Solana 加速器", text: "项目于 12 月 7 日开营，本期共八支团队。" },
  },
  {
    id: "contest-v2",
    date: "2026-12-07",
    title: "A harder contest",
    text: "A million $ZOOAGENCY held all week, checked on chain at any time. Calls are rug, alive or 2x: a right call +1, a right 2x +3, any wrong call -1.",
    proof: [commit("72743be"), commit("adb792a")],
    zh: { title: "更难的竞赛", text: "整周持有一百万 $ZOOAGENCY，随时链上检查。判断分为跑路、存活或翻倍：判对 +1，判对翻倍 +3，判错 -1。" },
  },
];

export const SHIPPED: Shipped[] = [...OLD_SHIPPED, ...NEW_SHIPPED].sort((a, b) => a.date.localeCompare(b.date));

/** Built, live, then removed on purpose. Newest first. */
export const CUT: Buried[] = [
  {
    id: "crowd-signal",
    date: "2026-12-05",
    title: "The crowd signal",
    text: "Radar signals from who the first buyers were, by their own record, sent to Telegram and webhooks.",
    reason: "It lost forward: 29 trades on 3 and 4 Dec, -24% after costs, and most firings were one farm's wallets buying its own relaunches. It is a label now, not a signal.",
    zh: { title: "人群信号", text: "根据第一批买家自己的记录发出的雷达信号，推送到 Telegram 和 Webhook。", reason: "前瞻测试亏损：12 月 3 日和 4 日共 29 笔，扣除成本后 -24%，且大多数触发来自同一个农场的钱包在买自己的重发币。现在它只是一个标签，不再是信号。" },
  },
  {
    id: "botted-stop",
    date: "2026-12-05",
    title: "Botted buying as a stop",
    text: "A radar pick whose buying looked botted was not confirmed at minute 20.",
    reason: "The 5 Dec regrade found that no side label picks the coin that doubles, in either half of the record. It is a label again.",
    zh: { title: "机器人买盘直接否决", text: "买盘看起来像机器人的雷达选择，在第 20 分钟不予确认。", reason: "12 月 5 日重新评分发现，在记录的两半里，没有任何附加标签能挑出会翻倍的币。它又回到标签。" },
  },
  {
    id: "radar-v3",
    date: "2026-12-02",
    title: "Radar v3",
    text: "A stronger ranking model for the radar, built and tested, never shipped.",
    reason: "It ranked well, but its picks traded +10.2%, -5.6% and -10.3% over three weeks. A ranking that loses money in two weeks of three does not ship.",
    zh: { title: "雷达 v3", text: "一个排序更强的雷达模型，做完也测过，但没有上线。", reason: "它排序不错，但选出的币三周的交易结果是 +10.2%、-5.6% 和 -10.3%。三周里两周亏钱的排序不上线。" },
  },
  {
    id: "nursery",
    date: "2026-11-20",
    title: "The nursery",
    text: "Eight judges that sat the same exam every night, bred and died, with holders voting the next gene.",
    reason: "It was the zoo, not the product. The odds model does the judging now, and both contests are graded against it.",
    zh: { title: "育婴室", text: "八个评审每晚参加同一场考试，优胜者繁殖、垫底者淘汰，持有者投票决定下一个基因。", reason: "那是动物园，不是产品。现在由赔率模型来评判，两个竞赛也都以它为准。" },
  },
  {
    id: "ask",
    date: "2026-11-20",
    title: "Ask the beaver",
    text: "A chat that answered questions about a coin.",
    reason: "The x-ray answers the same question with the transactions. Nothing we kept calls a language model.",
    zh: { title: "问海狸", text: "一个回答代币问题的聊天窗口。", reason: "透视用交易本身回答同样的问题。保留下来的功能都不调用语言模型。" },
  },
  {
    id: "brief",
    date: "2026-11-20",
    title: "Morning Brief",
    text: "A daily issue written and published with no human in the loop.",
    reason: "A newsletter is a different product. We kept the one people open.",
    zh: { title: "晨报", text: "每天自动撰写并发布的一期简报，全程无人参与。", reason: "简报是另一个产品。我们留下了大家真正会打开的那个。" },
  },
  {
    id: "chains",
    date: "2026-11-20",
    title: "BNB Chain and Base",
    text: "four.meme, Flap and Clanker launches, read the same way as Solana.",
    reason: "One chain read fully is worth more than three read partly.",
    zh: { title: "BNB Chain 和 Base", text: "four.meme、Flap 和 Clanker 的发射，读法与 Solana 相同。", reason: "把一条链读透，胜过三条链各读一半。" },
  },
  {
    id: "pages",
    date: "2026-11-20",
    title: "Live, rugs and cabals pages",
    text: "Separate pages for the stream, the worst devs and the wallet groups.",
    reason: "The data stays, inside the x-ray and the API. The pages went.",
    zh: { title: "直播、跑路墙和团伙页面", text: "分别展示数据流、最差开发者和钱包团伙的独立页面。", reason: "数据还在，在透视和 API 里。页面移除了。" },
  },
  {
    id: "mini-app",
    date: "2026-11-20",
    title: "Telegram mini app",
    text: "The site inside Telegram.",
    reason: "The bot does the same in the chat you are already in.",
    zh: { title: "Telegram 小程序", text: "放进 Telegram 里的网站。", reason: "机器人在你已经打开的聊天里就能做同样的事。" },
  },
  {
    id: "score",
    date: "2026-10-28",
    title: "A score from 0 to 100",
    text: "One number for how safe a coin looks.",
    reason: "Our own record showed avoid and pass dying at almost the same rate, so a label ranked nothing. Odds from the first five minutes replaced it.",
    zh: { title: "0 到 100 的分数", text: "用一个数字表示代币看起来有多安全。", reason: "我们自己的记录显示，避开和通过的币死亡率几乎一样，标签排不出先后。前五分钟算出的赔率取代了它。" },
  },
  ...OLD_BURIED,
].sort((a, b) => b.date.localeCompare(a.date));

/** On the 14 Nov plan, not on this one. */
export const PARKED: Array<{ en: string; zh: string }> = [
  { en: "Holders' vote on what gets built", zh: "持有者投票决定开发顺序" },
  { en: "Morning Brief on X and Telegram", zh: "晨报同步到 X 和 Telegram" },
  { en: "Agent passports", zh: "代理护照" },
  { en: "Our verdicts against outside rug labels", zh: "用外部跑路标签检验我们的结论" },
  { en: "Our numbers, quarter one", zh: "第一季度数据报告" },
];

/** Runner radar's silent trial: the model was frozen at this moment and is graded a week later. */
export const TRIAL = { from: Date.UTC(2026, 10, 21, 13, 37), days: 7 };

export const NEXT: Planned[] = [
  {
    id: "pro",
    when: "soon",
    whenZh: "即将",
    title: "Pro",
    text: "The x-ray stays free. Pro opens who funded the buyers four hops back, where the SOL went, every early wallet's history, all the callers and a Telegram ping the second the dev starts selling. Pay in USDC, or in $ZOOAGENCY at 25% off, and every $ZOOAGENCY paid is burned.",
    zh: { title: "Pro", text: "透视继续免费。Pro 打开：谁给买家打的钱（向上四层）、SOL 的去向、每个早期钱包的历史、全部喊单人，以及开发者一卖出就发的 Telegram 提醒。可用 USDC 支付，或用 $ZOOAGENCY 支付并减 25%，支付的代币全部销毁。" },
  },
  {
    id: "keys",
    title: "API keys and limits",
    text: "Keys and fair limits on the deep x-ray for builders.",
    zh: { title: "API 密钥与限额", text: "面向开发者的深度透视密钥和合理限额。" },
  },
  {
    id: "average",
    title: "The verdict against the average launch",
    text: "Every reason shown next to what an ordinary launch looks like, so caution says how far from normal.",
    zh: { title: "把结论放到普通发射旁边", text: "每条理由都对照普通发射的样子，让提醒说清楚偏离正常有多远。" },
  },
  {
    id: "minute-one-grade",
    when: "13 - 15 Dec",
    whenZh: "12 月 13 - 15 日",
    title: "The minute-one model, graded",
    text: "The model frozen on 7 Dec graded on a week of launches it never saw. If its edge does not hold out of sample, it does not ship.",
    zh: { title: "第一分钟模型评分", text: "12 月 7 日冻结的模型，用一周它从未见过的发射来评分。样本外站不住，就不上线。" },
  },
];

export const EXPLORING: Planned[] = [
  {
    id: "x-bot",
    title: "A reply on X",
    text: "Tag us under a coin and the answer is our verdict.",
    zh: { title: "X 上的回复", text: "在代币帖子下 @ 我们，回复就是我们的结论。" },
  },
  {
    id: "callers-in",
    title: "Known callers in the coin",
    text: "Which of the callers we track already holds it.",
    zh: { title: "币里的知名喊单人", text: "我们追踪的喊单人里，谁已经持有它。" },
  },
];

/** The line at the top of the page: eight stops from the first commit to what is next. */
export type StopStatus = "shipped" | "now" | "next";
export interface Stop {
  id: string;
  status: StopStatus;
  date: string;
  dateZh: string;
  title: string;
  titleZh: string;
  /** One measured fact under the title. */
  count?: string;
  countZh?: string;
  points: Array<{ en: string; zh: string }>;
  /** Where on the page the stop continues. */
  href: string;
}
const between = (from: string, to: string) => SHIPPED.filter((s) => !s.milestone && s.date >= from && s.date <= to).length;
const oct = between("2026-10-01", "2026-10-31");
const nov = between("2026-11-01", "2026-11-14");
const dec = between("2026-11-29", "2026-12-07");
const cutDay = CUT.filter((c) => c.date === "2026-11-20").length;
export const STOPS: Stop[] = [
  {
    id: "built",
    status: "shipped",
    date: "6 - 31 Oct",
    dateZh: "10 月 6 - 31 日",
    title: "Built",
    titleZh: "建成",
    count: `${oct} builds`,
    countZh: `${oct} 项发布`,
    points: [
      { en: "Solana read straight from the chain", zh: "直接从链上读 Solana" },
      { en: "X-Ray, bundles, the odds", zh: "透视、捆绑检测、赔率" },
      { en: "Extension and Telegram bot", zh: "扩展和 Telegram 机器人" },
    ],
    href: "#shipped",
  },
  {
    id: "own",
    status: "shipped",
    date: "1 - 14 Nov",
    dateZh: "11 月 1 - 14 日",
    title: "Own ground",
    titleZh: "自己的地盘",
    count: `${nov} builds`,
    countZh: `${nov} 项发布`,
    points: [
      { en: "x402: agents pay per check", zh: "x402：代理按次付费" },
      { en: "One hand in many wallets", zh: "多钱包同一只手" },
      { en: "Caller Truth", zh: "喊单真相" },
    ],
    href: "#shipped",
  },
  {
    id: "final",
    status: "shipped",
    date: "19 Nov",
    dateZh: "11 月 19 日",
    title: "The final",
    titleZh: "决赛",
    count: "Solana Hackathon 2026",
    points: [
      { en: "Final 8 of the hackathon", zh: "进入黑客松八强" },
      { en: "Best Consumer App on Solana", zh: "Solana 最佳消费级应用" },
      { en: "The prize: a place in the accelerator", zh: "奖励：加速器名额" },
    ],
    href: "#shipped",
  },
  {
    id: "cut",
    status: "shipped",
    date: "20 Nov",
    dateZh: "11 月 20 日",
    title: "The cut",
    titleZh: "大删减",
    count: `${cutDay} things removed`,
    countZh: `移除 ${cutDay} 项`,
    points: [
      { en: "The site rebuilt around the x-ray", zh: "网站围绕透视重建" },
      { en: "Solana only", zh: "只做 Solana" },
      { en: "Contests graded by the odds model", zh: "竞赛以赔率模型评分" },
    ],
    href: "#cut",
  },
  {
    id: "runner",
    status: "shipped",
    date: "21 - 28 Nov",
    dateZh: "11 月 21 - 28 日",
    title: "Runner radar",
    titleZh: "黑马雷达",
    count: "graded, then live",
    countZh: "评分后上线",
    points: [
      { en: "Model frozen 21 Nov", zh: "模型于 11 月 21 日冻结" },
      { en: "Reads live coins it never saw", zh: "读从未见过的真实代币" },
      { en: "Graded 28 Nov, live on /radar", zh: "11 月 28 日评分，已在 /radar 上线" },
    ],
    href: "#now",
  },
  {
    id: "lab",
    status: "shipped",
    date: "29 Nov - 7 Dec",
    dateZh: "11 月 29 日 - 12 月 7 日",
    title: "The Lab",
    titleZh: "实验室",
    count: `${dec} builds`,
    countZh: `${dec} 项发布`,
    points: [
      { en: "Odds graded on CoinGecko candles", zh: "赔率用 CoinGecko K 线评分" },
      { en: "The x-ray as a terminal", zh: "透视变成交易终端" },
      { en: "A pre-trade check for agents", zh: "给智能体的交易前检查" },
    ],
    href: "#shipped",
  },
  {
    id: "accelerator",
    status: "now",
    date: "7 Dec",
    dateZh: "12 月 7 日",
    title: "Accelerator",
    titleZh: "加速器",
    count: "Encode Club x Solana",
    points: [
      { en: "Kickoff 7 Dec", zh: "12 月 7 日开营" },
      { en: "8 teams in the cohort", zh: "本期 8 支团队" },
    ],
    href: "#now",
  },
  {
    id: "pro",
    status: "next",
    date: "soon",
    dateZh: "即将",
    title: "Pro",
    titleZh: "Pro",
    count: "the deep x-ray",
    countZh: "深度透视",
    points: [
      { en: "The verdict stays free", zh: "结论继续免费" },
      { en: "No price until it is live", zh: "上线前不写价格" },
    ],
    href: "#next",
  },
];
