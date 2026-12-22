import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import type { ReactNode } from "react";
import { authService } from "@/services/authService";
import type {
    AuthenticatedUser,
    LoginRequest,
    LoginResponse,
    RegisterRequest,
    TokenResponse
} from "@/types/auth";

type AuthTokens = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
};

type AuthContextValue = {
  user: AuthenticatedUser | null;
  isLoading: boolean;
  tokens: AuthTokens | null;
  login: (payload: LoginRequest) => Promise<void>;
  register: (payload: RegisterRequest) => Promise<AuthenticatedUser>;
  logout: () => Promise<void>;
  refresh: (force?: boolean) => Promise<boolean>;
  reloadUser: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const STORAGE_KEY = "zhiguang_auth_tokens";
const USER_STORAGE_KEY = "zhiguang_current_user";

const readStoredTokens = (): AuthTokens | null => {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthTokens;
    if (!parsed.accessToken || !parsed.refreshToken || !parsed.expiresAt) return null;
    return parsed;
  } catch {
    return null;
  }
};

const persistTokens = (tokens: AuthTokens | null) => {
  if (typeof window === "undefined") {
    return;
  }
  if (!tokens) {
    localStorage.removeItem(STORAGE_KEY);
    return;
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(tokens));
};

const readStoredUser = (): AuthenticatedUser | null => {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(USER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthenticatedUser;
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
};

const persistUser = (user: AuthenticatedUser | null) => {
  if (typeof window === "undefined") return;
  if (!user) {
    localStorage.removeItem(USER_STORAGE_KEY);
    return;
  }
  try {
    localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(user));
  } catch {
    // ignore
  }
};

const parseInstantToMillis = (value: string): number => {
  const numeric = Number(value);
  if (!Number.isNaN(numeric)) {
    return numeric > 1e12 ? numeric : numeric * 1000;
  }
  const t = Date.parse(value);
  return Number.isNaN(t) ? Date.now() + 10 * 60 * 1000 : t;
};

const toTokens = (token: TokenResponse): AuthTokens => ({
  accessToken: token.accessToken,
  refreshToken: token.refreshToken,
  expiresAt: parseInstantToMillis(token.accessTokenExpiresAt)
});

type AuthProviderProps = {
  children: ReactNode;
};

export const AuthProvider = ({ children }: AuthProviderProps) => {
  const [tokens, setTokens] = useState<AuthTokens | null>(() => readStoredTokens());
  const [user, setUser] = useState<AuthenticatedUser | null>(() => readStoredUser());
  const [isLoading, setIsLoading] = useState<boolean>(!!tokens);
  const refreshing = useRef<{ session: AuthTokens; task: Promise<boolean> } | null>(null);
  const fetchingRef = useRef<Promise<void> | null>(null);

  const fetchUser = useCallback(async (accessToken: string) => {
    try {
      const profile = await authService.fetchCurrentUser(accessToken);
      if (readStoredTokens()?.accessToken !== accessToken) return;
      setUser(profile);
      persistUser(profile);
    } catch (error) {
      if (readStoredTokens()?.accessToken !== accessToken) return;
      console.error("获取用户信息失败", error);
      setUser(null);
      setTokens(null);
      persistTokens(null);
      persistUser(null);
    }
  }, []);

  useEffect(() => {
    if (!tokens) {
      setIsLoading(false);
      return;
    }

    if (!fetchingRef.current) {
      const task = fetchUser(tokens.accessToken).finally(() => {
        fetchingRef.current = null;
        setIsLoading(false);
      });
      fetchingRef.current = task;
    }
  }, [tokens, fetchUser]);

  

  const login = useCallback(
    async (payload: LoginRequest) => {
      const response = await authService.login(payload);
      const nextTokens = toTokens(response.token);
      setTokens(nextTokens);
      persistTokens(nextTokens);
      setUser(response.user);
      persistUser(response.user);
      await fetchUser(nextTokens.accessToken);
    },
    [fetchUser]
  );

  const register = useCallback(async (payload: RegisterRequest) => {
    const result = await authService.register(payload);
    // 注册成功后直接登录：写入令牌与用户信息
    const nextTokens = toTokens(result.token);
    setTokens(nextTokens);
    persistTokens(nextTokens);
    const userInfo = result.user as AuthenticatedUser;
    setUser(userInfo);
    persistUser(userInfo);
    // 为保证信息最新，拉取一次 /auth/me
    await fetchUser(nextTokens.accessToken);
    return userInfo;
  }, [fetchUser]);

  const logout = useCallback(async () => {
    // 先清除本地会话，迟到的刷新响应不能恢复已退出的账号。
    setTokens(null);
    setUser(null);
    persistTokens(null);
    persistUser(null);
    if (tokens) {
      try {
        await authService.logout({ refreshToken: tokens.refreshToken }, tokens.accessToken);
      } catch (error) {
        console.warn("注销请求失败，已清除本地状态", error);
      }
    }
  }, [tokens]);

  const refresh = useCallback(async (force = false) => {
    if (!tokens || (!force && Date.now() < tokens.expiresAt - 5_000)) return false;
    // 定时续期与请求遇到 401 时共用同一次刷新，避免重复使用刷新令牌。
    if (refreshing.current?.session === tokens) return refreshing.current.task;
    const task = authService.refresh(tokens.refreshToken).then(result => {
      if (readStoredTokens()?.refreshToken !== tokens.refreshToken) return false;
      const nextTokens = toTokens(result);
      persistTokens(nextTokens);
      setTokens(nextTokens);
      return true;
    }).catch(async error => {
      if (readStoredTokens()?.refreshToken !== tokens.refreshToken) return false;
      console.error("刷新登录状态失败", error);
      await logout();
      return false;
    }).finally(() => {
      if (refreshing.current?.session === tokens) refreshing.current = null;
    });
    refreshing.current = { session: tokens, task };
    return task;
  }, [tokens, logout]);

  const reloadUser = useCallback(async () => {
    if (!tokens) return;
    await fetchUser(tokens.accessToken);
  }, [tokens, fetchUser]);

  useEffect(() => {
    if (!tokens) {
      return;
    }
    const timer = window.setInterval(() => {
      void refresh();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [tokens, refresh]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      tokens,
      isLoading,
      login,
      register,
      logout,
      refresh,
      reloadUser
    }),
    [user, tokens, isLoading, login, register, logout, refresh, reloadUser]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth 必须在 AuthProvider 内部使用");
  }
  return context;
};
