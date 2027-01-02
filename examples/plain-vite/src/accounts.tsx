// A single-level tree of accounts that supports expanding branches, reparenting, adding child rows, and removal.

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

/** Represents no parent; an account with an empty `parent_id` appears at the top level. */
const TOP: Choice = { value: "", label: "(top level)" };

let choicesRead: { readonly nodes: NodeTable; readonly choices: readonly Choice[] } | undefined;

/** Returns every current account as a parent option, memoized by node table identity. */
function parentChoices(): readonly Choice[] {
  const nodes = flatAccounts.fetch({ path: accountsPath }).nodes as NodeTable;
  if (choicesRead?.nodes === nodes) return choicesRead.choices;
  const choices = [TOP];
  scanNodes(nodes, (chunk) => {
    for (const { rowKey, values } of chunk) choices.push({ value: rowKey, label: String(values.name) });
  });
  choicesRead = { nodes, choices };
  return choices;
}

/** Reads the parent account's live name from the grid runtime so renames appear immediately. */
function ParentName({ value }: CellRenderProps) {
  const parent = useTopic(useGridRuntime(), topics.rowValues(createEntityRowId(accountsPath, String(value))));
  return <>{String(parent?.name ?? "")}</>;
}

/** Adds a draft row with this account as its parent and opens the editor on the new account's name. */
function AddChildButton({ path, row }: CellRenderProps) {
  const runtime = useGridRuntime();
  // An unsaved draft account has no committed key to use as a parent yet.
  if (row.kind === "draft") return null;
  const addChild = () => {
    const added = runtime.addDraft(path, { parent_id: rowKeyOf(row.id) });
    if (!added.ok || !added.rowId) return;
    runtime.dispatch({ do: "openEdit", at: { rowId: added.rowId, colId: "name" }, start: { kind: "enter" } });
  };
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
      options: { canCreateDrafts: true },
      columns: [
        addExpansionControl(
          text({ id: "name", name: "Account", edit: "default", width: { minimum: 300, maximum: 420 } }),
        ),
        lookupValue({
          id: "parent_id",
          name: "Parent",
          edit: "default",
          width: { minimum: 180, maximum: 240 },
          valueLookup: {
            getEntryForValue: (value) => parentChoices().find((choice) => choice.value === value),
            loadMissingEntries: async () => {},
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
        <GuideTopic title="Expand and collapse branches">
          Click the chevron before an account name, or press Space on its Account cell, to show or hide its child
          accounts.
        </GuideTopic>
        <GuideTopic title="Reparent an account">
          If you choose a different account in the Parent column, the account and its descendants move under that
          parent. If you place an account under one of its own descendants, the data source rejects the cycle and keeps
          the previous tree until you choose a valid parent.
        </GuideTopic>
        <GuideTopic title="Add and remove accounts">
          Clicking Add child appends a draft row with that account preselected as its parent, and moving focus to
          another row saves it in place under its parent. Clicking Remove deletes that account, and any child accounts
          under it move to the top level.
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
