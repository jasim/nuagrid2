import { useRef, useState } from "react";
import { Check } from "lucide-react";
import type { CellEditorProps } from "../../react/schema";
import { editorListAttributes } from "../../react/internal/dom-targets";
import { Combobox, editorComboboxClassNames, editorComboboxRootProps } from "../primitives/combobox";
import parts from "../parts.module.css";
import {
  isLookupValue,
  lookupValueEquals,
  lookupValueKey,
  type LookupEntry,
  type SearchLookup,
  type ValueLookup,
} from "../../lookup";
import { columnPresetOf, lookupEntryRendererOf, lookupSourceForRow } from "../preset";
import type { LookupEntryRenderer } from "../types";
import { useLookupEntry } from "../use-lookup-entry";
import { useLookupSearch, type LookupSearchState } from "../use-lookup-search";
import { useFocusOnOpen } from "./editor-focus";

const EMPTY_LIST_TEXT: Record<LookupSearchState["kind"], string> = {
  searching: "Searching…",
  found: "No results.",
  failed: "Search failed.",
};

export function LookupValueEditor(props: CellEditorProps) {
  const preset = columnPresetOf(props.column);
  // One for the whole edit: `getLookupForRow` may make a new one each time it is asked.
  const [lookup] = useState(() => preset && lookupSourceForRow(preset, props.row));
  if (!lookup?.searchLookup) return <EditorWithoutSearch editStart={props.editStart} cancel={props.cancel} />;
  return (
    <SearchingEditor
      {...props}
      valueLookup={lookup.valueLookup}
      searchLookup={lookup.searchLookup}
      renderEntry={preset && lookupEntryRendererOf(preset)}
    />
  );
}

/** The editor of a column without a search. It has nothing to choose from, and only Escape does something in it. */
function EditorWithoutSearch({ editStart, cancel }: Pick<CellEditorProps, "editStart" | "cancel">) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  useFocusOnOpen(inputRef, editStart);

  return (
    <input
      ref={inputRef}
      value=""
      readOnly
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        cancel();
      }}
      className={parts.readonlyEditorInput}
      data-grid-part="editor-input"
    />
  );
}

function SearchingEditor({
  valueLookup,
  searchLookup,
  renderEntry,
  ...props
}: CellEditorProps & {
  readonly valueLookup: ValueLookup;
  readonly searchLookup: SearchLookup;
  readonly renderEntry: LookupEntryRenderer | undefined;
}) {
  // `null` until the browser has typed the character that opened the editor, so that
  // the first search is for that character and not for every entry.
  const [searchText, setSearchText] = useState(props.editStart.kind === "type" ? null : "");
  const inputRef = useRef<HTMLInputElement | null>(null);
  useFocusOnOpen(inputRef, props.editStart);

  const search = useLookupSearch(searchLookup, searchText);
  const found = search.kind === "found" ? search.entries : [];

  // The selected entry is the one that the cell already holds.
  const selectedValue = isLookupValue(props.value) ? props.value : null;
  const isSelected = (entry: LookupEntry) => selectedValue !== null && lookupValueEquals(entry.value, selectedValue);
  const selectedEntry = useLookupEntry(valueLookup, selectedValue) ?? found.find(isSelected) ?? null;

  let entries = found;
  if (searchText === "" && selectedEntry) {
    // It is listed before the search has answered, and stays the first when the others come.
    entries = [selectedEntry, ...found.filter((entry) => !isSelected(entry))];
  }

  // The highlighted entry is the pending choice, which Tab saves.
  const setPendingEntry = (highlighted: LookupEntry | undefined) => {
    // The list can open on the selected entry, and saving that would change nothing. The
    // arrow keys can land on a disabled entry, which is never a choice.
    if (!highlighted || highlighted.isDisabled || isSelected(highlighted)) props.clearValue();
    else props.setValue(highlighted.value);
  };

  const renderOption = (entry: LookupEntry) => {
    const defaultContent = entry.label;
    return (
      <Combobox.Item
        key={lookupValueKey(entry.value)}
        value={entry}
        disabled={entry.isDisabled}
        className={editorComboboxClassNames.item}
      >
        {renderEntry
          ? renderEntry({
              entry,
              surface: "option",
              density: "compact",
              isSelected: isSelected(entry),
              defaultContent,
            })
          : defaultContent}
        <Combobox.ItemIndicator className={editorComboboxClassNames.itemIndicator}>
          <Check aria-hidden />
        </Combobox.ItemIndicator>
      </Combobox.Item>
    );
  };

  return (
    <div
      className={parts.comboboxEditor}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          props.cancel();
        }
      }}
    >
      <Combobox.Root
        {...editorComboboxRootProps}
        items={entries}
        value={selectedEntry}
        onValueChange={(entry, { event }) => {
          if (entry !== null) props.commit(entry.value, event.type === "keydown" ? "down" : undefined);
        }}
        inputValue={searchText ?? ""}
        onInputValueChange={setSearchText}
        onItemHighlighted={setPendingEntry}
        isItemEqualToValue={(entry, selected) => lookupValueEquals(entry.value, selected.value)}
        filter={null}
        autoHighlight
        open
        onOpenChange={(isOpen, details) => {
          if (isOpen) return;
          // The positioned popup handles Escape itself to close the list,
          // so the wrapper's keydown handler never sees it. Closing the list
          // ends the edit.
          if (details.reason === "escape-key") {
            props.cancel();
            return;
          }
          // Any other close is refused. Enter with nothing highlighted asks for one,
          // and accepting it would leave the matches that come next without a highlight.
          details.cancel();
        }}
      >
        <Combobox.InputGroup className={editorComboboxClassNames.inputGroup}>
          <Combobox.Input
            ref={inputRef}
            // The current value is the first entry; the placeholder names it
            // too, so the cell keeps showing it while the search is empty.
            placeholder={selectedEntry?.label ?? "Search…"}
            className={editorComboboxClassNames.input}
            data-grid-part="editor-input"
          />
        </Combobox.InputGroup>
        <Combobox.Portal>
          <Combobox.Positioner
            align="start"
            sideOffset={4}
            className={editorComboboxClassNames.positioner}
            {...editorListAttributes()}
          >
            <Combobox.Popup className={editorComboboxClassNames.popup}>
              <Combobox.Empty className={editorComboboxClassNames.empty}>{EMPTY_LIST_TEXT[search.kind]}</Combobox.Empty>
              <Combobox.List className={editorComboboxClassNames.list}>{renderOption}</Combobox.List>
            </Combobox.Popup>
          </Combobox.Positioner>
        </Combobox.Portal>
      </Combobox.Root>
    </div>
  );
}
