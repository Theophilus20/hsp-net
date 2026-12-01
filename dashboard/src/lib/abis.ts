// Minimal ABIs for operator actions signed in the user's own wallet.
const policyTuple = {
  type: "tuple",
  components: [
    { name: "maxPositionBps", type: "uint16" },
    { name: "maxDailyDrawdownBps", type: "uint16" },
    { name: "maxSlippageBps", type: "uint16" },
    { name: "minRiskScore", type: "uint16" },
    { name: "maxTradesPerDay", type: "uint16" },
    { name: "cooldownSeconds", type: "uint32" },
    { name: "maxMandateTTL", type: "uint32" },
  ],
} as const;

export const vaultAbi = [
  { type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "deposit", stateMutability: "nonpayable", inputs: [{ name: "token", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ name: "token", type: "address" }, { name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
] as const;

export const ownable2StepAbi = [
  { type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "pendingOwner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "acceptOwnership", stateMutability: "nonpayable", inputs: [], outputs: [] },
] as const;

export const erc20Abi = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "allowance", stateMutability: "view", inputs: [{ name: "o", type: "address" }, { name: "s", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "s", type: "address" }, { name: "v", type: "uint256" }], outputs: [{ type: "bool" }] },
] as const;

export const governorAbi = [
  { type: "function", name: "paused", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
  { type: "function", name: "pause", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "unpause", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "policy", stateMutability: "view", inputs: [], outputs: [{ ...policyTuple, name: "" }] },
  { type: "function", name: "policyRoot", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "tightenPolicy", stateMutability: "nonpayable", inputs: [{ ...policyTuple, name: "p" }], outputs: [] },
  { type: "function", name: "queuePolicy", stateMutability: "nonpayable", inputs: [{ ...policyTuple, name: "p" }, { name: "root", type: "uint256" }], outputs: [] },
  { type: "function", name: "activateQueuedPolicy", stateMutability: "nonpayable", inputs: [], outputs: [] },
  {
    type: "function", name: "queuedPolicy", stateMutability: "view", inputs: [],
    outputs: [{ ...policyTuple, name: "policy" }, { name: "root", type: "uint256" }, { name: "eta", type: "uint64" }, { name: "exists", type: "bool" }],
  },
] as const;

/** VaultFactory.createVault(policy, agents[], guardian) — deploys a vault + governor + registry owned by the caller. */
export const factoryAbi = [
  {
    type: "function", name: "createVault", stateMutability: "nonpayable",
    inputs: [
      { name: "policy", ...policyTuple },
      {
        name: "agents", type: "tuple[]",
        components: [
          { name: "agent", type: "address" }, { name: "role", type: "uint8" }, { name: "encPubKey", type: "bytes32" },
          { name: "stealthMetaAddress", type: "bytes" }, { name: "metadataURI", type: "string" },
        ],
      },
      { name: "guardian", type: "address" },
    ],
    outputs: [{ name: "id", type: "uint256" }, { name: "vault", type: "address" }, { name: "governor", type: "address" }, { name: "registry", type: "address" }],
  },
  { type: "function", name: "ownerVaultCount", stateMutability: "view", inputs: [{ name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

/** Sandbox tokens on test networks are public-mint (faucet). */
export const mintAbi = [
  { type: "function", name: "mint", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
] as const;
