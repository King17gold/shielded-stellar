import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import {
  EXPLORER_ACCOUNT,
  EXPLORER_TX,
  connectFreighter,
  createTestnetKeypair,
  fundWithFriendbot,
  isValidAddress,
  loadActivity,
  loadBalances,
  quoteSwap,
  TESTNET_EURC_ISSUER,
  TESTNET_USDC_ISSUER,
  shortAddr,
  submitPayments,
  type ActivityItem,
  type AssetBalance,
} from "./lib/stellar";

/* Shielded on Stellar testnet. UI layout/density ported from the approved
   mockup; Stellar yellow/black branding. Classic payments are public. */

type Page = "home" | "getpaid" | "payouts" | "swap" | "shield";
type Session = { publicKey: string; secret?: string; kind: "testnet" | "freighter" };
type Recipient = { name: string; address: string; pct: number };
type Pool = { id: string; name: string; total: string; recipients: Recipient[]; lastTx?: string };
type Invoice = { id: string; title: string; amount: string; memo: string; createdAt: string };
type SheetKind = "send" | "receive" | "discover" | "profile" | null;

const PROVEN_TX = "d38be98cc42b5be8177fdd73cbac845e3bbeb57bdc775e654c655c7b60b759f0";
const LS_SESSION = "shielded-stellar-session";
const LS_POOLS = "shielded-stellar-pools";
const LS_INVOICES = "shielded-stellar-invoices";
const LS_RECENT_DAPPS = "shielded-stellar-recent-dapps";

const NAV: { id: Page; label: string; icon: IconName }[] = [
  { id: "home", label: "Home", icon: "home" },
  { id: "getpaid", label: "Get Paid", icon: "qr" },
  { id: "payouts", label: "Payouts", icon: "users" },
  { id: "swap", label: "Swap", icon: "swap" },
  { id: "shield", label: "Shield", icon: "shield" },
];

/* embed = checked via curl headers: no X-Frame-Options / frame-ancestors
   blocking this origin. Stellar Lab sends frame-ancestors 'none'
   (re-checked 2026-12-27) and refused to connect in Chrome, so it is
   opens-external. Blocked sites get an honest fallback, never a
   blank iframe. */
const BROWSE: { group: string; name: string; sub: string; url: string; embed: boolean }[] = [
  { group: "Testnet", name: "Stellar Lab", sub: "Build and sign testnet txs", url: "https://lab.stellar.org", embed: false },
  { group: "Testnet", name: "Testnet explorer", sub: "stellar.expert", url: "https://stellar.expert/explorer/testnet", embed: true },
  { group: "Testnet", name: "Blend testnet", sub: "Lending on testnet", url: "https://testnet.blend.capital", embed: true },
  { group: "Testnet", name: "Horizon testnet", sub: "Network API", url: "https://horizon-testnet.stellar.org", embed: true },
  { group: "Start", name: "Stellar", sub: "stellar.org", url: "https://stellar.org", embed: false },
  { group: "Start", name: "Varial wallet", sub: "varialwallet.com", url: "https://varialwallet.com", embed: true },
  { group: "Earn / DeFi", name: "Blend", sub: "Lending pools", url: "https://blend.capital", embed: true },
  { group: "Earn / DeFi", name: "Curve", sub: "Stablecoin pools", url: "https://curve.finance", embed: true },
  { group: "Earn / DeFi", name: "Sushi", sub: "Swap", url: "https://www.sushi.com", embed: true },
  { group: "Bridges", name: "Axelar", sub: "Cross-chain", url: "https://axelar.network", embed: false },
  { group: "Bridges", name: "Circle CCTP", sub: "Native USDC bridge", url: "https://www.circle.com/cross-chain-transfer-protocol", embed: false },
  { group: "Bridges", name: "LayerZero", sub: "Cross-chain messages", url: "https://layerzero.network", embed: true },
  { group: "Data / oracles", name: "Reflector", sub: "Stellar price oracle", url: "https://reflector.network", embed: true },
  { group: "Data / oracles", name: "Pyth", sub: "Price feeds", url: "https://pyth.network", embed: true },
  { group: "Data / oracles", name: "Chainlink", sub: "Price feeds", url: "https://chain.link", embed: false },
  { group: "Data / oracles", name: "RedStone", sub: "Price feeds", url: "https://redstone.finance", embed: true },
  { group: "Build", name: "Developer docs", sub: "developers.stellar.org", url: "https://developers.stellar.org", embed: true },
  { group: "Build", name: "Soroban", sub: "Smart contracts", url: "https://soroban.stellar.org", embed: true },
  { group: "Build", name: "OpenZeppelin contracts", sub: "Stellar contracts", url: "https://github.com/OpenZeppelin/stellar-contracts", embed: false },
  { group: "Privacy", name: "Stellar Private Payments", sub: "Privacy pool preview", url: "https://github.com/NethermindEth/stellar-private-payments", embed: false },
];

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch { return fallback; }
}
function save(key: string, value: unknown) { localStorage.setItem(key, JSON.stringify(value)); }
/* Older saved sessions used a different kind label; anything that is not a
   wallet session is the built-in testnet account, so keep it working. */
function loadSession(): Session | null {
  const s = load<Session | null>(LS_SESSION, null);
  if (!s?.publicKey) return null;
  return s.kind === "freighter" ? s : { ...s, kind: "testnet" };
}
function fmt(n: string | number, dp = 2): string {
  const v = Number(n);
  if (!isFinite(v)) return "0.00";
  return v.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
}
async function copyText(text: string, toast: (m: string) => void, label: string) {
  try { await navigator.clipboard.writeText(text); toast(`${label} copied`); }
  catch { toast("Copy failed"); }
}

type IconName = "shield" | "lock" | "arrow" | "back" | "chev" | "send" | "receive" | "swap" | "flip"
  | "qr" | "users" | "bell" | "eye" | "eyeOff" | "home" | "check" | "copy" | "doc" | "search"
  | "settings" | "x" | "refresh" | "globe";
const PATHS: Record<IconName, React.ReactNode> = {
  shield: <><path d="M12 3l7 3v5c0 4.6-3 7.7-7 9-4-1.3-7-4.4-7-9V6z" /><path d="M9.2 12l2 2 3.6-3.8" /></>,
  lock: <><rect x="5" y="10.5" width="14" height="9.5" rx="2.5" /><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" /></>,
  arrow: <><path d="M4 12h15M13.5 6l6 6-6 6" /></>,
  back: <path d="M15 5l-7 7 7 7" />,
  chev: <path d="M9 5l7 7-7 7" />,
  send: <><path d="M21 3L10.5 13.5M21 3l-6.8 18-3.7-7.5L3 9.8z" /></>,
  receive: <><path d="M12 4v11M7 10.5L12 15.5l5-5" /><path d="M4.5 19.5h15" /></>,
  swap: <><path d="M7 4L3.5 7.5 7 11" /><path d="M3.5 7.5H20" /><path d="M17 13l3.5 3.5L17 20" /><path d="M20.5 16.5H4" /></>,
  flip: <><path d="M12 4v13M7.5 13L12 17.5 16.5 13" /><path d="M5 20.5h14" /></>,
  qr: <><rect x="4" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" /><path d="M13.5 13.5h3v3h-3zM20 17v3h-3" /></>,
  users: <><circle cx="9" cy="8.5" r="3.5" /><path d="M3.5 20c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5" /><path d="M16 5.6a3.5 3.5 0 0 1 0 5.9M17.8 15.4c1.5.7 2.4 2.2 2.7 4.6" /></>,
  bell: <><path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 3h-15z" /><path d="M10 21a2.2 2.2 0 0 0 4 0" /></>,
  eye: <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="3" /></>,
  eyeOff: <><path d="M4 4l16 16" /><path d="M9.9 6.2A9.6 9.6 0 0 1 12 6c6 0 9.5 6 9.5 6a17 17 0 0 1-3 3.6M6.1 8A16.6 16.6 0 0 0 2.5 12S6 18 12 18c1.2 0 2.3-.2 3.3-.6" /></>,
  home: <><path d="M4 11l8-7 8 7" /><path d="M6.5 9.5V20h11V9.5" /><path d="M10 20v-5h4v5" /></>,
  check: <path d="M4.5 12.5l5 5L19.5 7" />,
  copy: <><rect x="9" y="9" width="11" height="11" rx="2.5" /><path d="M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5" /></>,
  doc: <><path d="M7 3h7l4 4v14H7z" /><path d="M14 3v4h4M10 12h5M10 16h5" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="M20.5 20.5L16.7 16.7" /></>,
  settings: <><path d="M4 7h8M18 7h2M4 17h2M12 17h8" /><circle cx="15" cy="7" r="2.4" /><circle cx="9" cy="17" r="2.4" /></>,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  refresh: <><path d="M20 12a8 8 0 1 1-2.3-5.6M20 3v4h-4" /></>,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.6 3.8 5.7 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3z" /></>,
};
function Icon({ name, size = 22 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{PATHS[name]}</svg>
  );
}
function Brand() {
  return <div className="brand"><span className="mark"><Icon name="shield" size={17} /></span>Shielded</div>;
}
function Figure() {
  return (
    <div className="figure" aria-hidden>
      <svg viewBox="0 0 120 120" width="100%" height="100%">
        <ellipse className="shadow-ellipse" cx="60" cy="108" rx="30" ry="6" fill="#0a0a0a" />
        <g className="coin"><circle cx="22" cy="30" r="10" fill="#fdda24" /><text x="22" y="35" textAnchor="middle" fontSize="12" fontWeight="800" fill="#0f0f0f" fontFamily="Manrope,sans-serif">*</text></g>
        <g className="coin2"><circle cx="100" cy="44" r="8" fill="#fff" /><text x="100" y="48.5" textAnchor="middle" fontSize="10" fontWeight="800" fill="#8a6d00" fontFamily="Manrope,sans-serif">$</text></g>
        <g className="bob">
          <path d="M60 14c10 4.6 19 7 27 7.6v26c0 24-11.6 40.4-27 48.4C44.6 88 33 71.6 33 47.6v-26c8-.6 17-3 27-7.6z" fill="#fff8d6" stroke="#f0df8a" strokeWidth="1.5" />
          <path d="M60 22c7.4 3.4 14.2 5.4 20 6.2v19.4c0 19-8.6 32.4-20 39-11.4-6.6-20-20-20-39V28.2c5.8-.8 12.6-2.8 20-6.2z" fill="#fdda24" />
          <circle cx="51" cy="50" r="3.4" fill="#0f0f0f" /><circle cx="69" cy="50" r="3.4" fill="#0f0f0f" />
          <path d="M52 61c2.4 2.8 5 4.2 8 4.2s5.6-1.4 8-4.2" fill="none" stroke="#0f0f0f" strokeWidth="3.2" strokeLinecap="round" />
          <circle cx="44" cy="58" r="3.6" fill="#fff" opacity=".85" /><circle cx="76" cy="58" r="3.6" fill="#fff" opacity=".85" />
          <g className="arm"><path d="M85 58c6-2 10-6.4 11.6-12" fill="none" stroke="#0f0f0f" strokeWidth="6" strokeLinecap="round" /></g>
          <path d="M35 60c-5.4.6-9.6 3.6-12 8" fill="none" stroke="#0f0f0f" strokeWidth="6" strokeLinecap="round" />
        </g>
      </svg>
    </div>
  );
}
function Qr({ value }: { value: string }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    QRCode.toDataURL(value, { width: 340, margin: 1, color: { dark: "#0f0f0f", light: "#ffffff" } })
      .then(setSrc).catch(() => setSrc(""));
  }, [value]);
  return <div className="qr-box">{src ? <img src={src} alt="Payment QR code" /> : <span className="muted small">QR</span>}</div>;
}
function Sheet({ title, sub, close, children }: {
  title: string; sub?: string; close: () => void; children: React.ReactNode;
}) {
  const [show, setShow] = useState(false);
  useEffect(() => { const r = requestAnimationFrame(() => setShow(true)); return () => cancelAnimationFrame(r); }, []);
  return (
    <>
      <div className={show ? "backdrop show" : "backdrop"} onClick={close} />
      <div className={show ? "sheet show" : "sheet"} role="dialog" aria-modal="true" aria-label={title}>
        <div className="grab" />
        <div className="sheet-head"><h3>{title}</h3>
          <button className="x-btn" onClick={close} aria-label="Close"><Icon name="x" size={17} /></button></div>
        {sub && <p className="sheet-sub">{sub}</p>}
        {children}
      </div>
    </>
  );
}
function Switch({ on, toggle, label }: { on: boolean; toggle: () => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label}
      className={on ? "switch on" : "switch"} onClick={toggle}><i /></button>
  );
}

export default function App() {
  const [view, setView] = useState<"landing" | "signin" | "app">("landing");
  const [page, setPage] = useState<Page>("home");
  const [session, setSession] = useState<Session | null>(() => loadSession());
  const [balances, setBalances] = useState<AssetBalance[]>([]);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState("");
  const [sheet, setSheet] = useState<SheetKind>(null);
  const [sendPrefill, setSendPrefill] = useState({ to: "", amount: "", memo: "" });
  const [hideBalance, setHideBalance] = useState(false);
  const [pro, setPro] = useState(false);

  const toastTimer = useRef<number>(0);
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 2600);
  }, []);

  useEffect(() => { document.body.classList.toggle("pro", pro); }, [pro]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const pay = params.get("pay");
    if (pay && isValidAddress(pay)) {
      setSendPrefill({ to: pay, amount: params.get("amount") ?? "", memo: params.get("memo") ?? "" });
      setView(session ? "app" : "signin");
      if (session) setSheet("send");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const balance = balances.find((b) => b.native)?.balance ?? null;
  const refresh = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const [bals, act] = await Promise.all([loadBalances(session.publicKey), loadActivity(session.publicKey)]);
      setBalances(bals); setActivity(act);
    } catch { setBalances([]); } finally { setLoading(false); }
  }, [session]);
  useEffect(() => { if (view === "app") refresh(); }, [view, refresh]);

  function enterApp(s: Session) {
    setSession(s); save(LS_SESSION, s); setView("app"); setPage("home");
    if (new URLSearchParams(window.location.search).get("pay")) setSheet("send");
  }
  function signOut() {
    setSession(null); localStorage.removeItem(LS_SESSION);
    setBalances([]); setActivity([]); setSheet(null); setView("landing");
  }
  const openApp = () => setView(session ? "app" : "signin");
  const pageIdx = NAV.findIndex((n) => n.id === page);
  const score = hygieneScore(activity);

  return (
    <div className="phone">
      {view === "landing" && <Landing openApp={openApp} />}
      {view === "signin" && (
        <section className="screen active" id="screen-signin">
          <SignIn onEnter={enterApp} onBack={() => setView("landing")} showToast={showToast} />
        </section>
      )}
      {view === "app" && session && (
        <>
          <section className="screen active" id="screen-app">
            <aside className="sidebar" aria-label="App navigation">
              <div className="brand side-brand"><span className="mark"><Icon name="shield" size={17} /></span>Shielded</div>
              <nav className="side-nav">
                <span className="side-pill" style={{ transform: `translateY(${pageIdx * 52}px)` }} />
                {NAV.map((n) => (
                  <button key={n.id} className={page === n.id ? "side-item on" : "side-item"} onClick={() => setPage(n.id)}>
                    <Icon name={n.icon} size={20} />{n.label}
                  </button>
                ))}
                <button className="side-item" onClick={() => setSheet("discover")}>
                  <Icon name="globe" size={20} />dApp Browser
                </button>
              </nav>
              <div className="side-label">Shortcuts</div>
              <a className="side-link" href={EXPLORER_ACCOUNT(session.publicKey)} target="_blank" rel="noreferrer"><Icon name="search" size={18} />Explorer</a>
              <a className="side-link" href="https://friendbot.stellar.org" target="_blank" rel="noreferrer"><Icon name="receive" size={18} />Friendbot</a>
              <div className="side-spacer" />
              <button className="side-privacy" onClick={() => setPage("shield")}>
                <span className="side-privacy-ic"><Icon name="shield" size={18} /></span>
                <span><b>Hygiene score {score}</b><small>Payments are public</small></span>
              </button>
              <div className="side-label">Mode</div>
              <div className={pro ? "side-mode pro" : "side-mode"}>
                <span className="side-mode-pill" />
                <button className={!pro ? "on" : ""} onClick={() => setPro(false)}>Lite</button>
                <button className={pro ? "on" : ""} onClick={() => setPro(true)}>Pro</button>
              </div>
              <button className="side-profile" onClick={() => setSheet("profile")}>
                <span className="avatar">{session.kind === "testnet" ? "T" : "F"}</span>
                <span className="who"><b>{shortAddr(session.publicKey)}</b><span>Profile &amp; settings</span></span>
                <span className="side-profile-ic"><Icon name="settings" size={18} /></span>
              </button>
            </aside>

            <div className="scroll app-scroll">
              <div className="app-top">
                <button className="desk-search" onClick={() => setSheet("discover")}>
                  <Icon name="globe" size={17} />dApp Browser
                </button>
                <button className="avatar" onClick={() => setSheet("profile")} aria-label="Profile and settings">
                  {session.kind === "testnet" ? "T" : "F"}
                </button>
                <div className="who"><b>{shortAddr(session.publicKey)}</b><span>Testnet account</span></div>
                <div className="mode-toggle">
                  <span className={pro ? "mode-pill pro" : "mode-pill"} />
                  <button className={!pro ? "on" : ""} onClick={() => setPro(false)}>Lite</button>
                  <button className={pro ? "on" : ""} onClick={() => setPro(true)}>Pro</button>
                </div>
                <button className="desk-send" onClick={() => setSheet("send")}><Icon name="send" size={16} />Send</button>
                <button className="icon-btn" onClick={refresh} aria-label="Refresh balance"><Icon name="refresh" size={19} /></button>
              </div>

              <Home active={page === "home"} session={session} balance={balance} balances={balances}
                activity={activity} loading={loading} hideBalance={hideBalance}
                toggleHide={() => setHideBalance(!hideBalance)} go={setPage}
                openSheet={setSheet} showToast={showToast} />
              <GetPaid active={page === "getpaid"} session={session} activity={activity} showToast={showToast} />
              <Payouts active={page === "payouts"} session={session} balance={balance}
                showToast={showToast} refresh={refresh} />
              <Swap active={page === "swap"} balances={balances} showToast={showToast} />
              <Shield active={page === "shield"} activity={activity} showToast={showToast} />
            </div>
          </section>

          <nav className="bottom-nav show" aria-label="App navigation">
            <div className="nav-inner">
              <span className="nav-pill" style={{ transform: `translateX(calc(${pageIdx * 100}% + ${pageIdx * 6}px))` }} />
              {NAV.map((n) => (
                <button key={n.id} className={page === n.id ? "nav-item on" : "nav-item"} onClick={() => setPage(n.id)}>
                  <Icon name={n.icon} size={21} />{n.label}
                </button>
              ))}
            </div>
          </nav>

          {sheet === "send" && (
            <SendSheet session={session} prefill={sendPrefill} balance={balance}
              close={() => setSheet(null)} refresh={refresh} />
          )}
          {sheet === "receive" && (
            <ReceiveSheet session={session} close={() => setSheet(null)} showToast={showToast} />
          )}
          {sheet === "discover" && <DiscoverSheet close={() => setSheet(null)} />}
          {sheet === "profile" && (
            <ProfileSheet session={session} close={() => setSheet(null)} signOut={signOut} showToast={showToast} />
          )}
        </>
      )}
      <div className={toast ? "toast show" : "toast"} role="status">
        <Icon name="check" size={15} /><span>{toast}</span>
      </div>
    </div>
  );
}

function hygieneScore(activity: ActivityItem[]): number {
  const sent = activity.filter((a) => !a.incoming);
  const uniq = new Set(sent.map((a) => a.to)).size;
  const ok = [true, sent.length > 0, uniq >= 2, activity.length > 0, true, false].filter(Boolean).length;
  return Math.round((ok / 6) * 100);
}

/* Landing hero sparkle: our own lightweight canvas starfield, denser
   along a diagonal Milky Way band on the right. Landing only — it
   unmounts with Landing, so app pages never carry it. Guards: capped
   particle count, DPR cap, ~30fps, pauses when tab hidden, static
   frame for prefers-reduced-motion, pointer-events none. */
function HeroSparkles() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0, last = 0, w = 0, h = 0;
    type Star = { x: number; y: number; r: number; phase: number; speed: number; drift: number; gold: boolean; cross: boolean };
    let stars: Star[] = [];
    const seed = () => {
      const count = Math.min(110, Math.max(45, Math.round((w * h) / 9000)));
      stars = Array.from({ length: count }, () => {
        const inBand = Math.random() < 0.62;
        // Band runs diagonally down the right side; gaussian-ish offset.
        const t = Math.random();
        const off = (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;
        const x = inBand ? w * (0.98 - 0.55 * t) + off * w * 0.16 : Math.random() * w;
        const y = inBand ? h * (-0.05 + 1.05 * t) + off * h * 0.1 : Math.random() * h;
        return {
          x, y, r: 0.6 + Math.random() * 1.5, phase: Math.random() * Math.PI * 2,
          speed: 0.6 + Math.random() * 1.4, drift: 1.5 + Math.random() * 3.5,
          gold: Math.random() < 0.35, cross: Math.random() < 0.09,
        };
      });
    };
    const draw = (now: number) => {
      ctx.clearRect(0, 0, w, h);
      // Soft Milky Way glow along the band.
      const g = ctx.createLinearGradient(w * 0.45, h, w, 0);
      g.addColorStop(0, "rgba(253,218,36,0)");
      g.addColorStop(0.55, "rgba(255,244,190,0.10)");
      g.addColorStop(1, "rgba(255,255,255,0.05)");
      ctx.fillStyle = g;
      ctx.save();
      ctx.translate(w * 0.78, h * 0.45); ctx.rotate(-0.9);
      ctx.beginPath(); ctx.ellipse(0, 0, w * 0.16, h * 0.85, 0, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      for (const s of stars) {
        const tw = reduced ? 0.75 : 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(s.phase + now * 0.001 * s.speed));
        const y = reduced ? s.y : (s.y + now * 0.001 * s.drift) % (h + 4);
        ctx.globalAlpha = tw;
        ctx.fillStyle = s.gold ? "#fdda24" : "#ffffff";
        ctx.beginPath(); ctx.arc(s.x, y, s.r, 0, Math.PI * 2); ctx.fill();
        if (s.cross) {
          const L = s.r * 5 * tw;
          ctx.strokeStyle = s.gold ? "#fdda24" : "#ffffff";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(s.x - L, y); ctx.lineTo(s.x + L, y);
          ctx.moveTo(s.x, y - L); ctx.lineTo(s.x, y + L);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
    };
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(1.5, window.devicePixelRatio || 1);
      w = rect.width; h = rect.height;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      seed(); draw(0);
    };
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (now - last < 33) return; // ~30fps is plenty for twinkle
      last = now; draw(now);
    };
    const onVis = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden && !reduced) raf = requestAnimationFrame(loop);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    if (!reduced) { raf = requestAnimationFrame(loop); document.addEventListener("visibilitychange", onVis); }
    return () => { cancelAnimationFrame(raf); ro.disconnect(); document.removeEventListener("visibilitychange", onVis); };
  }, []);
  return <canvas ref={ref} className="hero-sparkles" aria-hidden="true" />;
}

function Landing({ openApp }: { openApp: () => void }) {
  const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth" });
  return (
    <section className="screen active">
      <div className="scroll">
        <div className="land-top">
          <Brand />
          <nav className="land-nav" aria-label="Landing">
            <button onClick={() => jump("features")}>Features</button>
            <button onClick={() => jump("how")}>How it works</button>
            <button onClick={() => jump("privacy")}>Privacy</button>
          </nav>
          <button className="open-mini" onClick={openApp}>Open App</button>
        </div>
        <div className="hero">
          <HeroSparkles />
          <span className="hero-tag"><Icon name="lock" size={13} /> Stellar testnet</span>
          <h1>Pay your team.<br /><em>One transaction.</em></h1>
          <p>Exact splits for every clipper, editor and mod. No half-paid team.</p>
          <div className="hero-row">
            <div>
              <button className="cta-white" onClick={openApp}>Open App <Icon name="arrow" size={17} /></button>
              <div className="hero-note">Testnet account · 10,000 test XLM</div>
            </div>
            <Figure />
          </div>
        </div>
        <div className="land-body">
          <h2 className="sec-title" id="features">One app for your money</h2>
          <p className="sec-sub">Payouts, links, QR and receipts.</p>
          <div className="feat">
            {([
              ["send", "linear-gradient(135deg,#f5cf00,#ffe97a)", "Send & receive", "Real testnet payments, QR and links."],
              ["qr", "linear-gradient(135deg,#0f0f0f,#4a3f00)", "Get paid by link", "Invoice links with amount filled in."],
              ["users", "linear-gradient(135deg,#ffe97a,#fff3b0)", "Payouts, auto-split", "One tap pays the whole crew."],
              ["swap", "linear-gradient(135deg,#2b2708,#8a7400)", "Swap quotes", "Live testnet rate. Execution next."],
            ] as [IconName, string, string, string][]).map(([icon, bg, title, body], i) => (
              <div className="feat-card" key={title} id={i === 0 ? "privacy" : undefined}>
                <span className="feat-ic" style={{ background: bg, color: i === 1 || i === 3 ? "#fdda24" : "#0f0f0f" }}>
                  <Icon name={icon} size={21} />
                </span>
                <div><h3>{title}</h3><p>{body}</p></div>
              </div>
            ))}
          </div>
          <div className="steps" id="how">
            <div className="step"><span className="step-n">1</span><div><b>Open the app</b><p>Testnet account or Varial.</p></div></div>
            <div className="step"><span className="step-n">2</span><div><b>Set your splits</b><p>Names, addresses, percents.</p></div></div>
            <div className="step"><span className="step-n">3</span><div><b>Run payout</b><p>Everyone paid at once. <a href={EXPLORER_TX(PROVEN_TX)} target="_blank" rel="noreferrer">Proof tx</a></p></div></div>
          </div>
          <button className="cta-grad" onClick={openApp}>Open App <Icon name="arrow" size={18} /></button>
          <p className="land-foot">Testnet build · Classic payments are public · Private pool next</p>
        </div>
      </div>
    </section>
  );
}

function SignIn({ onEnter, onBack, showToast }: {
  onEnter: (s: Session) => void; onBack: () => void; showToast: (m: string) => void;
}) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  async function testnetAccount() {
    setBusy("testnet"); setError("");
    try {
      const existing = loadSession();
      if (existing?.secret) { onEnter(existing); return; }
      const kp = createTestnetKeypair();
      showToast("Creating testnet account");
      await fundWithFriendbot(kp.publicKey);
      onEnter({ publicKey: kp.publicKey, secret: kp.secret, kind: "testnet" });
    } catch (e: any) { setError(e?.message ?? "Could not create the testnet account."); }
    finally { setBusy(""); }
  }
  async function freighter() {
    setBusy("freighter"); setError("");
    try {
      const address = await connectFreighter();
      onEnter({ publicKey: address, kind: "freighter" });
      showToast("Wallet connected");
    } catch (e: any) { setError(e?.message ?? "Wallet connect failed."); }
    finally { setBusy(""); }
  }
  return (
    <div className="signin">
      <button className="back" onClick={onBack} aria-label="Back"><Icon name="back" size={18} /></button>
      <div className="signin-mid">
        <Figure />
        <h1>Your money.<br />Nobody else's business.</h1>
        <p className="sub">Stellar testnet. Test XLM only.</p>
        <button className="passkey-btn" onClick={testnetAccount} disabled={!!busy}>
          {busy === "testnet" ? <><span className="spinner" />Setting up…</> : "Use testnet account"}
        </button>
        <button className="ghost-btn" onClick={freighter} disabled={!!busy}>
          {busy === "freighter" ? "Connecting…" : "Connect Varial"}
        </button>
        {error && <p className="error-box">{error}</p>}
        <p className="signin-note"><Icon name="shield" size={15} />
          Testnet secret stays in this browser. Varial: set network to Testnet. Signing implemented, untested with a real wallet.</p>
      </div>
    </div>
  );
}

function ActivityRows({ items, limit = 6 }: { items: ActivityItem[]; limit?: number }) {
  if (!items.length) return <div className="empty">No payments yet.</div>;
  return (
    <>
      {items.slice(0, limit).map((a) => (
        <a className="act-row" key={a.id} href={EXPLORER_TX(a.txHash)} target="_blank" rel="noreferrer">
          <span className="act-ic"><Icon name={a.incoming ? "receive" : "send"} size={17} /></span>
          <span className="act-main">
            <b>{a.incoming ? "Received" : "Sent"} · {shortAddr((a.incoming ? a.from : a.to) ?? "")}</b>
            <span>{new Date(a.createdAt).toLocaleDateString()} · view tx</span>
          </span>
          <span className={a.incoming ? "act-amt" : "act-amt out"}>
            <b>{a.incoming ? "+" : "−"}{fmt(a.amount ?? 0)} {a.asset}</b>
          </span>
        </a>
      ))}
    </>
  );
}

function Home(props: {
  active: boolean; session: Session; balance: string | null; balances: AssetBalance[];
  activity: ActivityItem[]; loading: boolean; hideBalance: boolean; toggleHide: () => void;
  go: (p: Page) => void; openSheet: (s: SheetKind) => void; showToast: (m: string) => void;
}) {
  const stables = [
    { code: "USDC", name: "USD Coin · Circle", badge: "$", color: "#2775ca",
      held: props.balances.find((b) => b.code === "USDC" && b.issuer === TESTNET_USDC_ISSUER) },
    { code: "EURC", name: "Euro Coin · Circle", badge: "€", color: "#1b4f9c",
      held: props.balances.find((b) => b.code === "EURC" && b.issuer === TESTNET_EURC_ISSUER) },
    { code: "PYUSD", name: "PayPal USD", badge: "P", color: "#003087",
      held: props.balances.find((b) => b.code === "PYUSD") },
  ];
  const others = props.balances.filter(
    (b) => !b.native && !stables.some((t) => t.held === b));
  return (
    <div className={props.active ? "panel active" : "panel"} data-panel="home">
      <div className="d-wrap w-balance"><div className="balance">
        <div className="bal-label">Testnet balance
          <button onClick={props.toggleHide} aria-label="Hide balance">
            <Icon name={props.hideBalance ? "eyeOff" : "eye"} size={17} />
          </button>
        </div>
        <div className="bal-amount">
          {props.loading && props.balance === null ? "…" : props.hideBalance ? "••••••" : <>{fmt(props.balance ?? 0)} <small>XLM</small></>}
        </div>
        <div className="bal-row">
          <span className="shield-pill"><Icon name="shield" size={13} /> Stellar testnet</span>
          <span className="bal-addr">{shortAddr(props.session.publicKey)} ·{" "}
            <button onClick={() => copyText(props.session.publicKey, props.showToast, "Address")}>Copy</button>
          </span>
        </div>
      </div></div>

      <div className="d-wrap w-actions">
        <div className="actions">
          <button className="action" onClick={() => props.openSheet("send")}><span className="circ"><Icon name="send" /></span>Send</button>
          <button className="action" onClick={() => props.openSheet("receive")}><span className="circ"><Icon name="receive" /></span>Receive</button>
          <button className="action" onClick={() => props.go("swap")}><span className="circ"><Icon name="swap" /></span>Swap</button>
          <button className="action hot" onClick={() => props.go("getpaid")}><span className="circ"><Icon name="qr" /></span>Get Paid</button>
        </div>
        <div className="quick-row">
          <button className="quick-chip" onClick={() => props.openSheet("discover")}>dApp Browser</button>
          <a className="quick-chip" style={{ textDecoration: "none", color: "inherit" }}
            href={EXPLORER_ACCOUNT(props.session.publicKey)} target="_blank" rel="noreferrer">Explorer</a>
          <a className="quick-chip" style={{ textDecoration: "none", color: "inherit" }}
            href="https://friendbot.stellar.org" target="_blank" rel="noreferrer">Friendbot</a>
          <button className="quick-chip" onClick={() => props.go("shield")}>Receipts</button>
        </div>
      </div>

      <div className="d-wrap w-pro"><div className="pro-only">
        <div className="list-head"><h2>Browse Stellar</h2><button onClick={() => props.openSheet("discover")}>See all</button></div>
        <div className="watch-grid">
          {BROWSE.slice(0, 3).map((b) => (
            <a className="watch-card" key={b.name} href={b.url} target="_blank" rel="noreferrer">
              <b>{b.name}</b><span>{b.sub}</span>
            </a>
          ))}
        </div>
        <div className="list-head"><h2>Discover</h2><button onClick={() => props.openSheet("discover")}>See all</button></div>
        <div className="tokens">
          {BROWSE.slice(3, 6).map((b) => (
            <a className="token" key={b.name} href={b.url} target="_blank" rel="noreferrer" style={{ textDecoration: "none", color: "inherit" }}>
              <span className="coin-badge" style={{ background: "#0f0f0f", color: "#fdda24" }}><Icon name="globe" size={19} /></span>
              <span className="t-name"><b>{b.name}</b><span>{b.sub}</span></span>
              <span className="t-val"><span>Open</span></span>
            </a>
          ))}
        </div>
      </div></div>

      <div className="d-wrap w-tokens">
        <div className="list-head"><h2>Your tokens</h2><button onClick={() => props.go("swap")}>Swap</button></div>
        <div className="tokens">
          <button className="token" onClick={() => props.go("swap")}>
            <span className="coin-badge" style={{ background: "#0f0f0f", color: "#fdda24" }}>*</span>
            <span className="t-name"><b>XLM</b><span>Stellar Lumens · testnet</span></span>
            <span className="t-val"><b>{fmt(props.balance ?? 0)}</b><span>held</span></span>
          </button>
          {stables.map((t) => (
            <button className="token" key={t.code} onClick={() => props.go("swap")}>
              <span className="coin-badge" style={{ background: t.color }}>{t.badge}</span>
              <span className="t-name"><b>{t.code}</b><span>{t.held ? `${t.name} · held` : "Not held · no trustline"}</span></span>
              <span className="t-val"><b>{t.held ? fmt(t.held.balance) : "0.00"}</b><span>{t.held ? "held" : "not held"}</span></span>
            </button>
          ))}
          {others.map((b) => (
            <div className="token" key={b.code + (b.issuer ?? "")}>
              <span className="coin-badge" style={{ background: "#5f5f55" }}>{b.code.slice(0, 1)}</span>
              <span className="t-name"><b>{b.code}</b><span>{shortAddr(b.issuer ?? "")}</span></span>
              <span className="t-val"><b>{fmt(b.balance)}</b><span>held</span></span>
            </div>
          ))}
        </div>
      </div>

      <div className="d-wrap w-banner">
        <button className="banner" onClick={() => props.go("payouts")}>
          <span className="b-ic"><Icon name="users" size={21} /></span>
          <span><b>Payout pools</b><p>Pay the whole team in one transaction</p></span>
          <span className="chev"><Icon name="chev" size={18} /></span>
        </button>
      </div>

      <div className="d-wrap w-activity">
        <div className="list-head" style={{ marginTop: 6 }}><h2>Recent activity</h2>
          <a href={EXPLORER_ACCOUNT(props.session.publicKey)} target="_blank" rel="noreferrer">Explorer</a></div>
        <div className="activity"><ActivityRows items={props.activity} /></div>
      </div>
    </div>
  );
}

function SendSheet(props: {
  session: Session; prefill: { to: string; amount: string; memo: string };
  balance: string | null; close: () => void; refresh: () => void;
}) {
  const [to, setTo] = useState(props.prefill.to);
  const [amount, setAmount] = useState(props.prefill.amount);
  const [memo, setMemo] = useState(props.prefill.memo);
  const [step, setStep] = useState<"form" | "confirm" | "done">("form");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [txHash, setTxHash] = useState("");
  const valid = isValidAddress(to) && Number(amount) > 0;

  async function send() {
    setError(""); setStatus("Preparing…");
    try {
      const res = await submitPayments({
        secret: props.session.secret,
        freighterAddress: props.session.kind === "freighter" ? props.session.publicKey : undefined,
        legs: [{ destination: to.trim(), amount: String(Number(amount)) }],
        memo: memo || undefined, onStatus: setStatus,
      });
      setTxHash(res.hash); setStep("done"); props.refresh();
    } catch (e: any) { setError(e?.message ?? "Send failed."); setStatus(""); }
  }
  return (
    <Sheet title="Send test XLM" sub="Public on the explorer." close={props.close}>
      {step === "form" && <>
        <div className="field"><label>Recipient</label>
          <input className="input mono" value={to} onChange={(e) => setTo(e.target.value)} placeholder="G…" />
          {to && !isValidAddress(to) && <small className="field-error">Not a valid Stellar address.</small>}
        </div>
        <div className="field"><label>Amount (XLM)</label>
          <input className="input" value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="10" />
          <small>Balance {fmt(props.balance ?? 0)} · New address needs 1+ XLM.</small>
        </div>
        <div className="field"><label>Memo (optional)</label>
          <input className="input" value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={28} placeholder="What is this for?" />
        </div>
        {props.session.kind === "freighter" && <p className="note-line"><Icon name="shield" />Approve in Varial. Keep it on Testnet.</p>}
        <button className="cta-full" disabled={!valid} onClick={() => setStep("confirm")}>Review send</button>
      </>}
      {step === "confirm" && <>
        <div className="kv"><span>You send</span><b>{fmt(amount)} XLM</b></div>
        <div className="kv"><span>To</span><b className="mono">{shortAddr(to)}</b></div>
        {memo && <div className="kv"><span>Memo</span><b>{memo}</b></div>}
        <div className="kv"><span>Network</span><b>Stellar testnet</b></div>
        {status && <p className="note-line"><Icon name="refresh" />{status}</p>}
        {error && <p className="error-box">{error}</p>}
        <button className="cta-full" onClick={send} disabled={!!status}>{status ? "Sending…" : "Confirm and send"}</button>
        <button className="cta-soft" onClick={() => setStep("form")} disabled={!!status}>Back</button>
      </>}
      {step === "done" && <div className="center">
        <div className="success-ic"><Icon name="check" size={34} /></div>
        <h3 style={{ fontSize: 21, fontWeight: 800 }}>Sent {fmt(amount)} XLM</h3>
        <p className="sheet-sub" style={{ margin: "6px 0 0" }}>Confirmed on testnet.</p>
        <p className="mono small" style={{ marginTop: 8 }}>{txHash}</p>
        <a className="cta-full" href={EXPLORER_TX(txHash)} target="_blank" rel="noreferrer">View transaction</a>
        <button className="cta-soft" onClick={props.close}>Done</button>
      </div>}
    </Sheet>
  );
}

function ReceiveSheet({ session, close, showToast }: {
  session: Session; close: () => void; showToast: (m: string) => void;
}) {
  const link = `${window.location.origin}${window.location.pathname}?pay=${session.publicKey}`;
  return (
    <Sheet title="Receive" sub="Scan or share your link." close={close}>
      <Qr value={link} />
      <div className="handle-big">{shortAddr(session.publicKey)}</div>
      <div className="handle-sub">Stellar testnet</div>
      <p className="addr-box mono" style={{ marginTop: 12 }}>{session.publicKey}</p>
      <div className="btn-row">
        <button className="btn-grad" onClick={() => copyText(session.publicKey, showToast, "Address")}><Icon name="copy" size={17} />Copy address</button>
        <button className="btn-soft" onClick={() => copyText(link, showToast, "Payment link")}>Copy link</button>
      </div>
    </Sheet>
  );
}

type DappTarget = { name: string; url: string; embed: boolean };
function isSelfUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.origin === window.location.origin || u.hostname === "shielded-stellar.vercel.app";
  } catch { return false; }
}
function DiscoverSheet({ close }: { close: () => void }) {
  const [target, setTarget] = useState<DappTarget | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [urlText, setUrlText] = useState("");
  const [urlError, setUrlError] = useState("");
  const [recents, setRecents] = useState<DappTarget[]>(() =>
    load<DappTarget[]>(LS_RECENT_DAPPS, []).filter((r) => !isSelfUrl(r.url)));
  const [selfHit, setSelfHit] = useState(false);
  const [frameLoading, setFrameLoading] = useState(false);

  function open(raw: DappTarget) {
    if (isSelfUrl(raw.url)) { setSelfHit(true); setTarget(null); return; }
    /* Known blocked hosts (e.g. Stellar Lab) stay opens-external even
       when pasted in the URL bar or saved in old recents. */
    let host = "";
    try { host = new URL(raw.url).hostname; } catch { /* keep as-is */ }
    const blocked = BROWSE.some((b) => !b.embed && (() => { try { return new URL(b.url).hostname === host; } catch { return false; } })());
    const t = blocked ? { ...raw, embed: false } : raw;
    setSelfHit(false);
    setTarget(t); setReloadKey(0); setFrameLoading(true);
    const next = [t, ...recents.filter((r) => r.url !== t.url)].slice(0, 6);
    setRecents(next); save(LS_RECENT_DAPPS, next);
  }
  function openCustom() {
    const raw = urlText.trim();
    if (!raw) return;
    let u: URL;
    try { u = new URL(raw.includes("://") ? raw : `https://${raw}`); }
    catch { setUrlError("Not a valid URL."); return; }
    if (u.protocol !== "https:") { setUrlError("HTTPS links only."); return; }
    setUrlError("");
    open({ name: u.hostname, url: u.toString(), embed: true });
  }
  const domain = target ? (() => { try { return new URL(target.url).hostname; } catch { return target.url; } })() : "";

  if (target) return (
    <div className="dapp-view" role="dialog" aria-modal="true" aria-label={`dApp browser: ${target.name}`}>
      <div className="dapp-bar">
        <button className="x-btn" onClick={() => setTarget(null)} aria-label="Back to Browse"><Icon name="back" size={17} /></button>
        <div className="dapp-title"><b>{target.name}</b><span>{domain}</span></div>
        <button className="x-btn" onClick={() => { setFrameLoading(true); setReloadKey((k) => k + 1); }} aria-label="Reload"><Icon name="refresh" size={16} /></button>
        <a className="x-btn" href={target.url} target="_blank" rel="noreferrer" aria-label="Open external"><Icon name="arrow" size={16} /></a>
        <button className="x-btn" onClick={close} aria-label="Close browser"><Icon name="x" size={17} /></button>
      </div>
      <p className="dapp-warn"><Icon name="shield" size={14} />External site · check domain before connecting wallet. No wallet is injected here.</p>
      {target.embed ? <>
        <div className="dapp-frame-wrap">
          {frameLoading && (
            <div className="dapp-loading" role="status"><span className="spinner" />Loading…</div>
          )}
          <iframe key={reloadKey} className="dapp-frame" src={target.url} title={target.name}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
            referrerPolicy="no-referrer" onLoad={() => setFrameLoading(false)} />
        </div>
        <p className="dapp-blank">Blank page? This site may block in-app view.{" "}
          <a href={target.url} target="_blank" rel="noreferrer">Open external</a></p>
      </> : (
        <div className="dapp-blocked">
          <div className="success-ic"><Icon name="globe" size={30} /></div>
          <h3>This site blocks in-app view</h3>
          <p>{domain} does not allow embedding.</p>
          <a className="cta-full" href={target.url} target="_blank" rel="noreferrer">Open external</a>
          <button className="cta-soft" onClick={() => setTarget(null)}>Back to Browse</button>
        </div>
      )}
    </div>
  );

  return (
    <Sheet title="dApp Browser" sub="Explore Stellar inside Shielded." close={close}>
      {selfHit && (
        <div className="dapp-self" role="status">
          <b>You're already in Shielded</b>
          <span>Pick a project below, or paste another link.</span>
          <button className="quick-chip" onClick={() => setSelfHit(false)}>Got it</button>
        </div>
      )}
      <div className="dapp-urlbar">
        <input className="input" value={urlText} onChange={(e) => setUrlText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") openCustom(); }}
          placeholder="Paste an https link…" inputMode="url" autoCapitalize="off" />
        <button className="btn-grad dapp-go" onClick={openCustom}>Open</button>
      </div>
      {urlError && <small className="field-error">{urlError}</small>}
      <p className="note-line"><Icon name="shield" />External site · check domain before connecting wallet.</p>
      {recents.length > 0 && <>
        <div className="list-head" style={{ margin: "16px 4px 6px" }}><h2>Recent</h2></div>
        <div className="dapp-recents">
          {recents.map((r) => (
            <button className="quick-chip" key={r.url} onClick={() => open(r)}>{r.name}</button>
          ))}
        </div>
      </>}
      {[...new Set(BROWSE.map((b) => b.group))].map((g) => (
        <div key={g}>
          <div className="list-head" style={{ margin: "16px 4px 6px" }}><h2>{g}</h2></div>
          <div className="list-card">
            {BROWSE.filter((b) => b.group === g).map((b) => (
              <button className="row-btn" key={b.name} onClick={() => open(b)}>
                <span className="act-ic"><Icon name="globe" size={17} /></span>
                <span><b>{b.name}</b><span>{b.sub}{b.embed ? "" : " · opens external"}</span></span>
                <span className="end"><Icon name="chev" size={17} /></span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </Sheet>
  );
}

function ProfileSheet({ session, close, signOut, showToast }: {
  session: Session; close: () => void; signOut: () => void; showToast: (m: string) => void;
}) {
  return (
    <Sheet title="Profile" sub={session.kind === "testnet" ? "Testnet account" : "Varial · testnet"} close={close}>
      <p className="addr-box mono">{session.publicKey}</p>
      <p className="note-line"><Icon name="shield" />
        {session.kind === "testnet"
          ? "Secret stays in this browser. Never send real funds here."
          : "Signing out only disconnects this app."}
      </p>
      <div className="btn-row">
        <button className="btn-grad" onClick={() => copyText(session.publicKey, showToast, "Address")}>Copy address</button>
        <a className="btn-soft" href={EXPLORER_ACCOUNT(session.publicKey)} target="_blank" rel="noreferrer">Explorer</a>
      </div>
      <button className="cta-soft" onClick={signOut}>{session.kind === "testnet" ? "Sign out and reset" : "Disconnect"}</button>
    </Sheet>
  );
}

function GetPaid(props: {
  active: boolean; session: Session; activity: ActivityItem[]; showToast: (m: string) => void;
}) {
  const [invoices, setInvoices] = useState<Invoice[]>(() => load(LS_INVOICES, []));
  const [title, setTitle] = useState("");
  const [amount, setAmount] = useState("");
  const addr = props.session.publicKey;
  const baseLink = `${window.location.origin}${window.location.pathname}?pay=${addr}`;
  const incoming = props.activity.filter((a) => a.incoming);

  function createInvoice() {
    if (!title.trim() || !(Number(amount) > 0)) return;
    const inv: Invoice = {
      id: String(Date.now()), title: title.trim(), amount: String(Number(amount)),
      memo: title.trim().slice(0, 28), createdAt: new Date().toISOString(),
    };
    const next = [inv, ...invoices];
    setInvoices(next); save(LS_INVOICES, next); setTitle(""); setAmount("");
    props.showToast("Invoice link created");
  }
  const invLink = (inv: Invoice) => `${baseLink}&amount=${inv.amount}&memo=${encodeURIComponent(inv.memo)}`;

  return (
    <div className={props.active ? "panel active" : "panel"} data-panel="getpaid">
      <div className="sub-head"><div><h2>Get Paid</h2><p>Share your QR or link.</p></div></div>
      <div className="d-wrap w-gp-main"><div className="card">
        <Qr value={baseLink} />
        <div className="handle-big">{shortAddr(addr)}</div>
        <div className="handle-sub">Stellar testnet</div>
        <div className="btn-row">
          <button className="btn-grad" onClick={() => copyText(baseLink, props.showToast, "Payment link")}>
            <Icon name="copy" size={17} />Copy link</button>
          <button className="btn-soft" onClick={() => copyText(addr, props.showToast, "Address")}>Copy address</button>
        </div>
      </div></div>
      <div className="d-wrap w-gp-side">
        <div className="card">
          <h3>New invoice</h3>
          <div className="field"><label>For</label>
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Clip pack, week 1" /></div>
          <div className="field"><label>Amount (XLM)</label>
            <input className="input" value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="25" /></div>
          <button className="cta-full" onClick={createInvoice} disabled={!title.trim() || !(Number(amount) > 0)}>
            Create invoice link</button>
        </div>
        <div className="list-head"><h2>Invoices</h2></div>
        <div className="activity">
          {invoices.length === 0 ? <div className="empty">No invoices yet.</div> : invoices.map((inv) => (
            <div className="act-row" key={inv.id}>
              <span className="act-ic"><Icon name="doc" size={17} /></span>
              <span className="act-main"><b>{inv.title}</b>
                <span>{fmt(inv.amount)} XLM · {new Date(inv.createdAt).toLocaleDateString()}</span></span>
              <button className="quick-chip" onClick={() => copyText(invLink(inv), props.showToast, "Link")}>Copy</button>
              <button className="x-btn" aria-label="Delete invoice" onClick={() => {
                const next = invoices.filter((x) => x.id !== inv.id);
                setInvoices(next); save(LS_INVOICES, next);
              }}><Icon name="x" size={15} /></button>
            </div>
          ))}
        </div>
        <div className="list-head"><h2>Recent incoming</h2></div>
        <div className="activity"><ActivityRows items={incoming} /></div>
      </div>
    </div>
  );
}

function Payouts(props: {
  active: boolean; session: Session; balance: string | null;
  showToast: (m: string) => void; refresh: () => void;
}) {
  const [pools, setPools] = useState<Pool[]>(() => load(LS_POOLS, []));
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [total, setTotal] = useState("50");
  const [recipients, setRecipients] = useState<Recipient[]>([
    { name: "", address: "", pct: 50 }, { name: "", address: "", pct: 30 }, { name: "", address: "", pct: 20 },
  ]);
  const [running, setRunning] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ pool: Pool; hash: string; ledger?: number; hide: boolean } | null>(null);

  const pctSum = recipients.reduce((s, r) => s + (Number(r.pct) || 0), 0);
  const formValid = name.trim().length > 0 && Number(total) > 0 && pctSum === 100 &&
    recipients.every((r) => isValidAddress(r.address));

  function persist(next: Pool[]) { setPools(next); save(LS_POOLS, next); }
  function createPool() {
    if (!formValid) return;
    const pool: Pool = {
      id: String(Date.now()), name: name.trim(), total: String(Number(total)),
      recipients: recipients.map((r) => ({
        ...r, address: r.address.trim(), name: r.name.trim() || shortAddr(r.address),
      })),
    };
    persist([pool, ...pools]); setCreating(false); setName("");
    props.showToast("Pool saved");
  }
  async function runPool(pool: Pool) {
    if (props.balance !== null && Number(pool.total) > Number(props.balance)) {
      setError(`Needs ${fmt(pool.total)} XLM. Balance is ${fmt(props.balance)}.`); return;
    }
    setRunning(pool.id); setError(""); setStatus("Building one transaction…");
    try {
      const legs = pool.recipients.map((r) => ({
        destination: r.address,
        amount: ((Number(pool.total) * r.pct) / 100).toFixed(7).replace(/0+$/, "").replace(/\.$/, ""),
      }));
      const res = await submitPayments({
        secret: props.session.secret,
        freighterAddress: props.session.kind === "freighter" ? props.session.publicKey : undefined,
        legs, memo: pool.name.slice(0, 28), onStatus: setStatus,
      });
      persist(pools.map((p) => (p.id === pool.id ? { ...p, lastTx: res.hash } : p)));
      setDone({ pool, hash: res.hash, ledger: res.ledger, hide: false });
      props.refresh();
    } catch (e: any) { setError(e?.message ?? "Payout failed. No funds moved."); }
    finally { setRunning(""); setStatus(""); }
  }
  const setRec = (i: number, patch: Partial<Recipient>) =>
    setRecipients(recipients.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  return (
    <div className={props.active ? "panel active" : "panel"} data-panel="payouts">
      <div className="sub-head">
        <div><h2>Payouts</h2><p>Pay the whole team in one transaction.</p></div>
        <button className="quick-chip head-btn" onClick={() => setCreating(!creating)}>
          {creating ? "Close" : "+ New pool"}</button>
      </div>
      {error && <p className="error-box" style={{ margin: "12px 16px 0" }}>{error}</p>}
      {status && <p className="status-line">{status}</p>}

      <div className="d-wrap w-pay-main">
        {pools.length === 0 && !creating && (
          <div className="card center">
            <h3>No pools yet</h3>
            <p className="muted small" style={{ marginTop: 4 }}>Set splits once. Pay everyone in one tap.</p>
            <button className="cta-full" onClick={() => setCreating(true)}>Create your first pool</button>
          </div>
        )}
        {pools.map((pool) => (
          <div className="pool" key={pool.id}>
            <span className="pool-top">
              <span className="act-ic"><Icon name="users" size={17} /></span>
              <span><b>{pool.name}</b><br /><span className="p-sub">{pool.recipients.length} people</span></span>
              <span className="p-amt"><b>{fmt(pool.total)} XLM</b><br /><span className="p-sub">pool</span></span>
            </span>
            <span className="bar">
              {pool.recipients.map((r, i) => (
                <i key={i} style={{ width: `${r.pct}%`, opacity: 1 - i * 0.18 }} />
              ))}
            </span>
            <span className="pool-meta">
              <span>{pool.recipients.map((r) => `${r.name} ${r.pct}%`).join(" · ")}</span>
              {pool.lastTx && <a href={EXPLORER_TX(pool.lastTx)} target="_blank" rel="noreferrer">Last tx</a>}
            </span>
            <div className="pool-actions">
              <button className="btn-grad" disabled={running === pool.id} onClick={() => runPool(pool)}>
                <Icon name="send" size={17} />{running === pool.id ? "Paying…" : `Run payout · ${fmt(pool.total)} XLM`}
              </button>
              <button className="link-btn" onClick={() => persist(pools.filter((p) => p.id !== pool.id))}>Delete pool</button>
            </div>
          </div>
        ))}
      </div>

      <div className="d-wrap w-pay-side">
        {creating ? (
          <div className="card">
            <h3>New pool</h3>
            <div className="field"><label>Pool name</label>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Clip team, week 1" /></div>
            <div className="field"><label>Total (XLM)</label>
              <input className="input" value={total} onChange={(e) => setTotal(e.target.value)} inputMode="decimal" />
              <small>Balance {fmt(props.balance ?? 0)} test XLM</small></div>
            {recipients.map((r, i) => (
              <div className="recipient-row" key={i}>
                <input className="input" placeholder="Name" value={r.name}
                  onChange={(e) => setRec(i, { name: e.target.value })} />
                <span className="pct-box">
                  <input type="number" min={1} max={100} value={r.pct}
                    onChange={(e) => setRec(i, { pct: Number(e.target.value) })} /><span>%</span>
                </span>
                <span className="muted small">{fmt((Number(total) * (r.pct || 0)) / 100)}</span>
                {recipients.length > 1
                  ? <button className="x-btn" aria-label="Remove recipient"
                      onClick={() => setRecipients(recipients.filter((_, j) => j !== i))}><Icon name="x" size={15} /></button>
                  : <span />}
                <input className="input mono addr-in" placeholder="Stellar address (G…)" value={r.address}
                  onChange={(e) => setRec(i, { address: e.target.value })} />
              </div>
            ))}
            <div className="row-between">
              <button className="quick-chip" onClick={() => setRecipients([...recipients, { name: "", address: "", pct: 0 }])}>
                + Add person</button>
              <span className={pctSum === 100 ? "muted small" : "small"} style={pctSum === 100 ? undefined : { color: "var(--down)", fontWeight: 800 }}>
                Splits {pctSum}%{pctSum !== 100 ? " · must be 100%" : ""}</span>
            </div>
            <p className="note-line"><Icon name="shield" />New address needs a 1+ XLM split to activate.</p>
            <button className="cta-full" disabled={!formValid} onClick={createPool}>Save pool</button>
          </div>
        ) : (
          <>
            <div className="card">
              <h3>How it works</h3>
              <div className="kv"><span>One transaction</span><b>All or nothing</b></div>
              <div className="kv"><span>New addresses</span><b>Activated in same tx</b></div>
              <div className="kv"><span>Public record</span><b>Amounts visible</b></div>
            </div>
            <div className="desk-only desk-card">
              <b className="desk-card-title">Your pools</b>
              <div className="kv"><span>Pools</span><b>{pools.length}</b></div>
              <div className="kv"><span>People</span><b>{pools.reduce((s, p) => s + p.recipients.length, 0)}</b></div>
              <div className="kv"><span>Balance</span><b>{fmt(props.balance ?? 0)} XLM</b></div>
            </div>
          </>
        )}
      </div>

      {done && (
        <Sheet title="Payout complete" close={() => setDone(null)}>
          <div className="share-card">
            <span className="sc-small">SHIELDED PAYOUT</span>
            <h4>{done.pool.name}</h4>
            <div className="sc-amt">{done.hide ? "Team paid ✓" : `${fmt(done.pool.total)} XLM paid`}</div>
            <p>{done.pool.recipients.length} people · one transaction{done.ledger ? ` · ledger ${done.ledger}` : ""}</p>
            <p className="mono">{done.hash}</p>
          </div>
          <div className="toggle-row">
            <span><b>Hide amount</b><p>On the share card only</p></span>
            <Switch on={done.hide} label="Hide amount" toggle={() => setDone({ ...done, hide: !done.hide })} />
          </div>
          <a className="cta-full" href={EXPLORER_TX(done.hash)} target="_blank" rel="noreferrer">View transaction</a>
          <button className="cta-soft" onClick={() => copyText(
            done.hide
              ? `Team paid with Shielded on Stellar. Proof: ${EXPLORER_TX(done.hash)}`
              : `${fmt(done.pool.total)} XLM paid to ${done.pool.recipients.length} people in one transaction with Shielded on Stellar. Proof: ${EXPLORER_TX(done.hash)}`,
            props.showToast, "Share text")}>Copy share text</button>
        </Sheet>
      )}
    </div>
  );
}

function Swap(props: { active: boolean; balances: AssetBalance[]; showToast: (m: string) => void }) {
  const [from, setFrom] = useState<"XLM" | "USDC">("XLM");
  const [amount, setAmount] = useState("100");
  const [quote, setQuote] = useState<{ receive: string; rate: string } | null>(null);
  const [quoteState, setQuoteState] = useState<"idle" | "loading" | "none">("idle");
  const [spun, setSpun] = useState(false);
  const to = from === "XLM" ? "USDC" : "XLM";
  const balOf = (code: string) => props.balances.find((b) => b.code === code)?.balance;

  useEffect(() => {
    if (!props.active) return;
    setQuoteState("loading");
    const t = window.setTimeout(async () => {
      try {
        const q = await quoteSwap(from, amount);
        setQuote(q); setQuoteState(q ? "idle" : "none");
      } catch { setQuote(null); setQuoteState("none"); }
    }, 450);
    return () => window.clearTimeout(t);
  }, [from, amount, props.active]);

  const badge = (code: string) => code === "XLM"
    ? <span className="coin-badge" style={{ background: "#0f0f0f", color: "#fdda24" }}>*</span>
    : <span className="coin-badge" style={{ background: "#2775ca" }}>$</span>;

  return (
    <div className={props.active ? "panel active" : "panel"} data-panel="swap">
      <div className="sub-head"><div><h2>Swap</h2><p>Live testnet quote.</p></div></div>
      <div className="d-wrap w-swap-main">
        <div className="swap-spacer" style={{ height: 14 }} />
        <div className="swap-box">
          <label>You pay</label>
          <div className="swap-line">
            <div style={{ flex: 1, minWidth: 0 }}>
              <input className="swap-amt" value={amount} inputMode="decimal" aria-label="Amount to swap"
                onChange={(e) => setAmount(e.target.value)} />
              <div className="swap-usd">Balance {balOf(from) ? fmt(balOf(from)!) : "0.00"} {from}{from === "USDC" && !balOf("USDC") ? " · not held" : ""}</div>
            </div>
            <span className="token-chip">{badge(from)}{from}</span>
          </div>
        </div>
        <div className="flip-wrap">
          <button className={spun ? "flip spun" : "flip"} aria-label="Flip tokens"
            onClick={() => { setFrom(to); setSpun(!spun); }}><Icon name="flip" size={17} /></button>
        </div>
        <div className="swap-box">
          <label>You receive</label>
          <div className="swap-line">
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="swap-amt">{quoteState === "loading" ? "…" : quote ? fmt(quote.receive, 4) : "—"}</div>
              <div className="swap-usd">
                {quoteState === "none" ? "No testnet path for this amount"
                  : quote ? `Rate 1 ${from} = ${fmt(quote.rate, 4)} ${to}` : "Horizon path quote"}
              </div>
            </div>
            <span className="token-chip">{badge(to)}{to}</span>
          </div>
        </div>
        <p className="swap-note"><Icon name="shield" size={15} />Quote only · testnet liquidity, not a real price</p>
        <button className="cta-full" disabled>Swap execution not live yet</button>
      </div>
      <div className="d-wrap w-swap-side">
        <div className="earn">
          <b>Private swap</b>
          <p>Planned with Stellar Private Payments.</p>
          <div className="apy">Next <span>not live yet</span></div>
        </div>
        <div className="desk-only desk-card">
          <b className="desk-card-title">Quote</b>
          <div className="kv"><span>Pair</span><b>{from} → {to}</b></div>
          <div className="kv"><span>Rate</span><b>{quote ? `1 ${from} = ${fmt(quote.rate, 4)} ${to}` : "—"}</b></div>
          <div className="kv"><span>Source</span><b>Horizon testnet</b></div>
          <div className="kv"><span>Execution</span><b>Not live yet</b></div>
        </div>
      </div>
    </div>
  );
}

function Shield(props: { active: boolean; activity: ActivityItem[]; showToast: (m: string) => void }) {
  const [freshAddr, setFreshAddr] = useState(true);
  const [splitTiming, setSplitTiming] = useState(false);
  const [receipt, setReceipt] = useState<ActivityItem | null>(null);
  const [hideAmt, setHideAmt] = useState(false);

  const checks = useMemo(() => {
    const sent = props.activity.filter((a) => !a.incoming);
    const uniq = new Set(sent.map((a) => a.to)).size;
    return [
      { label: "Classic payments are public", ok: true, note: "Amounts show on the explorer." },
      { label: "Exact splits, one transaction", ok: sent.length > 0, note: sent.length ? "No partial payouts." : "Run a payout pool." },
      { label: "Spread across addresses", ok: uniq >= 2, note: uniq >= 2 ? `${uniq} recipient addresses.` : "One address links activity." },
      { label: "History visible to you", ok: props.activity.length > 0, note: props.activity.length ? `${props.activity.length} payments loaded.` : "No payments yet." },
      { label: "Fresh address habit", ok: freshAddr, note: "Ask for fresh addresses." },
      { label: "Split timing", ok: splitTiming, note: "Break up large payouts." },
    ];
  }, [props.activity, freshAddr, splitTiming]);
  const score = Math.round((checks.filter((c) => c.ok).length / checks.length) * 100);
  const circ = 402;

  return (
    <div className={props.active ? "panel active" : "panel"} data-panel="shield">
      <div className="sub-head"><div><h2>Shield</h2><p>Hygiene today. Private pool next.</p></div></div>
      <div className="d-wrap w-shield-main"><div className="card">
        <div className="ring-wrap">
          <div className="ring">
            <svg width="148" height="148" viewBox="0 0 148 148">
              <circle className="track" cx="74" cy="74" r="64" fill="none" strokeWidth="12" />
              <circle className="prog" cx="74" cy="74" r="64" fill="none" strokeWidth="12"
                strokeDasharray={circ} strokeDashoffset={circ - (circ * score) / 100} />
            </svg>
            <div className="ring-num"><b>{score}</b><span>HYGIENE SCORE</span></div>
          </div>
        </div>
        {checks.map((c) => (
          <div className="check-row" key={c.label}>
            <span className={c.ok ? "check-ic" : "check-ic off"}><Icon name="check" size={14} /></span>
            <div><b>{c.label}</b><p>{c.note}</p></div>
          </div>
        ))}
      </div></div>
      <div className="d-wrap w-shield-side">
        <div className="card">
          <div className="toggle-row">
            <span><b>Fresh addresses</b><p>For big payouts</p></span>
            <Switch on={freshAddr} label="Fresh addresses" toggle={() => setFreshAddr(!freshAddr)} />
          </div>
          <div className="toggle-row">
            <span><b>Split timing</b><p>Exit in smaller pieces</p></span>
            <Switch on={splitTiming} label="Split timing" toggle={() => setSplitTiming(!splitTiming)} />
          </div>
        </div>
        <div className="card roadmap">
          <h3>Roadmap</h3>
          <div className="kv"><span>Today</span><b>Pools · links · receipts</b></div>
          <div className="kv"><span>Next</span><b>Private Payments pool</b></div>
          <div className="kv"><span>Later</span><b>Confidential Tokens</b></div>
          <p className="note-line"><Icon name="shield" />Nothing is called private until proven on chain.</p>
        </div>
        <div className="card roadmap">
          <h3>Selective receipts</h3>
          {props.activity.length === 0
            ? <p className="muted small" style={{ marginTop: 6 }}>No activity yet.</p>
            : props.activity.slice(0, 6).map((a) => (
              <div className="act-row" key={a.id} style={{ padding: "11px 0" }}>
                <span className="act-ic"><Icon name={a.incoming ? "receive" : "send"} size={17} /></span>
                <span className="act-main"><b>{a.incoming ? "Received" : "Sent"} {fmt(a.amount ?? 0)} {a.asset}</b>
                  <span>{new Date(a.createdAt).toLocaleDateString()}</span></span>
                <button className="quick-chip" onClick={() => setReceipt(a)}>Receipt</button>
              </div>
            ))}
        </div>
      </div>

      {receipt && (
        <Sheet title="Receipt" close={() => setReceipt(null)}>
          <div className="share-card">
            <span className="sc-small">SHIELDED RECEIPT</span>
            <h4>{receipt.incoming ? "Payment received" : "Payment sent"}</h4>
            <div className="sc-amt">{hideAmt ? "Amount hidden" : `${fmt(receipt.amount ?? 0)} ${receipt.asset}`}</div>
            <p>{new Date(receipt.createdAt).toLocaleString()}</p>
            <p className="mono">{receipt.txHash.slice(0, 16)}…</p>
          </div>
          <div className="toggle-row">
            <span><b>Hide amount</b><p>Card only. Explorer stays public.</p></span>
            <Switch on={hideAmt} label="Hide amount" toggle={() => setHideAmt(!hideAmt)} />
          </div>
          <button className="cta-full" onClick={() => copyText(
            hideAmt
              ? `Payment proof from Shielded on Stellar testnet: ${EXPLORER_TX(receipt.txHash)}`
              : `${receipt.incoming ? "Received" : "Sent"} ${fmt(receipt.amount ?? 0)} ${receipt.asset} on Stellar testnet. Proof: ${EXPLORER_TX(receipt.txHash)}`,
            props.showToast, "Receipt text")}>Copy receipt text</button>
        </Sheet>
      )}
    </div>
  );
}
