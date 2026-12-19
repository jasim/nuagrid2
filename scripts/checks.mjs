#!/usr/bin/env node

// Checks that hold the core to its contract, read from the code with the
// TypeScript compiler `packages/core` already has.
//
//   pnpm checks                fails on any offence, one line for each
//   pnpm checks --update       rewrites the ledgers from the code, then checks
//   pnpm checks --no-planned   fails as well on a ledger line still marked `planned`
//
// Scope: `packages/core/src/core`, `src/selectors` and `src/shell`, test files
// left out. What each check stands for in `AGENTS.md`:
//
//   2  A module's type is its own       Hide module storage behind operations
//   3  Surface ledger                   One representation and one pathway: no name outside the contract
//   4  Facts ledger                     One owner per fact
//   5  Vocabulary ledger                One concept, one name
//   9  No `default` in a union switch   A new variant must not compile until every reader handles it
//
// Check 1, the import matrix, is `packages/core/src/package-boundaries.test.ts`.
// Checks 6 to 8 and 10 to 14 are a later piece.
//
// The ledgers under `ledgers/` are tab-separated and sorted, one entry to a
// line, so the diff of one is the list of what a change added:
//
//   surface.tsv            module, name, sort, signature
//   facts.tsv              module, type, field, the field's type, `stored` or `derived`
//   vocabulary.tsv         word, how many exported names and tags use it
//   vocabulary-banned.tsv  word, what to say instead (kept by hand)
//   switch-defaults.tsv    file, function: the `default` clauses check 9 lets stand (kept by hand)
//
// `--update` writes the first three. Whether a fact is stored or derived cannot
// be read from the code, so that column is kept by hand: a new fact gets `?`,
// which fails until someone says which. A contract adds lines before the code
// has them, each with a last column `planned`; `--update` drops the mark once
// the code has the line, and keeps the line until then.
//
// Only the columns that name an entry hold the code: a name, a field or a word
// that has no line fails. The signature, the field's type and the count are
// for whoever reads the diff, and are as old as the last `--update`.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: { update: { type: "boolean", default: false }, "no-planned": { type: "boolean", default: false } },
});

const repoRoot = join(import.meta.dirname, "..");
const packageRoot = join(repoRoot, "packages/core");
const srcRoot = join(packageRoot, "src");

const ts = createRequire(join(packageRoot, "package.json"))("typescript");

// ============================================================================
// The code in scope
// ============================================================================

const scopedPaths = ["core", "selectors", "shell"]
  .flatMap((dir) => readdirSync(join(srcRoot, dir), { recursive: true }).map((path) => join(srcRoot, dir, path)))
  .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path))
  .sort();

const { options: compilerOptions } = ts.getParsedCommandLineOfConfigFile(join(packageRoot, "tsconfig.json"), {}, {
  ...ts.sys,
  onUnRecoverableConfigFileDiagnostic(diagnostic) {
    throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
  },
});
const program = ts.createProgram(scopedPaths, compilerOptions);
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

/** `packages/core/src/core/shared/group.ts:73`: where an offence is. */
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

// ============================================================================
// Ledgers
// ============================================================================
//
// What a check reads from the code is a list of `{ cols, place, what }`: the
// line the ledger should have, where the code declares it, and how an offence
// names it. The first `keyLength` columns say which entry a line is.

const SURFACE = { file: "ledgers/surface.tsv", keyLength: 3 };
const FACTS = { file: "ledgers/facts.tsv", keyLength: 3 };
const VOCABULARY = { file: "ledgers/vocabulary.tsv", keyLength: 1 };
const VOCABULARY_BANNED = "ledgers/vocabulary-banned.tsv";
const SWITCH_DEFAULTS = "ledgers/switch-defaults.tsv";

function readLines(file) {
  return readFileSync(join(repoRoot, file), "utf8")
    .split("\n")
    .flatMap((text, index) => (text === "" ? [] : [{ cols: text.split("\t"), place: `${file}:${index + 1}` }]));
}

const isPlanned = (line) => line.cols.at(-1) === "planned";
const keyOf = (cols, keyLength) => cols.slice(0, keyLength).join("\t");

/** The planned lines the code does not have yet. */
function plannedAndAbsent({ file, keyLength }, found) {
  const inCode = new Set(found.map((each) => keyOf(each.cols, keyLength)));
  return readLines(file).filter((line) => isPlanned(line) && !inCode.has(keyOf(line.cols, keyLength)));
}

function ledgerOffences(rule, ledger, found) {
  const { file, keyLength } = ledger;
  const listed = new Set(readLines(file).map((line) => keyOf(line.cols, keyLength)));
  return [
    ...found
      .filter((each) => !listed.has(keyOf(each.cols, keyLength)))
      .map((each) => `${each.place}: ${rule}: ${each.what} is not in ${file}`),
    ...(options["no-planned"] ? readLines(file).filter(isPlanned) : []).map(
      (line) => `${line.place}: ${rule}: ${line.cols.slice(0, keyLength).join(" ")} is still marked planned`,
    ),
  ];
}

function writeLedger(ledger, found) {
  const lines = [...found, ...plannedAndAbsent(ledger, found)].map((each) => each.cols.join("\t")).sort();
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
      if (!ts.isExportDeclaration(statement) || !statement.exportClause || !ts.isNamespaceExport(statement.exportClause)) continue;
      const namespace = statement.exportClause.name.text;
      const moduleExports = checker.getExportsOfModule(checker.getSymbolAtLocation(statement.moduleSpecifier));
      for (const name of [namespace, ...(ALSO_OWN[namespace] ?? [])]) {
        const declaration = moduleExports.find((each) => each.name === name)?.declarations?.find(ts.isTypeAliasDeclaration);
        if (!declaration) throw new Error(`${placeOf(statement)}: the file ${namespace} stands for declares no type ${name}.`);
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

function ownTypeOffences() {
  const owned = ownTypes();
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
    const isType = flags & (ts.SymbolFlags.TypeAlias | ts.SymbolFlags.Interface);
    const valueSort =
      flags & ts.SymbolFlags.Function ? "fn" : flags & ts.SymbolFlags.Class ? "class" : flags & ts.SymbolFlags.Variable ? "const" : null;
    if (isType && valueSort !== "class") found.push({ cols: [module, name, "type"], place, what: `the type ${name}` });
    if (valueSort) {
      const signature = checker.typeToString(checker.getTypeOfSymbol(symbol), undefined, SIGNATURE_FORMAT);
      found.push({ cols: [module, name, valueSort, signature], place, what: `the ${valueSort} ${name}` });
    }
    // A namespace with no type of its own name has no line: its members do.
    if (!isType && !valueSort && !(flags & ts.SymbolFlags.ValueModule)) {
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
          if (member.flags & ts.SymbolFlags.Value) add(module, `${symbol.name}.${member.name}`, member, member.flags & ts.SymbolFlags.Value);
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
// as `OpenLevel.dataSourceLevelStatus.status`. The walk stops at what the host
// gave (rows, nodes and the schema) and at the insides of a container. It
// reads type aliases: any other declaration it meets in scope fails the run.

const CHECK_4 = "check 4 (facts ledger)";
const STATE_TYPE = "GridState";
const FACTS_STOP_AT = ["core/shared/level-row.ts", "core/shared/schema.ts", "core/shared/pmap.ts", "core/node-table/"];
const scopedFileNames = new Set(sources.map((source) => source.fileName));

function factsOfCode() {
  const handColumn = new Map(readLines(FACTS.file).map((line) => [keyOf(line.cols, FACTS.keyLength), line.cols[4]]));
  const found = [];
  const visited = new Set();

  function visitType(declaration) {
    if (visited.has(declaration)) return;
    visited.add(declaration);
    const fields = new Map();
    collectFields(declaration.type, "", fields);
    const module = moduleOf(srcPathOf(declaration));
    const type = declaration.name.text;
    for (const [field, { fieldTypes, node }] of fields) {
      const key = [module, type, field];
      found.push({
        cols: [...key, [...fieldTypes].join(" | "), handColumn.get(key.join("\t")) ?? "?"],
        place: placeOf(node),
        what: `the field ${type}.${field}`,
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
      if (!fields.has(name)) fields.set(name, { fieldTypes: new Set(), node: member });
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
      throw new Error(`${placeOf(declaration)}: ${typeName.getText()} is in the state and is not a type alias, so its fields cannot be read.`);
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
      .filter((line) => line.cols[4] !== "stored" && line.cols[4] !== "derived")
      .map((line) => `${line.place}: ${CHECK_4}: ${line.cols[1]}.${line.cols[2]} is "${line.cols[4]}": say stored or derived`),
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
  return [...usesByWord].map(([word, { count, place, what }]) => ({ cols: [word, String(count)], place, what }));
}

function bannedWordOffences(placeByName) {
  const sayInstead = new Map(readLines(VOCABULARY_BANNED).map((line) => [line.cols[0], line.cols[1]]));
  const offences = [];
  for (const [name, place] of placeByName) {
    for (const word of new Set(wordsOf(name))) {
      if (sayInstead.has(word)) offences.push(`${place}: ${CHECK_5}: ${name} has the banned word "${word}": say ${sayInstead.get(word)}`);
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
      if (!allowed.some((line) => line.cols.join("\t") === key)) {
        offences.push(`${placeOf(node)}: ${CHECK_9}: \`default\` in a switch over the union \`${discriminant.getText()}\``);
      }
    });
  }
  return [
    ...offences,
    ...allowed
      .filter((line) => !inCode.has(line.cols.join("\t")))
      .map((line) => `${line.place}: ${CHECK_9}: ${line.cols.join(" ")} has no such \`default\` any more: remove the line`),
  ];
}

// ============================================================================
// Run
// ============================================================================

const surface = surfaceOfCode();
const facts = factsOfCode();
const placeByName = namesOfCode();
const vocabulary = vocabularyOfCode(placeByName);

if (options.update) {
  writeLedger(SURFACE, surface);
  writeLedger(FACTS, facts);
  writeLedger(VOCABULARY, vocabulary);
}

const offences = [
  ...ownTypeOffences(),
  ...ledgerOffences(CHECK_3, SURFACE, surface),
  ...factsOffences(facts),
  ...ledgerOffences(CHECK_5, VOCABULARY, vocabulary),
  ...bannedWordOffences(placeByName),
  ...switchDefaultOffences(),
];

if (offences.length > 0) {
  console.error(offences.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`checks pass: ${surface.length} names in the surface, ${facts.length} facts, ${vocabulary.length} words`);
}
