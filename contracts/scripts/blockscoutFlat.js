/**
 * Blockscout verification for contracts whose standard-JSON input exceeds the explorer's
 * 100 KB request limit: flatten → strip comments (string-literal aware; comments do not affect
 * bytecode, only the metadata hash) → POST to the v2 flattened-code endpoint.
 *   node scripts/blockscoutFlat.js hskTestnet RiskGovernor MockUSDC3009 WHSK WETH WBTC
 */
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const net = process.argv[2];
const EXPLORER = { hskTestnet: "https://testnet-explorer.hskchain.net", hskMainnet: "https://hsk.blockscout.com" }[net];
const dep = JSON.parse(fs.readFileSync(path.resolve(__dirname, `../../deployments/${net}.json`), "utf8"));
const TARGETS = {
  RiskGovernor: ["contracts/RiskGovernor.sol", "RiskGovernor", dep.contracts.governor],
  MockUSDC3009: ["contracts/mocks/MockTokens.sol", "MockUSDC3009", dep.tokens.USDC.address],
  WHSK: ["contracts/mocks/MockTokens.sol", "MockERC20", dep.tokens.WHSK.address],
  WETH: ["contracts/mocks/MockTokens.sol", "MockERC20", dep.tokens.WETH.address],
  WBTC: ["contracts/mocks/MockTokens.sol", "MockERC20", dep.tokens.WBTC.address],
};

function stripComments(src) {
  let out = "", i = 0;
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === "\\" ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && n === "/") {
      while (i < src.length && src[i] !== "\n") i++;
    } else if (c === "/" && n === "*") {
      i = src.indexOf("*/", i + 2) + 2;
    } else {
      out += c;
      i++;
    }
  }
  return out.split("\n").map((l) => l.replace(/\s+$/, "")).filter((l) => l.trim() !== "").join("\n");
}

const flatCache = {};
function flat(file) {
  if (!flatCache[file]) {
    const raw = execSync(`npx hardhat flatten ${file}`, { cwd: path.resolve(__dirname, ".."), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    flatCache[file] = "// SPDX-License-Identifier: MIT\n" + stripComments(raw);
  }
  return flatCache[file];
}

async function verify(label) {
  const [file, name, address] = TARGETS[label];
  const source_code = flat(file);
  const body = {
    compiler_version: "v0.8.24+commit.e11b9ed9",
    source_code,
    is_optimization_enabled: true,
    optimization_runs: 800,
    contract_name: name,
    evm_version: "cancun",
    autodetect_constructor_args: true,
    license_type: "mit",
  };
  const res = await fetch(`${EXPLORER}/api/v2/smart-contracts/${address}/verification/via/flattened-code`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const text = await res.text();
  console.log(`${res.ok ? "→" : "✕"} ${label} ${address} · ${(JSON.stringify(body).length / 1024).toFixed(0)} KB · HTTP ${res.status} ${text.slice(0, 120)}`);
}

(async () => {
  for (const l of process.argv.slice(3)) await verify(l);
  // Blockscout verifies asynchronously; poll the contract endpoint
  await new Promise((r) => setTimeout(r, 25000));
  for (const l of process.argv.slice(3)) {
    const [, , address] = TARGETS[l];
    const j = await (await fetch(`${EXPLORER}/api/v2/smart-contracts/${address}`)).json().catch(() => ({}));
    const ok = j.is_verified || j.is_partially_verified;
    console.log(`${ok ? "✓" : "…"} ${l} ${address} verified=${!!j.is_verified} partial=${!!j.is_partially_verified} fully=${!!j.is_fully_verified}`);
  }
})();
