import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import {
  apiRequest,
  endSession,
  refreshAccessToken,
  storeTokens,
} from "@/lib/api";
import type { Profile, Tokens, UserProfile } from "@/types/api";

interface AuthContextValue {
  user: UserProfile | null;
  isHydrating: boolean;
  isAuthenticated: boolean;
  sessionState: "expired" | "unavailable" | null;
  restoreSession: () => void;
  login: (identifier: string, password: string) => Promise<void>;
  register: (
    username: string,
    email: string,
    password: string
  ) => Promise<void>;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [isHydrating, setIsHydrating] = useState(true);
  const [sessionState, setSessionState] = useState<"expired" | "unavailable" | null>(null);
  const [restoreAttempt, setRestoreAttempt] = useState(0);

  const refreshProfile = useCallback(async () => {
    const profile = await apiRequest<UserProfile>("/users/me");
    setUser(profile);
  }, []);

  useEffect(() => {
    let active = true;
    const expire = () => {
      setUser(null);
      setSessionState("expired");
    };
    window.addEventListener("kama:session-expired", expire);
    refreshAccessToken()
      .then((token) => active && token ? refreshProfile() : undefined)
      .catch(() => {
        if (active) setSessionState("unavailable");
      })
      .finally(() => {
        if (active) setIsHydrating(false);
      });
    return () => {
      active = false;
      window.removeEventListener("kama:session-expired", expire);
    };
  }, [refreshProfile, restoreAttempt]);

  const restoreSession = useCallback(() => {
    setIsHydrating(true);
    setSessionState(null);
    setRestoreAttempt(attempt => attempt + 1);
  }, []);

  const login = useCallback(
    async (identifier: string, password: string) => {
      const tokens = await apiRequest<Tokens>("/auth/login", {
        method: "POST",
        body: { identifier: identifier.trim(), password },
        skipAuth: true,
      });
      await storeTokens(tokens);
      await refreshProfile();
      setSessionState(null);
    },
    [refreshProfile]
  );

  const register = useCallback(
    async (username: string, email: string, password: string) => {
      await apiRequest<Profile>("/auth/register", {
        method: "POST",
        body: { username: username.trim(), email: email.trim(), password },
        skipAuth: true,
      });
      await login(username.trim(), password);
    },
    [login]
  );

  const logout = useCallback(async () => {
    await endSession(false);
    setUser(null);
  }, []);

  const logoutAll = useCallback(async () => {
    await endSession(true);
    setUser(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        isHydrating,
        isAuthenticated: user !== null,
        sessionState,
        restoreSession,
        login,
        register,
        logout,
        logoutAll,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
