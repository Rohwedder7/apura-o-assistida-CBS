import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { api, setUnauthorizedHandler, type User, userSchema } from "@/lib/api";
import { forgetReturnPath, rememberReturnPath } from "@/lib/return-path";

type Session = { status: "loading" } | { status: "anonymous" } | { status: "authenticated"; user: User };
type AuthContext = {
  session: Session;
  login(email: string, password: string): Promise<void>;
  registerFirstAdmin(name: string, email: string, password: string): Promise<void>;
  logout(): Promise<void>;
};

const Context = createContext<AuthContext | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>({ status: "loading" });
  // Lido pelo handler de 401 (registrado uma vez): só guarda destino se havia sessão ativa.
  const authedRef = useRef(false);
  const authenticated = useCallback((user: User) => {
    authedRef.current = true;
    setSession({ status: "authenticated", user });
  }, []);
  const anonymous = useCallback(() => {
    authedRef.current = false;
    setSession({ status: "anonymous" });
  }, []);
  const currentLocation = () => window.location.pathname + window.location.search;

  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (authedRef.current) rememberReturnPath(currentLocation());
      anonymous();
    });
    const controller = new AbortController();
    api("GET", "/auth/me", userSchema, undefined, controller.signal)
      .then(authenticated)
      .catch(() => {
        if (controller.signal.aborted) return;
        rememberReturnPath(currentLocation());
        anonymous();
      });
    return () => controller.abort();
  }, [anonymous, authenticated]);

  const value = useMemo<AuthContext>(() => ({
    session,
    async login(email, password) {
      authenticated(await api("POST", "/auth/login", userSchema, { email, password }));
    },
    async registerFirstAdmin(name, email, password) {
      authenticated(await api("POST", "/auth/register", userSchema, { name, email, password }));
    },
    async logout() {
      await api("POST", "/auth/logout", z.undefined()).catch(() => undefined);
      forgetReturnPath();
      anonymous();
    },
  }), [session, anonymous, authenticated]);

  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useAuth(): AuthContext {
  const value = useContext(Context);
  if (!value) throw new Error("useAuth fora do AuthProvider");
  return value;
}
