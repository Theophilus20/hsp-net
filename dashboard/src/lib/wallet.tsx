/**
 * Wallet connection for the public dashboard — any injected EIP-1193 wallet (MetaMask, OKX,
 * Rabby, Coinbase, or a wallet app's in-app browser on mobile). No third-party relay, no project id.
 *
 * sign-in  : EIP-191 personal_sign of a server challenge (free, no transaction)
 * operator : capital & policy transactions are built here and signed in the user's wallet
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPublicClient, createWalletClient, custom, http, getAddress, toHex, type Address, type Chain, type Hex } from "viem";
import { setAuthToken } from "../store";

declare global {
  interface Window {
    ethereum?: { request: (a: { method: string; params?: unknown[] }) => Promise<unknown>; on?: (e: string, f: (...a: any[]) => void) => void; removeListener?: (e: string, f: (...a: any[]) => void) => void };
  }
}

export const CHAINS: Record<number, Chain & { rpc: string; explorerUrl?: string }> = {
  133: {
    id: 133, name: "HashKey Chain Testnet", nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 },
    rpcUrls: { default: { http: ["https://testnet.hsk.xyz"] } }, rpc: "https://testnet.hsk.xyz",
    blockExplorers: { default: { name: "HSK Explorer", url: "https://testnet-explorer.hskchain.net" } }, explorerUrl: "https://testnet-explorer.hskchain.net",
  },
  177: {
    id: 177, name: "HashKey Chain", nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 },
    rpcUrls: { default: { http: ["https://mainnet.hsk.xyz"] } }, rpc: "https://mainnet.hsk.xyz",
    blockExplorers: { default: { name: "Blockscout", url: "https://hsk.blockscout.com" } }, explorerUrl: "https://hsk.blockscout.com",
  },
  31337: {
    id: 31337, name: "Local devnet", nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: ["http://127.0.0.1:8545"] } }, rpc: "http://127.0.0.1:8545",
  },
};

type Eip1193 = NonNullable<Window["ethereum"]>;
export interface WalletInfo { id: string; name: string; icon?: string; provider: Eip1193 }

/** EIP-6963: every installed wallet announces itself, so multiple extensions don't fight over window.ethereum. */
function useWalletDiscovery() {
  const [wallets, setWallets] = useState<WalletInfo[]>([]);
  useEffect(() => {
    const seen = new Map<string, WalletInfo>();
    const on = (e: Event) => {
      const d = (e as CustomEvent).detail as { info: { rdns: string; name: string; icon: string; uuid: string }; provider: Eip1193 };
      if (!d?.info || !d.provider) return;
      seen.set(d.info.rdns || d.info.uuid, { id: d.info.rdns || d.info.uuid, name: d.info.name, icon: d.info.icon, provider: d.provider });
      setWallets([...seen.values()]);
    };
    window.addEventListener("eip6963:announceProvider", on);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    // legacy wallets that only inject window.ethereum
    const legacy = setTimeout(() => {
      if (seen.size === 0 && window.ethereum) setWallets([{ id: "injected", name: "Browser wallet", provider: window.ethereum }]);
    }, 400);
    return () => {
      window.removeEventListener("eip6963:announceProvider", on);
      clearTimeout(legacy);
    };
  }, []);
  return wallets;
}

/** Resolves with the request result, or rejects with code "TIMEOUT" while letting the request finish later. */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(Object.assign(new Error("timeout"), { code: "TIMEOUT" })), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/** One-line diagnostic: which wallet, which step, which request, which error. */
function detail(wallet: string | undefined, step: string, method: string, e: unknown): string {
  const code = (e as { code?: number | string }).code;
  const msg = String((e as { shortMessage?: string }).shortMessage ?? (e as Error)?.message ?? e).slice(0, 140);
  return `${wallet ?? "browser wallet"} · ${step} · ${method} → ${code ?? "?"} ${msg}`;
}

/** Maps wallet errors to translation keys (or a raw message). */
function walletError(e: unknown): string {
  const code = (e as { code?: number | string }).code;
  if (code === "TIMEOUT" || code === -32002) return "walletPending";
  if (code === 4001 || code === "ACTION_REJECTED") return "walletRejected";
  if (code === 4100 || code === 4900 || code === 4901 || /not been authorized/i.test(String((e as Error)?.message))) return "walletUnauthorized";
  return String((e as { shortMessage?: string }).shortMessage ?? (e as Error).message ?? e);
}

export type Role = "visitor" | "operator";
interface Session { token: string; address: Address; role: Role; remaining: number | null }

interface WalletCtx {
  wallets: WalletInfo[];
  walletName: string | null;
  hasWallet: boolean;
  address: Address | null;
  walletChainId: number | null;
  session: Session | null;
  busy: "connecting" | "signing" | null;
  error: string | null;
  /** exact failing step, for support: "<wallet> · <step> · <method> → <code> <message>" */
  errorDetail: string | null;
  switchRefused: boolean;
  connect: (w?: WalletInfo) => Promise<void>;
  signIn: () => Promise<void>;
  disconnect: () => void;
  ensureChain: (id: number) => Promise<void>;
  switchNetwork: () => Promise<void>;
  switching: boolean;
  wrongNetwork: boolean;
  targetChainName: string | null;
  write: (p: { address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }) => Promise<Hex>;
  read: <R>(p: { address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }) => Promise<R>;
  /** plain native-token transfer (e.g. topping up your agents' gas); resolves after the receipt */
  sendValue: (to: Address, value: bigint) => Promise<Hex>;
  /** re-reads the session role from the server (creating a vault makes you its owner) */
  refreshSession: () => Promise<void>;
  setRemaining: (n: number | null) => void;
}

const Ctx = createContext<WalletCtx | null>(null);
const SS = "hspnet.session";

export function WalletProvider({ chainId, children }: { chainId?: number; children: ReactNode }) {
  const wallets = useWalletDiscovery();
  const [selectedId, setSelectedId] = useState<string | null>(() => localStorage.getItem("hspnet.wallet"));
  const selected = wallets.find((w) => w.id === selectedId) ?? (wallets.length === 1 ? wallets[0] : undefined);
  const discovered = selected?.provider ?? (typeof window !== "undefined" ? window.ethereum : undefined);
  // The provider we connected through. Signing / switching / sending ALWAYS go through this same
  // object — mixing providers (two extensions, or window.ethereum vs EIP-6963) causes error 4100.
  const [active, setActive] = useState<Eip1193 | undefined>(undefined);
  const eth = active ?? discovered;
  const [address, setAddress] = useState<Address | null>(null);
  const [walletChainId, setWalletChainId] = useState<number | null>(null);
  const [session, setSession] = useState<Session | null>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(SS) ?? "null");
    } catch {
      return null;
    }
  });
  const [busy, setBusy] = useState<WalletCtx["busy"]>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [switchRefused, setSwitchRefused] = useState(false);

  useEffect(() => void setAuthToken(session?.token ?? null), [session]);

  useEffect(() => {
    if (!eth) return;
    eth.request({ method: "eth_accounts" }).then((a) => {
      const acc = (a as string[])[0];
      if (acc) {
        setAddress(getAddress(acc));
        if (!active) setActive(eth);
      }
    }).catch(() => undefined);
    eth.request({ method: "eth_chainId" }).then((c) => setWalletChainId(parseInt(c as string, 16))).catch(() => undefined);
    const onAcc = (a: string[]) => {
      const next = a[0] ? getAddress(a[0]) : null;
      setAddress(next);
      setSession((s) => (s && next && s.address === next ? s : null)); // switching account ends the session
    };
    const onChain = (c: string) => setWalletChainId(parseInt(c, 16));
    eth.on?.("accountsChanged", onAcc);
    eth.on?.("chainChanged", onChain);
    return () => {
      eth.removeListener?.("accountsChanged", onAcc);
      eth.removeListener?.("chainChanged", onChain);
    };
  }, [eth]);

  useEffect(() => {
    if (session) sessionStorage.setItem(SS, JSON.stringify(session));
    else sessionStorage.removeItem(SS);
  }, [session]);

  const ensureChain = useCallback(async (id: number) => {
    if (!eth) throw new Error("no wallet");
    const hexId = `0x${id.toString(16)}`;
    try {
      await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hexId }] });
    } catch (e) {
      const c = CHAINS[id];
      if ((e as { code?: number }).code === 4902 && c) {
        await eth.request({
          method: "wallet_addEthereumChain",
          params: [{ chainId: hexId, chainName: c.name, nativeCurrency: c.nativeCurrency, rpcUrls: [c.rpc], blockExplorerUrls: c.explorerUrl ? [c.explorerUrl] : [] }],
        });
      } else throw e;
    }
    setWalletChainId(id);
  }, [eth]);

  const suggestSwitch = useRef(false);
  const [switching, setSwitching] = useState(false);
  const switchNetwork = useCallback(async () => {
    if (!chainId || chainId === 31337) return;
    setError(null);
    setErrorDetail(null);
    setSwitching(true);
    try {
      await withTimeout(ensureChain(chainId), 45_000);
      setSwitchRefused(false);
    } catch (e) {
      // a refused/unsupported network switch is NOT an account problem: sign-in still works
      const code = (e as { code?: number | string }).code;
      setError(code === 4001 ? "switchRejected" : code === "TIMEOUT" ? "walletPending" : "switchRefused");
      setErrorDetail(detail(selected?.name, "switch network", "wallet_switchEthereumChain", e));
      setSwitchRefused(true);
    } finally {
      setSwitching(false);
    }
  }, [chainId, ensureChain, selected]);

  // the moment a connection lands on the wrong network, ask the wallet to switch (like most dApps)
  useEffect(() => {
    if (!busy && address && suggestSwitch.current) {
      suggestSwitch.current = false;
      void switchNetwork();
    }
  }, [busy, address, switchNetwork]);

  const connect = useCallback(async (w?: WalletInfo) => {
    setError(null);
    const target = w ?? selected ?? (wallets.length === 1 ? wallets[0] : undefined);
    if (!target && wallets.length > 1) {
      setError("chooseWallet"); // several extensions installed: the menu shows a picker
      window.dispatchEvent(new Event("hspnet:open-wallet"));
      return;
    }
    const provider = target?.provider ?? eth;
    if (!provider) {
      setError("noWallet");
      return;
    }
    if (target) {
      setSelectedId(target.id);
      localStorage.setItem("hspnet.wallet", target.id);
    }
    setBusy("connecting");
    setActive(provider);
    const req = provider.request({ method: "eth_requestAccounts" }) as Promise<string[]>;
    // if the user approves after the timeout, still complete the connection
    req.then((a) => a?.[0] && setAddress(getAddress(a[0]))).catch(() => undefined);
    try {
      const a = await withTimeout(req, 30_000);
      setAddress(getAddress(a[0]));
      // network switching is NOT forced here — it happens on the first transaction, or via "Switch network"
      const current = parseInt((await withTimeout(provider.request({ method: "eth_chainId" }) as Promise<string>, 8_000).catch(() => "0x0")) as string, 16);
      setWalletChainId(current || null);
      if (chainId && chainId !== 31337 && current !== chainId && !switchRefused) suggestSwitch.current = true; // fired after busy clears
    } catch (e) {
      setError(walletError(e));
      setErrorDetail(detail(target?.name, "connect", "eth_requestAccounts", e));
    } finally {
      setBusy(null);
    }
  }, [eth, selected, wallets, chainId, switchRefused]);

  const signIn = useCallback(async () => {
    const prov = active ?? eth;
    if (!prov) return;
    setError(null);
    setErrorDetail(null);
    setBusy("signing");
    let step = "read account", method = "eth_requestAccounts";
    try {
      // 1. which account has this wallet authorized for this site right now?
      const authorized = async () => ((await withTimeout(prov.request({ method: "eth_requestAccounts" }) as Promise<string[]>, 30_000)) ?? []).map((a) => getAddress(a));
      let accs = await authorized();
      if (!accs[0]) throw Object.assign(new Error("no authorized account"), { code: 4100 });
      let signer = accs[0];
      if (signer !== address) setAddress(signer);

      // 2. server challenge for exactly that account
      step = "challenge"; method = "POST /api/auth/challenge";
      const challenge = async (a: Address) => (await fetch("/api/auth/challenge", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: a }) }).then((r) => r.json())).message as string;
      let message = await challenge(signer);

      // 3. personal_sign directly on the connected provider (hex-encoded UTF-8, [data, address])
      step = "sign"; method = "personal_sign";
      const sign = (a: Address, m: string) => withTimeout(prov.request({ method: "personal_sign", params: [toHex(m), a] }) as Promise<Hex>, 90_000);
      let signature: Hex;
      try {
        signature = await sign(signer, message);
      } catch (e) {
        if ((e as { code?: number }).code !== 4100) throw e;
        // the wallet says this account isn't authorized for the site: ask it to (re)grant access, then retry once
        step = "re-authorize"; method = "wallet_requestPermissions";
        await withTimeout(prov.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] }), 60_000).catch(() => undefined);
        accs = await authorized();
        if (!accs[0]) throw e;
        signer = accs[0];
        setAddress(signer);
        message = await challenge(signer);
        step = "sign (retry)"; method = "personal_sign";
        signature = await sign(signer, message);
      }

      // 4. verify on the server
      step = "verify"; method = "POST /api/auth/verify";
      const r = await fetch("/api/auth/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: signer, signature }) }).then((x) => x.json());
      if (r.error) throw new Error(r.error);
      setSession({ token: r.token, address: r.address, role: r.role, remaining: r.remaining ?? null });
    } catch (e) {
      setError(walletError(e));
      setErrorDetail(detail(selected?.name, step, method, e));
    } finally {
      setBusy(null);
    }
  }, [eth, active, address, selected]);

  const disconnect = useCallback(() => {
    setSession(null);
    setAddress(null);
    setActive(undefined);
  }, []);

  const read = useCallback(async <R,>(p: { address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }) => {
    const c = chainId ? CHAINS[chainId] : undefined;
    const pc = createPublicClient({ chain: c, transport: c ? http(c.rpc) : custom(eth!) });
    return (await pc.readContract(p as never)) as R;
  }, [chainId, eth]);

  const write = useCallback(async (p: { address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }) => {
    if (!eth || !address) throw new Error("connect a wallet first");
    if (chainId && walletChainId !== chainId) await ensureChain(chainId);
    const chain = chainId ? CHAINS[chainId] : undefined;
    const wc = createWalletClient({ account: address, chain, transport: custom(eth) });
    const hash = await wc.writeContract({ ...(p as object), account: address, chain } as never);
    const pc = createPublicClient({ chain, transport: chain ? http(chain.rpc) : custom(eth) });
    const rc = await pc.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new Error("transaction reverted");
    return hash;
  }, [eth, address, chainId, walletChainId, ensureChain]);

  const sendValue = useCallback(async (to: Address, v: bigint) => {
    if (!eth || !address) throw new Error("connect a wallet first");
    if (chainId && walletChainId !== chainId) await ensureChain(chainId);
    const chain = chainId ? CHAINS[chainId] : undefined;
    const wc = createWalletClient({ account: address, chain, transport: custom(eth) });
    const hash = await wc.sendTransaction({ account: address, chain, to, value: v } as never);
    const pc = createPublicClient({ chain, transport: chain ? http(chain.rpc) : custom(eth) });
    const rc = await pc.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new Error("transaction reverted");
    return hash;
  }, [eth, address, chainId, walletChainId, ensureChain]);

  const refreshSession = useCallback(async () => {
    if (!session?.token) return;
    const me = await fetch("/api/auth/me", { headers: { authorization: `Bearer ${session.token}` } }).then((r) => r.json()).catch(() => null);
    if (me?.address) setSession((cur) => (cur ? { ...cur, role: me.role, remaining: me.remaining ?? cur.remaining } : cur));
  }, [session?.token]);

  const value = useMemo<WalletCtx>(() => ({
    wallets, walletName: selected?.name ?? null,
    hasWallet: !!eth || wallets.length > 0, address, walletChainId, session: session && address && session.address === address ? session : session && !address ? session : null,
    busy, error, errorDetail, switchRefused, connect, signIn, disconnect, ensureChain, write, read, sendValue, refreshSession, switchNetwork, switching,
    wrongNetwork: !!(address && chainId && chainId !== 31337 && walletChainId && walletChainId !== chainId),
    targetChainName: chainId ? CHAINS[chainId]?.name ?? null : null,
    setRemaining: (n) => setSession((s) => (s ? { ...s, remaining: n } : s)),
  }), [wallets, selected, eth, address, walletChainId, chainId, session, busy, error, errorDetail, switchRefused, connect, signIn, disconnect, ensureChain, write, read, sendValue, refreshSession, switchNetwork, switching]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWallet() {
  const c = useContext(Ctx);
  if (!c) throw new Error("WalletProvider missing");
  return c;
}

/** Opens the wallet menu in the top bar (used by "Connect" buttons elsewhere on the page). */
export const openWalletMenu = () => {
  window.scrollTo({ top: 0, behavior: "smooth" });
  window.dispatchEvent(new Event("hspnet:open-wallet"));
};
