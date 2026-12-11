import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api } from '../api.js';

const Ctx = createContext(null);
export const useConnections = () => useContext(Ctx);

const POLL_MS = 30000;

/** Shares live connection status (top bar dots) across all screens. */
export function ConnectionProvider({ children }) {
  const [status, setStatus] = useState({ source: { state: 'untested' }, target: { state: 'untested' } });
  const [apiDown, setApiDown] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setStatus(await api.connectionStatus());
      setApiDown(false);
    } catch {
      setApiDown(true);
      setStatus({ source: { state: 'untested' }, target: { state: 'untested' } });
    }
  }, []);

  const setSide = useCallback((side, s) => setStatus((prev) => ({ ...prev, [side]: s })), []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, POLL_MS);
    return () => clearInterval(t);
  }, [refresh]);

  return <Ctx.Provider value={{ status, refresh, setSide, apiDown }}>{children}</Ctx.Provider>;
}
