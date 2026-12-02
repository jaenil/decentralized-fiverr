"use client";
import {
  createContext,
  useState,
  useEffect,
  useRef,
  useCallback,
  type ReactNode,
} from "react";
import axios from "axios";
import { useWallet } from "@solana/wallet-adapter-react";
import bs58 from "bs58";
import { getWorkerNonce, workerSignup } from "@/lib/api";
import { loadToken, saveToken, clearToken } from "@/lib/auth";
interface WorkerAuthState {
  token: string | null;
  status: "restoring" | "anonymous" | "authenticated";
  isLoggedIn: boolean;
  loading: boolean;
  error: string | null;
  login: () => Promise<boolean>;
  logout: () => void;
}
export const WorkerAuthContext = createContext<WorkerAuthState | null>(null);
export function WorkerAuthProvider({ children }: { children: ReactNode }) {
  const { publicKey, signMessage, connected, disconnect } = useWallet();
  const address = connected ? publicKey?.toBase58() : undefined;
  const previous = useRef<{ connected: boolean; address?: string }>({
    connected: false,
  });
  const [token, setToken] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const busy = useRef(false);
  const clear = useCallback(() => {
    generation.current += 1;
    busy.current = false;
    clearToken();
    localStorage.removeItem("dw_address");
    setToken(null);
    setLoading(false);
    setError(null);
  }, []);
  const logout = useCallback(() => {
    clear();
    Promise.resolve(disconnect()).catch(() => {
      /* Session is already cleared. */
    });
  }, [clear, disconnect]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- restore external browser storage after hydration
    setToken(loadToken());
    setReady(true);
    const onStorage = (event: StorageEvent) => {
      if (event.key !== "dw_token" && event.key !== null) return;
      generation.current += 1;
      busy.current = false;
      setToken(loadToken());
      setLoading(false);
      setError(null);
    };
    window.addEventListener("dw:session-expired", clear);
    window.addEventListener("storage", onStorage);
    return () => {
      generation.current += 1;
      window.removeEventListener("dw:session-expired", clear);
      window.removeEventListener("storage", onStorage);
    };
  }, [clear]);
  // Invalidate the session when the wallet disconnects or switches address.
  useEffect(() => {
    const old = previous.current;
    const bound = localStorage.getItem("dw_address");
    if (
      (old.connected && !connected) ||
      (old.address && address !== old.address) ||
      (address && bound && address !== bound)
    ) {
      clear();
    }
    previous.current = { connected, address };
  }, [address, connected, clear]);
  const login = useCallback(async () => {
    if (busy.current) return false;
    if (!address || !signMessage) {
      setError("Connect your wallet first");
      return false;
    }
    busy.current = true;
    const attempt = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const nonce = await getWorkerNonce();
      if (attempt !== generation.current) return false;
      const signature = bs58.encode(
        await signMessage(new TextEncoder().encode(nonce)),
      );
      if (attempt !== generation.current) return false;
      const result = await workerSignup({ address, nonce, signature });
      if (attempt !== generation.current) return false;
      localStorage.setItem("dw_address", address);
      saveToken(result.token);
      setToken(result.token);
      return true;
    } catch (cause) {
      if (attempt === generation.current) {
        const detail = axios.isAxiosError(cause)
          ? cause.response?.data?.message
          : undefined;
        setError(
          typeof detail === "string"
            ? detail
            : cause instanceof Error
              ? cause.message
              : "Login failed. Please try again.",
        );
      }
      return false;
    } finally {
      if (attempt === generation.current) {
        busy.current = false;
        setLoading(false);
      }
    }
  }, [address, signMessage]);
  return (
    <WorkerAuthContext.Provider
      value={{
        token,
        status: !ready ? "restoring" : token ? "authenticated" : "anonymous",
        isLoggedIn: Boolean(token),
        loading,
        error,
        login,
        logout,
      }}
    >
      {children}
    </WorkerAuthContext.Provider>
  );
}
