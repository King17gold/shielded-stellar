import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import {
  EXPLORER_ACCOUNT,
  EXPLORER_TX,
  connectFreighter,
  createDemoKeypair,
  fundWithFriendbot,
  isValidAddress,
  loadActivity,
  loadBalance,
  shortAddr,
  submitPayments,
  type ActivityItem,
} from "./lib/stellar";

/* Shielded on Stellar. Testnet build for Stellar Hacks: Full Orbit.
   Honest privacy note: classic Stellar payments are public. This app does
   atomic payout splits, payment links and selective receipts today, and
   tracks Stellar Private Payments as the private pool roadmap. */

type Page = "home" | "getpaid" | "payouts" | "shield";
type Session = { publicKey: string; secret?: string; kind: "demo" | "freighter" };
type Recipient = { name: string; address: string; pct: number };
type Pool = { id: string; name: string; total: string; recipients: Recipient[]; lastTx?: string };
type Invoice = { id: string; title: string; amount: string; memo: string; createdAt: string };

const PROVEN_TX = "d38be98cc42b5be8177fdd73cbac845e3bbeb57bdc775e654c655c7b60b759f0";
const LS_SESSION = "shielded-stellar-session";
const LS_POOLS = "shielded-stellar-pools";
const LS_INVOICES = "shielded-stellar-invoices";

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function save(key: string, value: unknown) {
  localStorage.setItem(key, JSON.stringify(value));
}
function fmt(n: string | number, dp = 2): string {
  const v = Number(n);
  if (!isFinite(v)) return "0.00";
  return v.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
}

function Qr({ value, size = 180 }: { value: string; size?: number }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    QRCode.toDataURL(value, { width: size * 2, margin: 1, color: { dark: "#0f0f0f", light: "#ffffff" } })
      .then(setSrc)
      .catch(() => setSrc(""));
  }, [value, size]);
  return src ? (
    <img className="qr" src={src} width={size} height={size} alt="Payment QR code" />
  ) : (
    <div className="qr qr-empty" style={{ width: size, height: size }}>QR</div>
  );
}

function Logo() {
  return (
    <span className="logo">
      <span className="logo-mark" aria-hidden>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none">
          <path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" fill="#0f0f0f" />
          <path d="M9 12l2 2 4-4" stroke="#fdda24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
      Shielded
    </span>
  );
}

const NAV: { id: Page; label: string; icon: string }[] = [
  { id: "home", label: "Home", icon: "M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1v-9z" },
  { id: "getpaid", label: "Get Paid", icon: "M12 3v12m0 0l-4-4m4 4l4-4M4 19h16" },
  { id: "payouts", label: "Payouts", icon: "M4 7h13M13 3l4 4-4 4M20 17H7m4-4l-4 4 4 4" },
  { id: "shield", label: "Shield", icon: "M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" },
];

export default function App() {
  const [view, setView] = useState<"landing" | "signin" | "app">("landing");
  const [page, setPage] = useState<Page>("home");
  const [session, setSession] = useState<Session | null>(() => load<Session | null>(LS_SESSION, null));
  const [balance, setBalance] = useState<string | null>(null);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState("");
  const [sheet, setSheet] = useState<null | "send" | "receive">(null);
  const [sendPrefill, setSendPrefill] = useState({ to: "", amount: "", memo: "" });
  const [hideBalance, setHideBalance] = useState(false);

  const toastTimer = useRef<number>(0);
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 3400);
  }, []);

  // Payment link: ?pay=ADDRESS&amount=10&memo=Invoice
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const pay = params.get("pay");
    if (pay && isValidAddress(pay)) {
      setSendPrefill({
        to: pay,
        amount: params.get("amount") ?? "",
        memo: params.get("memo") ?? "",
      });
      setView(session ? "app" : "signin");
      if (session) setSheet("send");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refresh = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const [bal, act] = await Promise.all([
        loadBalance(session.publicKey),
        loadActivity(session.publicKey),
      ]);
      setBalance(bal);
      setActivity(act);
    } catch {
      setBalance(null);
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    if (view === "app") refresh();
  }, [view, refresh]);

  function enterApp(s: Session) {
    setSession(s);
    save(LS_SESSION, s);
    setView("app");
    setPage("home");
    const params = new URLSearchParams(window.location.search);
    if (params.get("pay")) setSheet("send");
  }

  function signOut() {
    setSession(null);
    localStorage.removeItem(LS_SESSION);
    setBalance(null);
    setActivity([]);
    setView("landing");
  }

  if (view === "landing") {
    return (
      <div className="landing">
        <header className="landing-nav">
          <Logo />
          <span className="testnet-pill">Stellar Testnet</span>
          <button className="btn btn-dark btn-sm" onClick={() => setView(session ? "app" : "signin")}>
            Open App
          </button>
        </header>
        <section className="hero">
          <div className="hero-copy">
            <p className="eyebrow">Payouts for creators and teams</p>
            <h1>Pay your whole team in one tap. Keep your business yours.</h1>
            <p className="hero-sub">
              Shielded runs payout pools on Stellar. One transaction pays every
              clipper, editor and mod their exact split. Fast, cheap, and built
              for private payments as Stellar Private Payments opens up.
            </p>
            <div className="hero-cta">
              <button className="btn btn-yellow btn-lg" onClick={() => setView(session ? "app" : "signin")}>
                Open App
              </button>
              <a className="btn btn-ghost btn-lg" href="#how">How it works</a>
            </div>
            <p className="hero-note">Live on Stellar testnet. Test XLM only, no real money.</p>
            <p className="hero-note">
              Proven on testnet: one transaction paid 25 / 15 / 10 XLM to 3 people.{" "}
              <a href={EXPLORER_TX(PROVEN_TX)} target="_blank" rel="noreferrer">See the transaction</a>
            </p>
          </div>
          <div className="hero-card" aria-hidden>
            <div className="hero-card-top">
              <span>Payout pool</span>
              <span className="chip chip-dark">1 transaction</span>
            </div>
            <div className="hero-amount">50.00 <small>XLM</small></div>
            <div className="hero-rows">
              <div><span>Clipper A</span><b>25.00</b></div>
              <div><span>Editor B</span><b>15.00</b></div>
              <div><span>Mod C</span><b>10.00</b></div>
            </div>
            <div className="hero-bar"><span style={{ width: "100%" }} /></div>
            <p className="hero-card-note">Everyone paid at once, or nobody is. No half paid team.</p>
          </div>
        </section>
        <section className="features" id="how">
          {[
            ["Atomic payout pools", "Set splits once. Run the pool and Stellar pays everyone in a single transaction."],
            ["Get paid by link and QR", "Send an invoice link or QR. The payer lands straight on a ready to pay screen."],
            ["Selective receipts", "Share proof of a payout with only the people who need to see it."],
            ["Private by roadmap", "Classic Stellar payments are public, and we say so. The Shield page tracks the private pool path honestly."],
          ].map(([title, body]) => (
            <article className="feature-card" key={title}>
              <h3>{title}</h3>
              <p>{body}</p>
            </article>
          ))}
        </section>
        <footer className="landing-foot">
          <Logo />
          <p>Built for Stellar Hacks: Full Orbit. Testnet build, December 2026.</p>
        </footer>
        {toast && <div className="toast">{toast}</div>}
      </div>
    );
  }

  if (view === "signin") {
    return (
      <SignIn
        onEnter={enterApp}
        onBack={() => setView("landing")}
        showToast={showToast}
      />
    );
  }

  return (
    <div className="shell">
      <aside className="sidebar">
        <Logo />
        <span className="testnet-pill">Stellar Testnet</span>
        <nav className="side-nav">
          {NAV.map((n) => (
            <button key={n.id} className={page === n.id ? "nav-item active" : "nav-item"} onClick={() => setPage(n.id)}>
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={n.icon} /></svg>
              {n.label}
            </button>
          ))}
        </nav>
        <div className="side-account">
          <p className="muted small">Signed in as</p>
          <p className="mono small">{session ? shortAddr(session.publicKey) : ""}</p>
          <button className="link-btn" onClick={signOut}>Sign out</button>
        </div>
      </aside>

      <main className="main">
        <header className="app-head">
          <div className="mobile-only"><Logo /></div>
          <span className="testnet-pill">Testnet · test XLM</span>
          <button className="icon-btn" onClick={refresh} aria-label="Refresh balance" title="Refresh">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 3v4h-4" /></svg>
          </button>
        </header>

        {page === "home" && session && (
          <Home
            session={session}
            balance={balance}
            activity={activity}
            loading={loading}
            hideBalance={hideBalance}
            toggleHide={() => setHideBalance(!hideBalance)}
            onSend={() => setSheet("send")}
            onReceive={() => setSheet("receive")}
            goPayouts={() => setPage("payouts")}
            goGetPaid={() => setPage("getpaid")}
            goShield={() => setPage("shield")}
            signOut={signOut}
            showToast={showToast}
          />
        )}
        {page === "getpaid" && session && (
          <GetPaid session={session} showToast={showToast} activity={activity} />
        )}
        {page === "payouts" && session && (
          <Payouts session={session} balance={balance} showToast={showToast} refresh={refresh} />
        )}
        {page === "shield" && session && (
          <Shield session={session} activity={activity} showToast={showToast} />
        )}
      </main>

      <nav className="bottom-nav">
        <span
          className="nav-pill"
          aria-hidden
          style={{ transform: `translateX(${NAV.findIndex((n) => n.id === page) * 100}%)` }}
        />
        {NAV.map((n) => (
          <button key={n.id} className={page === n.id ? "bottom-item active" : "bottom-item"} onClick={() => setPage(n.id)}>
            <span className="bottom-icon">
              <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={n.icon} /></svg>
            </span>
            {n.label}
          </button>
        ))}
      </nav>

      {sheet === "send" && session && (
        <SendSheet
          session={session}
          prefill={sendPrefill}
          balance={balance}
          close={() => setSheet(null)}
          showToast={showToast}
          refresh={refresh}
        />
      )}
      {sheet === "receive" && session && (
        <ReceiveSheet session={session} close={() => setSheet(null)} showToast={showToast} />
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

function SignIn({
  onEnter,
  onBack,
  showToast,
}: {
  onEnter: (s: Session) => void;
  onBack: () => void;
  showToast: (m: string) => void;
}) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  async function demo() {
    setBusy("demo");
    setError("");
    try {
      const existing = load<Session | null>(LS_SESSION, null);
      if (existing?.secret) {
        onEnter(existing);
        return;
      }
      const kp = createDemoKeypair();
      showToast("Creating your testnet account...");
      await fundWithFriendbot(kp.publicKey);
      onEnter({ publicKey: kp.publicKey, secret: kp.secret, kind: "demo" });
    } catch (e: any) {
      setError(e?.message ?? "Could not create the demo account. Try again.");
    } finally {
      setBusy("");
    }
  }

  async function freighter() {
    setBusy("freighter");
    setError("");
    try {
      const address = await connectFreighter();
      onEnter({ publicKey: address, kind: "freighter" });
      showToast("Wallet connected on Stellar testnet.");
    } catch (e: any) {
      setError(e?.message ?? "Wallet connect failed.");
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="signin-wrap">
      <div className="signin-card">
        <button className="link-btn" onClick={onBack}>← Back</button>
        <Logo />
        <h2>Welcome to Shielded</h2>
        <p className="muted">
          This build runs on <b>Stellar testnet</b>. Balances are test XLM with
          no real value. Pick how to enter.
        </p>
        <button className="btn btn-yellow btn-block btn-lg" onClick={demo} disabled={!!busy}>
          {busy === "demo" ? "Setting up your account..." : "Use testnet demo account"}
        </button>
        <p className="small muted center">
          Creates a keypair in your browser, funds it with 10,000 test XLM from
          friendbot. The secret stays in this browser only. Never use it for real funds.
        </p>
        <div className="divider"><span>or</span></div>
        <button className="btn btn-dark btn-block btn-lg" onClick={freighter} disabled={!!busy}>
          {busy === "freighter" ? "Connecting..." : "Connect Freighter wallet"}
        </button>
        <p className="small muted center">
          View balance and activity, send, and run payouts. You approve each
          transaction in Freighter. Set the wallet network to Testnet first.
        </p>
        {error && <p className="error-box">{error}</p>}
      </div>
    </div>
  );
}

function Home(props: {
  session: Session;
  balance: string | null;
  activity: ActivityItem[];
  loading: boolean;
  hideBalance: boolean;
  toggleHide: () => void;
  onSend: () => void;
  onReceive: () => void;
  goPayouts: () => void;
  goGetPaid: () => void;
  goShield: () => void;
  signOut: () => void;
  showToast: (m: string) => void;
}) {
  const { session, balance, activity } = props;
  return (
    <div className="page">
      <div className="balance-card">
        <div className="balance-top">
          <span>Testnet balance</span>
          <button className="eye-btn" onClick={props.toggleHide} aria-label="Show or hide balance">
            {props.hideBalance ? "Show" : "Hide"}
          </button>
        </div>
        <div className="balance-amount">
          {props.loading && balance === null
            ? "Loading..."
            : props.hideBalance
              ? "••••••"
              : `${fmt(balance ?? 0)} XLM`}
        </div>
        <p className="mono small balance-addr">
          {shortAddr(session.publicKey)} ·{" "}
          <button
            className="addr-copy"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(session.publicKey);
                props.showToast("Address copied.");
              } catch {
                props.showToast("Copy failed.");
              }
            }}
          >
            Copy address
          </button>{" "}
          · <a href={EXPLORER_ACCOUNT(session.publicKey)} target="_blank" rel="noreferrer">View on explorer</a>
        </p>
        <div className="balance-actions">
          <button className="btn btn-dark" onClick={props.onSend}>Send</button>
          <button className="btn btn-light" onClick={props.onReceive}>Receive</button>
          <button className="btn btn-light" onClick={props.goPayouts}>Payout pool</button>
          <button className="btn btn-light" onClick={props.goGetPaid}>Get Paid</button>
        </div>
      </div>

      <button className="banner-card" onClick={props.goShield}>
        <div>
          <b>Shield status</b>
          <p>Classic payments are public. See your privacy hygiene and the private pool roadmap.</p>
        </div>
        <span className="banner-arrow">→</span>
      </button>

      <section className="card">
        <div className="card-head">
          <h3>Recent activity</h3>
          <span className="muted small">From Horizon testnet</span>
        </div>
        {activity.length === 0 ? (
          <p className="muted">No payments yet. Receive test XLM or run a payout pool to see activity here.</p>
        ) : (
          <ul className="activity-list">
            {activity.map((a) => (
              <li key={a.id}>
                <span className={a.incoming ? "act-icon in" : "act-icon out"}>{a.incoming ? "↓" : "↑"}</span>
                <div className="act-main">
                  <b>{a.incoming ? "Received" : "Sent"} {fmt(a.amount ?? 0)} {a.asset}</b>
                  <span className="muted small">
                    {a.incoming ? `From ${shortAddr(a.from ?? "")}` : `To ${shortAddr(a.to ?? "")}`} ·{" "}
                    {new Date(a.createdAt).toLocaleString()}
                  </span>
                </div>
                <a className="small" href={EXPLORER_TX(a.txHash)} target="_blank" rel="noreferrer">Tx</a>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h3>Account</h3>
          <span className="chip">{session.kind === "demo" ? "Demo account" : "Freighter wallet"}</span>
        </div>
        <p className="mono small addr-box">{session.publicKey}</p>
        <p className="muted small">
          {session.kind === "demo"
            ? "Testnet demo account. Its secret is stored only in this browser. Never send real funds to it. Signing out clears it from this browser."
            : "Connected with Freighter on Stellar testnet. Signing out only disconnects this app."}
        </p>
        <div className="row-actions">
          <a className="btn btn-light btn-sm" href={EXPLORER_ACCOUNT(session.publicKey)} target="_blank" rel="noreferrer">
            Explorer
          </a>
          <button className="btn btn-dark btn-sm" onClick={props.signOut}>
            {session.kind === "demo" ? "Sign out and reset" : "Disconnect"}
          </button>
        </div>
      </section>
    </div>
  );
}

function Sheet({ title, close, children }: { title: string; close: () => void; children: React.ReactNode }) {
  return (
    <div className="sheet-backdrop" onClick={close}>
      <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={title}>
        <div className="sheet-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={close} aria-label="Close">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

function SendSheet(props: {
  session: Session;
  prefill: { to: string; amount: string; memo: string };
  balance: string | null;
  close: () => void;
  showToast: (m: string) => void;
  refresh: () => void;
}) {
  const [to, setTo] = useState(props.prefill.to);
  const [amount, setAmount] = useState(props.prefill.amount);
  const [memo, setMemo] = useState(props.prefill.memo);
  const [step, setStep] = useState<"form" | "confirm" | "done">("form");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [txHash, setTxHash] = useState("");

  const validTo = isValidAddress(to);
  const validAmount = Number(amount) > 0;
  const canSend = !!props.session.secret || props.session.kind === "freighter";

  async function send() {
    if (!canSend) return;
    setError("");
    setStatus("Preparing transaction...");
    try {
      const res = await submitPayments({
        secret: props.session.secret,
        freighterAddress: props.session.kind === "freighter" ? props.session.publicKey : undefined,
        legs: [{ destination: to.trim(), amount: String(Number(amount)) }],
        memo: memo || undefined,
        onStatus: setStatus,
      });
      setTxHash(res.hash);
      setStep("done");
      props.refresh();
    } catch (e: any) {
      setError(e?.message ?? "Send failed.");
      setStatus("");
    }
  }

  return (
    <Sheet title="Send test XLM" close={props.close}>
      {props.session.kind === "freighter" && (
        <p className="privacy-note">You will approve this send in Freighter. Keep the wallet on Testnet.</p>
      )}
      {step === "form" && (
        <>
          <label className="field">
            <span>Recipient address</span>
            <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="G..." className="mono" />
            {to && !validTo && <small className="field-error">That is not a valid Stellar address.</small>}
          </label>
          <label className="field">
            <span>Amount (XLM)</span>
            <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="10" />
            <small className="muted">Balance: {fmt(props.balance ?? 0)} test XLM. New addresses need at least 1 XLM to activate.</small>
          </label>
          <label className="field">
            <span>Memo (optional)</span>
            <input value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={28} placeholder="What is this for?" />
          </label>
          <p className="privacy-note">
            Heads up: classic Stellar payments are public. Anyone can see the
            amount and both addresses on the explorer.
          </p>
          <button className="btn btn-yellow btn-block btn-lg" disabled={!validTo || !validAmount || !canSend} onClick={() => setStep("confirm")}>
            Review send
          </button>
        </>
      )}
      {step === "confirm" && (
        <>
          <div className="review-box">
            <div><span>You send</span><b>{fmt(amount)} XLM</b></div>
            <div><span>To</span><b className="mono small">{shortAddr(to)}</b></div>
            {memo && <div><span>Memo</span><b>{memo}</b></div>}
            <div><span>Network</span><b>Stellar testnet</b></div>
          </div>
          {status && <p className="status-line">{status}</p>}
          {error && <p className="error-box">{error}</p>}
          <button className="btn btn-yellow btn-block btn-lg" onClick={send} disabled={!!status}>
            {status ? "Sending..." : "Confirm and send"}
          </button>
          <button className="btn btn-ghost btn-block" onClick={() => setStep("form")} disabled={!!status}>Back</button>
        </>
      )}
      {step === "done" && (
        <div className="success-box">
          <div className="success-tick">✓</div>
          <h4>Sent {fmt(amount)} XLM</h4>
          <p className="muted small">Confirmed on Stellar testnet.</p>
          <p className="mono small">{txHash}</p>
          <a className="btn btn-dark btn-block" href={EXPLORER_TX(txHash)} target="_blank" rel="noreferrer">
            View transaction
          </a>
          <button className="btn btn-ghost btn-block" onClick={props.close}>Done</button>
        </div>
      )}
    </Sheet>
  );
}

function ReceiveSheet(props: { session: Session; close: () => void; showToast: (m: string) => void }) {
  const addr = props.session.publicKey;
  const link = `${window.location.origin}${window.location.pathname}?pay=${addr}`;
  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      props.showToast(`${label} copied.`);
    } catch {
      props.showToast("Copy failed. Long press to copy manually.");
    }
  }
  return (
    <Sheet title="Receive test XLM" close={props.close}>
      <div className="receive-center">
        <Qr value={link} size={190} />
        <p className="muted small">Scan to open a ready to pay screen.</p>
        <p className="mono addr-box">{addr}</p>
        <button className="btn btn-yellow btn-block" onClick={() => copy(addr, "Address")}>Copy address</button>
        <button className="btn btn-dark btn-block" onClick={() => copy(link, "Payment link")}>Copy payment link</button>
      </div>
    </Sheet>
  );
}

function GetPaid(props: { session: Session; showToast: (m: string) => void; activity: ActivityItem[] }) {
  const [invoices, setInvoices] = useState<Invoice[]>(() => load(LS_INVOICES, []));
  const [title, setTitle] = useState("");
  const [amount, setAmount] = useState("");
  const addr = props.session.publicKey;
  const baseLink = `${window.location.origin}${window.location.pathname}?pay=${addr}`;
  const incoming = props.activity.filter((a) => a.incoming);

  function createInvoice() {
    if (!title.trim() || !(Number(amount) > 0)) return;
    const inv: Invoice = {
      id: String(Date.now()),
      title: title.trim(),
      amount: String(Number(amount)),
      memo: title.trim().slice(0, 28),
      createdAt: new Date().toISOString(),
    };
    const next = [inv, ...invoices];
    setInvoices(next);
    save(LS_INVOICES, next);
    setTitle("");
    setAmount("");
    props.showToast("Invoice link created.");
  }

  function invoiceLink(inv: Invoice) {
    return `${baseLink}&amount=${inv.amount}&memo=${encodeURIComponent(inv.memo)}`;
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      props.showToast("Link copied.");
    } catch {
      props.showToast("Copy failed.");
    }
  }

  return (
    <div className="page two-col">
      <section className="card receive-center">
        <h3>Your payment QR</h3>
        <Qr value={baseLink} size={180} />
        <p className="mono small addr-box">{addr}</p>
        <button className="btn btn-yellow btn-block" onClick={() => copy(baseLink)}>Copy payment link</button>
        <p className="muted small">Anyone with the link lands on a send screen with your address filled in.</p>
      </section>

      <div className="col-stack">
        <section className="card">
          <h3>Create an invoice</h3>
          <label className="field">
            <span>What is it for?</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Clip pack, week 1" />
          </label>
          <label className="field">
            <span>Amount (XLM)</span>
            <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="25" />
          </label>
          <p className="muted small">
            The title becomes the payment memo. Stellar text memos hold 28
            characters, so longer titles are shortened in the memo.
          </p>
          <button className="btn btn-dark btn-block" onClick={createInvoice} disabled={!title.trim() || !(Number(amount) > 0)}>
            Create invoice link
          </button>
        </section>

        <section className="card">
          <h3>Your invoices</h3>
          {invoices.length === 0 ? (
            <p className="muted">No invoices yet. Create one above and share the link.</p>
          ) : (
            <ul className="simple-list">
              {invoices.map((inv) => (
                <li key={inv.id}>
                  <div>
                    <b>{inv.title}</b>
                    <span className="muted small block">{fmt(inv.amount)} XLM · {new Date(inv.createdAt).toLocaleDateString()}</span>
                  </div>
                  <div className="row-actions">
                    <button className="btn btn-light btn-sm" onClick={() => copy(invoiceLink(inv))}>Copy link</button>
                    <button
                      className="btn btn-light btn-sm"
                      onClick={() =>
                        copy(`Please pay ${fmt(inv.amount)} XLM for ${inv.title} on Stellar testnet: ${invoiceLink(inv)}`)
                      }
                    >
                      Copy request
                    </button>
                    <button
                      className="icon-btn"
                      aria-label="Delete invoice"
                      onClick={() => {
                        const next = invoices.filter((x) => x.id !== inv.id);
                        setInvoices(next);
                        save(LS_INVOICES, next);
                      }}
                    >
                      ✕
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card">
          <h3>Recent incoming</h3>
          {incoming.length === 0 ? (
            <p className="muted">Nothing received yet on this account.</p>
          ) : (
            <ul className="simple-list">
              {incoming.slice(0, 6).map((a) => (
                <li key={a.id}>
                  <div>
                    <b>+{fmt(a.amount ?? 0)} {a.asset}</b>
                    <span className="muted small block">From {shortAddr(a.from ?? "")}</span>
                  </div>
                  <a className="small" href={EXPLORER_TX(a.txHash)} target="_blank" rel="noreferrer">Tx</a>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function Payouts(props: {
  session: Session;
  balance: string | null;
  showToast: (m: string) => void;
  refresh: () => void;
}) {
  const [pools, setPools] = useState<Pool[]>(() => load(LS_POOLS, []));
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [total, setTotal] = useState("50");
  const [recipients, setRecipients] = useState<Recipient[]>([
    { name: "", address: "", pct: 50 },
    { name: "", address: "", pct: 30 },
    { name: "", address: "", pct: 20 },
  ]);
  const [running, setRunning] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [donePool, setDonePool] = useState<{ pool: Pool; hash: string; ledger?: number; hideAmount: boolean } | null>(null);

  const pctSum = recipients.reduce((s, r) => s + (Number(r.pct) || 0), 0);
  const formValid =
    name.trim().length > 0 &&
    Number(total) > 0 &&
    pctSum === 100 &&
    recipients.every((r) => isValidAddress(r.address));

  function persist(next: Pool[]) {
    setPools(next);
    save(LS_POOLS, next);
  }

  function createPool() {
    if (!formValid) return;
    const pool: Pool = {
      id: String(Date.now()),
      name: name.trim(),
      total: String(Number(total)),
      recipients: recipients.map((r) => ({ ...r, address: r.address.trim(), name: r.name.trim() || shortAddr(r.address) })),
    };
    persist([pool, ...pools]);
    setCreating(false);
    setName("");
    props.showToast("Payout pool created.");
  }

  async function runPool(pool: Pool) {
    if (props.balance !== null && Number(pool.total) > Number(props.balance)) {
      setError(`This pool needs ${fmt(pool.total)} XLM but your balance is ${fmt(props.balance)} test XLM.`);
      return;
    }
    setRunning(pool.id);
    setError("");
    setStatus("Building one transaction for the whole team...");
    try {
      const legs = pool.recipients.map((r) => ({
        destination: r.address,
        amount: ((Number(pool.total) * r.pct) / 100).toFixed(7).replace(/0+$/, "").replace(/\.$/, ""),
      }));
      const res = await submitPayments({
        secret: props.session.secret,
        freighterAddress: props.session.kind === "freighter" ? props.session.publicKey : undefined,
        legs,
        memo: pool.name.slice(0, 28),
        onStatus: setStatus,
      });
      const updated = pools.map((p) => (p.id === pool.id ? { ...p, lastTx: res.hash } : p));
      persist(updated);
      setDonePool({ pool, hash: res.hash, ledger: res.ledger, hideAmount: false });
      props.refresh();
    } catch (e: any) {
      setError(e?.message ?? "Payout failed. No funds moved.");
    } finally {
      setRunning("");
      setStatus("");
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>Payout pools</h2>
          <p className="muted">
            One transaction pays the whole team their split. All or nothing.
            New recipient addresses are activated in the same transaction when
            their split is at least 1 XLM.
          </p>
        </div>
        <button className="btn btn-yellow" onClick={() => setCreating(!creating)}>
          {creating ? "Close" : "New pool"}
        </button>
      </div>

      {error && <p className="error-box">{error}</p>}
      {status && <p className="status-line">{status}</p>}

      {creating && (
        <section className="card">
          <h3>Create a payout pool</h3>
          <label className="field">
            <span>Pool name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Clip team, week 1" />
          </label>
          <label className="field">
            <span>Total to pay out (XLM)</span>
            <input value={total} onChange={(e) => setTotal(e.target.value)} inputMode="decimal" />
            <small className="muted">Balance: {fmt(props.balance ?? 0)} test XLM</small>
          </label>
          {recipients.map((r, i) => (
            <div className="recipient-row" key={i}>
              <input
                placeholder="Name"
                value={r.name}
                onChange={(e) => setRecipients(recipients.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
              />
              <input
                placeholder="Stellar address (G...)"
                className="mono"
                value={r.address}
                onChange={(e) => setRecipients(recipients.map((x, j) => (j === i ? { ...x, address: e.target.value } : x)))}
              />
              <div className="pct-box">
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={r.pct}
                  onChange={(e) => setRecipients(recipients.map((x, j) => (j === i ? { ...x, pct: Number(e.target.value) } : x)))}
                />
                <span>%</span>
              </div>
              <span className="muted small">= {fmt((Number(total) * (r.pct || 0)) / 100)} XLM</span>
              {recipients.length > 1 && (
                <button className="icon-btn" aria-label="Remove recipient" onClick={() => setRecipients(recipients.filter((_, j) => j !== i))}>✕</button>
              )}
            </div>
          ))}
          <div className="row-between">
            <button
              className="btn btn-light btn-sm"
              onClick={() => setRecipients([...recipients, { name: "", address: "", pct: 0 }])}
            >
              Add recipient
            </button>
            <span className={pctSum === 100 ? "muted small" : "field-error small"}>
              Splits add up to {pctSum}%{pctSum !== 100 ? " (must be 100%)" : ""}
            </span>
          </div>
          <button className="btn btn-yellow btn-block btn-lg" disabled={!formValid} onClick={createPool}>
            Save pool
          </button>
        </section>
      )}

      {pools.length === 0 && !creating ? (
        <section className="card center">
          <h3>No payout pools yet</h3>
          <p className="muted">Create a pool for your clip team, editors or mods. Set the splits once, then pay everyone in one tap.</p>
          <button className="btn btn-yellow" onClick={() => setCreating(true)}>Create your first pool</button>
        </section>
      ) : (
        <div className="pool-grid">
          {pools.map((pool) => (
            <section className="card pool-card" key={pool.id}>
              <div className="card-head">
                <h3>{pool.name}</h3>
                <span className="chip">{fmt(pool.total)} XLM</span>
              </div>
              <ul className="split-list">
                {pool.recipients.map((r, i) => (
                  <li key={i}>
                    <span>{r.name} <span className="muted mono small">{shortAddr(r.address)}</span></span>
                    <b>{r.pct}% · {fmt((Number(pool.total) * r.pct) / 100)}</b>
                  </li>
                ))}
              </ul>
              <div className="split-bar">
                {pool.recipients.map((r, i) => (
                  <span key={i} style={{ width: `${r.pct}%`, opacity: 1 - i * 0.18 }} />
                ))}
              </div>
              {pool.lastTx && (
                <p className="small muted">
                  Last payout: <a href={EXPLORER_TX(pool.lastTx)} target="_blank" rel="noreferrer">view transaction</a>
                </p>
              )}
              <button
                className="btn btn-yellow btn-block btn-lg"
                disabled={running === pool.id}
                onClick={() => runPool(pool)}
              >
                {running === pool.id ? "Paying the team..." : `Run payout · ${fmt(pool.total)} XLM`}
              </button>
              <button
                className="link-btn"
                onClick={() => persist(pools.filter((p) => p.id !== pool.id))}
              >
                Delete pool
              </button>
            </section>
          ))}
        </div>
      )}

      {donePool && (
        <Sheet title="Payout complete" close={() => setDonePool(null)}>
          <div className="share-card">
            <p className="share-eyebrow">Shielded payout</p>
            <h4>{donePool.pool.name}</h4>
            <div className="share-amount">
              {donePool.hideAmount ? "Team paid ✓" : `${fmt(donePool.pool.total)} XLM paid`}
            </div>
            <p>{donePool.pool.recipients.length} people paid in one Stellar transaction.</p>
            <p className="mono small">{donePool.hash}</p>
            {donePool.ledger ? <p className="small">Ledger {donePool.ledger}</p> : null}
          </div>
          <label className="toggle-row">
            <span>Hide amount on share card</span>
            <input
              type="checkbox"
              checked={donePool.hideAmount}
              onChange={(e) => setDonePool({ ...donePool, hideAmount: e.target.checked })}
            />
          </label>
          <a className="btn btn-dark btn-block" href={EXPLORER_TX(donePool.hash)} target="_blank" rel="noreferrer">
            View transaction on explorer
          </a>
          <button
            className="btn btn-light btn-block"
            onClick={async () => {
              const text = donePool.hideAmount
                ? `Team paid with Shielded on Stellar. Proof: ${EXPLORER_TX(donePool.hash)}`
                : `${fmt(donePool.pool.total)} XLM paid to ${donePool.pool.recipients.length} people in one transaction with Shielded on Stellar. Proof: ${EXPLORER_TX(donePool.hash)}`;
              try {
                await navigator.clipboard.writeText(text);
                props.showToast("Share text copied.");
              } catch {
                props.showToast("Copy failed.");
              }
            }}
          >
            Copy share text
          </button>
        </Sheet>
      )}
    </div>
  );
}

function Shield(props: { session: Session; activity: ActivityItem[]; showToast: (m: string) => void }) {
  const [freshAddr, setFreshAddr] = useState(true);
  const [splitTiming, setSplitTiming] = useState(false);
  const [receipt, setReceipt] = useState<ActivityItem | null>(null);
  const [hideReceiptAmount, setHideReceiptAmount] = useState(false);

  const checks = useMemo(() => {
    const sent = props.activity.filter((a) => !a.incoming);
    const uniqueRecipients = new Set(sent.map((a) => a.to)).size;
    return [
      {
        label: "You know classic payments are public",
        ok: true,
        note: "Amounts and addresses show on the explorer. We never hide that fact.",
      },
      {
        label: "Payouts use exact splits in one transaction",
        ok: sent.length > 0,
        note: sent.length > 0 ? "Your team gets paid together, no partial payouts." : "Run a payout pool to tick this.",
      },
      {
        label: "Recipients are spread across addresses",
        ok: uniqueRecipients >= 2,
        note: uniqueRecipients >= 2 ? `${uniqueRecipients} different recipient addresses seen.` : "Paying one address for everything links your activity.",
      },
      {
        label: "Account history is visible to you",
        ok: props.activity.length > 0,
        note:
          props.activity.length > 0
            ? `${props.activity.length} recent payments loaded from Horizon. Review them before sharing receipts.`
            : "No payments loaded yet. Activity appears here after your first payment.",
      },
      {
        label: "Fresh address habit",
        ok: freshAddr,
        note: "Ask recipients for a fresh address for big payouts.",
      },
      {
        label: "Split timing for large payouts",
        ok: splitTiming,
        note: "Breaking one big payout into parts makes amounts harder to guess.",
      },
    ];
  }, [props.activity, freshAddr, splitTiming]);

  const score = Math.round((checks.filter((c) => c.ok).length / checks.length) * 100);

  return (
    <div className="page two-col">
      <div className="col-stack">
        <section className="card shield-card">
          <h3>Privacy hygiene score</h3>
          <div className="score-ring" style={{ ["--score" as any]: score }}>
            <span>{score}</span>
          </div>
          <p className="muted small center">
            This score is about habits, not cryptography. It does not make a
            classic Stellar payment private.
          </p>
          <ul className="check-list">
            {checks.map((c) => (
              <li key={c.label}>
                <span className={c.ok ? "check ok" : "check"}>{c.ok ? "✓" : "○"}</span>
                <div>
                  <b>{c.label}</b>
                  <span className="muted small block">{c.note}</span>
                </div>
              </li>
            ))}
          </ul>
          <label className="toggle-row">
            <span>I ask for fresh recipient addresses</span>
            <input type="checkbox" checked={freshAddr} onChange={(e) => setFreshAddr(e.target.checked)} />
          </label>
          <label className="toggle-row">
            <span>I split timing on large payouts</span>
            <input type="checkbox" checked={splitTiming} onChange={(e) => setSplitTiming(e.target.checked)} />
          </label>
        </section>

        <section className="card">
          <h3>Private pool: the honest roadmap</h3>
          <p>
            <b>Today:</b> payout pools, payment links and selective receipts on
            Stellar testnet. Classic payments are public.
          </p>
          <p>
            <b>Next:</b> <span className="chip">Not live yet</span> Stellar Private Payments, a privacy pool by Nethermind
            in developer preview on testnet. Inside the pool, who paid whom and
            how much stays hidden. Deposits and withdrawals stay public.
          </p>
          <p>
            <b>Later:</b> <span className="chip">Not live yet</span> Confidential Tokens to hide amounts and balances, and
            passkey smart accounts so there is no seed phrase to lose.
          </p>
          <p className="privacy-note">
            We will not label a payment private until the private pool is wired
            and proven with a real testnet transaction.
          </p>
        </section>
      </div>

      <section className="card">
        <h3>Selective receipts</h3>
        <p className="muted">
          Pick a payment and share a receipt card with only the person who
          needs proof. You choose if the amount shows.
        </p>
        {props.activity.length === 0 ? (
          <p className="muted">No activity yet. Send or receive test XLM first.</p>
        ) : (
          <ul className="simple-list">
            {props.activity.slice(0, 8).map((a) => (
              <li key={a.id}>
                <div>
                  <b>{a.incoming ? "Received" : "Sent"} {fmt(a.amount ?? 0)} {a.asset}</b>
                  <span className="muted small block">{new Date(a.createdAt).toLocaleString()}</span>
                </div>
                <button className="btn btn-light btn-sm" onClick={() => setReceipt(a)}>Receipt</button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {receipt && (
        <Sheet title="Selective receipt" close={() => setReceipt(null)}>
          <div className="share-card">
            <p className="share-eyebrow">Shielded receipt</p>
            <h4>{receipt.incoming ? "Payment received" : "Payment sent"}</h4>
            <div className="share-amount">
              {hideReceiptAmount ? "Amount hidden" : `${fmt(receipt.amount ?? 0)} ${receipt.asset}`}
            </div>
            <p className="small">{new Date(receipt.createdAt).toLocaleString()}</p>
            <p className="mono small">{receipt.txHash.slice(0, 16)}...</p>
          </div>
          <label className="toggle-row">
            <span>Hide amount on this receipt</span>
            <input type="checkbox" checked={hideReceiptAmount} onChange={(e) => setHideReceiptAmount(e.target.checked)} />
          </label>
          <p className="muted small">
            Note: the explorer link still shows the full public transaction.
            Hiding the amount only changes this card.
          </p>
          <button
            className="btn btn-yellow btn-block"
            onClick={async () => {
              const text = hideReceiptAmount
                ? `Payment proof from Shielded on Stellar testnet: ${EXPLORER_TX(receipt.txHash)}`
                : `${receipt.incoming ? "Received" : "Sent"} ${fmt(receipt.amount ?? 0)} ${receipt.asset} on Stellar testnet. Proof: ${EXPLORER_TX(receipt.txHash)}`;
              try {
                await navigator.clipboard.writeText(text);
                props.showToast("Receipt text copied.");
              } catch {
                props.showToast("Copy failed.");
              }
            }}
          >
            Copy receipt text
          </button>
        </Sheet>
      )}
    </div>
  );
}
