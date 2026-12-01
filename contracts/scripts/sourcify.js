/**
 * Sourcify verification (full match via compiler metadata) — used for contracts whose
 * standard-JSON payload exceeds the HSK Blockscout API's 100 KB request limit.
 *   node scripts/sourcify.js hskTestnet RiskGovernor MockUSDC3009 WHSK WETH WBTC
 */
const fs = require("fs");
const path = require("path");

const net = process.argv[2];
const chainId = { hskTestnet: "133", hskMainnet: "177" }[net];
if (!chainId) throw new Error("network must be hskTestnet or hskMainnet");
const dep = JSON.parse(fs.readFileSync(path.resolve(__dirname, `../../deployments/${net}.json`), "utf8"));

const TARGETS = {
  RiskGovernor: ["contracts/RiskGovernor.sol", "RiskGovernor", dep.contracts.governor],
  AgentVault: ["contracts/AgentVault.sol", "AgentVault", dep.contracts.vault],
  AgentRegistry: ["contracts/AgentRegistry.sol", "AgentRegistry", dep.contracts.registry],
  MockUSDC3009: ["contracts/mocks/MockTokens.sol", "MockUSDC3009", dep.tokens.USDC.address],
  WHSK: ["contracts/mocks/MockTokens.sol", "MockERC20", dep.tokens.WHSK.address],
  WETH: ["contracts/mocks/MockTokens.sol", "MockERC20", dep.tokens.WETH.address],
  WBTC: ["contracts/mocks/MockTokens.sol", "MockERC20", dep.tokens.WBTC.address],
};

async function verify(label) {
  const [file, name, address] = TARGETS[label];
  const art = path.resolve(__dirname, "../artifacts", file);
  const dbg = JSON.parse(fs.readFileSync(path.join(art, `${name}.dbg.json`), "utf8"));
  const bi = JSON.parse(fs.readFileSync(path.join(art, dbg.buildInfo), "utf8"));
  const metadata = JSON.parse(bi.output.contracts[file][name].metadata);
  const sources = {};
  for (const src of Object.keys(metadata.sources)) sources[src] = bi.input.sources[src].content;
  const res = await fetch(`https://sourcify.dev/server/v2/verify/metadata/${chainId}/${address}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sources, metadata }),
  });
  const body = await res.json().catch(() => ({}));
  if (!body.verificationId) {
    const already = body.customCode === "already_verified" || /already/i.test(body.message ?? "");
    console.log(`${already ? "✓" : "✕"} ${label} ${address} → ${already ? "already verified" : `${res.status} ${body.customCode ?? ""} ${body.message ?? ""}`}`);
    return;
  }
  // verification is asynchronous: poll the job
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const job = await (await fetch(`https://sourcify.dev/server/v2/verify/${body.verificationId}`)).json();
    if (job.isJobCompleted) {
      const m = job.contract?.match ?? job.contract?.runtimeMatch;
      console.log(`${m ? "✓" : "✕"} ${label} ${address} → sourcify ${m ?? job.error?.customCode ?? "failed"}`);
      return;
    }
  }
  console.log(`? ${label} ${address} → still pending (${body.verificationId})`);
}

(async () => {
  for (const l of process.argv.slice(3)) await verify(l);
})();
