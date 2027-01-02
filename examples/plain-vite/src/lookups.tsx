// Orders that hold the ids of their customers. The names are on a slow server, and the page lists every request for them.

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
/** The place of the order whose customer the server does not know. */
const UNKNOWN_CUSTOMER_INDEX = 3;
const LISTED_REQUEST_COUNT = 8;

/** The name that the button gives the first customer, and the one it gives back. */
const NAMES_OF_RENAMED_CUSTOMER = { before: "Northwind Cafe", after: "Northwind Cafe & Bar" };

/** Two customers have the last name, so a paste cannot tell which of them is meant. */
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
        // The two kinds of column differ only in how the name looks: that of a foreign key has the colour of a link.
        foreignKey({ id: "customer_id", name: "Customer", edit: "default", width: { minimum: 240 }, ...customers }),
        lookupValue({ id: "payer_id", name: "Paid by", edit: "default", width: { minimum: 240 }, ...customers }),
        currency({ id: "total", name: "Total", edit: "none", width: { minimum: 110, maximum: 130 } }),
      ],
    },
  },
});

/** Each page of orders names other customers, so the first visit to it asks for their names. */
const orders = createInMemoryDataSource(
  Array.from({ length: ORDER_COUNT }, (_, index): RowNode => {
    const customerId = 1 + ((index * 7) % CUSTOMER_COUNT);
    return {
      rowKey: `${1001 + index}`,
      levelName: "orders",
      values: {
        number: `SO-${1001 + index}`,
        customer_id: index === UNKNOWN_CUSTOMER_INDEX ? UNKNOWN_CUSTOMER_ID : customerId,
        // Every third order is paid by another customer.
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
  // The server outlives the render it is made in, so it reads the choice from a ref.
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
  return (
    <ExamplePage file="lookups.html">
      <Workbench
        toolbar={
          <>
            <CopyNamesButton />
            <button type="button" className="control" onClick={renameCustomer}>
              Rename {isRenamed ? after : before}
            </button>
            <div className="server-choice" role="group" aria-label="Simulated server">
              <span>Simulated server:</span>
              <label className="field">
                <input
                  type="checkbox"
                  checked={areSearchesRefused}
                  onChange={(event) => setAreSearchesRefused(event.target.checked)}
                />
                Searches fail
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
        <Panel title="Requests to the server">
          {requests.length === 0 ? <p>None yet.</p> : null}
          <ol className="requests">
            {requests.slice(0, LISTED_REQUEST_COUNT).map(({ id, asked, answer }) => (
              <li key={id}>
                <span>{asked}</span>
                <span>{answer ?? "waiting…"}</span>
              </li>
            ))}
          </ol>
        </Panel>
        <Panel title="Last paste">
          <p aria-live="polite">{describePaste(lastPaste)}</p>
        </Panel>
      </div>
      <Guide>
        <GuideTopic title="Names that load">
          A cell shows the id in a faint colour until its name is there. The cells on screen ask for their names in one
          request. Turn the page to see the next one. SO-1004 keeps its id, because the server knows no customer{" "}
          {UNKNOWN_CUSTOMER_ID}.
        </GuideTopic>
        <GuideTopic title="Search as you type">
          Press Enter on a customer, or type on the cell. The list says “Searching…” until the server has answered.
          Enter chooses the first match, and waits for it when there is none yet. A text that was searched before is
          answered at once, without a request.
        </GuideTopic>
        <GuideTopic title="Paste names">
          Press Copy three names, click a customer and paste. The grid searches for each name and saves the id. Harbor
          Books is skipped, because two customers have that name.
        </GuideTopic>
        <GuideTopic title="A name that changes">
          Rename the customer of SO-1001. Every cell that names the customer is drawn again, and the orders are not
          fetched.
        </GuideTopic>
        <GuideTopic title="A search that fails">
          Tick Searches fail and type a text that you have not searched for. The list says “Search failed.”, and the
          next letter searches again.
        </GuideTopic>
      </Guide>
    </ExamplePage>
  );
}

const newestFirst = (a: CustomerRequest, b: CustomerRequest) => b.id - a.id;

function describePaste(paste: PlacedPaste | null): string {
  if (!paste) return "Nothing pasted yet.";
  const skippedTexts = paste.skipped.map(({ text }) => text).join(", ");
  return `${paste.cells.length} written, ${paste.skipped.length} skipped${skippedTexts ? `: ${skippedTexts}` : ""}.`;
}

function CopyNamesButton() {
  const [areCopied, setAreCopied] = useState(false);
  async function copyNames() {
    await navigator.clipboard.writeText(NAMES_TO_PASTE.join("\n"));
    setAreCopied(true);
  }
  return (
    <button type="button" className="control" onClick={() => void copyNames()}>
      {areCopied ? "Three names copied" : "Copy three names"}
    </button>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LookupsPage />
  </StrictMode>,
);
