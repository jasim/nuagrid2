import { useSyncExternalStore } from "react";

/** The part of the page's address from the #. Where an app has a page for each address, these examples show something else on the same page. */
export function usePageHash(): string {
  return useSyncExternalStore(subscribeToHash, () => window.location.hash);
}

function subscribeToHash(listener: () => void): () => void {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}
