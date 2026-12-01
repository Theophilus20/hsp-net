/**
 * Verifies every HSP-Net contract on Blockscout from deployments/<network>.json.
 *   npx hardhat run scripts/verify.ts --network hskTestnet
 * Constructor arguments are reconstructed exactly as agents/src/chain.ts deployed them.
 */
import hre from "hardhat";
import { readFileSync } from "fs";
import { resolve } from "path";
import { privateKeyToAddress } from "./pk";

async function main() {
  const net = hre.network.name;
  const dep = JSON.parse(readFileSync(resolve(__dirname, `../../deployments/${net}.json`), "utf8"));
  const owner = privateKeyToAddress(process.env.DEPLOYER_PRIVATE_KEY!);
  const c = dep.contracts;
  const t = dep.tokens;
  const policy = {
    maxPositionBps: 1500,
    maxDailyDrawdownBps: 800,
    maxSlippageBps: 100,
    minRiskScore: 6000,
    maxTradesPerDay: 200,
    cooldownSeconds: Number(process.env.COOLDOWN_SECONDS || 5),
    maxMandateTTL: 1800,
  };
  const jobs: Array<[string, string, unknown[], string?]> = [
    ["MockUSDC3009", t.USDC.address, [], "contracts/mocks/MockTokens.sol:MockUSDC3009"],
    ["WHSK", t.WHSK.address, ["Wrapped HSK (sandbox)", "WHSK", 18], "contracts/mocks/MockTokens.sol:MockERC20"],
    ["WETH", t.WETH.address, ["Wrapped Ether (sandbox)", "WETH", 18], "contracts/mocks/MockTokens.sol:MockERC20"],
    ["WBTC", t.WBTC.address, ["Wrapped BTC (sandbox)", "WBTC", 8], "contracts/mocks/MockTokens.sol:MockERC20"],
    ["MockSwapRouter", c.router, [], "contracts/mocks/MockSwapRouter.sol:MockSwapRouter"],
    ["PoseidonT3", c.poseidonT3, [], "poseidon-solidity/PoseidonT3.sol:PoseidonT3"],
    ["PoseidonT6", c.poseidonT6, [], "poseidon-solidity/PoseidonT6.sol:PoseidonT6"],
    ["PolicyVerifier", c.verifier, [], "contracts/verifiers/PolicyVerifier.sol:PolicyVerifier"],
    ["AgentRegistry", c.registry, [owner]],
    ["RiskGovernor", c.governor, [owner, c.registry, c.verifier, c.poseidonT3, c.poseidonT6, policy, dep.policyRoot, 86400]],
    ["AgentVault", c.vault, [owner, c.governor, c.registry, t.USDC.address, c.router]],
    ["StealthAnnouncer", c.announcer, []],
  ];
  for (const [name, address, constructorArguments, contract] of jobs) {
    try {
      await hre.run("verify:verify", { address, constructorArguments, contract });
      console.log(`✓ ${name} ${address}`);
    } catch (e) {
      const m = String((e as Error).message);
      console.log(`${/already verified/i.test(m) ? "✓" : "✕"} ${name} ${address} ${/already verified/i.test(m) ? "(already verified)" : m.slice(0, 200)}`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
