// A few services peek at browser storage for UI prefs (e.g. crontab-guru reads
// localStorage 'lang'). Provide an inert polyfill so they fall back to defaults.
// Must be imported before the generated registry (ESM imports hoist, but
// import evaluation order follows declaration order).
if (!('localStorage' in globalThis)) {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() { return store.size; }
  };
}
export {};
