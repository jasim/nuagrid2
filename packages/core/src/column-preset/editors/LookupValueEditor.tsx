import { useEffect, useRef, useState, type RefObject } from "react";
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
  type LookupValue,
  type SearchLookup,
  type ValueLookup,
} from "../../lookup";
import { lookupEntryRendererOf, resolvedPresetOf, lookupSourceForRow } from "../preset";
import { useLookupEntry } from "../use-lookup-entry";
import { useLookupSearch } from "../use-lookup-search";

const EMPTY_LIST_TEXT = { searching: "Searching…", found: "No results.", failed: "Search failed." };

export function LookupValueEditor(props: CellEditorProps) {
  // One for the whole edit: `getLookupForRow` may make a new one each time it is asked.
  const [lookup] = useState(() => {
    const preset = resolvedPresetOf(props.column)?.preset;
    return preset && lookupSourceForRow(preset, props.row);
  });
  if (!lookup?.searchLookup) return <EditorWithoutSearch cancel={props.cancel} />;
  return <SearchingEditor {...props} valueLookup={lookup.valueLookup} searchLookup={lookup.searchLookup} />;
}

function EditorWithoutSearch({ cancel }: Pick<CellEditorProps, "cancel">) {
  return (
    <input
      ref={useFocusOnMount()}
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
  ...props
}: CellEditorProps & { readonly valueLookup: ValueLookup; readonly searchLookup: SearchLookup }) {
  const preset = resolvedPresetOf(props.column)?.preset;
  const renderEntry = preset ? lookupEntryRendererOf(preset) : undefined;
  // `null` until the browser has typed the character that opened the editor, so that
  // the first search is for that character and not for every entry.
  const [searchText, setSearchText] = useState(props.editStart.kind === "type" ? null : "");
  const inputRef = useFocusOnMount();

  const search = useLookupSearch(searchLookup, searchText);
  const found = search.kind === "found" ? search.entries : [];
  const selectedValue: LookupValue | null = isLookupValue(props.value) ? props.value : null;
  const isSelected = (entry: LookupEntry) => selectedValue !== null && lookupValueEquals(entry.value, selectedValue);
  const selectedEntry = useLookupEntry(valueLookup, selectedValue) ?? found.find(isSelected) ?? null;
  // The cell's own entry heads the list until the user searches, so that it stays the
  // first when the others come.
  const entries: readonly LookupEntry[] =
    searchText === "" && selectedEntry ? [selectedEntry, ...found.filter((entry) => !isSelected(entry))] : found;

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
        // The highlighted entry is the pending choice; Tab saves it. The one the
        // cell already holds is no change, also when the list opens on it. The
        // arrow keys can land on a disabled entry, which is never a choice.
        onItemHighlighted={(entry) => {
          if (entry && !entry.isDisabled && !isSelected(entry)) props.setValue(entry.value);
          else props.clearValue();
        }}
        isItemEqualToValue={(entry, selected) => lookupValueEquals(entry.value, selected.value)}
        filter={null}
        autoHighlight
        open
        onOpenChange={(isOpen, details) => {
          // The positioned popup handles Escape itself to close the list,
          // so the wrapper's keydown handler never sees it. Closing the list
          // ends the edit.
          if (details.reason === "escape-key") props.cancel();
          // Any other close is refused. Enter with nothing highlighted asks for one,
          // and accepting it would leave the matches that come next without a highlight.
          else if (!isOpen) details.cancel();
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
              <Combobox.List className={editorComboboxClassNames.list}>
                {(entry: LookupEntry) => (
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
                          defaultContent: entry.label,
                        })
                      : entry.label}
                    <Combobox.ItemIndicator className={editorComboboxClassNames.itemIndicator}>
                      <Check aria-hidden />
                    </Combobox.ItemIndicator>
                  </Combobox.Item>
                )}
              </Combobox.List>
            </Combobox.Popup>
          </Combobox.Positioner>
        </Combobox.Portal>
      </Combobox.Root>
    </div>
  );
}

function useFocusOnMount(): RefObject<HTMLInputElement | null> {
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  return inputRef;
}
