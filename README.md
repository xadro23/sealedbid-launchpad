# SealedBid Launchpad

**Encrypted sealed-bid token sales on BNB Smart Chain, powered by the Zama Protocol (FHE).**

Built for the Zama Developer Program Season 6 — BNB Privacy Hackathon, Zama track.
Demo: https://xadro23.github.io/sealedbid-launchpad/

**Deployed contract (BNB Smart Chain testnet, chain ID 97):**
[`0xDac92c520BE71FCD579eD0b9f9eF53B2A7a3937A`](https://testnet.bscscan.com/address/0xDac92c520BE71FCD579eD0b9f9eF53B2A7a3937A)
— deploy transaction:
https://testnet.bscscan.com/tx/0xafb782c1ce93dcc42685fafe6bdc12141af3e62bb8a3b08a38a332e0e00deb63
(deployer `0x8b266eE67363482C464770eAd12b4edA07308F47`; on-chain runtime bytecode
verified byte-for-byte identical to the compiled artifact, metadata included.)

## The problem

Public token sales leak everything. Every bid is visible the moment it lands, so
whales copy and front-run smaller participants, prices form from panic instead of
real demand, and a sealed bid is worth nothing once it is visible. A launchpad
whose bids are public cannot run a fair sealed-bid sale — the mechanism itself
breaks.

## How it works

1. **Create a sale** — seller sets token name/symbol, supply, reserve price, deadline.
2. **Sealed bids** — each buyer submits an encrypted bid: amount *and* price,
   encrypted in the browser with the Zama SDK and stored on-chain as ciphertext
   (`euint64`). Nobody — not other bidders, not the seller, not an explorer —
   can read a bid. One bid per address.
3. **Encrypted eligibility** — the contract computes, on ciphertext, whether each
   bid meets the reserve (`FHE.ge` + `FHE.select`) and accumulates the total
   qualifying demand. Bids below the reserve silently count as zero.
4. **Close & finalize** — closing makes only the *aggregate* total demand publicly
   decryptable. `finalizeSale` verifies the KMS decryption proof on-chain
   (`FHE.checkSignatures`) before trusting it. Individual bids stay encrypted forever.
5. **Pro-rata allocation** — if demand exceeds supply, each allocation is
   `min(bid, bid × supply / totalDemand)`, computed with FHE operations. Everyone
   pays the uniform reserve price: `payment = allocation × reservePrice`.
6. **Private results** — allocation and payment handles are ACL-allowed only to
   their owner, who decrypts them in the browser. Then `claim` records settlement.

### What stays encrypted, who can decrypt

| Data | Public | Seller | Bid owner |
| --- | --- | --- | --- |
| Sale terms (supply, reserve, deadline) | ✅ | ✅ | ✅ |
| Bid amount & price | ❌ | ❌ | ✅ |
| Total qualifying demand (aggregate) | after close | after close | after close |
| Allocation & payment | ❌ | ❌ | ✅ |

## Repository layout

- `contract/` — Hardhat v3 project (official Zama template), `SealedBidLaunchpad.sol`
  inheriting `ZamaBscConfig` (BNB Smart Chain testnet, chain ID 97), full test suite.
- `frontend/` — Vite + React + TypeScript demo. Practice mode (simulated sealed
  sale vs bots, no wallet) and on-chain mode (BSC testnet) using `@zama-fhe/sdk`
  with the `bscTestnet` preset.

## Run it

```bash
# Contract: compile + test (local FHEVM mock)
cd contract && npm install && npm run compile && npm test

# Frontend demo
cd frontend && npm install && npm run dev
```

## Deploy (BSC testnet)

Open `deploy.html` on the demo site and deploy from your own wallet (one click,
chain ID 97, a little tBNB for gas), or use Hardhat Ignition:
`contract/ignition/modules/SealedBidLaunchpad.ts`. Then put the deployed
checksummed address into `frontend/src/config.ts` and rebuild — the demo switches
from practice mode to on-chain mode automatically.

## Zama Protocol on BSC testnet

- Chain ID 97, RPC `https://bsc-testnet-dataseed.bnbchain.org`, explorer https://testnet.bscscan.com
- ACL `0x9Adac873Ae2f737AF011f0778305Cff0B220ac36`, coprocessor `0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08`,
  KMS verifier `0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB`, relayer `https://relayer.testnet.zama.org`
- Confidential token registry `0x84c5B9669b1BA109D31096c64AFEF1473Ac4Db43`
  (USDCMock `0xf468c93b4f9c5fc72698d0674b7c5c61ced124dc` ↔
  cUSDCMock `0xbD875FBC6048461f703691793049Da082CeF9e78`, verified on-chain)

## Design notes & limits

- Inputs are capped at 1,000,000 (`FHE.min`) so encrypted multiplication cannot overflow `euint64`.
- `claim` is a settlement record; allocation/payment ciphertexts are the claim proof.
  Wiring settlement to an ERC-7984 confidential token (cUSDCMock) is the mainnet step.
- Uniform-price, pro-rata allocation: simple, fair, and fully computable on ciphertext
  once the aggregate demand is revealed with proof.
