// Orders storing customer IDs resolved against a simulated slow lookup server, with a live request log.

import { StrictMode, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { createRootPath } from "@nuagrid2/core";
import "@nuagrid2/core/index.css";
import {
  createGridRuntime,
  createInMemoryDataSource,
  currency,
  cutPage,
  foreignKey,
  GridRuntimeProvider,
  identifier,
  LevelPager,
  lookupValue,
  NuagridRoot,
  useOwnedGridRuntime,
  type DataSource,
  type GridSchema,
  type LookupSource,
  type PlacedPaste,
  type RowNode,
} from "@nuagrid2/core/react";
import {
  createCustomerLookup,
  createCustomerServer,
  CUSTOMER_COUNT,
  RENAMED_CUSTOMER_ID,
  UNKNOWN_CUSTOMER_ID,
  type CustomerRequest,
} from "./customer-lookup";
import { ExamplePage, Guide, GuideTopic, Panel, Workbench } from "./example-page";

const ordersPath = createRootPath("orders");
const PAGE_SIZE = 10;
const ORDER_COUNT = 40;
/** Row index whose customer ID does not exist on the server. */
const UNKNOWN_CUSTOMER_INDEX = 3;
const LISTED_REQUEST_COUNT = 8;

const NAMES_OF_RENAMED_CUSTOMER = { before: "Northwind Cafe", after: "Northwind Cafe & Bar" };

/** Three sample names to paste; two customers share "Harbor Books", so that row is skipped as ambiguous. */
const NAMES_TO_PASTE = ["Kestrel Bakery", "Juniper Press", "Harbor Books"];

const schemaOf = (customers: LookupSource): GridSchema => ({
  rootLevelName: "orders",
  levels: {
    orders: {
      name: "orders",
      childLevels: [],
      options: {},
      columns: [
        identifier({ id: "number", name: "Order", width: { minimum: 110, maximum: 120 } }),
        // `foreignKey` styles resolved names with the link colour; `lookupValue` styles them as plain text.
        foreignKey({
          id: "customer_id",
          name: "Customer",
          edit: "default",
          width: { minimum: 220, maximum: 300 },
          ...customers,
        }),
        lookupValue({
          id: "payer_id",
          name: "Paid by",
          edit: "default",
          width: { minimum: 220, maximum: 300 },
          ...customers,
        }),
        currency({ id: "total", name: "Total", edit: "none", width: { minimum: 110, maximum: 130 } }),
      ],
    },
  },
});

/** Each page references distinct customers so turning to a new page triggers a fresh batch lookup. */
const orders = createInMemoryDataSource(
  Array.from({ length: ORDER_COUNT }, (_, index): RowNode => {
    const customerId = 1 + ((index * 7) % CUSTOMER_COUNT);
    return {
      rowKey: `${1001 + index}`,
      levelName: "orders",
      values: {
        number: `SO-${1001 + index}`,
        customer_id: index === UNKNOWN_CUSTOMER_INDEX ? UNKNOWN_CUSTOMER_ID : customerId,
        // Every third order has a different payer than its customer.
        payer_id: index % 3 === 2 ? 1 + ((index * 11) % CUSTOMER_COUNT) : customerId,
        total: 120 + ((index * 137) % 900),
      },
    };
  }),
);
const dataSource: DataSource = {
  ...orders,
  fetch: (request) => cutPage(orders.fetch(request).nodes, request.page, PAGE_SIZE),
};

function LookupsPage() {
  const [requests, setRequests] = useState<readonly CustomerRequest[]>([]);
  const [areSearchesRefused, setAreSearchesRefused] = useState(false);
  const areSearchesRefusedRef = useRef(areSearchesRefused);
  areSearchesRefusedRef.current = areSearchesRefused;
  const [lookup] = useState(() =>
    createCustomerLookup(
      createCustomerServer(
        () => areSearchesRefusedRef.current,
        (request) =>
          setRequests((before) => [request, ...before.filter(({ id }) => id !== request.id)].sort(newestFirst)),
      ),
    ),
  );
  const runtime = useOwnedGridRuntime(() => createGridRuntime({ schema: schemaOf(lookup.source), dataSource }));
  const [isRenamed, setIsRenamed] = useState(false);
  const [lastPaste, setLastPaste] = useState<PlacedPaste | null>(null);
  const { before, after } = NAMES_OF_RENAMED_CUSTOMER;
  function renameCustomer() {
    lookup.renameCustomer(RENAMED_CUSTOMER_ID, isRenamed ? before : after);
    setIsRenamed(!isRenamed);
  }
  const skippedTexts = lastPaste ? lastPaste.skipped.map(({ text }) => text).join(", ") : "";
  return (
    <ExamplePage file="lookups.html">
      <Workbench
        toolbar={
          <>
            <CopyNamesButton />
            <button type="button" className="control" onClick={renameCustomer}>
              {isRenamed ? `Restore ${before}` : `Rename ${before}`}
            </button>
            <div className="server-choice" role="group" aria-label="Simulated server">
              <span className="server-choice__heading">Simulated server</span>
              <label className="field">
                <input
                  type="checkbox"
                  checked={areSearchesRefused}
                  onChange={(event) => setAreSearchesRefused(event.target.checked)}
                />
                Fail searches
              </label>
            </div>
          </>
        }
        footer={runtime ? <LevelPager runtime={runtime} path={ordersPath} /> : null}
      >
        {runtime ? (
          <GridRuntimeProvider runtime={runtime}>
            <NuagridRoot onPasted={setLastPaste} />
          </GridRuntimeProvider>
        ) : null}
      </Workbench>
      <div className="panels">
        <Panel title="Server requests">
          <table className="data-table">
            <thead>
              <tr>
                <th>Request</th>
                <th className="num">Matches</th>
              </tr>
            </thead>
            <tbody>
              {requests.length === 0 ? (
                <tr>
                  <td>—</td>
                  <td className="num">—</td>
                </tr>
              ) : (
                requests.slice(0, LISTED_REQUEST_COUNT).map(({ id, operation, result }) => (
                  <tr key={id}>
                    <td>{operation}</td>
                    <td className="num">{result}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </Panel>
        <Panel title="Last paste">
          <table className="data-table data-table--compact">
            <thead>
              <tr>
                <th className="num">Written</th>
                <th className="num">Skipped</th>
                <th>Skipped values</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="num">{lastPaste ? lastPaste.cells.length : "—"}</td>
                <td className="num">{lastPaste ? lastPaste.skipped.length : "—"}</td>
                <td>{skippedTexts || "—"}</td>
              </tr>
            </tbody>
          </table>
        </Panel>
      </div>
      <Guide>
        <GuideTopic title="Batched name loading">
          Each cell shows its raw customer ID in muted text until the lookup resolves its name. The lookup batches all
          unresolved IDs on the current page into one server request, and turning to another page sends the next batch.
          SO-1004 stays as {UNKNOWN_CUSTOMER_ID} because the server has no customer with that ID.
        </GuideTopic>
        <GuideTopic title="Search as you type">
          Press Enter on a customer cell, or start typing, to open the lookup dropdown. The list displays “Searching…”
          until the server responds. Pressing Enter selects the first match, or waits for the in-flight search to finish
          before selecting it. Repeated searches return cached results immediately without sending another request.
        </GuideTopic>
        <GuideTopic title="Paste customer names">
          To test pasting names, click Copy 3 sample names, select a Customer cell, and paste. The lookup searches for
          each name and saves the matching ID. Harbor Books is skipped because two customers share that name.
        </GuideTopic>
        <GuideTopic title="Live label updates">
          Click Rename {before} to update that customer's name in the lookup cache. Every cell showing that customer
          updates immediately without refetching the orders.
        </GuideTopic>
        <GuideTopic title="Search errors">
          To test search errors, enable Fail searches and type a query you have not searched for yet. The dropdown
          displays “Search failed.”, and typing another character sends a new search.
        </GuideTopic>
      </Guide>
    </ExamplePage>
  );
}

const newestFirst = (a: CustomerRequest, b: CustomerRequest) => b.id - a.id;

function CopyNamesButton() {
  const [areCopied, setAreCopied] = useState(false);
  async function copyNames() {
    await navigator.clipboard.writeText(NAMES_TO_PASTE.join("\n"));
    setAreCopied(true);
  }
  return (
    <>
      <button type="button" className="control" onClick={() => void copyNames()}>
        Copy 3 sample names
      </button>
      {areCopied ? (
        <span className="feedback-ok" role="status">
          ✓ Copied to clipboard
        </span>
      ) : null}
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LookupsPage />
  </StrictMode>,
);
