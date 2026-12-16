import fhevmPlugin from '@fhevm/hardhat-plugin-v3';
import hardhatToolboxViemPlugin from '@nomicfoundation/hardhat-toolbox-viem';
import { configVariable, defineConfig } from 'hardhat/config';

export default defineConfig({
  plugins: [hardhatToolboxViemPlugin, fhevmPlugin],
  solidity: {
    profiles: {
      default: {
        version: '0.8.27',
      },
      production: {
        version: '0.8.27',
        settings: {
          optimizer: {
            enabled: true,
            runs: 200,
          },
        },
      },
    },
  },
  networks: {
    hardhatMainnet: {
      type: 'edr-simulated',
      chainType: 'l1',
    },
    localhost: {
      type: 'http',
      chainType: 'l1',
      chainId: 31337,
      url: 'http://127.0.0.1:8545',
    },
    // BNB Smart Chain testnet (chain 97) — Zama Season 6 target network.
    // Set both values in the Hardhat keystore before deploying; never paste
    // a private key into chat or a file:
    //   npx hardhat keystore set BSC_TESTNET_RPC_URL
    //   npx hardhat keystore set BSC_TESTNET_PRIVATE_KEY
    bscTestnet: {
      type: 'http',
      chainType: 'l1',
      chainId: 97,
      url: configVariable('BSC_TESTNET_RPC_URL'),
      accounts: [configVariable('BSC_TESTNET_PRIVATE_KEY')],
    },
  },
});
