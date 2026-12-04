import type { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox";
import dotenv from "dotenv";

dotenv.config();

const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.28",
    settings: {
      optimizer: {
        enabled: true,
        runs: 200
      },
      viaIR: true
    },
    // CoorReMandateGate is compiled for the paris EVM, like the gate the first v3.1 deployment verified on Sourcify
    // (testnet 0.0.11181592). v3.2 changes its source (reopen, audit hash on approve and reject), so its bytecode is new
    // and is pinned in backend/src/scripts/lib/testnetDeploy.ts and in test/CoorReMandateGate.test.js.
    overrides: {
      "contracts/CoorReMandateGate.sol": {
        version: "0.8.28",
        settings: { optimizer: { enabled: true, runs: 200 }, viaIR: true, evmVersion: "paris" }
      }
    }
  },
  networks: {
    hedera_testnet: {
      url: "https://testnet.hashio.io/api",
      chainId: 296,
      accounts: process.env.PRIVATE_KEY ? [process.env.PRIVATE_KEY] : [],
    },
  },
  // The installed gas reporter crashes after the run (strip-ansi/cli-table3 mismatch) and turns a
  // green run into exit code 1. Off by default; opt in with REPORT_GAS=true.
  gasReporter: {
    enabled: process.env.REPORT_GAS === "true",
  },
  paths: {
    sources: "./contracts",
    tests: "./test",
    cache: "./cache",
    artifacts: "./artifacts"
  },
};

export default config;
