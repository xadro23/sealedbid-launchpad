# SealedBid Launchpad — frontend

Confidential sealed-bid token sales on **BNB Smart Chain testnet** (chain ID 97),
powered by the **Zama Protocol (FHE)**. Bid amounts and prices are encrypted in
the browser; only aggregate total demand is publicly revealed at finalize, and
each allocation can be decrypted only by its owner.

## Run

```bash
npm install
npm run dev     # local dev
npm run build   # tsc + vite build -> dist/ (static, base './', GitHub-Pages-ready)
```

## Modes

- **Practice sale** — full simulation against six bots, no wallet needed:
  create a sale, watch sealed envelopes land (amounts/prices are ciphertext),
  close, reveal aggregate demand only, decrypt your own pro-rata allocation, claim.
- **On-chain** — connect a wallet, switch/add chain 97, list sales from the
  contract, create sales, place FHE-encrypted bids, close, finalize via public
  decryption of the total-demand handle, compute + user-decrypt your allocation, claim.

## Configuration

One file: `src/config.ts`. `CONTRACT_ADDRESS` is currently the zero-address
**placeholder** (contract not deployed yet) — the UI runs in practice mode.
Paste the deployed, EIP-55 checksummed address there and rebuild; on-chain mode
activates automatically.

## FHE SDK

`@zama-fhe/sdk` v3.x with the built-in `bscTestnet` preset
(`@zama-fhe/sdk/chains`), ethers adapter (`@zama-fhe/sdk/ethers`) and web
relayer (`@zama-fhe/sdk/web`). See `src/fhe.ts`:

- `sdk.encrypt(...)` — two `euint64` values (amount + price), one input proof
- `sdk.decryption.decryptPublicValues(...)` — aggregate total demand + KMS proof
- `sdk.decryption.decryptValues(...)` — owner-only allocation/payment decryption

All addresses passed to the SDK go through ethers `getAddress()` first
(the SDK rejects non-checksummed addresses).
