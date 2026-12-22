import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';

// Settlement token: cUSDCMock (ERC-7984) on BNB Smart Chain testnet.
// Verified on-chain 2026-12-22: underlying USDCMock, rate 1, 6 decimals.
const CUSDC_MOCK_BSC_TESTNET = '0xbD875FBC6048461f703691793049Da082CeF9e78';

export default buildModule('SealedBidLaunchpadModule', (m) => {
  const sealedBidLaunchpad = m.contract('SealedBidLaunchpad', [CUSDC_MOCK_BSC_TESTNET]);

  return { sealedBidLaunchpad };
});
