import {
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Memo,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  rpc,
} from "@stellar/stellar-sdk";

export const HORIZON_URL = "https://horizon-testnet.stellar.org";
export const RPC_URL = "https://soroban-testnet.stellar.org";
export const FRIENDBOT_URL = "https://friendbot.stellar.org";
export const EXPLORER_TX = (hash: string) =>
  `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const EXPLORER_ACCOUNT = (addr: string) =>
  `https://stellar.expert/explorer/testnet/account/${addr}`;

const horizon = new Horizon.Server(HORIZON_URL);
const rpcServer = new rpc.Server(RPC_URL);

export type ActivityItem = {
  id: string;
  type: string;
  from?: string;
  to?: string;
  amount?: string;
  asset: string;
  createdAt: string;
  txHash: string;
  incoming: boolean;
};

export function isValidAddress(addr: string): boolean {
  return StrKey.isValidEd25519PublicKey(addr.trim());
}

export function shortAddr(addr: string): string {
  if (!addr) return "";
  return `${addr.slice(0, 6)}...${addr.slice(-6)}`;
}

export function createTestnetKeypair(): { publicKey: string; secret: string } {
  const kp = Keypair.random();
  return { publicKey: kp.publicKey(), secret: kp.secret() };
}

export async function fundWithFriendbot(publicKey: string): Promise<string> {
  const res = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Friendbot funding failed (${res.status}). ${body.slice(0, 120)}`);
  }
  const data = await res.json();
  return data.hash as string;
}

export async function loadBalance(publicKey: string): Promise<string> {
  const account = await horizon.loadAccount(publicKey);
  const native = account.balances.find((b) => b.asset_type === "native");
  return native ? native.balance : "0";
}

export async function loadActivity(publicKey: string): Promise<ActivityItem[]> {
  const res = await fetch(
    `${HORIZON_URL}/accounts/${publicKey}/payments?order=desc&limit=25`
  );
  if (!res.ok) return [];
  const data = await res.json();
  const records: any[] = data?._embedded?.records ?? [];
  return records
    .filter((r) => r.type === "payment" || r.type === "create_account")
    .map((r) => ({
      id: r.id,
      type: r.type,
      from: r.from ?? r.funder,
      to: r.to ?? r.account,
      amount: r.amount ?? r.starting_balance,
      asset: r.asset_type === "native" || r.type === "create_account" ? "XLM" : r.asset_code ?? "XLM",
      createdAt: r.created_at,
      txHash: r.transaction_hash,
      incoming: (r.to ?? r.account) === publicKey,
    }));
}

export type PayoutLeg = { destination: string; amount: string };

/**
 * Build, sign and submit a payment transaction on Stellar testnet.
 * One leg = a normal send. Many legs = an atomic payout pool split:
 * either every recipient gets paid, or nobody does.
 *
 * Submission goes through Soroban RPC (sendTransaction + polling).
 * Horizon submit timed out in our feasibility proof; Horizon is reads only.
 */
export async function submitPayments(opts: {
  secret?: string;
  freighterAddress?: string;
  legs: PayoutLeg[];
  memo?: string;
  onStatus?: (status: string) => void;
}): Promise<{ hash: string; ledger?: number }> {
  if (!opts.secret && !opts.freighterAddress) {
    throw new Error("No signing account. Use the testnet account or connect Varial.");
  }
  const keypair = opts.secret ? Keypair.fromSecret(opts.secret) : null;
  const source = keypair ? keypair.publicKey() : (opts.freighterAddress as string);
  const account = await horizon.loadAccount(source);

  // A payment to a brand new address fails on Stellar. Fresh recipients get
  // a create-account operation instead, still inside the same atomic tx.
  const exists = await Promise.all(
    opts.legs.map(async (leg) => {
      try {
        await horizon.loadAccount(leg.destination.trim());
        return true;
      } catch (e: any) {
        if (e?.response?.status === 404) return false;
        throw new Error("Could not check a recipient account. Try again in a moment.");
      }
    })
  );

  const builder = new TransactionBuilder(account, {
    fee: String(Number(BASE_FEE) * Math.max(1, opts.legs.length)),
    networkPassphrase: Networks.TESTNET,
  });
  const createdInTx = new Set<string>();
  opts.legs.forEach((leg, i) => {
    const destination = leg.destination.trim();
    if (!exists[i] && !createdInTx.has(destination)) {
      if (Number(leg.amount) < 1) {
        throw new Error(
          `Recipient ${shortAddr(destination)} is a new account and needs at least 1 XLM to activate. Raise that split and try again.`
        );
      }
      builder.addOperation(
        Operation.createAccount({ destination, startingBalance: leg.amount })
      );
      createdInTx.add(destination);
    } else {
      builder.addOperation(
        Operation.payment({ destination, asset: Asset.native(), amount: leg.amount })
      );
    }
  });
  if (opts.memo) builder.addMemo(Memo.text(opts.memo.slice(0, 28)));
  const unsigned = builder.setTimeout(120).build();

  let tx = unsigned;
  if (keypair) {
    tx.sign(keypair);
  } else {
    opts.onStatus?.("Waiting for wallet approval...");
    const freighter: any = await import("@stellar/freighter-api");
    const net = await freighter.getNetwork().catch(() => null);
    if (net?.networkPassphrase && net.networkPassphrase !== Networks.TESTNET) {
      throw new Error("Your wallet is not on Stellar testnet. Switch Varial to Testnet and try again.");
    }
    const signed = await freighter.signTransaction(unsigned.toXDR(), {
      networkPassphrase: Networks.TESTNET,
      address: source,
    });
    if (signed?.error || !signed?.signedTxXdr) {
      throw new Error(signed?.error?.message ?? "Wallet signing was declined.");
    }
    tx = TransactionBuilder.fromXDR(signed.signedTxXdr, Networks.TESTNET) as typeof unsigned;
  }

  const hash = Array.from(tx.hash())
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  opts.onStatus?.("Sending to Stellar testnet...");
  const sent = await rpcServer.sendTransaction(tx);
  if (sent.status === "ERROR") {
    throw new Error("The network rejected this transaction. Check the address and amount.");
  }

  opts.onStatus?.("Waiting for confirmation...");
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    try {
      const result = await rpcServer.getTransaction(hash);
      if (result.status === "SUCCESS") {
        return { hash, ledger: (result as any).ledger as number | undefined };
      }
      if (result.status === "FAILED") {
        throw new Error("Transaction failed on chain. No funds moved.");
      }
    } catch (e: any) {
      if (e?.message?.includes("failed on chain")) throw e;
      // NOT_FOUND while the ledger closes: keep polling.
    }
  }
  throw new Error(
    `Sent but not confirmed yet. Check the explorer for hash ${hash.slice(0, 12)}...`
  );
}

/** Freighter / Varial wallet connect. Returns the public key or throws a plain message. */
export async function connectFreighter(): Promise<string> {
  const freighter: any = await import("@stellar/freighter-api");
  const connected = await freighter.isConnected().catch(() => ({ isConnected: false }));
  const isConn = connected?.isConnected ?? connected === true;
  if (!isConn) {
    throw new Error(
      "Varial wallet not found in this browser. Install Varial, or use the testnet account below."
    );
  }
  const access = await freighter.requestAccess();
  if (access?.error) throw new Error(access.error.message ?? "Wallet access was declined.");
  const address = access?.address ?? (await freighter.getAddress())?.address;
  if (!address) throw new Error("Wallet did not return an address.");
  const net = await freighter.getNetwork().catch(() => null);
  if (net?.networkPassphrase && net.networkPassphrase !== Networks.TESTNET) {
    throw new Error(
      "Your wallet is not on Stellar testnet. Switch Varial to Testnet, then connect again."
    );
  }
  return address as string;
}

export type AssetBalance = { code: string; issuer?: string; balance: string; native: boolean };

/** All real balances on the account, native first. */
export async function loadBalances(publicKey: string): Promise<AssetBalance[]> {
  const account = await horizon.loadAccount(publicKey);
  return account.balances
    .map((b: any) => ({
      code: b.asset_type === "native" ? "XLM" : b.asset_code,
      issuer: b.asset_issuer as string | undefined,
      balance: b.balance as string,
      native: b.asset_type === "native",
    }))
    .sort((a, b) => Number(b.native) - Number(a.native));
}

/** Testnet USDC issuer (Circle test asset used by Stellar docs). */
export const TESTNET_USDC_ISSUER =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

/** Testnet EURC issuer (Circle test asset). PYUSD has no verified testnet
 * issuer here, so the UI shows it as not held without inventing one. */
export const TESTNET_EURC_ISSUER =
  "GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO";

/**
 * Real testnet quote from Horizon strict-send path finding, XLM <-> USDC.
 * Quote only: this app does not execute swaps yet.
 */
export async function quoteSwap(
  from: "XLM" | "USDC",
  amount: string
): Promise<{ receive: string; rate: string } | null> {
  const amt = Number(amount);
  if (!(amt > 0)) return null;
  const src =
    from === "XLM"
      ? "source_asset_type=native"
      : `source_asset_type=credit_alphanum4&source_asset_code=USDC&source_asset_issuer=${TESTNET_USDC_ISSUER}`;
  const dest = from === "XLM" ? `USDC:${TESTNET_USDC_ISSUER}` : "native";
  const res = await fetch(
    `${HORIZON_URL}/paths/strict-send?${src}&source_amount=${amt}&destination_assets=${encodeURIComponent(dest)}`
  );
  if (!res.ok) return null;
  const data = await res.json();
  const rec = data?._embedded?.records?.[0];
  if (!rec) return null;
  const receive = rec.destination_amount as string;
  return { receive, rate: String(Number(receive) / amt) };
}
