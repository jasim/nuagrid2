import {
  rowCheckboxes,
  boolean,
  currency,
  date,
  identifier,
  lookupValue,
  number,
  percentage,
  select,
  text,
  timestamp,
  addExpansionControl,
  type ColumnSchema,
  type GridSchema,
  type LookupSource,
  type RowNode,
} from "@nuagrid2/core/react";
import { WriteActions } from "./write-actions";

/** Who can pack a line: what the cells hold, and what they and the editor's list show. */
const packers = [
  { value: 1, label: "Asha Rao" },
  { value: 2, label: "Ben Okafor" },
  { value: 3, label: "Chen Wei" },
];
const packerLookup: LookupSource = {
  valueLookup: {
    getEntryForValue: (value) => packers.find((packer) => packer.value === value),
    // Every packer is here from the start, and none is renamed.
    loadMissingEntries: async () => {},
    subscribeEntriesChanged: () => () => {},
  },
  searchLookup: {
    search: async ({ searchText = "" } = {}) => ({
      entries: packers.filter(({ label }) => label.toLowerCase().includes(searchText.toLowerCase())),
    }),
  },
};

const statusTone: Record<string, string> = {
  Open: "low",
  Packed: "active",
  Shipped: "paused",
  "On hold": "out",
};

const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function shortDate(value: unknown): string | undefined {
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(value ?? ""));
  if (!match) return undefined;
  return `${monthNames[Number(match[1]) - 1]} ${Number(match[2])}`;
}

/** `column`, whose cells have Retry and Cancel edit beside a value that was not saved. */
function addWriteActions(column: ColumnSchema): ColumnSchema {
  return {
    ...column,
    renderCell: (props) => {
      const { path, writeId, writeState } = props;
      const content = column.renderCell(props);
      if (writeId === undefined || writeState === undefined || writeState.status === "saving") return content;
      return (
        <span className="failed-cell">
          <span className="failed-cell__value">{content}</span>
          <WriteActions path={path} writeId={writeId} />
        </span>
      );
    },
  };
}

export const ordersSchema: GridSchema = {
  rootLevelName: "orders",
  levels: {
    orders: {
      name: "orders",
      rowSelector: rowCheckboxes,
      childLevels: ["lines"],
      options: {},
      columns: [
        addExpansionControl(
          identifier({
            id: "number",
            name: "Order",
            // Room for a number that stands two groups in.
            width: { minimum: 176, maximum: 176 },
          }),
        ),
        text({
          id: "customer",
          name: "Customer",
          edit: "default",
          width: { minimum: 200 },
        }),
        select({
          id: "channel",
          name: "Channel",
          edit: "default",
          options: ["Wholesale", "Retail", "Online"],
          width: { minimum: 124, maximum: 136 },
        }),
        date({
          id: "shipBy",
          name: "Ship by",
          // The date of an order that has left is kept: its cell is locked, and a paste skips it.
          edit: { canEdit: (row) => row.values.status !== "Shipped" },
          width: { minimum: 108, maximum: 124 },
          // The value stays an ISO date (what copy and the editor use); the
          // hero only prints it shorter.
          renderCell: ({ value, defaultContent }) => shortDate(value) ?? defaultContent,
        }),
        select({
          id: "status",
          name: "Status",
          edit: "default",
          options: ["Open", "Packed", "Shipped", "On hold"],
          width: { minimum: 124, maximum: 136 },
          renderCell: ({ value, defaultContent }) => (
            <span className={`hero-pill hero-pill--${statusTone[String(value)] ?? "paused"}`}>{defaultContent}</span>
          ),
        }),
        percentage({
          id: "packed",
          name: "Packed",
          edit: "default",
          width: { minimum: 128, maximum: 140 },
          renderCell: ({ value, defaultContent }) => {
            const share = Math.max(0, Math.min(1, Number(value ?? 0)));
            return (
              <span className="hero-bar">
                <span className="hero-bar__track" aria-hidden="true">
                  <span className="hero-bar__fill" style={{ width: `${share * 100}%` }} />
                </span>
                {defaultContent}
              </span>
            );
          },
        }),
        number({
          id: "units",
          name: "Units",
          edit: "none",
          aggregate: "sum",
          width: { minimum: 76, maximum: 88 },
        }),
        currency({
          id: "total",
          name: "Total",
          edit: "none",
          aggregate: "sum",
          width: { minimum: 120, maximum: 136 },
        }),
      ].map(addWriteActions),
    },
    lines: {
      name: "lines",
      childLevels: [],
      // A blank row below the lines and above their total, into which a new one is typed.
      // The app deletes the selected orders, and has nothing to do with selected lines.
      options: { canCreateDrafts: true, areRowsSelectable: false },
      columns: [
        text({ id: "sku", name: "SKU", edit: "default", width: { minimum: 124, maximum: 136 } }),
        // Every line column has a ceiling, so the lines grid stops at the
        // width its columns need instead of stretching to the orders'.
        text({
          id: "item",
          name: "Line item",
          edit: "default",
          width: { minimum: 236, maximum: 308 },
        }),
        number({
          id: "qty",
          name: "Qty",
          edit: "default",
          aggregate: "sum",
          width: { minimum: 76, maximum: 88 },
        }),
        currency({
          id: "price",
          name: "Unit price",
          edit: "default",
          width: { minimum: 108, maximum: 128 },
        }),
        currency({
          id: "lineTotal",
          name: "Line total",
          edit: "none",
          aggregate: "sum",
          width: { minimum: 100, maximum: 116 },
        }),
        lookupValue({
          id: "packer",
          name: "Packed by",
          edit: "default",
          width: { minimum: 108, maximum: 124 },
          ...packerLookup,
        }),
        timestamp({ id: "packedAt", name: "Packed at", edit: "default", width: { minimum: 132, maximum: 148 } }),
        boolean({ id: "isChecked", name: "Checked", edit: "default", width: { minimum: 76, maximum: 88 } }),
      ].map(addWriteActions),
    },
  },
};

type RawLine = readonly [key: string, sku: string, item: string, qty: number, price: number];
type RawOrder = readonly [
  key: string,
  customer: string,
  channel: string,
  shipBy: string,
  status: string,
  packed: number,
  lines: readonly RawLine[],
];

const rawOrders: readonly RawOrder[] = [
  [
    "1001",
    "Northwind Cafe",
    "Wholesale",
    "2026-12-09",
    "Open",
    0.4,
    [
      ["a", "BEAN-GUJI", "Ethiopia Guji, 1 kg", 6, 48],
      ["b", "BEAN-HUI", "Colombia Huila, 1 kg", 4, 44],
      ["c", "FLT-V60", "Bleached paper filters, 100 ct", 10, 6.5],
    ],
  ],
  [
    "1002",
    "Harbor Books & Tea",
    "Retail",
    "2026-12-08",
    "Packed",
    1,
    [
      ["a", "TEA-SEN", "Uji Sencha green tea, 250 g", 8, 22],
      ["b", "KTL-GN", "Variable-temp gooseneck kettle", 2, 79],
    ],
  ],
  [
    "1003",
    "Lumen Design Studio",
    "Online",
    "2026-12-05",
    "Shipped",
    1,
    [
      ["a", "GRD-HND", "Precision hand grinder", 3, 89],
      ["b", "DRP-CER", "Ceramic pour-over dripper", 3, 26],
    ],
  ],
  [
    "1004",
    "Fernway Roasters",
    "Wholesale",
    "2026-12-11",
    "Open",
    0.15,
    [
      ["a", "BEAN-SID", "Sidamo natural, 5 kg", 4, 205],
      ["b", "BAG-VLV", "One-way valve bags, 500 ct", 2, 64],
    ],
  ],
  [
    "1005",
    "Copper Kettle Inn",
    "Retail",
    "2026-12-10",
    "On hold",
    0,
    [["a", "TEA-ASM", "Assam breakfast tea, 1 kg", 5, 31]],
  ],
  [
    "1006",
    "Atlas Coworking",
    "Online",
    "2026-12-12",
    "Open",
    0.6,
    [
      ["a", "BEAN-HSE", "House espresso blend, 1 kg", 12, 36],
      ["b", "CUP-PPR", "Compostable cups, 1000 ct", 1, 118],
    ],
  ],
  [
    "1007",
    "Marlow & Finch",
    "Wholesale",
    "2026-12-14",
    "Packed",
    1,
    [["a", "BEAN-YIR", "Yirgacheffe washed, 1 kg", 10, 52]],
  ],
];

export const seedOrders: RowNode[] = rawOrders.map(([rowKey, customer, channel, shipBy, status, packed, rawLines]) => ({
  rowKey,
  levelName: "orders",
  values: {
    number: `SO-${rowKey}`,
    customer,
    channel,
    shipBy,
    status,
    packed,
    units: rawLines.reduce((sum, [, , , qty]) => sum + qty, 0),
    total: rawLines.reduce((sum, [, , , qty, price]) => sum + qty * price, 0),
  },
  childLevels: {
    lines: rawLines.map(([key, sku, item, qty, price], index) => ({
      rowKey: key,
      levelName: "lines",
      values: {
        sku,
        item,
        qty,
        price,
        lineTotal: qty * price,
        packer: packed > 0 ? packers[index % packers.length].value : null,
        packedAt: packed > 0 ? `2026-12-0${index + 1}T09:30:00Z` : null,
        isChecked: packed === 1,
      },
    })),
  },
}));
