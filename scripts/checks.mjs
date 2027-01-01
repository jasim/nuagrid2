#!/usr/bin/env node

// Checks that hold the core to its contract, read from the code with the
// TypeScript compiler `packages/core` already has.
//
//   pnpm checks                fails on any offence, one line for each
//   pnpm checks --update       rewrites the ledgers and the baseline from the code, then checks
//   pnpm checks --no-planned   fails as well on a ledger line still marked `planned`
//   pnpm checks --built        reads the build as well, for check 14, and fails when there is none
//
// Scope: `packages/core/src/core`, `src/selectors` and `src/shell`, test files
// left out. What each check stands for in `AGENTS.md` and `docs/`:
//
//    2  A module's type is its own          Hide module storage behind operations
//    3  Surface ledger                      One representation and one pathway: no name outside the contract
//    4  Facts ledger                        One owner per fact
//    5  Vocabulary ledger                   One concept, one name
//    6  Deep modules                        No shallow modules; a small surface (ratchet)
//    7  Booleans and optional fields        Tighten the invariant instead of adding a flag (ratchet)
//    8  Unions told apart by `in`           Plain discriminated unions at seams (ratchet)
//    9  No `default` in a union switch      A new variant must not compile until every reader handles it
//   10  Casts                               Types that say what is true (ratchet)
//   11  Exports nothing uses                Would a user notice without it (ratchet)
//   12  Doc comment on exported functions   "Signatures" (hard in a data-type module, a ratchet elsewhere)
//   13  Long and deep functions             Straight-line code a reader can hold (ratchet)
//   14  Namespaces are names, never values  The section of that name, read from the build
//   15  Who may call a function             One pathway: a rule said once, at the one place that calls
//   16  Handlers on the outermost box       The grid listens once, at its outermost box (reads `src/react`)
//   17  Key names only in the key map       One home for what a key means (reads `src/react`)
//   18  Only delivery ends a promise        A host's `await` goes on after the state it waited for was published
//   19  interceptKey is asked in one place  One pathway: a host is asked about a key once (reads `src/react`)
//   20  One caller of a source's `commit`  One pathway: a save goes out only as the effect the state lists
//   21  "With" is not a verb               A function's name says what it does (reads the whole package, tests too)
//
// Check 1, the import matrix, is `packages/core/src/package-boundaries.test.ts`.
//
// A ratchet is a figure that may not get worse than its line in
// `ledgers/baseline.tsv`. When one does, every offence the figure counts is
// listed, since a count cannot say which of them is the new one.
//
// The ledgers under `ledgers/` are tab-separated and sorted, one entry to a
// line, so the diff of one is the list of what a change added:
//
//   surface.tsv            module, name, sort, signature
//   facts.tsv              module, type, field, the field's type, `stored` or `derived`
//   vocabulary.tsv         word, how many exported names and tags use it
//   vocabulary-banned.tsv  word, what to say instead (kept by hand)
//   switch-defaults.tsv    file, function: the `default` clauses check 9 lets stand (kept by hand)
//   waiting-exports.tsv    module, function, the stage that will call it, `planned`: check 11 leaves it out (kept by hand)
//   baseline.tsv           a ratchet's figure, its count
//
// `--update` writes the first three and the baseline. Whether a fact is
// stored or derived cannot be read from the code, so that column is kept by
// hand: a new fact gets `?`, which fails until someone says which. A contract
// adds lines before the code has them, each with a last column `planned`;
// `--update` drops the mark once the code has the line, and keeps the line
// until then.
//
// Only the columns that name an entry hold the code: a name, a field or a word
// that has no line fails. The signature, the field's type and the count are
// for whoever reads the diff, and are as old as the last `--update`.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: {
    update: { type: "boolean", default: false },
    "no-planned": { type: "boolean", default: false },
    built: { type: "boolean", default: false },
  },
});

const repoRoot = join(import.meta.dirname, "..");
const packageRoot = join(repoRoot, "packages/core");
const srcRoot = join(packageRoot, "src");

const ts = createRequire(join(packageRoot, "package.json"))("typescript");

// ============================================================================
// The code in scope
// ============================================================================

const isTestPath = (path) => /\.test\.tsx?$/.test(path);

function sourcePathsUnder(directory) {
  return readdirSync(directory, { recursive: true })
    .map((path) => join(directory, path))
    .filter((path) => /\.tsx?$/.test(path))
    .sort();
}

const scopedPaths = ["core", "selectors", "shell"]
  .flatMap((directory) => sourcePathsUnder(join(srcRoot, directory)))
  .filter((path) => !isTestPath(path));
/** Every file that can use a name of the code in scope: the package's source, its test harness and its benchmarks. */
const packagePaths = [srcRoot, join(packageRoot, "testing"), join(packageRoot, "bench")].flatMap(sourcePathsUnder);

const { options: compilerOptions } = ts.getParsedCommandLineOfConfigFile(
  join(packageRoot, "tsconfig.json"),
  {},
  {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic(diagnostic) {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
    },
  },
);
const program = ts.createProgram(packagePaths, compilerOptions);
const checker = program.getTypeChecker();
const sources = scopedPaths.map((path) => program.getSourceFile(path));
/** A module's entry file: the only file of its directory that others import. */
const entries = sources.filter((source) => source.fileName.endsWith("/index.ts"));

/** `core/data-sync/data-sync.ts`: how the ledgers name a file. */
const srcPathOf = (node) => relative(srcRoot, node.getSourceFile().fileName);

/** `core/data-sync`, `selectors`: how the ledgers name a module. */
function moduleOf(srcPath) {
  const [top, next, ...rest] = srcPath.split("/");
  return top === "core" && rest.length > 0 ? `core/${next}` : top;
}

/** `packages/core/src/core/shared/level-row.ts:73`: where an offence is. */
function placeOf(node) {
  const source = node.getSourceFile();
  const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
  return `${relative(repoRoot, source.fileName)}:${line + 1}`;
}

function walk(node, visit) {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

function exportsOf(source) {
  const symbol = checker.getSymbolAtLocation(source);
  return symbol ? checker.getExportsOfModule(symbol) : [];
}

/** What a re-exported name stands for. */
const aliasedOf = (symbol) => (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol);

/** The number of each line of `source` that holds a token: a blank line or a line of comment holds none. */
function codeLinesOf(source) {
  const lines = new Set();
  function visit(node) {
    const children = node.getChildren(source).filter((child) => !ts.isJSDoc(child));
    children.forEach(visit);
    if (children.length > 0 || node.kind === ts.SyntaxKind.SyntaxList || node.kind === ts.SyntaxKind.EndOfFileToken)
      return;
    const first = source.getLineAndCharacterOfPosition(node.getStart(source)).line;
    const last = source.getLineAndCharacterOfPosition(node.getEnd()).line;
    for (let line = first; line <= last; line++) lines.add(line);
  }
  visit(source);
  return lines;
}

const codeLinesBySource = new Map(sources.map((source) => [source, codeLinesOf(source)]));

/** Whether an exported name is a function: one declared as such, or a constant that holds one. Checks 3 and 12 read it. */
function isFunction(symbol) {
  if (symbol.flags & ts.SymbolFlags.Function) return true;
  return (
    Boolean(symbol.flags & ts.SymbolFlags.Variable) && checker.getTypeOfSymbol(symbol).getCallSignatures().length > 0
  );
}

/** Every function and constant a file in scope declares and exports. Checks 11 and 12 read them. */
function exportedValuesOfCode() {
  return sources.flatMap((source) =>
    exportsOf(source).filter(
      (symbol) =>
        symbol.flags & (ts.SymbolFlags.Function | ts.SymbolFlags.Variable) &&
        symbol.declarations[0].getSourceFile() === source,
    ),
  );
}

// ============================================================================
// Ledgers
// ============================================================================
//
// What a check reads from the code is a list of `{ columns, place, what }`: the
// line the ledger should have, where the code declares it, and how an offence
// names it. The first `keyLength` columns say which entry a line is.

const SURFACE = { file: "ledgers/surface.tsv", keyLength: 3 };
const FACTS = { file: "ledgers/facts.tsv", keyLength: 3 };
const VOCABULARY = { file: "ledgers/vocabulary.tsv", keyLength: 1 };
const VOCABULARY_BANNED = "ledgers/vocabulary-banned.tsv";
const SWITCH_DEFAULTS = "ledgers/switch-defaults.tsv";
const WAITING_EXPORTS = "ledgers/waiting-exports.tsv";

function readLines(file) {
  return readFileSync(join(repoRoot, file), "utf8")
    .split("\n")
    .flatMap((text, index) => (text === "" ? [] : [{ columns: text.split("\t"), place: `${file}:${index + 1}` }]));
}

const isPlanned = (line) => line.columns.at(-1) === "planned";
const keyOf = (columns, keyLength) => columns.slice(0, keyLength).join("\t");

/** The planned lines the code does not have yet. */
function plannedAndAbsent({ file, keyLength }, found) {
  const inCode = new Set(found.map((each) => keyOf(each.columns, keyLength)));
  return readLines(file).filter((line) => isPlanned(line) && !inCode.has(keyOf(line.columns, keyLength)));
}

function ledgerOffences(rule, ledger, found) {
  const { file, keyLength } = ledger;
  const listed = new Set(readLines(file).map((line) => keyOf(line.columns, keyLength)));
  return [
    ...found
      .filter((each) => !listed.has(keyOf(each.columns, keyLength)))
      .map((each) => `${each.place}: ${rule}: ${each.what} is not in ${file}`),
    ...(options["no-planned"] ? readLines(file).filter(isPlanned) : []).map(
      (line) => `${line.place}: ${rule}: ${line.columns.slice(0, keyLength).join(" ")} is still marked planned`,
    ),
  ];
}

function writeLedger(ledger, found) {
  const lines = [...found, ...plannedAndAbsent(ledger, found)].map((each) => each.columns.join("\t")).sort();
  writeFileSync(join(repoRoot, ledger.file), `${lines.join("\n")}\n`);
}

// ============================================================================
// Check 2: a module's type is its own
// ============================================================================
//
// A module that owns a data type is exported as `export * as X`, beside the
// type `X`. Only the module's own directory reads a field of `X`; in `shared`,
// which is many small modules in one directory, only the file that declares it.
//
// It cannot see a field read by a computed key (`value[key]`) or by a
// destructuring assignment, nor a value of the type built outside its module.

/** The types a module owns besides the one it is named for. */
const ALSO_OWN = { ListedRows: ["RowSequence"] };
const CHECK_2 = "check 2 (a module's type is its own)";

/** Each owned type's declaration, with its name and the path only files under which may read its fields. */
function ownTypes() {
  const owned = new Map();
  for (const entry of entries) {
    for (const statement of entry.statements) {
      if (
        !ts.isExportDeclaration(statement) ||
        !statement.exportClause ||
        !ts.isNamespaceExport(statement.exportClause)
      )
        continue;
      const namespace = statement.exportClause.name.text;
      const moduleExports = checker.getExportsOfModule(checker.getSymbolAtLocation(statement.moduleSpecifier));
      for (const name of [namespace, ...(ALSO_OWN[namespace] ?? [])]) {
        const declaration = moduleExports
          .find((each) => each.name === name)
          ?.declarations?.find(ts.isTypeAliasDeclaration);
        if (!declaration)
          throw new Error(`${placeOf(statement)}: the file ${namespace} stands for declares no type ${name}.`);
        const file = srcPathOf(declaration);
        owned.set(declaration, { name, home: moduleOf(file) === "core/shared" ? file : `${dirname(file)}/` });
      }
    }
  }
  return owned;
}

/** The field `node` reads, as `value.field`, `value["field"]` or `const { field } = value`. */
function fieldReadBy(node) {
  if (ts.isPropertyAccessExpression(node)) return checker.getSymbolAtLocation(node.name);
  if (ts.isElementAccessExpression(node)) return checker.getSymbolAtLocation(node.argumentExpression);
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
    const name = node.propertyName ?? node.name;
    return ts.isIdentifier(name) ? checker.getTypeAtLocation(node.parent).getProperty(name.text) : undefined;
  }
  return undefined;
}

function ownTypeOffences(owned) {
  const offences = [];
  for (const source of sources) {
    walk(source, (node) => {
      const field = fieldReadBy(node);
      for (const declaration of field?.declarations ?? []) {
        const owner = owned.get(ts.findAncestor(declaration, ts.isTypeAliasDeclaration));
        if (owner && !srcPathOf(node).startsWith(owner.home)) {
          offences.push(`${placeOf(node)}: ${CHECK_2}: reads ${owner.name}.${field.name} outside ${owner.home}`);
        }
      }
    });
  }
  return offences;
}

// ============================================================================
// Check 3: the surface ledger
// ============================================================================
//
// Every name an entry file exports, and every function and constant of a
// namespace it exports, as `DataSync.loadAt`. A namespace's types are left
// out: they are exported, and imported, by their own names.

const CHECK_3 = "check 3 (surface ledger)";
const SIGNATURE_FORMAT = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope;

function surfaceOfCode() {
  const found = [];
  function add(module, name, symbol, flags) {
    const place = placeOf(symbol.declarations[0]);
    const typeFlags = flags & (ts.SymbolFlags.TypeAlias | ts.SymbolFlags.Interface);
    const valueSort = isFunction(symbol)
      ? "fn"
      : flags & ts.SymbolFlags.Class
        ? "class"
        : flags & ts.SymbolFlags.Variable
          ? "const"
          : null;
    if (typeFlags && valueSort !== "class")
      found.push({ columns: [module, name, "type"], place, what: `the type ${name}` });
    if (valueSort) {
      const signature = checker.typeToString(checker.getTypeOfSymbol(symbol), undefined, SIGNATURE_FORMAT);
      found.push({ columns: [module, name, valueSort, signature], place, what: `the ${valueSort} ${name}` });
    }
    // A namespace with no type of its own name has no line: its members do.
    if (!typeFlags && !valueSort && !(flags & ts.SymbolFlags.ValueModule)) {
      throw new Error(`${place}: ${name} is an export of a sort the surface ledger has no name for.`);
    }
  }
  for (const entry of entries) {
    const module = moduleOf(srcPathOf(entry));
    for (const symbol of exportsOf(entry)) {
      const target = aliasedOf(symbol);
      // `export * as X` beside `export type X` is one symbol: the type, and an alias of the file.
      add(module, symbol.name, target, symbol.flags | target.flags);
      if (target.flags & ts.SymbolFlags.ValueModule) {
        for (const member of checker.getExportsOfModule(target)) {
          if (member.flags & ts.SymbolFlags.Value)
            add(module, `${symbol.name}.${member.name}`, member, member.flags & ts.SymbolFlags.Value);
        }
      }
    }
  }
  return found;
}

// ============================================================================
// Check 4: the facts ledger
// ============================================================================
//
// Every field of the state: of `GridState`, and of each type the core declares
// that a field's type names, private ones included. A type that is one of
// several shapes lists the fields of each, and a field whose type has an
// object type written inside it lists that one's fields under its own name,
// as `GridStructure.levels.columns.id`. The walk stops at what the host
// gave (rows, nodes, the schema, and a query and its page) and at the insides of a container. It
// reads type aliases: any other declaration it meets in scope fails the run.

const CHECK_4 = "check 4 (facts ledger)";
const STATE_TYPE = "GridState";
const FACTS_STOP_AT = [
  "core/shared/level-row.ts",
  "core/shared/schema.ts",
  "core/shared/query.ts",
  "core/shared/persistent-map.ts",
  "core/node-table/",
];
const scopedFileNames = new Set(sources.map((source) => source.fileName));

function factsOfCode() {
  const handColumn = new Map(
    readLines(FACTS.file).map((line) => [keyOf(line.columns, FACTS.keyLength), line.columns[4]]),
  );
  const found = [];
  const visited = new Set();

  function visitType(declaration) {
    if (visited.has(declaration)) return;
    visited.add(declaration);
    const fields = new Map();
    collectFields(declaration.type, "", fields);
    const module = moduleOf(srcPathOf(declaration));
    const type = declaration.name.text;
    for (const [field, { fieldTypes, node, isBoolean, isOptional }] of fields) {
      const key = [module, type, field];
      found.push({
        columns: [...key, [...fieldTypes].join(" | "), handColumn.get(key.join("\t")) ?? "?"],
        place: placeOf(node),
        what: `the field ${type}.${field}`,
        isBoolean,
        isOptional,
      });
    }
  }

  /** Notes the fields of every object type written in `typeNode`, each named from `prefix`, and visits every type it names. */
  function collectFields(typeNode, prefix, fields) {
    if (ts.isTypeReferenceNode(typeNode)) visitTypeNamed(typeNode.typeName);
    if (!ts.isTypeLiteralNode(typeNode)) {
      ts.forEachChild(typeNode, (child) => collectFields(child, prefix, fields));
      return;
    }
    for (const member of typeNode.members) {
      if (!ts.isPropertySignature(member) || !member.type) {
        ts.forEachChild(member, (child) => collectFields(child, prefix, fields));
        continue;
      }
      // A computed name is a brand, which says what a value is and holds nothing.
      if (ts.isComputedPropertyName(member.name)) continue;
      const name = prefix + member.name.getText();
      if (!fields.has(name))
        fields.set(name, { fieldTypes: new Set(), node: member, isBoolean: false, isOptional: false });
      const fieldType = checker.getTypeFromTypeNode(member.type);
      // `boolean` is itself the two shapes `true` and `false`.
      if ((fieldType.isUnion() ? fieldType.types : [fieldType]).some((part) => part.flags & ts.TypeFlags.BooleanLike)) {
        fields.get(name).isBoolean = true;
      }
      if (member.questionToken) fields.get(name).isOptional = true;
      fields.get(name).fieldTypes.add(member.type.getText().replace(/\s+/g, " ").replace(/^\| /, ""));
      collectFields(member.type, `${name}.`, fields);
    }
  }

  function visitTypeNamed(typeName) {
    const symbol = checker.getSymbolAtLocation(typeName);
    const declarations = (symbol && aliasedOf(symbol).declarations) ?? [];
    const declaration = declarations.find(ts.isTypeAliasDeclaration) ?? declarations[0];
    if (!declaration || !scopedFileNames.has(declaration.getSourceFile().fileName)) return;
    if (ts.isTypeParameterDeclaration(declaration)) return;
    if (FACTS_STOP_AT.some((prefix) => srcPathOf(declaration).startsWith(prefix))) return;
    if (!ts.isTypeAliasDeclaration(declaration)) {
      throw new Error(
        `${placeOf(declaration)}: ${typeName.getText()} is in the state and is not a type alias, so its fields cannot be read.`,
      );
    }
    visitType(declaration);
  }

  const stateSymbol = entries.flatMap(exportsOf).find((symbol) => symbol.name === STATE_TYPE);
  if (!stateSymbol) throw new Error(`No entry file exports ${STATE_TYPE}.`);
  visitType(aliasedOf(stateSymbol).declarations.find(ts.isTypeAliasDeclaration));
  return found;
}

function factsOffences(found) {
  return [
    ...ledgerOffences(CHECK_4, FACTS, found),
    ...readLines(FACTS.file)
      .filter((line) => line.columns[4] !== "stored" && line.columns[4] !== "derived")
      .map(
        (line) =>
          `${line.place}: ${CHECK_4}: ${line.columns[1]}.${line.columns[2]} is "${line.columns[4]}": say stored or derived`,
      ),
  ];
}

// ============================================================================
// Check 5: the vocabulary ledger
// ============================================================================
//
// Every exported name and every value of a union's tag, split into words:
// `rowsFetchFailed` gives rows, fetch, failed.

const CHECK_5 = "check 5 (vocabulary ledger)";
const TAG_FIELDS = new Set(["kind", "do", "why", "status", "at"]);

const wordsOf = (name) => (name.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g) ?? []).map((word) => word.toLowerCase());

/** Each exported name and tag value, with the first place that declares it. */
function namesOfCode() {
  const placeByName = new Map();
  const note = (name, node) => {
    if (!placeByName.has(name)) placeByName.set(name, placeOf(node));
  };
  for (const source of sources) {
    for (const symbol of exportsOf(source)) note(symbol.name, symbol.declarations[0]);
    walk(source, (node) => {
      if (!ts.isPropertySignature(node) || !node.type || !TAG_FIELDS.has(node.name.getText())) return;
      const type = checker.getTypeFromTypeNode(node.type);
      for (const part of type.isUnion() ? type.types : [type]) {
        if (part.isStringLiteral()) note(part.value, node);
      }
    });
  }
  return placeByName;
}

function vocabularyOfCode(placeByName) {
  const usesByWord = new Map();
  for (const [name, place] of placeByName) {
    for (const word of new Set(wordsOf(name))) {
      if (!usesByWord.has(word)) usesByWord.set(word, { count: 0, place, what: `the word "${word}" of ${name}` });
      usesByWord.get(word).count++;
    }
  }
  return [...usesByWord].map(([word, { count, place, what }]) => ({ columns: [word, String(count)], place, what }));
}

function bannedWordOffences(placeByName) {
  const sayInstead = new Map(readLines(VOCABULARY_BANNED).map((line) => [line.columns[0], line.columns[1]]));
  const offences = [];
  for (const [name, place] of placeByName) {
    for (const word of new Set(wordsOf(name))) {
      if (sayInstead.has(word))
        offences.push(`${place}: ${CHECK_5}: ${name} has the banned word "${word}": say ${sayInstead.get(word)}`);
    }
  }
  return offences;
}

// ============================================================================
// Check 9: no `default` in a switch over a union
// ============================================================================
//
// The ones `switch-defaults.tsv` names are let stand, each by its file and the
// function it is in. A line there that no longer names one fails, so the list
// only gets shorter.
//
// It cannot see a second `default` in a function the list names; and every
// `default` outside a named function shares one name for its file.

const CHECK_9 = "check 9 (no default in a union switch)";

function switchDefaultOffences() {
  const allowed = readLines(SWITCH_DEFAULTS);
  const inCode = new Set();
  const offences = [];
  for (const source of sources) {
    walk(source, (node) => {
      if (!ts.isDefaultClause(node)) return;
      const discriminant = node.parent.parent.expression;
      const type = checker.getTypeAtLocation(discriminant);
      // A type parameter stands for whatever it is bounded by.
      if (!(checker.getBaseConstraintOfType(type) ?? type).isUnion()) return;
      const enclosing = ts.findAncestor(node, (each) => ts.isFunctionLike(each) && each.name !== undefined);
      const key = `${srcPathOf(node)}\t${enclosing?.name.getText() ?? "(no function)"}`;
      inCode.add(key);
      if (!allowed.some((line) => line.columns.join("\t") === key)) {
        offences.push(
          `${placeOf(node)}: ${CHECK_9}: \`default\` in a switch over the union \`${discriminant.getText()}\``,
        );
      }
    });
  }
  return [
    ...offences,
    ...allowed
      .filter((line) => !inCode.has(line.columns.join("\t")))
      .map(
        (line) =>
          `${line.place}: ${CHECK_9}: ${line.columns.join(" ")} has no such \`default\` any more: remove the line`,
      ),
  ];
}

// ============================================================================
// The baseline
// ============================================================================
//
// A ratchet's figure is `{ rule, name, count, counted }`: the check it belongs
// to, the name of its line in the baseline, what it comes to today, and one
// offence line for each thing it counts. It may not rise above its baseline.
// A figure with `mayFallTo` is one where more is better: it may not fall below
// that share of its baseline. A baseline line that cannot be read stops the run.

const BASELINE = "ledgers/baseline.tsv";

/** The offences of the figures that got worse, and a note for each that got better. */
function compareWithBaseline(figures) {
  const lineByName = new Map();
  for (const line of readLines(BASELINE)) {
    const isFigure = line.columns.length === 2 && /^\d+$/.test(line.columns[1]) && !lineByName.has(line.columns[0]);
    if (!isFigure)
      throw new Error(
        `${line.place}: a baseline line is a name, a tab and a whole number, and each name has one line.`,
      );
    lineByName.set(line.columns[0], line);
  }
  const offences = [];
  const notes = [];
  for (const { rule, name, count, counted, mayFallTo } of figures) {
    const line = lineByName.get(name);
    if (!line) {
      offences.push(`${BASELINE}: ${rule}: "${name}" has no line: run pnpm checks --update`);
      continue;
    }
    const baseline = Number(line.columns[1]);
    if (count === baseline) continue;
    const moved = `${name}: ${count}, ${Math.abs(count - baseline)} ${count > baseline ? "more" : "fewer"} than the baseline of ${baseline}`;
    const isWorse = mayFallTo === undefined ? count > baseline : count < baseline * mayFallTo;
    const isBetter = mayFallTo === undefined ? count < baseline : count > baseline;
    if (isWorse) offences.push(...counted, `${line.place}: ${rule}: ${moved}`);
    if (isBetter)
      notes.push(
        `${line.place}: ${rule}: ${moved}: the baseline can ${mayFallTo === undefined ? "come down" : "go up"} (pnpm checks --update)`,
      );
  }
  return { offences, notes };
}

function writeBaseline(figures) {
  const lines = figures.map((figure) => `${figure.name}\t${figure.count}`).sort();
  writeFileSync(join(repoRoot, BASELINE), `${lines.join("\n")}\n`);
}

// ============================================================================
// Check 6: deep modules
// ============================================================================
//
// For each module with an entry file: its lines of code, for each function of
// its surface. A module whose surface grows faster than its body is turning
// into pass-through, so the figure may rise freely and may fall by a fifth.
//
// It cannot see the methods of a class: they are not functions of the surface.

const CHECK_6 = "check 6 (deep modules)";

function deepModuleFigures(surface) {
  return entries.map((entry) => {
    const module = moduleOf(srcPathOf(entry));
    const functionCount = surface.filter((each) => each.columns[0] === module && each.columns[2] === "fn").length;
    if (functionCount === 0)
      throw new Error(`${placeOf(entry)}: ${module} exports no function, so its lines for each cannot be told.`);
    let lineCount = 0;
    for (const source of sources) {
      if (moduleOf(srcPathOf(source)) === module) lineCount += codeLinesBySource.get(source).size;
    }
    return {
      rule: CHECK_6,
      name: `lines for each exported function of ${module}`,
      count: Math.round(lineCount / functionCount),
      counted: [
        `${placeOf(entry)}: ${CHECK_6}: ${module} has ${lineCount} lines of code for ${functionCount} exported functions`,
      ],
      mayFallTo: 4 / 5,
    };
  });
}

// ============================================================================
// Check 7: booleans and optional fields in the state
// ============================================================================
//
// Counted from the facts check 4 read. A field is a boolean when any part of
// its type is: `boolean | undefined`, and `true` in one shape of several. It
// cannot see a flag written as a string of two values.

const CHECK_7 = "check 7 (booleans and optional fields in the state)";

function booleanAndOptionalFigures(facts) {
  return [
    {
      rule: CHECK_7,
      name: "boolean fields of the state",
      counted: facts
        .filter((fact) => fact.isBoolean)
        .map((fact) => `${fact.place}: ${CHECK_7}: ${fact.what} is a boolean`),
    },
    {
      rule: CHECK_7,
      name: "optional fields of the state",
      counted: facts
        .filter((fact) => fact.isOptional)
        .map((fact) => `${fact.place}: ${CHECK_7}: ${fact.what} is optional`),
    },
  ].map((figure) => ({ ...figure, count: figure.counted.length }));
}

// ============================================================================
// Check 8: unions told apart without their tag
// ============================================================================
//
// `"field" in value`, which tells the shapes of a union apart by what they
// hold. Two files are let stand: `persistent-map.ts` tells its own nodes apart so, and
// `check-node.ts` reads values the host gave.
//
// It cannot see an `in` whose left side is not a literal (`key in value`).

const CHECK_8 = "check 8 (unions told apart without their tag)";
const IN_LET_STAND = ["core/shared/persistent-map.ts", "core/shared/check-node.ts"];

function inNarrowingFigure() {
  const counted = [];
  for (const source of sources) {
    if (IN_LET_STAND.includes(srcPathOf(source))) continue;
    walk(source, (node) => {
      if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.InKeyword) return;
      if (ts.isStringLiteralLike(node.left))
        counted.push(`${placeOf(node)}: ${CHECK_8}: \`${node.getText()}\` reads no tag`);
    });
  }
  return { rule: CHECK_8, name: "`in` narrowings", count: counted.length, counted };
}

// ============================================================================
// Check 10: casts
// ============================================================================
//
// `value as T` other than `as const`, with `value as unknown as T` counted
// once, and `value!`. The casts of the two brand modules, which make a brand
// from a plain value, and of the node table are held apart from the rest.

const CHECK_10 = "check 10 (casts)";
const BRAND_MODULES = ["core/shared/level-path.ts", "core/shared/row-id.ts"];

function castFigures() {
  const isCast = (node) => ts.isAsExpression(node) || ts.isTypeAssertionExpression(node);
  const casts = { "in the brand modules": [], "in core/node-table": [], elsewhere: [] };
  const nonNull = [];
  for (const source of sources) {
    const srcPath = srcPathOf(source);
    const where = BRAND_MODULES.includes(srcPath)
      ? "in the brand modules"
      : moduleOf(srcPath) === "core/node-table"
        ? "in core/node-table"
        : "elsewhere";
    walk(source, (node) => {
      if (ts.isNonNullExpression(node))
        nonNull.push(`${placeOf(node)}: ${CHECK_10}: \`${node.getText()}\` says a value is there`);
      if (!isCast(node)) return;
      // Of `value as unknown as T`, the outer cast is the one counted.
      if (ts.isConstTypeReference(node.type) || isCast(ts.walkUpParenthesizedExpressions(node.parent))) return;
      casts[where].push(`${placeOf(node)}: ${CHECK_10}: a cast to \`${node.type.getText().replace(/\s+/g, " ")}\``);
    });
  }
  return [
    ...Object.entries(casts).map(([where, counted]) => ({
      rule: CHECK_10,
      name: `casts ${where}`,
      count: counted.length,
      counted,
    })),
    { rule: CHECK_10, name: "non-null assertions", count: nonNull.length, counted: nonNull },
  ];
}

// ============================================================================
// Check 11: exports nothing uses
// ============================================================================
//
// An exported function or constant that no file but its own uses, and one that
// only test files use. A use is any mention that resolves to it, so a call
// through a namespace (`ListedRows.between`) is one, and so is the flat public
// name a package entry file gives it. A module's entry file handing a name on
// (`export { a } from "./a"`) is not: only a package entry file's hands it to
// a host. Nor is an import, which only brings the name in. A file of
// `testing/` or `bench/` counts as a test file.
//
// A function built ahead of what calls it is named in `waiting-exports.tsv`, with
// the stage that will, and is not in the count. Its line fails once a product
// file uses it or it is gone, so the list only holds what still waits, and with
// `--no-planned` every line fails.
//
// It cannot see the methods of a class.

const CHECK_11 = "check 11 (exports nothing uses)";
const PACKAGE_ENTRIES = ["index.ts", "react/index.ts"];

function unusedExportFigures(exportedValues) {
  const usersBySymbol = new Map(
    exportedValues.map((symbol) => [symbol, { hasProductUser: false, hasTestUser: false }]),
  );
  for (const path of packagePaths) {
    const source = program.getSourceFile(path);
    const user = path.startsWith(`${srcRoot}/`) && !isTestPath(path) ? "hasProductUser" : "hasTestUser";
    const isPackageEntry = PACKAGE_ENTRIES.includes(srcPathOf(source));
    walk(source, (node) => {
      if (!ts.isIdentifier(node) || (ts.isExportSpecifier(node.parent) && !isPackageEntry)) return;
      if (ts.findAncestor(node, ts.isImportDeclaration)) return;
      const symbol = ts.isShorthandPropertyAssignment(node.parent)
        ? checker.getShorthandAssignmentValueSymbol(node.parent)
        : checker.getSymbolAtLocation(node);
      const users = symbol && usersBySymbol.get(aliasedOf(symbol));
      if (users && aliasedOf(symbol).declarations[0].getSourceFile() !== source) users[user] = true;
    });
  }
  const waiting = new Map(readLines(WAITING_EXPORTS).map((line) => [keyOf(line.columns, 2), line]));
  const stillWaiting = new Set();
  const unused = [];
  const onlyTested = [];
  for (const [symbol, users] of usersBySymbol) {
    const place = placeOf(symbol.declarations[0]);
    const key = keyOf([moduleOf(srcPathOf(symbol.declarations[0])), symbol.name], 2);
    if (!users.hasProductUser && !users.hasTestUser)
      unused.push(`${place}: ${CHECK_11}: nothing outside its file uses ${symbol.name}`);
    if (users.hasProductUser || !users.hasTestUser) continue;
    if (waiting.has(key)) stillWaiting.add(key);
    else onlyTested.push(`${place}: ${CHECK_11}: only test files use ${symbol.name}`);
  }
  const offences = [...waiting]
    .filter(([key]) => options["no-planned"] || !stillWaiting.has(key))
    .map(
      ([key, line]) =>
        `${line.place}: ${CHECK_11}: ${line.columns.slice(0, 2).join(" ")} ${stillWaiting.has(key) ? "is still marked planned" : "does not wait for a caller any more: take out its line"}`,
    );
  return {
    offences,
    figures: [
      { rule: CHECK_11, name: "exports nothing uses", count: unused.length, counted: unused },
      { rule: CHECK_11, name: "exports only tests use", count: onlyTested.length, counted: onlyTested },
    ],
  };
}

// ============================================================================
// Check 12: a doc comment on every exported function
// ============================================================================
//
// A hard failure in a data-type module, a ratchet in the others. A data-type
// module is the home of a type check 2 holds.
//
// It cannot see whether the comment says anything, nor the methods of a class.

const CHECK_12 = "check 12 (doc comment on every exported function)";

function missingDocCommentFigure(exportedValues, owned) {
  const homes = [...owned.values()].map((owner) => owner.home);
  const offences = [];
  const counted = [];
  for (const symbol of exportedValues) {
    if (!isFunction(symbol)) continue;
    if (symbol.declarations.some((each) => ts.getJSDocCommentsAndTags(each).length > 0)) continue;
    const declaration = symbol.declarations[0];
    const line = `${placeOf(declaration)}: ${CHECK_12}: ${symbol.name} has no doc comment`;
    (homes.some((home) => srcPathOf(declaration).startsWith(home)) ? offences : counted).push(line);
  }
  return {
    offences,
    figure: { rule: CHECK_12, name: "exported functions with no doc comment", count: counted.length, counted },
  };
}

// ============================================================================
// Check 13: long and deep functions
// ============================================================================
//
// Functions of more than 40 lines of code, and the deepest that `if`, loops,
// `switch` and `try` nest in any one function. An `else if` chain is one
// level, and a function written inside another is counted on its own.
//
// It cannot see length that is a plain table.

const CHECK_13 = "check 13 (long and deep functions)";
const LONG_FUNCTION_LINES = 40;

/** How deep `if`, loops, `switch` and `try` nest under `node`, a function inside it left out. */
function nestingUnder(node) {
  let deepest = 0;
  ts.forEachChild(node, (child) => {
    if (ts.isFunctionLike(child)) return;
    const isElseIf = ts.isIfStatement(child) && ts.isIfStatement(node) && node.elseStatement === child;
    const isNestingStatement =
      ts.isIfStatement(child) ||
      ts.isIterationStatement(child, false) ||
      ts.isSwitchStatement(child) ||
      ts.isTryStatement(child);
    deepest = Math.max(deepest, nestingUnder(child) + (isNestingStatement && !isElseIf ? 1 : 0));
  });
  return deepest;
}

function longAndDeepFigures() {
  const long = [];
  let deepest = 0;
  let atDeepest = [];
  for (const source of sources) {
    const lineOf = (position) => source.getLineAndCharacterOfPosition(position).line;
    walk(source, (node) => {
      if (!ts.isFunctionLike(node) || !node.body) return;
      const named =
        node.name ??
        (ts.isVariableDeclaration(node.parent) || ts.isPropertyAssignment(node.parent) ? node.parent.name : undefined);
      const name = named?.getText() ?? "a function with no name";
      const [first, last] = [lineOf(node.getStart(source)), lineOf(node.getEnd())];
      const lineCount = [...codeLinesBySource.get(source)].filter((line) => line >= first && line <= last).length;
      if (lineCount > LONG_FUNCTION_LINES)
        long.push(`${placeOf(node)}: ${CHECK_13}: ${name} is ${lineCount} lines of code`);
      const depth = nestingUnder(node.body);
      if (depth > deepest) [deepest, atDeepest] = [depth, []];
      if (depth === deepest) atDeepest.push(`${placeOf(node)}: ${CHECK_13}: ${name} nests ${depth} deep`);
    });
  }
  return [
    { rule: CHECK_13, name: `functions over ${LONG_FUNCTION_LINES} lines of code`, count: long.length, counted: long },
    { rule: CHECK_13, name: "deepest nesting in a function", count: deepest, counted: atDeepest },
  ];
}

// ============================================================================
// Check 14: namespaces are names, never values
// ============================================================================
//
// A namespace used as a value is built as an object, which shows in a chunk of
// the build as a call marked pure that is handed an object. (A search for
// `__exportAll` finds nothing, because the build is minified.) Only `--built`
// reads the build: that is the caller saying it was made from this code. No
// build is then an offence, and a run without `--built` says the check was
// not run.

const CHECK_14 = "check 14 (namespaces are names, never values)";
const CHUNKS = "packages/core/dist/chunks";
const NAMESPACE_OBJECT = /__PURE__ \*\/ *[A-Za-z_$]+\(\{/;

function namespaceObjectOffences() {
  const directory = join(repoRoot, CHUNKS);
  const chunks = existsSync(directory) ? readdirSync(directory).filter((name) => name.endsWith(".js")) : [];
  if (chunks.length === 0) return [`${CHUNKS}: ${CHECK_14}: there is no build to read: run pnpm build`];
  return chunks.flatMap((chunk) =>
    readFileSync(join(directory, chunk), "utf8")
      .split("\n")
      .flatMap((text, index) =>
        NAMESPACE_OBJECT.test(text)
          ? [`${CHUNKS}/${chunk}:${index + 1}: ${CHECK_14}: the build makes an object of a namespace`]
          : [],
      ),
  );
}

// ============================================================================
// Check 15: who may call a function
// ============================================================================
//
// Some functions keep a rule only because one place calls them, so each is
// listed here with the places that may: its own module, the files named, and,
// where `handedTo` names a member of a type, the body of a function handed
// straight to a call of that member (the nearest function around the mention,
// and the member by symbol, not by name). Any mention that resolves to the function counts, so handing it on
// counts too. A name here that no longer resolves stops the run.
//
// A stale list of a shown level always has a fetch out. `grid-draft.ts` stores
// each `DataSync` transition in one place, which fetches what it left stale in a
// shown level, so every function that makes one is called there or handed to
// `GridDraft.updateSync`. `fetchStale` is for a level known to be shown, and
// `refetchImmediate` for one that may first have to be opened, so only
// `grid-draft.ts` calls those two.
//
// The rows of an open level are read with its unsaved writes in them. The same
// place puts what a `DataSync` transition saved or left pending into the rows,
// so a write, its answer, a retry or a cancel, and a new row or a remove, is handed to `GridDraft.updateSync` too, and only
// `grid-draft.ts` asks what is pending in a level (`pendingAt`) and puts that
// and the saves into its rows (`replacePending`, `putSaved`).
//
// Which rows a level lists follows from which are expanded, so the same place
// that stores a `rowExpansion` lists the rows again (`relist`). An answer is made
// into rows where it is recorded (`replaceNodes`), by the expansion as it stands,
// and stored by `GridDraft.setRows`, which expands what would hide the cursor's row.
//
// A row that is written is a new row first if it is the entry row, which then gets
// another key (`setEntryRowKey`), and a new row the cursor leaves is sent
// (`leaveDraft`). The same file does the one wherever cells are written and the
// other wherever the cursor is moved. It alone follows a saved new row to its new
// id (`renameRow`), once the saved row is listed.
//
// The cursor is moved only in `grid-draft.ts`: by a command, through
// `GridDraft.moveCursor`, and by the code that removes or hides its row. And
// rows leave a list or are hidden only where
// that code runs: only `grid-draft.ts` writes a state's `rowsByLevel`,
// `detailsExpansion` or `rowExpansion`, besides `createGridState`, which makes the first state.
// `GridDraft.dispose` empties them and ends the cursor with them. Every other
// removal or hiding moves the cursor first, and every move a result makes keeps focus.
// An edit is opened, reported to and ended only there too, so what was typed is
// written wherever its edit ends, and a move that takes the cursor from a cell
// being edited ends the edit first.
// A write is a property of an object literal whose type is `GridState`'s or a
// type made from it (`DraftGridState`).
//
// It cannot see a call through a value that holds the namespace, which check
// 14 keeps from existing.

const CHECK_15 = "check 15 (who may call a function)";
const DRAFT = "core/transition/grid-draft.ts";
const MAY_CALL = [
  { name: "DataSync.open", files: [DRAFT], handedTo: "GridDraft.updateSync" },
  { name: "DataSync.close", files: [DRAFT], handedTo: "GridDraft.updateSync" },
  { name: "DataSync.markStale", files: [DRAFT], handedTo: "GridDraft.updateSync" },
  { name: "DataSync.rowsFetched", files: [DRAFT], handedTo: "GridDraft.updateSync" },
  { name: "DataSync.rowsFetchFailed", files: [DRAFT], handedTo: "GridDraft.updateSync" },
  { name: "DataSync.writeCells", files: [DRAFT], handedTo: "GridDraft.updateSync" },
  { name: "DataSync.addDraft", files: [DRAFT], handedTo: "GridDraft.updateSync" },
  { name: "DataSync.submitDraft", files: [DRAFT], handedTo: "GridDraft.updateSync" },
  { name: "DataSync.leaveDraft", files: [DRAFT], handedTo: "GridDraft.updateSync" },
  { name: "DataSync.removeRows", files: [DRAFT], handedTo: "GridDraft.updateSync" },
  { name: "DataSync.retryWrite", files: [DRAFT], handedTo: "GridDraft.updateSync" },
  { name: "DataSync.cancelWrite", files: [DRAFT], handedTo: "GridDraft.updateSync" },
  { name: "DataSync.commitAnswered", files: [DRAFT], handedTo: "GridDraft.updateSync" },
  { name: "DataSync.dispose", files: [DRAFT], handedTo: "GridDraft.updateSync" },
  { name: "DataSync.fetchStale", files: [DRAFT] },
  { name: "DataSync.refetchImmediate", files: [DRAFT] },
  { name: "DataSync.cancelFetch", files: [DRAFT] },
  { name: "DataSync.pendingAt", files: [DRAFT] },
  { name: "ListedRows.putSaved", files: [DRAFT] },
  { name: "ListedRows.replacePending", files: [DRAFT] },
  { name: "ListedRows.relist", files: [DRAFT] },
  { name: "ListedRows.replaceNodes", files: ["core/transition/effect-results.ts"] },
  { name: "ListedRows.setEntryRowKey", files: [DRAFT] },
  { name: "ListedRows.removeRowListedForCursor", files: [DRAFT] },
  { name: "OpenLevels.followRows", files: [DRAFT] },
  { name: "OpenLevels.setMountedRows", files: [DRAFT] },
  { name: "Cursor.moveTo", files: [DRAFT] },
  { name: "Cursor.extendRange", files: [DRAFT] },
  { name: "Cursor.clearRange", files: [DRAFT] },
  { name: "Cursor.renameRow", files: [DRAFT] },
  { name: "Cursor.openEdit", files: [DRAFT] },
  { name: "Cursor.reportEditValue", files: [DRAFT] },
  { name: "Cursor.endEdit", files: [DRAFT] },
];

const GRID_STATE = "core/transition/grid-state.ts";
const FIRST_STATE = [{ file: "core/transition/transition.ts", function: "createGridState" }];
const MAY_WRITE = [
  { field: "rowsByLevel", files: [DRAFT], functions: FIRST_STATE },
  { field: "detailsExpansion", files: [DRAFT], functions: FIRST_STATE },
  { field: "rowExpansion", files: [DRAFT], functions: FIRST_STATE },
];

/** The function an entry file exports as `Namespace.name`, and the directory of its module. */
function namespaceMember(qualified) {
  const [namespace, name] = qualified.split(".");
  for (const entry of entries) {
    const symbol = exportsOf(entry).find((each) => each.name === namespace);
    if (!symbol || !(aliasedOf(symbol).flags & ts.SymbolFlags.ValueModule)) continue;
    const member = checker.getExportsOfModule(aliasedOf(symbol)).find((each) => each.name === name);
    if (member) return { symbol: aliasedOf(member), home: `${dirname(srcPathOf(entry))}/` };
  }
  throw new Error(`${CHECK_15}: no entry file exports ${qualified}: mend MAY_CALL in scripts/checks.mjs.`);
}

/** The member `name` of the type `Type` that `DRAFT` declares, written `Type.name`. */
function draftTypeMember(qualified) {
  const [typeName, name] = qualified.split(".");
  const source = sources.find((each) => srcPathOf(each) === DRAFT);
  const declaration = source?.statements.find((each) => ts.isTypeAliasDeclaration(each) && each.name.text === typeName);
  const member = declaration && checker.getTypeAtLocation(declaration.name).getProperty(name);
  if (!member) throw new Error(`${CHECK_15}: ${DRAFT} declares no ${qualified}: mend MAY_CALL in scripts/checks.mjs.`);
  return member;
}

/** Whether the nearest function around `node` is handed straight to a call of `callee`. */
function isInFunctionHandedTo(node, callee) {
  const enclosingFunction = ts.findAncestor(node.parent, ts.isFunctionLike);
  const call = enclosingFunction?.parent;
  if (!call || !ts.isCallExpression(call) || !call.arguments.includes(enclosingFunction)) return false;
  const called = ts.isPropertyAccessExpression(call.expression) ? call.expression.name : call.expression;
  const symbol = checker.getSymbolAtLocation(called);
  return symbol !== undefined && aliasedOf(symbol) === callee;
}

function callerOffences() {
  const rules = MAY_CALL.map((rule) => ({
    ...rule,
    ...namespaceMember(rule.name),
    handedToSymbol: rule.handedTo && draftTypeMember(rule.handedTo),
  }));
  const offences = [];
  for (const source of sources) {
    const file = srcPathOf(source);
    walk(source, (node) => {
      if (
        !ts.isIdentifier(node) ||
        ts.findAncestor(node, (each) => ts.isImportDeclaration(each) || ts.isExportDeclaration(each))
      )
        return;
      const symbol = checker.getSymbolAtLocation(node);
      const rule = symbol && rules.find((each) => each.symbol === aliasedOf(symbol));
      if (!rule || file.startsWith(rule.home) || rule.files.includes(file)) return;
      if (rule.handedToSymbol && isInFunctionHandedTo(node, rule.handedToSymbol)) return;
      const allowed = [
        rule.home,
        ...rule.files,
        ...(rule.handedTo ? [`a function handed to ${rule.handedTo}`] : []),
      ].join(", ");
      offences.push(`${placeOf(node)}: ${CHECK_15}: ${rule.name} may be called only from ${allowed}`);
    });
  }
  return offences;
}

/** Whether `symbol`, a property of an object literal's type, is the field `field` declared by `GridState`. */
function isGridStateField(symbol, field) {
  return (
    symbol?.name === field &&
    (symbol.declarations ?? []).some((declaration) => srcPathOf(declaration.getSourceFile()) === GRID_STATE)
  );
}

function writerOffences() {
  const offences = [];
  for (const source of sources) {
    const file = srcPathOf(source);
    walk(source, (node) => {
      if (!ts.isPropertyAssignment(node) && !ts.isShorthandPropertyAssignment(node)) return;
      if (!ts.isObjectLiteralExpression(node.parent)) return;
      const rule = MAY_WRITE.find((each) => each.field === node.name.getText(source));
      if (!rule || rule.files.includes(file)) return;
      const literalType = checker.getContextualType(node.parent) ?? checker.getTypeAtLocation(node.parent);
      if (!isGridStateField(literalType.getProperty(rule.field), rule.field)) return;
      const enclosingFunction = ts.findAncestor(node, ts.isFunctionDeclaration);
      if (rule.functions.some((each) => each.file === file && enclosingFunction?.name?.text === each.function)) return;
      const allowed = [...rule.files, ...rule.functions.map((each) => `${each.function} in ${each.file}`)].join(", ");
      offences.push(`${placeOf(node)}: ${CHECK_15}: a state's ${rule.field} may be written only in ${allowed}`);
    });
  }
  return offences;
}

// ============================================================================
// Check 16: handlers only on the grid's outermost box
// ============================================================================
//
// The grid listens to the pointer and the keyboard once, on its outermost box,
// and finds the cell from the event's target, so no cell, row or level below
// it holds a handler: at 100,000 rows a closure per cell, or a redraw of cells
// to hand them one, would cost what grows with the rows. In `src/react`, an
// `on[A-Z]` prop on an element may only be one of `GridLevel`'s in
// `react/NuagridRoot.tsx`, given only to the root level's box: `isRoot ? … :
// undefined`. A handler handed on through a spread, or a listener added in
// code, is not seen. `src/column-preset` is not read: an editor is a control
// of its own. Nor is what stands beside the grid (`BESIDE_THE_GRID`), in no row,
// cell or level: a component that a host mounts, or the one menu of the cells
// and the one of the columns.

const CHECK_16 = "check 16 (handlers only on the grid's outermost box)";
const BESIDE_THE_GRID = [
  "react/CellMenu.tsx",
  "react/ColumnMenu.tsx",
  "react/FailedWritesList.tsx",
  "react/LevelPager.tsx",
];
const OUTERMOST_BOX = { file: "react/NuagridRoot.tsx", component: "GridLevel", condition: "isRoot" };

const reactSources = sourcePathsUnder(join(srcRoot, "react"))
  .filter((path) => !isTestPath(path))
  .map((path) => program.getSourceFile(path));

/** Whether `attribute` is given to the outermost box alone: in `GridLevel`, as `isRoot ? handler : undefined`. */
function isOnOutermostBox(attribute, source) {
  if (srcPathOf(attribute) !== OUTERMOST_BOX.file) return false;
  const component = ts.findAncestor(
    attribute,
    (each) =>
      ts.isCallExpression(each) &&
      each.arguments.some(
        (argument) => ts.isFunctionExpression(argument) && argument.name?.text === OUTERMOST_BOX.component,
      ),
  );
  const value =
    attribute.initializer && ts.isJsxExpression(attribute.initializer) ? attribute.initializer.expression : undefined;
  return (
    component !== undefined &&
    value !== undefined &&
    ts.isConditionalExpression(value) &&
    value.condition.getText(source) === OUTERMOST_BOX.condition &&
    value.whenFalse.getText(source) === "undefined"
  );
}

function handlerOffences() {
  const offences = [];
  for (const source of reactSources) {
    if (BESIDE_THE_GRID.includes(srcPathOf(source))) continue;
    walk(source, (node) => {
      if (!ts.isJsxAttribute(node) || !/^on[A-Z]/.test(node.name.getText(source))) return;
      if (isOnOutermostBox(node, source)) return;
      offences.push(
        `${placeOf(node)}: ${CHECK_16}: ${node.name.getText(source)} is a handler below the grid's outermost box`,
      );
    });
  }
  return offences;
}

// ============================================================================
// Check 17: key names only in the key map
// ============================================================================
//
// Key bindings are defined in one place: `core/requests/key-map.ts`. This check
// flags any `KeyboardEvent.key` string literal in `core`, `selectors`, `shell`,
// or `src/react` outside `core/requests/` unless it is explicitly allowlisted
// in `MAY_NAME_KEYS`. The allowlisted entries cover DOM-focus-only keys in the
// renderer that never reach the core key map, and the two keys that need a
// number of rows from the renderer. Stale allowlist entries are also
// flagged so `MAY_NAME_KEYS` stays accurate.
//
// Because `" "` is also used to join words, it is only treated as the Space key
// in equality comparisons (`===`, `!==`, `==`, `!=`) or `switch` cases. Key
// codes (`event.code`, `event.keyCode`) are not checked. `src/column-preset` is
// excluded (as in check 16) because cell editors handle their own keys.

const CHECK_17 = "check 17 (key names only in the key map)";
const KEY_MAP_MODULE = "core/requests/";
const KEY_NAME =
  /^(Arrow(Up|Down|Left|Right)|Page(Up|Down)|Home|End|Tab|Enter|Escape|Backspace|Delete|Insert|Shift|Control|Alt|Meta|ContextMenu|F\d{1,2})$/;
const MAY_NAME_KEYS = [
  // On the cursor's cell or row: if the core does not consume Escape, move focus to the outer container.
  { file: "react/NuagridRoot.tsx", in: "routeKeyDown", key: "Escape" },
  // On a level's Retry button: Enter and Space trigger a refetch.
  { file: "react/NuagridRoot.tsx", in: "routeKeyDown", key: "Enter" },
  { file: "react/NuagridRoot.tsx", in: "routeKeyDown", key: " " },
  // On the outer container: allow the browser to handle Tab and leave the grid.
  { file: "react/NuagridRoot.tsx", in: "routeKeyDown", key: "Tab" },
  // A page key is sent with a number of rows, which the renderer measures for these two keys alone.
  { file: "react/NuagridRoot.tsx", in: "pageDirectionOf", key: "PageDown" },
  { file: "react/NuagridRoot.tsx", in: "pageDirectionOf", key: "PageUp" },
  // On the cursor's cell with Alt: it opens the column's menu, which is the renderer's.
  { file: "react/NuagridRoot.tsx", in: "isColumnMenuKey", key: "ArrowDown" },
  // On the pager's Next and Previous: the arrow towards the rows gives focus back to the cursor, and neither scrolls the page.
  { file: "react/LevelPager.tsx", in: "LevelPager", key: "ArrowUp" },
  { file: "react/LevelPager.tsx", in: "LevelPager", key: "ArrowDown" },
];

const EQUALITY = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

/** Returns true if the string literal `node` matches a `KeyboardEvent.key` name (or `" "` in a comparison/case). */
function isKeyNameLiteral(node) {
  if (node.text !== " ") return KEY_NAME.test(node.text);
  return (
    ts.isCaseClause(node.parent) || (ts.isBinaryExpression(node.parent) && EQUALITY.has(node.parent.operatorToken.kind))
  );
}

/** Returns the name of the top-level function or constant enclosing `node`. */
function topLevelNameOf(node) {
  const statement = ts.findAncestor(node, (each) => ts.isSourceFile(each.parent));
  const declaration = ts.isVariableStatement(statement) ? statement.declarationList.declarations[0] : statement;
  return declaration.name?.getText();
}

function keyNameOffences() {
  const offences = [];
  const met = new Set();
  for (const source of [...sources, ...reactSources]) {
    const file = srcPathOf(source);
    if (file.startsWith(KEY_MAP_MODULE)) continue;
    walk(source, (node) => {
      if (!ts.isStringLiteralLike(node) || !isKeyNameLiteral(node)) return;
      const allowed = MAY_NAME_KEYS.find(
        (each) => each.file === file && each.key === node.text && each.in === topLevelNameOf(node),
      );
      if (allowed) met.add(allowed);
      else
        offences.push(
          `${placeOf(node)}: ${CHECK_17}: ${JSON.stringify(node.text)} names a key: what a key means is said in ${KEY_MAP_MODULE}key-map.ts`,
        );
    });
  }
  for (const each of MAY_NAME_KEYS) {
    if (!met.has(each))
      offences.push(
        `packages/core/src/${each.file}: ${CHECK_17}: ${each.in} no longer names ${JSON.stringify(each.key)}: take it out of MAY_NAME_KEYS in scripts/checks.mjs`,
      );
  }
  return offences;
}

// ============================================================================
// Check 18: only delivery ends a promise
// ============================================================================
//
// A promise a host waits on ends after the topics that changed with it were
// delivered, or the host reads new rows while the page still shows the old.
// `deliver` keeps that order, so it alone reads the `resolve` or `reject` of a
// `PromiseResolvers`, itself and not in a callback it leaves behind. And a
// promise is made in one function alone, which files its resolvers as that
// type, so none is ended by another name. `Promise.resolve(value)` is not
// one: nobody has waited on it.

const CHECK_18 = "check 18 (only delivery ends a promise)";
const PROMISES = {
  file: "shell/runtime-shell.ts",
  resolversType: "PromiseResolvers",
  createdIn: "createHeldPromise",
  endedIn: "deliver",
};

/** Whether `node` is `new Promise(...)` or `Promise.withResolvers`. */
function isPromiseCreation(node) {
  const isPromise = (each) => ts.isIdentifier(each) && each.text === "Promise";
  if (ts.isNewExpression(node)) return isPromise(node.expression);
  return ts.isPropertyAccessExpression(node) && isPromise(node.expression) && node.name.text === "withResolvers";
}

/** The property that `node` reads, by `value.name` or by taking `value` apart, or undefined. */
function propertyReadBy(node) {
  if (ts.isPropertyAccessExpression(node)) return checker.getSymbolAtLocation(node.name);
  if (!ts.isBindingElement(node) || !ts.isObjectBindingPattern(node.parent)) return undefined;
  return checker.getTypeAtLocation(node.parent).getProperty((node.propertyName ?? node.name).getText());
}

function promiseOffences() {
  const { file, resolversType, createdIn, endedIn } = PROMISES;
  const home = sources.find((each) => srcPathOf(each) === file);
  const declaration = home?.statements.find(
    (each) => ts.isTypeAliasDeclaration(each) && each.name.text === resolversType,
  );
  if (!declaration)
    throw new Error(`${CHECK_18}: ${file} declares no ${resolversType}: mend PROMISES in scripts/checks.mjs.`);
  const isResolver = (symbol) =>
    (symbol?.declarations ?? []).some((each) => ts.findAncestor(each, (above) => above === declaration));

  const offences = [];
  for (const source of sources) {
    walk(source, (node) => {
      const isIn = (name) =>
        srcPathOf(source) === file && ts.findAncestor(node, ts.isFunctionLike)?.name?.getText() === name;
      if (isPromiseCreation(node) && !isIn(createdIn)) {
        offences.push(`${placeOf(node)}: ${CHECK_18}: a promise is made only by ${createdIn} in ${file}`);
      }
      if (isResolver(propertyReadBy(node)) && !isIn(endedIn)) {
        offences.push(`${placeOf(node)}: ${CHECK_18}: a promise is resolved or rejected only by ${endedIn} in ${file}`);
      }
    });
  }
  return offences;
}

// ============================================================================
// Check 19: the host's interceptKey is asked in one place
// ============================================================================
//
// The keyboard handler asks the host about a key once, before the grid uses it.
// So a function of the type `KeyInterceptor` is called once in the code, and the
// function that calls it is called once, by the handler. A call is known by the
// type of what is called, whatever its name there. One through `call` or
// `apply`, or a function handed to other code that calls it, is not seen.

const CHECK_19 = "check 19 (interceptKey is asked in one place)";
const KEY_ROUTING = {
  file: "react/NuagridRoot.tsx",
  interceptorType: "KeyInterceptor",
  askedIn: "isTakenByHost",
  routedIn: "routeKeyDown",
};

function interceptKeyOffences() {
  const { file, interceptorType, askedIn, routedIn } = KEY_ROUTING;
  const home = reactSources.find((each) => srcPathOf(each) === file);
  const declared = (name) => home?.statements.find((each) => each.name?.text === name);
  const rules = [
    { called: "the host's interceptKey", declaration: declared(interceptorType)?.type, by: askedIn },
    { called: askedIn, declaration: declared(askedIn), by: routedIn },
  ];
  if (rules.some(({ declaration }) => !declaration))
    throw new Error(`${CHECK_19}: ${file} does not declare what KEY_ROUTING names: mend it in scripts/checks.mjs.`);

  const offences = [];
  for (const { called, declaration, by } of rules) {
    const calls = [];
    for (const source of [...sources, ...reactSources]) {
      walk(source, (node) => {
        if (ts.isCallExpression(node) && checker.getResolvedSignature(node)?.declaration === declaration)
          calls.push(node);
      });
    }
    const isAllowed = (call) =>
      srcPathOf(call) === file && ts.findAncestor(call, ts.isFunctionLike)?.name?.getText() === by;
    const allowed = calls.find(isAllowed);
    if (!allowed) offences.push(`packages/core/src/${file}: ${CHECK_19}: ${by} does not call ${called}`);
    for (const call of calls) {
      if (call !== allowed)
        offences.push(`${placeOf(call)}: ${CHECK_19}: ${called} is called only once, by ${by} in ${file}`);
    }
  }
  return offences;
}

// ============================================================================
// Check 20: a data source's `commit` is called in one place
// ============================================================================
//
// A save goes out because the state lists it as an effect, one at a time, and
// its answer comes back under that effect's ticket. A call from anywhere else
// would be a save the state knows nothing of. A call is known by the signature
// it resolves to: a `commit` that the data source module declares. One through
// `call` or `apply`, or of the method handed on by itself, is not seen.

const CHECK_20 = "check 20 (a data source's commit is called in one place)";
const COMMIT = { file: "shell/effect-runners.ts", declaredIn: "core/data-source" };

function commitCallOffences() {
  const { file, declaredIn } = COMMIT;
  const isCommit = (declaration) =>
    declaration?.name?.getText() === "commit" && moduleOf(srcPathOf(declaration)) === declaredIn;
  const calls = [];
  for (const source of [...sources, ...reactSources]) {
    walk(source, (node) => {
      if (ts.isCallExpression(node) && isCommit(checker.getResolvedSignature(node)?.declaration)) calls.push(node);
    });
  }
  if (!calls.some((call) => srcPathOf(call) === file))
    throw new Error(`${CHECK_20}: ${file} calls no commit: mend COMMIT in scripts/checks.mjs.`);
  return calls
    .filter((call) => srcPathOf(call) !== file)
    .map((call) => `${placeOf(call)}: ${CHECK_20}: a data source is asked to save only in ${file}`);
}

// Check 21: "with" does not stand in for a verb
// ============================================================================
//
// `docs/naming.md`, rule 15. "With" describes what a function returns, and
// leaves out what the function does. So a function's name does not start with
// `with` or `without`, and has "With" further on only after a verb. A script
// cannot tell a verb, so those in use are listed here. A name counts when what
// it names can be called: a variable that holds rows may be called `withLines`.
// Components start with a capital and are left out.

const CHECK_21 = "check 21 (with is not a verb)";
const WITH_IN_NAME = /^with(out)?(?![a-z])|With(out)?(?![a-z])/;
const VERBS_BEFORE_WITH = /^(create|recompute)(?![a-z])/;

function functionNameOffences() {
  const offences = [];
  for (const path of packagePaths) {
    walk(program.getSourceFile(path), (node) => {
      const isDeclaration =
        ts.isFunctionLike(node) ||
        ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isPropertySignature(node) ||
        ts.isPropertyDeclaration(node) ||
        ts.isPropertyAssignment(node);
      if (!isDeclaration || !node.name || !ts.isIdentifier(node.name)) return;
      const name = node.name.text;
      if (!WITH_IN_NAME.test(name) || VERBS_BEFORE_WITH.test(name) || /^[A-Z]/.test(name)) return;
      if (checker.getTypeAtLocation(node).getCallSignatures().length === 0) return;
      offences.push(`${placeOf(node)}: ${CHECK_21}: ${name}: start with the verb for what it does`);
    });
  }
  return offences;
}

// ============================================================================
// Run
// ============================================================================

const surface = surfaceOfCode();
const facts = factsOfCode();
const placeByName = namesOfCode();
const vocabulary = vocabularyOfCode(placeByName);
const exportedValues = exportedValuesOfCode();
const owned = ownTypes();
const missingDocComments = missingDocCommentFigure(exportedValues, owned);
const unusedExports = unusedExportFigures(exportedValues);
const figures = [
  ...deepModuleFigures(surface),
  ...booleanAndOptionalFigures(facts),
  inNarrowingFigure(),
  ...castFigures(),
  ...unusedExports.figures,
  missingDocComments.figure,
  ...longAndDeepFigures(),
];

if (options.update) {
  writeLedger(SURFACE, surface);
  writeLedger(FACTS, facts);
  writeLedger(VOCABULARY, vocabulary);
  writeBaseline(figures);
}

const againstBaseline = compareWithBaseline(figures);
const offences = [
  ...ownTypeOffences(owned),
  ...ledgerOffences(CHECK_3, SURFACE, surface),
  ...factsOffences(facts),
  ...ledgerOffences(CHECK_5, VOCABULARY, vocabulary),
  ...bannedWordOffences(placeByName),
  ...switchDefaultOffences(),
  ...callerOffences(),
  ...writerOffences(),
  ...handlerOffences(),
  ...keyNameOffences(),
  ...promiseOffences(),
  ...interceptKeyOffences(),
  ...commitCallOffences(),
  ...functionNameOffences(),
  ...unusedExports.offences,
  ...missingDocComments.offences,
  ...againstBaseline.offences,
  ...(options.built ? namespaceObjectOffences() : []),
];

const notes = [
  ...againstBaseline.notes,
  ...(options.built ? [] : [`${CHECK_14} was not run: it reads the build (pnpm build, then pnpm checks --built)`]),
];
if (notes.length > 0) console.log(notes.join("\n"));

if (offences.length > 0) {
  console.error(offences.join("\n"));
  process.exitCode = 1;
} else {
  console.log(
    `checks pass: ${surface.length} names in the surface, ${facts.length} facts, ${vocabulary.length} words, ${figures.length} figures held`,
  );
}
