import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';

export default buildModule('SealedBidLaunchpadModule', (m) => {
  const sealedBidLaunchpad = m.contract('SealedBidLaunchpad');

  return { sealedBidLaunchpad };
});
