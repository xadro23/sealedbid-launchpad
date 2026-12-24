/**
 * SealedBid Launchpad — single configuration file.
 *
 * ┌──────────────────────────────────────────────────────────────────────┐
 * │  AFTER DEPLOYING THE SealedBidLaunchpad CONTRACT TO BNB SMART CHAIN  │
 * │  TESTNET (chain ID 97), REPLACE THE ONE LINE BELOW                   │
 * │  (CONTRACT_ADDRESS) WITH THE DEPLOYED, EIP-55 CHECKSUMMED ADDRESS,   │
 * │  THEN REBUILD. Nothing else needs to change — the UI switches from   │
 * │  practice mode to on-chain mode automatically.                       │
 * └──────────────────────────────────────────────────────────────────────┘
 */

// Settlement build deployed on BNB Smart Chain testnet (chain ID 97) on
// 2026-12-24 by deployer 0x8b266eE67363482C464770eAd12b4edA07308F47.
// Deploy tx: https://testnet.bscscan.com/tx/0x6ed4344a5fb8400ef6737567bb89de6fc0b7ffea2b017661452e404c420ef15b
// Runtime bytecode verified identical to the tested artifact except the
// three immutable settlementToken slots, all cUSDCMock.
export const CONTRACT_ADDRESS = '0xA4f70a4705e091aDC9FCc37dEfBd3A5ECDB26eF8';

export const CHAIN_ID = 97; // BNB Smart Chain testnet
export const CHAIN_ID_HEX = '0x61'; // 97 in hex, for wallet_switchEthereumChain
export const CHAIN_NAME = 'BNB Smart Chain Testnet';
export const NATIVE_CURRENCY = { name: 'tBNB', symbol: 'tBNB', decimals: 18 } as const;

export const RPC_URL = 'https://bsc-testnet-dataseed.bnbchain.org';
export const BLOCK_EXPLORER_URL = 'https://testnet.bscscan.com';

/**
 * Zama FHE configuration.
 *
 * We use the current @zama-fhe/sdk (v3.x) with its built-in `bscTestnet`
 * preset from `@zama-fhe/sdk/chains`. That preset carries exactly the
 * official BNB Smart Chain testnet protocol addresses:
 *   chainId 97, gatewayChainId 10901,
 *   acl 0x9Adac873Ae2f737AF011f0778305Cff0B220ac36,
 *   kms 0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB,
 *   inputVerifier 0xDd378841F0125656b97818d9d371e1027Df4c424,
 *   relayer https://relayer.testnet.zama.org,
 *   verifyingContractAddressDecryption 0x5D8BD78e2ea6bbE41f26dFe9fdaEAa349e077478,
 *   verifyingContractAddressInputVerification 0x483b9dE06E4E4C7D35CCf5837A1668487406D955
 * so no manual relayer config is needed. See src/fhe.ts.
 */
export const ZAMA_SDK_PACKAGE = '@zama-fhe/sdk';
export const ZAMA_CHAIN_PRESET = 'bscTestnet';

/** True once a real (non-placeholder) contract address is configured. */
export const IS_CONTRACT_CONFIGURED =
  /^0x[0-9a-fA-F]{40}$/.test(CONTRACT_ADDRESS) &&
  CONTRACT_ADDRESS.toLowerCase() !== '0x0000000000000000000000000000000000000000';

/**
 * Confidential settlement (ERC-7984), verified on-chain 2026-12-22.
 *
 * cUSDCMock is a proxy (implementation
 * 0xc2200ccdb8900a7678f0223528536332c2496795) with the standard ERC-7984
 * surface: confidentialTransferFrom / confidentialBalanceOf / setOperator /
 * isOperator / wrap. underlying() = USDCMock, rate() = 1, 6 decimals.
 * USDCMock.mint is permissionless (simulated read-only), so test balances
 * are free: mint USDCMock -> approve -> wrap into cUSDCMock.
 */
export const CUSDC_MOCK_ADDRESS = '0xbD875FBC6048461f703691793049Da082CeF9e78';
export const USDC_MOCK_ADDRESS = '0xf468c93b4f9c5fc72698d0674b7c5c61ced124dc';
export const CONFIDENTIAL_TOKEN_REGISTRY = '0x84c5B9669b1BA109D31096c64AFEF1473Ac4Db43';

/** cUSDCMock base units per whole token (6 decimals). Reserve price is
 *  quoted in whole cUSDCMock; payment due = allocation × reserve × this. */
export const PAYMENT_SCALE = 1_000_000n;

/**
 * True only once CONTRACT_ADDRESS points at the settlement build (the
 * constructor takes the cUSDCMock address and claim() pays confidentially).
 * Deployed 2026-12-24; settlementToken() verified on-chain as cUSDCMock.
 */
export const SETTLEMENT_DEPLOYED = true;
