// Script-level verification of the app's exact flow (src/lib/stellar.ts):
// friendbot fund a fresh testnet account, then run an atomic 2-recipient
// payout split submitted via Soroban RPC with getTransaction polling.
// Testnet only. Secret keys are never printed or saved.
import { Asset, BASE_FEE, Horizon, Keypair, Memo, Networks, Operation, TransactionBuilder, rpc } from "@stellar/stellar-sdk";

const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");
const rpcServer = new rpc.Server("https://soroban-testnet.stellar.org");

const payer = Keypair.random();
const recipients = [Keypair.random(), Keypair.random()];

async function fund(kp) {
  const r = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
  if (!r.ok) throw new Error(`friendbot ${r.status}`);
  return (await r.json()).hash;
}

console.log("payer:", payer.publicKey());
console.log("friendbot fund tx:", await fund(payer));
for (const r of recipients) await fund(r);

const account = await horizon.loadAccount(payer.publicKey());
const legs = [
  { destination: recipients[0].publicKey(), amount: "6" },
  { destination: recipients[1].publicKey(), amount: "4" },
];
const builder = new TransactionBuilder(account, {
  fee: String(Number(BASE_FEE) * legs.length),
  networkPassphrase: Networks.TESTNET,
});
for (const leg of legs) {
  builder.addOperation(Operation.payment({ destination: leg.destination, asset: Asset.native(), amount: leg.amount }));
}
builder.addMemo(Memo.text("Shielded verify payout"));
const tx = builder.setTimeout(120).build();
tx.sign(payer);
const hash = Buffer.from(tx.hash()).toString("hex");
const sent = await rpcServer.sendTransaction(tx);
console.log("rpc send status:", sent.status);
if (sent.status === "ERROR") throw new Error("network rejected tx");

let ledger;
for (let i = 0; i < 30; i++) {
  await new Promise((r) => setTimeout(r, 2000));
  try {
    const res = await rpcServer.getTransaction(hash);
    if (res.status === "SUCCESS") { ledger = res.ledger; break; }
    if (res.status === "FAILED") throw new Error("tx failed on chain");
  } catch (e) {
    if (e.message.includes("failed on chain")) throw e;
  }
}
if (!ledger) throw new Error("not confirmed after polling");
console.log("PAYOUT TX HASH:", hash);
console.log("ledger:", ledger);
console.log("explorer: https://stellar.expert/explorer/testnet/tx/" + hash);
for (const [i, r] of recipients.entries()) {
  const a = await horizon.loadAccount(r.publicKey());
  console.log(`recipient${i + 1} balance:`, a.balances.find((b) => b.asset_type === "native").balance, "XLM (testnet)");
}
