import { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox";
import * as dotenv from "dotenv";
dotenv.config({ path: "../.env" });

const accounts = process.env.DEPLOYER_PRIVATE_KEY ? [process.env.DEPLOYER_PRIVATE_KEY] : [];

const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.24",
    settings: {
      optimizer: { enabled: true, runs: 800 },
      viaIR: process.env.VIA_IR === "1",
      evmVersion: "cancun", // HSK Chain is an OP-Stack L2 (Ecotone+), Cancun opcodes available
    },
    overrides: {
      // Poseidon libraries are hand-written assembly: the legacy pipeline compiles them in seconds,
      // viaIR takes tens of minutes and gains nothing.
      "contracts/lib/PoseidonDeps.sol": {
        version: "0.8.24",
        settings: { optimizer: { enabled: true, runs: 200 }, viaIR: false, evmVersion: "cancun" },
      },
    },
  },
  networks: {
    hardhat: { chainId: 31337, allowUnlimitedContractSize: false },
    localhost: { url: "http://127.0.0.1:8545", chainId: 31337 },
    hskTestnet: { url: process.env.HSK_TESTNET_RPC || "https://testnet.hsk.xyz", chainId: 133, accounts },
    hskMainnet: { url: process.env.HSK_MAINNET_RPC || "https://mainnet.hsk.xyz", chainId: 177, accounts },
    sepolia: { url: process.env.SEPOLIA_RPC || "https://ethereum-sepolia-rpc.publicnode.com", chainId: 11155111, accounts },
  },
  etherscan: {
    apiKey: { hskMainnet: "blockscout", hskTestnet: "blockscout" },
    customChains: [
      { network: "hskMainnet", chainId: 177, urls: { apiURL: "https://hsk.blockscout.com/api", browserURL: "https://hsk.blockscout.com" } },
      { network: "hskTestnet", chainId: 133, urls: { apiURL: "https://testnet-explorer.hskchain.net/api", browserURL: "https://testnet-explorer.hskchain.net" } },
    ],
  },
  sourcify: { enabled: false },
  gasReporter: { enabled: process.env.REPORT_GAS === "1", currency: "USD" },
  mocha: { timeout: 120_000 },
};

export default config;
