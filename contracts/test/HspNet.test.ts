import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { initPoseidon, PolicyTree, prove, randomSalt, commitmentOf, terminateCurves, type Intent } from "./helpers/zk";

const Role = { None: 0, Signal: 1, Risk: 2, Execution: 3, Settlement: 4, Auditor: 5 };
const Status = { None: 0, Proposed: 1, Approved: 2, Rejected: 3, Executed: 4, Settled: 5, Expired: 6, Cancelled: 7 };

const POLICY = {
  maxPositionBps: 2000,
  maxDailyDrawdownBps: 1000,
  maxSlippageBps: 100,
  minRiskScore: 6000,
  maxTradesPerDay: 10,
  cooldownSeconds: 60,
  maxMandateTTL: 3600,
};

const usd = (n: number | string) => ethers.parseUnits(String(n), 6);
const e18 = (n: number | string) => ethers.parseUnits(String(n), 18);
const META = "0x" + "02".padEnd(66, "1") + "03".padEnd(66, "2"); // 66-byte dummy stealth meta-address

describe("HSP-Net · shielded agent economy", function () {
  before(async () => initPoseidon());
  after(async () => terminateCurves());

  async function deploy() {
    const [owner, signal, risk, exec, settle, auditor, outsider, guardian] = await ethers.getSigners();

    const usdc = await ethers.deployContract("MockUSDC3009");
    const whsk = await ethers.deployContract("MockERC20", ["Wrapped HSK", "WHSK", 18]);
    const weth = await ethers.deployContract("MockERC20", ["Wrapped Ether", "WETH", 18]);
    const router = await ethers.deployContract("MockSwapRouter");

    for (const t of [usdc, whsk, weth]) await (t as any).mint(owner.address, e18(10_000_000));
    await usdc.approve(router, ethers.MaxUint256);
    await whsk.approve(router, ethers.MaxUint256);
    await weth.approve(router, ethers.MaxUint256);
    await router.addLiquidity(usdc, whsk, usd(1_000_000), e18(2_000_000)); // 1 WHSK = 0.5 USDC
    await router.addLiquidity(usdc, weth, usd(1_000_000), e18(300)); // 1 WETH ≈ 3333 USDC

    const p3 = await ethers.deployContract("PoseidonT3");
    const p6 = await ethers.deployContract("PoseidonT6");
    const verifier = await ethers.deployContract("PolicyVerifier");

    const tree = new PolicyTree([
      { token: await usdc.getAddress(), cap: usd(50_000) }, // ZK cap > on-chain NAV cap → layered defence
      { token: await whsk.getAddress(), cap: e18(100_000) },
      { token: await weth.getAddress(), cap: e18(10) },
    ]);

    const govDeployer = await ethers.deployContract("GovernorDeployer");
    const vaultDeployer = await ethers.deployContract("VaultDeployer");
    const factory = await ethers.deployContract("VaultFactory", [
      govDeployer, vaultDeployer, verifier, p3, p6, usdc, router, [await whsk.getAddress(), await weth.getAddress()], tree.root, 86400,
    ]);

    const enc = (n: number) => ethers.zeroPadValue(ethers.toBeHex(n), 32);
    const agentSet = (s: { signal: string; risk: string; exec: string; settle: string; auditor: string }, k = 0) => [
      { agent: s.signal, role: Role.Signal, encPubKey: enc(k + 1), stealthMetaAddress: META, metadataURI: "ipfs://signal" },
      { agent: s.risk, role: Role.Risk, encPubKey: enc(k + 2), stealthMetaAddress: META, metadataURI: "ipfs://risk" },
      { agent: s.exec, role: Role.Execution, encPubKey: enc(k + 3), stealthMetaAddress: META, metadataURI: "ipfs://exec" },
      { agent: s.settle, role: Role.Settlement, encPubKey: enc(k + 4), stealthMetaAddress: META, metadataURI: "ipfs://settle" },
      { agent: s.auditor, role: Role.Auditor, encPubKey: enc(k + 5), stealthMetaAddress: "0x", metadataURI: "ipfs://auditor" },
    ];
    const created = async (rc: any) => {
      const ev = rc!.logs.map((l: any) => { try { return factory.interface.parseLog(l); } catch { return null; } }).find((e: any) => e?.name === "VaultCreated");
      return {
        vault: await ethers.getContractAt("AgentVault", ev!.args.vault),
        governor: await ethers.getContractAt("RiskGovernor", ev!.args.governor),
        registry: await ethers.getContractAt("AgentRegistry", ev!.args.registry),
      };
    };
    const rc = await (await factory.createVault(POLICY, agentSet({ signal: signal.address, risk: risk.address, exec: exec.address, settle: settle.address, auditor: auditor.address }), guardian.address)).wait();
    const { vault, governor, registry } = await created(rc);

    await usdc.approve(vault, ethers.MaxUint256);
    await vault.deposit(usdc, usd(100_000));

    return { owner, signal, risk, exec, settle, auditor, outsider, guardian, usdc, whsk, weth, router, verifier, registry, governor, vault, tree, factory, agentSet, created };
  }

  type Ctx = Awaited<ReturnType<typeof deploy>>;

  async function buyIntent(c: Ctx, usdIn = 5_000, slipBps = 50n): Promise<Intent> {
    const tokenIn = await c.usdc.getAddress();
    const tokenOut = await c.whsk.getAddress();
    const [, q] = await c.router.getAmountsOut(usd(usdIn), [tokenIn, tokenOut]);
    return { tokenIn, tokenOut, amountIn: usd(usdIn), minAmountOut: (q * (10_000n - slipBps)) / 10_000n, salt: randomSalt() };
  }

  async function propose(c: Ctx, intent: Intent, opts: { expiry?: number } = {}) {
    const nonce = await c.governor.nonces(c.signal.address);
    const { proof } = await prove(intent, c.tree, nonce, c.signal.address);
    const expiry = opts.expiry ?? (await time.latest()) + 1800;
    const params = {
      commitment: commitmentOf(intent),
      sealedIntentHash: ethers.keccak256(ethers.toUtf8Bytes("sealed-envelope")),
      evaluator: c.risk.address,
      executor: c.exec.address,
      evaluationFee: usd(1),
      expiry,
    };
    const tx = await c.governor.connect(c.signal).proposeMandate(params, proof);
    const rc = await tx.wait();
    const ev = rc!.logs.map((l) => { try { return c.governor.interface.parseLog(l); } catch { return null; } }).find((e) => e?.name === "MandateProposed");
    return { mandateId: ev!.args.mandateId as string, proof, params, nonce };
  }

  async function attest(c: Ctx, mandateId: string, intent: Intent, approve = true, score = 8500, signer = c.risk) {
    const att = {
      mandateId,
      commitment: commitmentOf(intent),
      approve,
      riskScore: score,
      reasonsHash: ethers.keccak256(ethers.toUtf8Bytes("encrypted-reasons")),
      feeReceiptHash: ethers.keccak256(ethers.toUtf8Bytes("hsp-receipt")),
      deadline: (await time.latest()) + 600,
    };
    const domain = { name: "HSP-Net RiskGovernor", version: "1", chainId: 31337, verifyingContract: await c.governor.getAddress() };
    const types = {
      RiskAttestation: [
        { name: "mandateId", type: "bytes32" }, { name: "commitment", type: "uint256" }, { name: "approve", type: "bool" },
        { name: "riskScore", type: "uint16" }, { name: "reasonsHash", type: "bytes32" }, { name: "feeReceiptHash", type: "bytes32" },
        { name: "deadline", type: "uint64" },
      ],
    };
    const sig = await signer.signTypedData(domain, types, att);
    return c.governor.connect(c.outsider).submitRiskAttestation(att, sig); // relayed by anyone
  }

  const execute = async (c: Ctx, mandateId: string, intent: Intent, who = c.exec) =>
    c.vault.connect(who).executeSwap(mandateId, intent, c.router, [intent.tokenIn, intent.tokenOut], (await time.latest()) + 600);

  // ─────────────────────────────────────────────────────────────────────

  describe("full mandate lifecycle", () => {
    it("propose (ZK) → attest (EIP-712) → execute (reveal) → settle, with hash-chained journal", async () => {
      const c = await loadFixture(deploy);
      const intent = await buyIntent(c);
      const { mandateId } = await propose(c, intent);

      let m = await c.governor.getMandate(mandateId);
      expect(m.status).to.equal(Status.Proposed);
      expect(m.commitment).to.equal(commitmentOf(intent));

      await expect(attest(c, mandateId, intent)).to.emit(c.governor, "MandateAttested").withArgs(mandateId, true, 8500, ethers.keccak256(ethers.toUtf8Bytes("encrypted-reasons")), ethers.keccak256(ethers.toUtf8Bytes("hsp-receipt")));
      expect((await c.governor.getMandate(mandateId)).status).to.equal(Status.Approved);

      const whskBefore = await c.whsk.balanceOf(c.vault);
      await expect(execute(c, mandateId, intent)).to.emit(c.vault, "SwapExecuted");
      expect(await c.whsk.balanceOf(c.vault)).to.be.gte(whskBefore + intent.minAmountOut);
      expect(await c.usdc.allowance(c.vault, c.router)).to.equal(0n); // zero residual approvals
      expect((await c.governor.getMandate(mandateId)).status).to.equal(Status.Executed);

      await expect(
        c.governor.connect(c.settle).recordSettlement(mandateId, ethers.id("hsp-settlement"), ethers.id("encrypted-log")),
      ).to.emit(c.governor, "MandateSettled");
      m = await c.governor.getMandate(mandateId);
      expect(m.status).to.equal(Status.Settled);

      // journal: Proposed, Approved, Executed, Settled → 4 linked entries
      expect(await c.governor.journalLength()).to.equal(4n);
      const heads = await c.governor.getDecisionChain(0, 10);
      expect(heads.length).to.equal(4);
      expect(heads[3]).to.equal(await c.governor.journalHead());
      const logs = await c.governor.queryFilter(c.governor.filters.JournalEntry());
      for (let i = 1; i < logs.length; i++) expect(logs[i].args.prevHead).to.equal(logs[i - 1].args.head);
      // recompute head[0] off-chain → anyone can audit the chain
      const coder = ethers.AbiCoder.defaultAbiCoder();
      const l0 = logs[0].args;
      const recomputed = ethers.keccak256(coder.encode(["bytes32", "uint256", "bytes32", "uint8", "bytes32", "uint256"], [ethers.ZeroHash, 0, l0.mandateId, l0.kind, l0.payloadHash, l0.timestamp]));
      expect(recomputed).to.equal(heads[0]);

      // reputation
      expect((await c.registry.getAgent(c.signal.address)).successes).to.equal(1);
      expect((await c.registry.getAgent(c.risk.address)).successes).to.equal(1);
    });

    it("never stores the plaintext intent before execution (only a Poseidon commitment)", async () => {
      const c = await loadFixture(deploy);
      const intent = await buyIntent(c);
      const { mandateId } = await propose(c, intent);
      const rc = await ethers.provider.getTransactionReceipt((await c.governor.queryFilter(c.governor.filters.MandateProposed(mandateId)))[0].transactionHash);
      const tx = await ethers.provider.getTransaction(rc!.hash);
      const whskHex = (await c.whsk.getAddress()).slice(2).toLowerCase();
      expect(tx!.data.toLowerCase()).to.not.include(whskHex); // token never appears in calldata
      expect(rc!.logs.map((l) => l.data.toLowerCase()).join("")).to.not.include(whskHex);
    });
  });

  describe("zero-knowledge policy gate", () => {
    it("rejects a tampered proof", async () => {
      const c = await loadFixture(deploy);
      const intent = await buyIntent(c);
      const nonce = await c.governor.nonces(c.signal.address);
      const { proof } = await prove(intent, c.tree, nonce, c.signal.address);
      proof.a[0] = (BigInt(proof.a[0]) + 1n).toString();
      await expect(
        c.governor.connect(c.signal).proposeMandate(
          { commitment: commitmentOf(intent), sealedIntentHash: ethers.ZeroHash, evaluator: c.risk.address, executor: c.exec.address, evaluationFee: 0, expiry: (await time.latest()) + 600 },
          proof,
        ),
      ).to.be.reverted;
    });

    it("rejects a valid proof attached to a different commitment", async () => {
      const c = await loadFixture(deploy);
      const intent = await buyIntent(c);
      const nonce = await c.governor.nonces(c.signal.address);
      const { proof } = await prove(intent, c.tree, nonce, c.signal.address);
      const other = { ...intent, amountIn: intent.amountIn * 3n };
      await expect(
        c.governor.connect(c.signal).proposeMandate(
          { commitment: commitmentOf(other), sealedIntentHash: ethers.ZeroHash, evaluator: c.risk.address, executor: c.exec.address, evaluationFee: 0, expiry: (await time.latest()) + 600 },
          proof,
        ),
      ).to.be.revertedWithCustomError(c.governor, "InvalidProof");
    });

    it("binds proofs to (nonce, proposer): a replayed proof is useless", async () => {
      const c = await loadFixture(deploy);
      const intent = await buyIntent(c);
      const { proof, params } = await propose(c, intent);
      await expect(c.governor.connect(c.signal).proposeMandate(params, proof)).to.be.revertedWithCustomError(c.governor, "InvalidProof");
    });

    it("cannot even PROVE an intent above the per-token cap or off the allowlist", async () => {
      const c = await loadFixture(deploy);
      const big = await buyIntent(c, 60_000); // cap is 50k
      await expect(prove(big, c.tree, 0n, c.signal.address)).to.be.rejected;
      // lying about the cap breaks the Merkle path
      await expect(prove(big, c.tree, 0n, c.signal.address, usd(1_000_000))).to.be.rejected;
      // a token outside the policy tree has no leaf at all
      const rogue = await ethers.deployContract("MockERC20", ["Rogue", "RUG", 18]);
      await expect(prove({ ...big, amountIn: usd(10), tokenOut: await rogue.getAddress() }, c.tree, 0n, c.signal.address)).to.be.rejected;
    });

    it("only registered Signal agents may propose", async () => {
      const c = await loadFixture(deploy);
      const intent = await buyIntent(c);
      const { proof } = await prove(intent, c.tree, 0n, c.outsider.address);
      await expect(
        c.governor.connect(c.outsider).proposeMandate(
          { commitment: commitmentOf(intent), sealedIntentHash: ethers.ZeroHash, evaluator: c.risk.address, executor: c.exec.address, evaluationFee: 0, expiry: (await time.latest()) + 600 },
          proof,
        ),
      ).to.be.revertedWithCustomError(c.governor, "NotRole");
    });
  });

  describe("risk attestation gate", () => {
    it("rejects attestations not signed by the designated evaluator", async () => {
      const c = await loadFixture(deploy);
      const intent = await buyIntent(c);
      const { mandateId } = await propose(c, intent);
      await expect(attest(c, mandateId, intent, true, 9000, c.outsider)).to.be.revertedWithCustomError(c.governor, "BadSignature");
    });

    it("a score below the policy floor is a rejection even if approve=true", async () => {
      const c = await loadFixture(deploy);
      const intent = await buyIntent(c);
      const { mandateId } = await propose(c, intent);
      await attest(c, mandateId, intent, true, 5000);
      expect((await c.governor.getMandate(mandateId)).status).to.equal(Status.Rejected);
      expect((await c.registry.getAgent(c.signal.address)).failures).to.equal(1);
      await expect(execute(c, mandateId, intent)).to.be.revertedWithCustomError(c.governor, "BadStatus");
    });

    it("explicit refusal blocks execution", async () => {
      const c = await loadFixture(deploy);
      const intent = await buyIntent(c);
      const { mandateId } = await propose(c, intent);
      await attest(c, mandateId, intent, false, 9500);
      await expect(execute(c, mandateId, intent)).to.be.revertedWithCustomError(c.governor, "BadStatus");
    });
  });

  describe("execution invariants (AgentVault)", () => {
    it("reveal must open the commitment", async () => {
      const c = await loadFixture(deploy);
      const intent = await buyIntent(c);
      const { mandateId } = await propose(c, intent);
      await attest(c, mandateId, intent);
      await expect(execute(c, mandateId, { ...intent, amountIn: intent.amountIn + 1n })).to.be.revertedWithCustomError(c.governor, "RevealMismatch");
    });

    it("only the designated executor can execute; mandates are single-use", async () => {
      const c = await loadFixture(deploy);
      const intent = await buyIntent(c);
      const { mandateId } = await propose(c, intent);
      await attest(c, mandateId, intent);
      await expect(execute(c, mandateId, intent, c.outsider)).to.be.revertedWithCustomError(c.vault, "NotExecutionAgent");
      await execute(c, mandateId, intent);
      await time.increase(120);
      await expect(execute(c, mandateId, intent)).to.be.revertedWithCustomError(c.governor, "BadStatus");
    });

    it("on-chain position cap (NAV-based) holds even when the ZK cap is wider", async () => {
      const c = await loadFixture(deploy);
      const intent = await buyIntent(c, 30_000); // ≤ 50k ZK cap, > 20% of 100k NAV
      const { mandateId } = await propose(c, intent);
      await attest(c, mandateId, intent);
      await expect(execute(c, mandateId, intent)).to.be.revertedWithCustomError(c.vault, "PositionTooLarge");
    });

    it("agents cannot loosen slippage beyond policy", async () => {
      const c = await loadFixture(deploy);
      const intent = await buyIntent(c, 5_000, 500n); // 5% slippage vs 1% policy
      const { mandateId } = await propose(c, intent);
      await attest(c, mandateId, intent);
      await expect(execute(c, mandateId, intent)).to.be.revertedWithCustomError(c.vault, "SlippageTooLoose");
    });

    it("enforces cooldown between trades", async () => {
      const c = await loadFixture(deploy);
      const i1 = await buyIntent(c, 1_000);
      const m1 = await propose(c, i1);
      await attest(c, m1.mandateId, i1);
      await execute(c, m1.mandateId, i1);
      const i2 = await buyIntent(c, 1_000);
      const m2 = await propose(c, i2);
      await attest(c, m2.mandateId, i2);
      await expect(execute(c, m2.mandateId, i2)).to.be.revertedWithCustomError(c.vault, "CooldownActive");
      await time.increase(61);
      await expect(execute(c, m2.mandateId, i2)).to.emit(c.vault, "SwapExecuted");
    });

    it("drawdown circuit breaker trips when NAV falls below the day-open floor", async () => {
      const c = await loadFixture(deploy);
      // buy WHSK, then crash WHSK price by dumping into the pool, then try another trade
      const i1 = await buyIntent(c, 19_000);
      const m1 = await propose(c, i1);
      await attest(c, m1.mandateId, i1);
      await execute(c, m1.mandateId, i1);
      await c.router.swapExactTokensForTokens(e18(5_000_000), 0, [await c.whsk.getAddress(), await c.usdc.getAddress()], c.owner.address, (await time.latest()) + 600);
      await time.increase(61);
      const i2 = await buyIntent(c, 1_000);
      const m2 = await propose(c, i2);
      await attest(c, m2.mandateId, i2);
      await expect(execute(c, m2.mandateId, i2)).to.be.revertedWithCustomError(c.vault, "DrawdownBreached");
    });

    it("only the human owner can withdraw capital", async () => {
      const c = await loadFixture(deploy);
      await expect(c.vault.connect(c.exec).withdraw(c.usdc, c.exec.address, 1)).to.be.revertedWithCustomError(c.vault, "OwnableUnauthorizedAccount");
    });
  });

  describe("governance & safety", () => {
    it("tightening is instant; loosening sits in the timelock", async () => {
      const c = await loadFixture(deploy);
      await c.governor.tightenPolicy({ ...POLICY, maxPositionBps: 1000 });
      expect((await c.governor.policy()).maxPositionBps).to.equal(1000);
      await expect(c.governor.tightenPolicy({ ...POLICY, maxPositionBps: 3000 })).to.be.revertedWithCustomError(c.governor, "NotLooser");

      await c.governor.queuePolicy({ ...POLICY, maxPositionBps: 3000 }, c.tree.root);
      await expect(c.governor.activateQueuedPolicy()).to.be.revertedWithCustomError(c.governor, "TimelockActive");
      await time.increase(86_401);
      await c.governor.activateQueuedPolicy();
      expect((await c.governor.policy()).maxPositionBps).to.equal(3000);
      expect(await c.governor.policyEpoch()).to.equal(3n);
    });

    it("guardian pause halts proposals and execution; only the owner resumes", async () => {
      const c = await loadFixture(deploy);
      const intent = await buyIntent(c);
      const { mandateId } = await propose(c, intent);
      await attest(c, mandateId, intent);
      await c.governor.connect(c.guardian).pause();
      await expect(execute(c, mandateId, intent)).to.be.revertedWithCustomError(c.governor, "SystemPaused");
      await expect(c.governor.connect(c.guardian).unpause()).to.be.revertedWithCustomError(c.governor, "OwnableUnauthorizedAccount");
      await c.governor.unpause();
      await expect(execute(c, mandateId, intent)).to.emit(c.vault, "SwapExecuted");
    });

    it("stale mandates can be expired by anyone", async () => {
      const c = await loadFixture(deploy);
      const intent = await buyIntent(c);
      const { mandateId } = await propose(c, intent, { expiry: (await time.latest()) + 120 });
      await expect(c.governor.expireMandate(mandateId)).to.be.revertedWithCustomError(c.governor, "NotYetExpired");
      await time.increase(200);
      await c.governor.connect(c.outsider).expireMandate(mandateId);
      expect((await c.governor.getMandate(mandateId)).status).to.equal(Status.Expired);
    });
  });

  describe("payment rails", () => {
    it("MockUSDC3009 settles an EIP-3009 authorization (HSP x402 'exact' scheme) exactly once", async () => {
      const c = await loadFixture(deploy);
      await c.usdc.mint(c.signal.address, usd(10));
      const nonce = ethers.hexlify(ethers.randomBytes(32));
      const msg = { from: c.signal.address, to: c.risk.address, value: usd(1), validAfter: 0, validBefore: (await time.latest()) + 300, nonce };
      const sig = await c.signal.signTypedData(
        { name: "USD Coin", version: "2", chainId: 31337, verifyingContract: await c.usdc.getAddress() },
        { TransferWithAuthorization: [
          { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
        ] },
        msg,
      );
      await c.usdc.connect(c.outsider).transferWithAuthorization(msg.from, msg.to, msg.value, msg.validAfter, msg.validBefore, nonce, sig);
      expect(await c.usdc.balanceOf(c.risk.address)).to.equal(usd(1));
      await expect(c.usdc.transferWithAuthorization(msg.from, msg.to, msg.value, msg.validAfter, msg.validBefore, nonce, sig)).to.be.revertedWithCustomError(c.usdc, "AuthUsed");
    });

    it("StealthAnnouncer emits ERC-5564 announcements", async () => {
      const c = await loadFixture(deploy);
      const ann = await ethers.deployContract("StealthAnnouncer");
      await expect(ann.connect(c.signal).announce(1, c.outsider.address, "0x02" + "ab".repeat(32), "0x7f")).to.emit(ann, "Announcement");
    });
  });
  describe("per-user isolation (VaultFactory)", () => {
    async function twoUsers() {
      const c = await deploy();
      const sg = await ethers.getSigners();
      const [userB, bSignal, bRisk, bExec, bSettle, bAuditor, bGuardian] = sg.slice(8, 15);
      const rc = await (await c.factory.connect(userB).createVault(
        POLICY,
        c.agentSet({ signal: bSignal.address, risk: bRisk.address, exec: bExec.address, settle: bSettle.address, auditor: bAuditor.address }, 10),
        bGuardian.address,
      )).wait();
      const b = await c.created(rc);
      return { c, b, userB, bSignal, bRisk, bExec, bGuardian };
    }

    it("the creator owns vault, governor and registry from block zero — no pending handover, factory keeps no power", async () => {
      const { c, b, userB } = await loadFixture(twoUsers);
      for (const x of [c.vault, c.governor, c.registry]) {
        expect(await x.owner()).to.equal(c.owner.address);
        expect(await x.pendingOwner()).to.equal(ethers.ZeroAddress);
      }
      for (const x of [b.vault, b.governor, b.registry]) expect(await x.owner()).to.equal(userB.address);
      // wiring is one-shot: nobody (not even the factory's wirer slot) can re-point the governor or registry
      await expect(c.governor.connect(c.outsider).setVault(c.outsider.address)).to.be.revertedWithCustomError(c.governor, "NotWirer");
      await expect(c.governor.setVault(c.outsider.address)).to.be.revertedWithCustomError(c.governor, "VaultAlreadySet");
      await expect(c.registry.connect(c.outsider).setGovernor(c.outsider.address)).to.be.revertedWithCustomError(c.registry, "NotWirer");
      expect(await c.factory.vaultCount()).to.equal(2);
      expect((await c.factory.vaultsOf(userB.address))[0].vault).to.equal(await b.vault.getAddress());
      expect(await c.factory.isVault(await b.vault.getAddress())).to.equal(true);
      expect(await c.factory.isGovernor(await b.governor.getAddress())).to.equal(true);
    });

    it("one user's agents cannot propose, evaluate or execute on another user's vault", async () => {
      const { c, b, bSignal, bExec } = await loadFixture(twoUsers);
      const intent = await buyIntent(c, 2_000);
      const nonce = await c.governor.nonces(bSignal.address);
      const { proof } = await prove(intent, c.tree, nonce, bSignal.address);
      const params = {
        commitment: commitmentOf(intent), sealedIntentHash: ethers.ZeroHash, evaluator: c.risk.address, executor: c.exec.address,
        evaluationFee: usd(1), expiry: (await time.latest()) + 1800,
      };
      // B's signal agent is not registered in A's registry
      await expect(c.governor.connect(bSignal).proposeMandate(params, proof)).to.be.revertedWithCustomError(c.governor, "NotRole");
      // B's governor refuses A's evaluator — roles are resolved against B's own registry
      const nonceB = await b.governor.nonces(bSignal.address);
      const pB = await prove(intent, c.tree, nonceB, bSignal.address);
      await expect(b.governor.connect(bSignal).proposeMandate(params, pB.proof)).to.be.revertedWithCustomError(b.governor, "NotRole");
      // B's executor cannot touch A's vault
      const { mandateId } = await propose(c, intent);
      await attest(c, mandateId, intent);
      await expect(execute(c, mandateId, intent, bExec)).to.be.revertedWithCustomError(c.vault, "NotExecutionAgent");
      await execute(c, mandateId, intent); // A's own executor still works
    });

    it("only the owner can withdraw, resume or change policy — other users and their guardians cannot", async () => {
      const { c, b, userB, bGuardian } = await loadFixture(twoUsers);
      await expect(c.vault.connect(userB).withdraw(c.usdc, userB.address, 1)).to.be.revertedWithCustomError(c.vault, "OwnableUnauthorizedAccount");
      await expect(c.governor.connect(bGuardian).pause()).to.be.revertedWithCustomError(c.governor, "NotGuardian");
      await c.governor.connect(c.guardian).pause();
      await expect(c.governor.connect(userB).unpause()).to.be.revertedWithCustomError(c.governor, "OwnableUnauthorizedAccount");
      await expect(c.governor.connect(userB).tightenPolicy({ ...POLICY, maxPositionBps: 100 })).to.be.revertedWithCustomError(c.governor, "OwnableUnauthorizedAccount");
      // B's system is unaffected by A's pause
      expect(await b.governor.paused()).to.equal(false);
      await c.governor.unpause();
      // and B controls B
      await b.governor.connect(bGuardian).pause();
      await b.governor.connect(userB).unpause();
    });

    it("a full mandate settles inside B's stack with B's agents, with an independent journal", async () => {
      const { c, b, bSignal, bRisk, bExec } = await loadFixture(twoUsers);
      await c.usdc.approve(b.vault, ethers.MaxUint256);
      await b.vault.deposit(c.usdc, usd(50_000));
      const before = await c.governor.journalLength();
      const intent = await buyIntent(c, 3_000);
      const nonce = await b.governor.nonces(bSignal.address);
      const { proof } = await prove(intent, c.tree, nonce, bSignal.address);
      const params = { commitment: commitmentOf(intent), sealedIntentHash: ethers.ZeroHash, evaluator: bRisk.address, executor: bExec.address, evaluationFee: usd(1), expiry: (await time.latest()) + 1800 };
      const rc = await (await b.governor.connect(bSignal).proposeMandate(params, proof)).wait();
      const mandateId = rc!.logs.map((l) => { try { return b.governor.interface.parseLog(l); } catch { return null; } }).find((e) => e?.name === "MandateProposed")!.args.mandateId;
      const att = { mandateId, commitment: commitmentOf(intent), approve: true, riskScore: 8000, reasonsHash: ethers.ZeroHash, feeReceiptHash: ethers.ZeroHash, deadline: (await time.latest()) + 600 };
      const domain = { name: "HSP-Net RiskGovernor", version: "1", chainId: 31337, verifyingContract: await b.governor.getAddress() };
      const types = { RiskAttestation: [
        { name: "mandateId", type: "bytes32" }, { name: "commitment", type: "uint256" }, { name: "approve", type: "bool" },
        { name: "riskScore", type: "uint16" }, { name: "reasonsHash", type: "bytes32" }, { name: "feeReceiptHash", type: "bytes32" }, { name: "deadline", type: "uint64" },
      ] };
      // A's risk agent signing for B's mandate is rejected (wrong evaluator)
      await expect(b.governor.submitRiskAttestation(att, await c.risk.signTypedData(domain, types, att))).to.be.revertedWithCustomError(b.governor, "BadSignature");
      await b.governor.submitRiskAttestation(att, await bRisk.signTypedData(domain, types, att));
      await b.vault.connect(bExec).executeSwap(mandateId, intent, c.router, [intent.tokenIn, intent.tokenOut], (await time.latest()) + 600);
      expect((await b.governor.getMandate(mandateId)).status).to.equal(Status.Executed);
      expect(await b.governor.journalLength()).to.equal(3n);
      expect(await c.governor.journalLength()).to.equal(before); // A's journal untouched
    });
  });
});
