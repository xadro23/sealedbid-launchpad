import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Export the compiled ABI + bytecode for the frontend:
//   npx hardhat build && node scripts/export-abi.ts
// (or: npm run export-abi)
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const artifactPath = join(
  root,
  'artifacts',
  'contracts',
  'SealedBidLaunchpad.sol',
  'SealedBidLaunchpad.json',
);
const outPath = join(root, 'abi', 'SealedBidLaunchpad.json');

const artifact = JSON.parse(await readFile(artifactPath, 'utf8')) as {
  abi: unknown;
  bytecode: string;
  deployedBytecode: string;
};

const exported = {
  contractName: 'SealedBidLaunchpad',
  abi: artifact.abi,
  bytecode: artifact.bytecode,
  deployedBytecode: artifact.deployedBytecode,
};

await mkdir(dirname(outPath), { recursive: true });
await writeFile(outPath, `${JSON.stringify(exported, null, 2)}\n`);

const bytecodeBytes = (artifact.bytecode.length - 2) / 2;
const deployedBytes = (artifact.deployedBytecode.length - 2) / 2;
console.log(`Wrote ${outPath}`);
console.log(`bytecode: ${bytecodeBytes} bytes, deployedBytecode: ${deployedBytes} bytes`);
