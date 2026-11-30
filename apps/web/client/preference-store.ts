import { create } from "zustand";
import { persist, type PersistStorage } from "zustand/middleware";
import { defaults, preferenceFieldKey, preferenceFields, readPreferences, storageKey, type Preferences } from "./preferences.ts";

// One storage key per preference makes simultaneous edits to different fields independent.
let localSnapshot = defaults;
const storage: PersistStorage<Preferences> = {
  getItem: () => {
    localSnapshot = readPreferences();
    return { state: localSnapshot };
  },
  setItem(name, { state }) {
    try {
      for (const field of preferenceFields) {
        if (JSON.stringify(state[field]) !== JSON.stringify(localSnapshot[field]))
          localStorage.setItem(preferenceFieldKey(field), JSON.stringify(state[field]));
      }
      // Older clients still read the original flat snapshot.
      localStorage.setItem(name, JSON.stringify(readPreferences()));
    } catch {
      // Keep the in-memory change when browser storage is unavailable.
    } finally {
      localSnapshot = state;
    }
  },
  removeItem(name) {
    try {
      for (const field of preferenceFields) localStorage.removeItem(preferenceFieldKey(field));
      localStorage.removeItem(name);
    } catch {
      // Browser storage can be disabled.
    }
  },
};

export const usePreferences = create<Preferences>()(
  persist(() => defaults, { name: storageKey, storage }),
);

export function subscribePreferenceChanges() {
  const sync = (event: StorageEvent) => {
    if (event.key === null || event.key === storageKey || event.key.startsWith(storageKey + ".")) void usePreferences.persist.rehydrate();
  };
  window.addEventListener("storage", sync);
  return () => window.removeEventListener("storage", sync);
}
