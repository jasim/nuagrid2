// A chart of accounts: rows under rows of one level, which can be collapsed, given another parent and added to.

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createEntityRowId, rowKeyOf, scanNodes, type NodeTable } from "@nuagrid2/core";
import "@nuagrid2/core/index.css";
import {
  createGridRuntime,
  currency,
  FailedWritesList,
  GridRuntimeProvider,
  lookupValue,
  NuagridRoot,
  text,
  topics,
  useGridRuntime,
  useOwnedGridRuntime,
  useTopic,
  addExpansionControl,
  type CellRenderProps,
  type GridSchema,
} from "@nuagrid2/core/react";
import { accountsPath, accountsSource, flatAccounts } from "./account-rows";
import { ExamplePage, Guide, GuideTopic, Workbench } from "./example-page";
import { addRemoveColumn } from "./remove-column";

type Choice = { readonly value: string; readonly label: string };

/** Stands for no parent. An account whose `parent_id` is empty is at the top. */
const TOP: Choice = { value: "", label: "(top)" };

let choicesRead: { readonly nodes: NodeTable; readonly choices: readonly Choice[] } | undefined;

/** Every account there is now, as a parent to choose. The same objects until an account changes. */
function parentChoices(): readonly Choice[] {
  const nodes = flatAccounts.fetch({ path: accountsPath }).nodes as NodeTable;
  if (choicesRead?.nodes === nodes) return choicesRead.choices;
  const choices = [TOP];
  scanNodes(nodes, (some) => {
    for (const { rowKey, values } of some) choices.push({ value: rowKey, label: String(values.name) });
  });
  choicesRead = { nodes, choices };
  return choices;
}

/** The name of the account whose key a cell holds. It is read from the grid, so that a new name shows at once. */
function ParentName({ value }: CellRenderProps) {
  const parent = useTopic(useGridRuntime(), topics.rowValues(createEntityRowId(accountsPath, String(value))));
  return <>{String(parent?.name ?? "")}</>;
}

/** Adds a row with this account as its parent, and opens the editor on its name. It is saved once the cursor leaves it. */
function AddChildButton({ path, row }: CellRenderProps) {
  const runtime = useGridRuntime();
  // An account that is not saved yet has no key to name as a parent.
  if (row.kind === "draft") return null;
  const addChild = () => {
    const added = runtime.addDraft(path, { parent_id: rowKeyOf(row.id) });
    if (!added.ok || !added.rowId) return;
    runtime.dispatch({ do: "openEdit", at: { rowId: added.rowId, colId: "name" }, start: { kind: "enter" } });
  };
  // The mark tells the grid that a press here is the button's own and does not move the cursor.
  return (
    <button
      type="button"
      className="row-button"
      data-grid-own-pointer=""
      onMouseDown={(event) => event.preventDefault()}
      onClick={addChild}
    >
      Add child
    </button>
  );
}

const schema: GridSchema = addRemoveColumn({
  rootLevelName: "accounts",
  levels: {
    accounts: {
      name: "accounts",
      childLevels: [],
      // New accounts are typed into the blank row below them, or added as a child of one.
      options: { canCreateDrafts: true },
      columns: [
        // Draws the control that collapses an account, and stands as far in as the account does.
        addExpansionControl(text({ id: "name", name: "Account", edit: "default", width: { minimum: 300 } })),
        lookupValue({
          id: "parent_id",
          name: "Under",
          edit: "default",
          width: { minimum: 180, maximum: 220 },
          valueLookup: {
            getEntryForValue: (value) => parentChoices().find((choice) => choice.value === value),
            loadMissingEntries: async () => {},
            // Nothing to tell: `ParentName` reads a new name from the grid.
            subscribeEntriesChanged: () => () => {},
          },
          searchLookup: {
            search: async ({ searchText = "" } = {}) => ({
              entries: parentChoices().filter(({ label }) => label.toLowerCase().includes(searchText.toLowerCase())),
            }),
          },
          renderCell: (props) => (props.value ? <ParentName {...props} /> : null),
        }),
        currency({ id: "balance", name: "Balance", edit: "default", width: { minimum: 120, maximum: 136 } }),
        text({
          id: "addChild",
          name: "",
          edit: "none",
          width: { minimum: 96, maximum: 96 },
          renderCell: (props) => <AddChildButton {...props} />,
        }),
      ],
    },
  },
});

function AccountsPage() {
  const runtime = useOwnedGridRuntime(() => createGridRuntime({ schema, dataSource: accountsSource }));
  const setAllExpanded = (areExpanded: boolean) =>
    runtime?.dispatch({ do: "setAllRowsExpanded", path: null, areExpanded });
  return (
    <ExamplePage file="accounts.html">
      <Workbench
        gridClassName="workbench__grid--arrow-first"
        toolbar={
          <>
            <button type="button" className="control" onClick={() => setAllExpanded(true)}>
              Expand all
            </button>
            <button type="button" className="control" onClick={() => setAllExpanded(false)}>
              Collapse all
            </button>
          </>
        }
        footer={runtime ? <FailedWritesList runtime={runtime} /> : null}
      >
        {runtime ? (
          <GridRuntimeProvider runtime={runtime}>
            <NuagridRoot />
          </GridRuntimeProvider>
        ) : null}
      </Workbench>
      <Guide>
        <GuideTopic title="Show and hide accounts">
          Click the arrow before an account, or press Space on its name, to hide or show the accounts under it.
        </GuideTopic>
        <GuideTopic title="Move an account">
          Choose another account in Under, and the account moves there with those under it. An account put under one of
          its own is a loop: the grid says so and keeps the rows it had, until you choose another.
        </GuideTopic>
        <GuideTopic title="Add and remove accounts">
          Add child puts a new account below the others, and it goes under its parent once it is saved, which is when
          you leave its row. Remove takes away one account. Those under it then have no parent, and stand at the top.
        </GuideTopic>
      </Guide>
    </ExamplePage>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AccountsPage />
  </StrictMode>,
);
