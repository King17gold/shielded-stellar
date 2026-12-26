// Testnet only. Proves one atomic tx can activate a fresh recipient
// (create-account leg) and pay an existing recipient (payment leg) together.
// Mirrors submitPayments in src/lib/stellar.ts. Secrets are ephemeral.
import { Asset, BASE_FEE, Horizon, Keypair, Memo, Networks, Operation, TransactionBuilder, rpc } from "@stellar/stellar-sdk";

const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");
const server = new rpc.Server("https://soroban-testnet.stellar.org");
const payer = Keypair.random();
const existing = Keypair.random();
const fresh = Keypair.random();

for (const kp of [payer, existing]) {
  const res = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
  if (!res.ok) throw new Error(`friendbot failed ${res.status}`);
}
const account = await horizon.loadAccount(payer.publicKey());
const tx = new TransactionBuilder(account, {
  fee: String(Number(BASE_FEE) * 2),
  networkPassphrase: Networks.TESTNET,
})
  .addOperation(Operation.createAccount({ destination: fresh.publicKey(), startingBalance: "7" }))
  .addOperation(Operation.payment({ destination: existing.publicKey(), asset: Asset.native(), amount: "3" }))
  .addMemo(Memo.text("payout-fresh-recipient"))
  .setTimeout(120)
  .build();
tx.sign(payer);
const hash = Buffer.from(tx.hash()).toString("hex");
const sent = await server.sendTransaction(tx);
if (sent.status === "ERROR") throw new Error("RPC rejected transaction");
for (let i = 0; i < 30; i++) {
  await new Promise((r) => setTimeout(r, 2000));
  const result = await server.getTransaction(hash).catch(() => null);
  if (result?.status === "SUCCESS") {
    const bal = async (pk) =>
      (await horizon.loadAccount(pk)).balances.find((b) => b.asset_type === "native")?.balance;
    console.log(JSON.stringify({
      hash, ledger: result.ledger,
      freshBalance: await bal(fresh.publicKey()),
      existingBalance: await bal(existing.publicKey()),
      explorer: `https://stellar.expert/explorer/testnet/tx/${hash}`,
    }, null, 2));
    process.exit(0);
  }
  if (result?.status === "FAILED") throw new Error("Transaction failed on chain");
}
throw new Error(`Not confirmed yet: ${hash}`);
