import { createContext, useCallback, useContext, useEffect, useState, ReactNode } from 'react';
import { useAuth } from './AuthContext';
import { useContextManager } from './ContextManager';
import { getMyModules } from '../api/modules';

/**
 * The modules the active business uses (spec 51, gap 20; design 20.5). The menus, the dashboard, the Offerings
 * tabs, Checkout and the customer's pages follow it. With no business in view (a platform or tenant screen)
 * nothing is filtered.
 */
interface ModulesContextType {
  /** The modules in use, or null when no business is in view. */
  modules: Set<string> | null;
  /** Whether a module is in use for the business in view (always true with no business in view). */
  isOn: (key: string) => boolean;
  /** Read them again (after a Features tab changed them). */
  reload: () => void;
}

const ModulesContext = createContext<ModulesContextType>({ modules: null, isOn: () => true, reload: () => {} });

export function ModulesProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const businessId = useContextManager().activeContext.businessId;
  const [modules, setModules] = useState<Set<string> | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!user || !businessId) { setModules(null); return; }
    let off = false;
    getMyModules(businessId)
      .then((keys) => { if (!off) setModules(new Set(keys)); })
      .catch(() => { if (!off) setModules(new Set()); });
    return () => { off = true; };
  }, [user, businessId, version]);

  const isOn = useCallback((key: string) => modules === null || modules.has(key), [modules]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return <ModulesContext.Provider value={{ modules, isOn, reload }}>{children}</ModulesContext.Provider>;
}

export function useModules(): ModulesContextType {
  return useContext(ModulesContext);
}
