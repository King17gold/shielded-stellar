# Shielded - payout pools on Stellar

**Pay your whole team in one tap. Keep your business yours.**

Shielded is a payout app for creators and teams, built for
[Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail)
(December 2026). It runs on **Stellar testnet** today: test XLM only, no real money.

Built on Stellar's 2026 stack: stablecoins (USDC, EURC, PYUSD), Varial
wallet, and a Browse page into the live ecosystem (Blend, bridges, oracles).
Confidential payouts are next, via Confidential Tokens and Stellar Private
Payments. Agent-ready payouts (x402) are roadmap positioning only, not a
claimed integration.

**Live app:** https://shielded-stellar.vercel.app
**Repository:** https://github.com/King17gold/shielded-stellar

## What works right now

- **Atomic payout pools.** Create a pool with recipients and percentage splits,
  then run it. Stellar pays everyone in **one transaction**: all or nothing,
  no half paid team. Success shows a share card with the transaction hash and
  explorer link, with a hide amount option.
- **Send and receive.** Real testnet payments with a review step, QR code and
  copyable payment link. A payment link opens the app with the recipient,
  amount and memo already filled in.
- **Get paid.** Payment QR, invoice links (title + amount + memo), and recent
  incoming payments read live from Horizon.
- **Home.** Real testnet balance and activity from Horizon. Nothing is faked:
  if Horizon has no record, the app shows nothing.
- **Shield page.** A privacy hygiene score, selective receipt cards you can
  share with amount shown or hidden, and an honest roadmap (below).
- **Swap quotes.** Live XLM/USDC quote from Horizon testnet path finding.
  Quote only: swap execution is not live yet, and testnet liquidity is not a
  real market price.
- **Stablecoins.** Home shows XLM, USDC, EURC and PYUSD rows with real
  Horizon balances where a trustline exists, otherwise "Not held".
- **dApp browser.** Browse opens Stellar projects inside the app: testnet
  explorer, Blend testnet and Horizon, plus Blend, Curve and
  Sushi (DeFi), bridges, oracles and docs. Paste any https link to open it
  in-app, with recent dApps saved in your browser. Sites run in a sandboxed
  iframe: no wallet or keys are injected and nothing auto-connects, and the
  domain is shown before you interact. Sites that block embedding (checked
  via their frame headers, e.g. Stellar Lab, which sends
  `frame-ancestors 'none'`, GitHub, Axelar, Circle, Chainlink) are labelled
  "opens external" and show an honest fallback with an Open external button
  instead of a blank page.
  Lite/Pro toggle reveals the Discover section on Home.
- **Two ways in.** Connect a Varial wallet (formerly Freighter) (balance, activity, and
  transaction signing for Send and Payouts, with a testnet network check), or
  use the built-in testnet account: a keypair created in your browser,
  funded with 10,000 test XLM by friendbot, secret stored only in your
  browser's localStorage. The testnet account path is the proven one (see
  transaction hashes below). Varial signing is implemented but has not yet
  been tested with a real wallet, so test it on testnet first.

## Honest privacy limits

Classic Stellar payments are **public**. Amounts and addresses are visible to
anyone on the explorer, and the app says so before you send.

The privacy path is staged, and we do not claim a payment is private until it
is proven on chain:

1. **Today:** payout pools, payment links, selective receipts, hygiene score.
2. **Next:** [Stellar Private Payments](https://github.com/NethermindEth/stellar-private-payments),
   a privacy pool by Nethermind in developer preview on testnet. Inside the
   pool, who paid whom and how much stays hidden; deposits and withdrawals
   remain public.
3. **Later:** Confidential Tokens (hide amounts and balances) and passkey
   smart accounts (no seed phrase).

## Proven on testnet

Atomic 3 way payout split (25 / 15 / 10 XLM) in one transaction, run during
the hackathon:

- Tx hash: `d38be98cc42b5be8177fdd73cbac845e3bbeb57bdc775e654c655c7b60b759f0`
- Explorer: https://stellar.expert/explorer/testnet/tx/d38be98cc42b5be8177fdd73cbac845e3bbeb57bdc775e654c655c7b60b759f0
- Ledger: 6432332

The shipped app logic was verified again end to end (friendbot fund, then an
atomic 6 / 4 XLM split via RPC submit, recipients confirmed at 10006 / 10004):

- Tx hash: `1321860ef36086583de70464bc3061207ee708ca5fe65f79b26d172558c5dbe9`
- Explorer: https://stellar.expert/explorer/testnet/tx/1321860ef36086583de70464bc3061207ee708ca5fe65f79b26d172558c5dbe9
- Reproduce: `node scripts/verify-payout.mjs`

## How to run

Requirements: Node 20+.

```bash
npm install
npm run dev
```

Then open the printed local URL, tap **Open App**, and choose
**Use testnet account**. You get 10,000 test XLM from friendbot.
Create a payout pool with any Stellar testnet addresses (fund extra test
accounts at https://friendbot.stellar.org?addr=YOUR_ADDRESS), run it, and
open the explorer link to verify.

Production build:

```bash
npm run build
npm run preview
```

No environment variables or API keys are needed. Endpoints used:

- Horizon (reads): `https://horizon-testnet.stellar.org`
- Soroban RPC (transaction submit + confirmation polling):
  `https://soroban-testnet.stellar.org`
- Friendbot (testnet funding): `https://friendbot.stellar.org`

## Architecture

- **Vite + React + TypeScript**, one component codebase, mobile first with a
  desktop sidebar layout. Custom CSS design system (Stellar yellow `#FDDA24`,
  black, white), no UI kit.
- **`@stellar/stellar-sdk` 17.5.0** for keypairs, transaction building and
  signing. A payout pool is one transaction with one payment operation per
  recipient, so the split settles atomically.
- **RPC submit, Horizon reads.** During our feasibility proof, Horizon
  transaction submission timed out from our environment while Soroban RPC
  `sendTransaction` plus `getTransaction` polling worked first try, so the app
  submits through RPC and reads balances and activity from Horizon.
- **`@stellar/freighter-api`** for wallet connect and transaction signing
  (implemented with a testnet passphrase check; not yet tested with a real
  wallet).
- **Local storage only** for pools, invoices and the testnet account. No backend,
  no custody, no server ever sees a secret key.

## What is not live yet

- Private pool transfers (Stellar Private Payments integration is the next step).
- Swap execution. The Swap page shows a real Horizon testnet quote only.
- Varial signing is implemented but untested with a real wallet. The testnet account
  path is the one proven on testnet.
- Mainnet. This is a testnet build; do not send real funds to testnet addresses.
- Passkey sign in and handle names.

## Design note

The interface design system was first explored for a separate BNB Chain
privacy concept before this hackathon. The Stellar app, branding, code and
all on chain flows were built fresh during Stellar Hacks: Full Orbit.

## License

MIT. See [LICENSE](LICENSE).
