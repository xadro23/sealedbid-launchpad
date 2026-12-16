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

// PLACEHOLDER — contract not deployed yet. The all-zero address keeps the
// UI in practice mode (IS_CONTRACT_CONFIGURED === false) until the real
// checksummed address is pasted here.
export const CONTRACT_ADDRESS = '0x0000000000000000000000000000000000000000';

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
