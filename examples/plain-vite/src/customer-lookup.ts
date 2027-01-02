// Simulated slow customer server and lookup cache. Orders store only customer IDs; the lookup
// batches visible IDs into name requests and searches the same server when the user types or pastes.

import type { LookupEntry, LookupSearchPage, LookupSource } from "@nuagrid2/core/react";

type Customer = { readonly id: number; readonly name: string };

/** Recorded request entry for the server request log table. */
export type CustomerRequest = {
  readonly id: number;
  readonly operation: string;
  readonly result: string;
};

const ANSWER_MILLISECONDS = 900;
const FIRST_ID = 1;

const firstWords = "Northwind Harbor Lumen Fernway Copper Atlas Marlow Juniper Saltmarsh Birch Orchard Kestrel".split(
  " ",
);
const secondWords = ["Cafe", "Books", "Studio", "Roasters", "Inn", "Coworking", "Bakery", "Market", "Press", "Supply"];

/** 120 unique customer names plus a second "Harbor Books" so pasting that name is ambiguous. */
const seedCustomers: readonly Customer[] = [
  ...secondWords.flatMap((second) => firstWords.map((first) => `${first} ${second}`)),
  "Harbor Books",
].map((name, index) => ({ id: FIRST_ID + index, name }));

export const CUSTOMER_COUNT = seedCustomers.length;
/** Customer ID absent from the server, demonstrating an unresolved foreign key. */
export const UNKNOWN_CUSTOMER_ID = 9999;
/** Customer ID renamed by the toolbar button. */
export const RENAMED_CUSTOMER_ID = FIRST_ID;

export type CustomerServer = ReturnType<typeof createCustomerServer>;

/** Notifies `onRequest` when each simulated request starts and again when it completes or fails. */
export function createCustomerServer(areSearchesRefused: () => boolean, onRequest: (request: CustomerRequest) => void) {
  let customers = seedCustomers;
  let requestCount = 0;

  async function answer(operation: string, find: () => readonly Customer[]): Promise<readonly Customer[]> {
    const id = ++requestCount;
    onRequest({ id, operation, result: "Waiting…" });
    await new Promise((resolve) => setTimeout(resolve, ANSWER_MILLISECONDS));
    try {
      const found = find();
      onRequest({ id, operation, result: String(found.length) });
      return found;
    } catch (error) {
      onRequest({ id, operation, result: "Failed" });
      throw error;
    }
  }

  return {
    customersByIds: (ids: readonly unknown[]) =>
      answer(`Load ${ids.length} ${ids.length === 1 ? "ID" : "IDs"}`, () =>
        customers.filter(({ id }) => ids.includes(id)),
      ),
    searchCustomers: (searchText: string, limit = 50) =>
      answer(searchText === "" ? "Search (all customers)" : `Search “${searchText}”`, () => {
        if (areSearchesRefused()) throw new Error("Search failed");
        const wanted = searchText.toLowerCase();
        return customers.filter(({ name }) => name.toLowerCase().includes(wanted)).slice(0, limit);
      }),
    renameCustomer(id: number, name: string) {
      customers = customers.map((customer) => (customer.id === id ? { id, name } : customer));
    },
  };
}

/** Builds a `LookupSource` backed by `server`, plus `renameCustomer` to push out-of-band label updates. */
export function createCustomerLookup(server: CustomerServer) {
  const entries = new Map<unknown, LookupEntry>();
  const listeners = new Set<() => void>();
  const searches = new Map<string, Promise<LookupSearchPage>>();

  const reportEntriesChanged = () => listeners.forEach((listener) => listener());
  const entryOf = ({ id, name }: Customer): LookupEntry => ({ value: id, label: name });

  const source: LookupSource = {
    valueLookup: {
      getEntryForValue: (value) => entries.get(value),
      async loadMissingEntries(values) {
        const missing = values.filter((value) => !entries.has(value));
        if (missing.length === 0) return;
        for (const customer of await server.customersByIds(missing)) entries.set(customer.id, entryOf(customer));
        reportEntriesChanged();
      },
      subscribeEntriesChanged(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    searchLookup: {
      search({ searchText = "", limit } = {}) {
        const known = searches.get(searchText);
        if (known) return known;
        const search = server.searchCustomers(searchText, limit).then((found) => {
          // Cache entries found by search so selecting an option displays its name immediately.
          for (const customer of found) {
            if (!entries.has(customer.id)) entries.set(customer.id, entryOf(customer));
          }
          reportEntriesChanged();
          return { entries: found.map(({ id }) => entries.get(id)!) };
        });
        // Drop failed search promises from the cache so typing the same query again retries.
        search.catch(() => searches.delete(searchText));
        searches.set(searchText, search);
        return search;
      },
    },
  };

  return {
    source,
    renameCustomer(id: number, name: string) {
      server.renameCustomer(id, name);
      entries.set(id, { value: id, label: name });
      searches.clear();
      reportEntriesChanged();
    },
  };
}
