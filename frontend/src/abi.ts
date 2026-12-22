/**
 * SealedBidLaunchpad contract interface (exact — built in parallel with the
 * contract; do not change signatures here without changing the contract).
 *
 * Confidentiality model:
 *  - placeBid takes FHE-encrypted amount + price (externalEuint64 handles
 *    plus one input proof covering both values).
 *  - Individual bids are never publicly decryptable. Only the aggregate
 *    total-demand handle is made publicly decryptable, and finalizeSale
 *    verifies the KMS decryption proof on-chain.
 *  - Each bidder's allocation / payment handles are decryptable only by
 *    that bidder (user decryption via the Zama relayer).
 *  - Settlement build: claim() confidentially transfers the payment due
 *    (allocation × reserve × 10^6 base units) from bidder to seller in
 *    cUSDCMock (ERC-7984). The bidder first authorizes the launchpad as
 *    operator on the token; getBidHandles also returns the settled-amount
 *    handle the token reported.
 */

export const SEALED_BID_ABI = [
  // --- writes ---
  'function createSale(string tokenName, string tokenSymbol, uint64 supply, uint64 reservePrice, uint64 durationSeconds) returns (uint256 saleId)',
  'function placeBid(uint256 saleId, bytes32 encAmount, bytes32 encPrice, bytes inputProof)',
  'function closeSale(uint256 saleId)',
  'function finalizeSale(uint256 saleId, uint64 totalDemandClear, bytes decryptionProof)',
  'function computeAllocation(uint256 saleId, address bidder)',
  'function claim(uint256 saleId)',
  // --- reads ---
  'function saleCount() view returns (uint256)',
  'function getSale(uint256 saleId) view returns (address seller, string tokenName, string tokenSymbol, uint64 supply, uint64 reservePrice, uint64 deadline, uint8 state, uint64 bidCount, uint64 totalDemandClear)',
  'function getBidHandles(uint256 saleId, address bidder) view returns (bytes32 amount, bytes32 price, bytes32 allocation, bytes32 payment, bool exists, bool allocationComputed, bool claimed, bytes32 settledAmount)',
  'function settlementToken() view returns (address)',
  'function getTotalDemandHandle(uint256 saleId) view returns (bytes32)',
  'function getBidders(uint256 saleId) view returns (address[])',
] as const;

/** Sale lifecycle states as returned by getSale().state. */
export const SALE_STATE = {
  Open: 0,
  Closed: 1,
  Resolved: 2,
} as const;

export type SaleState = (typeof SALE_STATE)[keyof typeof SALE_STATE];

export const SALE_STATE_LABEL: Record<number, string> = {
  [SALE_STATE.Open]: 'Open — accepting sealed bids',
  [SALE_STATE.Closed]: 'Closed — awaiting aggregate reveal',
  [SALE_STATE.Resolved]: 'Resolved — allocations ready',
};

/** cUSDCMock (ERC-7984) — the subset the settlement flow calls. */
export const CUSDC_ABI = [
  'function confidentialBalanceOf(address account) view returns (bytes32)',
  'function setOperator(address operator, uint48 until)',
  'function isOperator(address holder, address operator) view returns (bool)',
  'function wrap(address to, uint256 amount) returns (bytes32)',
] as const;

/** USDCMock (plain ERC-20 mock) — free test funds: mint, approve, wrap. */
export const USDC_MOCK_ABI = [
  'function mint(address to, uint256 amount)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function balanceOf(address account) view returns (uint256)',
] as const;
