import { network } from 'hardhat';

// Deploy SealedBidLaunchpad and print its address.
//
// BNB Smart Chain testnet (chain 97, signed by the deployer whose key is in
// the Hardhat keystore — set it yourself, never paste a private key into
// chat or a file):
//   npx hardhat keystore set BSC_TESTNET_RPC_URL
//   npx hardhat keystore set BSC_TESTNET_PRIVATE_KEY
//   npx hardhat run scripts/deploy.ts --network bscTestnet
//
// Equivalent Ignition path (template style):
//   npx hardhat ignition deploy --network bscTestnet ignition/modules/SealedBidLaunchpad.ts
const connection = await network.create();
// Settlement token: cUSDCMock (ERC-7984) on BNB Smart Chain testnet.
const CUSDC_MOCK_BSC_TESTNET = '0xbD875FBC6048461f703691793049Da082CeF9e78';
const sealedBidLaunchpad = await connection.viem.deployContract('SealedBidLaunchpad', [
  CUSDC_MOCK_BSC_TESTNET,
]);

console.log(`SealedBidLaunchpad deployed to: ${sealedBidLaunchpad.address}`);
