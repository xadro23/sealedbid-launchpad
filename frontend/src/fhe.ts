/**
 * Zama FHE helpers — current SDK (@zama-fhe/sdk v3.x), bscTestnet preset.
 *
 * Why this SDK: it ships a built-in `bscTestnet` chain preset
 * (@zama-fhe/sdk/chains) with the official BNB Smart Chain testnet ACL /
 * KMS / input-verifier addresses, gateway chain ID 10901 and the testnet
 * relayer URL, and its API covers everything this app needs in one place:
 *
 *   const sdk = new ZamaSDK(createConfig({ chains: [bscTestnet], ... }));
 *
 *   // Encrypt bid amount + price (two euint64 values, ONE input proof):
 *   const { encryptedValues, inputProof } = await sdk.encrypt({
 *     values: [
 *       { value: amount, type: 'euint64' },
 *       { value: price,  type: 'euint64' },
 *     ],
 *     contractAddress, userAddress,
 *   });
 *
 *   // Publicly decrypt the aggregate total-demand handle (+ KMS proof
 *   // that finalizeSale verifies on-chain):
 *   const { clearValues, decryptionProof } =
 *     await sdk.decryption.decryptPublicValues([totalDemandHandle]);
 *
 *   // User-decrypt my own allocation / payment handles (only the owner
 *   // is ACL-entitled; the wallet signs an EIP-712 permit):
 *   const values = await sdk.decryption.decryptValues([
 *     { encryptedValue: allocationHandle, contractAddress },
 *   ]);
 *
 * The SDK is loaded lazily (dynamic import) so practice mode and first
 * paint stay light; the WASM only downloads when a user actually encrypts
 * a bid or decrypts a result on-chain.
 *
 * Season 5 lesson applied throughout: always pass EIP-55 checksummed
 * addresses (ethers getAddress) to the SDK — it rejects lowercase ones.
 */

import { getAddress } from 'ethers';
import { RPC_URL } from './config';

type Hex = `0x${string}`;

interface ZamaSdkLike {
  encrypt(params: {
    values: readonly { value: bigint; type: 'euint64' }[];
    contractAddress: Hex;
    userAddress: Hex;
  }): Promise<{ encryptedValues: readonly Hex[]; inputProof: Hex }>;
  decryption: {
    decryptPublicValues(handles: Hex[]): Promise<{
      clearValues: Record<string, unknown>;
      decryptionProof: Hex;
    }>;
    decryptValues(
      inputs: { encryptedValue: Hex; contractAddress: Hex }[],
    ): Promise<Record<string, unknown>>;
  };
}

let sdkPromise: Promise<ZamaSdkLike> | null = null;

function ethereumProvider(): unknown {
  const eth = (window as unknown as { ethereum?: unknown }).ethereum;
  if (!eth) {
    throw new Error(
      'No browser wallet found. Install MetaMask (or another EIP-1193 wallet) to bid on-chain — practice mode needs no wallet.',
    );
  }
  return eth;
}

export function getZamaSdk(): Promise<ZamaSdkLike> {
  if (!sdkPromise) {
    sdkPromise = (async () => {
      const [{ ZamaSDK }, { createConfig }, { web }, { bscTestnet }] =
        await Promise.all([
          import('@zama-fhe/sdk'),
          import('@zama-fhe/sdk/ethers'),
          import('@zama-fhe/sdk/web'),
          import('@zama-fhe/sdk/chains'),
        ]);
      // Official bscTestnet preset; only the RPC endpoint is pinned to the
      // public BNB dataseed node from config.ts.
      const chain = { ...bscTestnet, network: RPC_URL };
      const config = createConfig({
        chains: [chain],
        ethereum: ethereumProvider() as never,
        relayers: { [chain.id]: web() },
      });
      return new ZamaSDK(config) as unknown as ZamaSdkLike;
    })();
    // Allow a retry if initialization failed (e.g. wallet not ready yet).
    sdkPromise.catch(() => {
      sdkPromise = null;
    });
  }
  return sdkPromise;
}

function checksummed(address: string): Hex {
  return getAddress(address) as Hex;
}

/**
 * Encrypt a bid's amount and price together so placeBid receives two
 * externalEuint64 handles bound by a single input proof.
 */
export async function encryptBid(
  contractAddress: string,
  userAddress: string,
  amount: bigint,
  price: bigint,
): Promise<{ encAmount: Hex; encPrice: Hex; inputProof: Hex }> {
  const sdk = await getZamaSdk();
  const { encryptedValues, inputProof } = await sdk.encrypt({
    values: [
      { value: amount, type: 'euint64' },
      { value: price, type: 'euint64' },
    ],
    contractAddress: checksummed(contractAddress),
    userAddress: checksummed(userAddress),
  });
  if (encryptedValues.length !== 2) {
    throw new Error('Encryption returned an unexpected number of handles.');
  }
  return { encAmount: encryptedValues[0], encPrice: encryptedValues[1], inputProof };
}

/** Handle keys may come back cased differently — match loosely. */
function pickClearValue(
  clearValues: Record<string, unknown>,
  handle: string,
): unknown {
  const key =
    Object.keys(clearValues).find(
      (k) => k.toLowerCase() === handle.toLowerCase(),
    ) ?? Object.keys(clearValues)[0];
  return key !== undefined ? clearValues[key] : undefined;
}

/**
 * Publicly decrypt the aggregate total-demand handle (the one value the
 * contract makes publicly decryptable at close). Returns the cleartext
 * total plus the KMS decryption proof finalizeSale verifies on-chain.
 */
export async function publicDecryptTotalDemand(
  totalDemandHandle: string,
): Promise<{ totalDemand: bigint; decryptionProof: Hex }> {
  const sdk = await getZamaSdk();
  const { clearValues, decryptionProof } =
    await sdk.decryption.decryptPublicValues([totalDemandHandle as Hex]);
  const raw = pickClearValue(clearValues, totalDemandHandle);
  if (raw === undefined) {
    throw new Error('Relayer returned no clear value for total demand.');
  }
  return { totalDemand: BigInt(raw as bigint | number | string), decryptionProof };
}

/**
 * User-decrypt handles that only their owner may open (my allocation and
 * payment). The wallet signs a decryption permit; nobody else — not even
 * the seller — can read these values.
 */
export async function userDecryptHandles(
  contractAddress: string,
  handles: string[],
): Promise<bigint[]> {
  const sdk = await getZamaSdk();
  const values = await sdk.decryption.decryptValues(
    handles.map((h) => ({
      encryptedValue: h as Hex,
      contractAddress: checksummed(contractAddress),
    })),
  );
  return handles.map((h) => {
    const raw = pickClearValue(values, h);
    if (raw === undefined) {
      throw new Error('Relayer returned no clear value for one of your handles.');
    }
    return BigInt(raw as bigint | number | string);
  });
}
