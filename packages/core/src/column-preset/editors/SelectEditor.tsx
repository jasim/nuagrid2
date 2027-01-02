import { useRef, useState } from "react";
import { Check } from "lucide-react";
import { editorListAttributes } from "../../react/internal/dom-targets";
import { Combobox, editorComboboxClassNames, editorComboboxRootProps } from "../primitives/combobox";
import parts from "../parts.module.css";
import type { CellEditorProps } from "../../react/schema";
import { resolvedPresetOf } from "../preset";
import { useFocusOnOpen } from "./editor-focus";

export function SelectEditor(props: CellEditorProps) {
  const preset = resolvedPresetOf(props.column)?.preset;
  const options = preset && "select" in preset ? preset.select.options : [];
  // When the text is deleted, the combobox highlights the selected option again. With
  // `null` selected it would keep the highlight that the text left, and Tab would save an
  // option the user did not choose. So a value that no option has, such as that of an
  // empty cell, is passed as an option that is not in the list.
  const selectedOption = options.find((option) => Object.is(option.value, props.value)) ?? {
    value: props.value,
    label: "",
  };
  const [searchText, setSearchText] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useFocusOnOpen(inputRef, props.editStart);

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
        items={options}
        value={selectedOption}
        onValueChange={(option, { event }) => {
          if (option !== null) props.commit(option.value, event.type === "keydown" ? "down" : undefined);
        }}
        inputValue={searchText}
        onInputValueChange={setSearchText}
        // The highlighted option is the pending choice; Tab saves it. The one
        // the cell already holds is no change, also when the list opens on it.
        onItemHighlighted={(option) => {
          if (option && !Object.is(option.value, props.value)) props.setValue(option.value);
          else props.clearValue();
        }}
        itemToStringLabel={(option) => option.label}
        isItemEqualToValue={(option, selected) => Object.is(option.value, selected.value)}
        autoHighlight
        open
        onOpenChange={(isOpen, details) => {
          // The positioned popup handles Escape itself to close the list,
          // so the wrapper's keydown handler never sees it. Closing the list
          // ends the edit.
          if (!isOpen && details.reason === "escape-key") props.cancel();
        }}
      >
        <Combobox.InputGroup className={editorComboboxClassNames.inputGroup}>
          <Combobox.Input
            ref={inputRef}
            placeholder="Search…"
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
              <Combobox.Empty className={editorComboboxClassNames.empty}>No results.</Combobox.Empty>
              <Combobox.List className={editorComboboxClassNames.list}>
                {(option, index) => (
                  <Combobox.Item key={index} value={option} className={editorComboboxClassNames.item}>
                    {option.label}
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
