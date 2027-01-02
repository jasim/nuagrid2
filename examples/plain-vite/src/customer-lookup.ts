// The customers on a slow server, and a lookup that keeps the names the page has read from it. The orders hold only the
// ids, so the grid asks the lookup for the names of the cells on screen, and for what the user types or pastes.

import type { LookupEntry, LookupSearchPage, LookupSource } from "@nuagrid2/core/react";

type Customer = { readonly id: number; readonly name: string };

/** What the page shows of a request: what was asked, and how many customers came back, once they have. */
export type CustomerRequest = { readonly id: number; readonly asked: string; readonly answer: string | null };

const ANSWER_MILLISECONDS = 900;
const FIRST_ID = 1;

const firstWords = "Northwind Harbor Lumen Fernway Copper Atlas Marlow Juniper Saltmarsh Birch Orchard Kestrel".split(
  " ",
);
const secondWords = ["Cafe", "Books", "Studio", "Roasters", "Inn", "Coworking", "Bakery", "Market", "Press", "Supply"];

/** 120 customers with names of their own, and a second Harbor Books, whose name alone does not say which is meant. */
const seedCustomers: readonly Customer[] = [
  ...secondWords.flatMap((second) => firstWords.map((first) => `${first} ${second}`)),
  "Harbor Books",
].map((name, index) => ({ id: FIRST_ID + index, name }));

export const CUSTOMER_COUNT = seedCustomers.length;
/** No customer has this id, as when one was deleted and an order still names it. */
export const UNKNOWN_CUSTOMER_ID = 9999;
/** The customer whom the page's button renames. */
export const RENAMED_CUSTOMER_ID = FIRST_ID;

export type CustomerServer = ReturnType<typeof createCustomerServer>;

/** `onRequest` is told of each request when it is sent, and again when it is answered. */
export function createCustomerServer(areSearchesRefused: () => boolean, onRequest: (request: CustomerRequest) => void) {
  let customers = seedCustomers;
  let requestCount = 0;

  async function answer(asked: string, find: () => readonly Customer[]): Promise<readonly Customer[]> {
    const id = ++requestCount;
    onRequest({ id, asked, answer: null });
    await new Promise((resolve) => setTimeout(resolve, ANSWER_MILLISECONDS));
    try {
      const found = find();
      onRequest({ id, asked, answer: `${found.length} found` });
      return found;
    } catch (error) {
      onRequest({ id, asked, answer: "failed" });
      throw error;
    }
  }

  return {
    customersByIds: (ids: readonly unknown[]) =>
      answer(`The names of ${ids.length} ${ids.length === 1 ? "id" : "ids"}`, () =>
        customers.filter(({ id }) => ids.includes(id)),
      ),
    searchCustomers: (searchText: string, limit = 50) =>
      answer(searchText === "" ? "A search for any customer" : `A search for “${searchText}”`, () => {
        if (areSearchesRefused()) throw new Error("The search is down");
        const wanted = searchText.toLowerCase();
        return customers.filter(({ name }) => name.toLowerCase().includes(wanted)).slice(0, limit);
      }),
    renameCustomer(id: number, name: string) {
      customers = customers.map((customer) => (customer.id === id ? { id, name } : customer));
    },
  };
}

/** A lookup for the columns of a grid, and `renameCustomer`, for an app that changes a name itself. */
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
          // An entry stays the same object until its name changes. The names found here are kept, so that the customer
          // the user chooses shows by name at once.
          for (const customer of found) {
            if (!entries.has(customer.id)) entries.set(customer.id, entryOf(customer));
          }
          reportEntriesChanged();
          return { entries: found.map(({ id }) => entries.get(id)!) };
        });
        // A search that failed is sent again when the user types the same text again.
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
