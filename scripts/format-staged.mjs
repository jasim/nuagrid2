// Runs from the pre-commit hook: formats what is staged with prettier, and says so,
// because whoever commits (often an AI agent) will find their files changed.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import * as prettier from "prettier";

const git = (args, input) => execFileSync("git", args, { input, encoding: "utf8", maxBuffer: 1 << 30 });

async function format(path, text) {
  const config = await prettier.resolveConfig(path, { editorconfig: true });
  return prettier.format(text, { ...config, filepath: path });
}

/** Added and modified regular files, as `{ mode, blob, path }`. */
function stagedFiles() {
  const fields = git(["diff", "--cached", "--raw", "-z", "--no-abbrev", "--no-renames", "--diff-filter=AM"]).split(
    "\0",
  );
  const files = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [, mode, , blob] = fields[i].split(" ");
    if (mode.startsWith("100")) files.push({ mode, blob, path: fields[i + 1] });
  }
  return files;
}

// Format everything before writing anything, so a syntax error leaves the commit untouched.
const reformatted = [];
for (const file of stagedFiles()) {
  const { ignored, inferredParser } = await prettier.getFileInfo(file.path, { ignorePath: ".prettierignore" });
  if (ignored || inferredParser === null) continue;
  const staged = git(["cat-file", "blob", file.blob]);
  try {
    const text = await format(file.path, staged);
    if (text !== staged) reformatted.push({ ...file, text });
  } catch (error) {
    console.error(`pre-commit: prettier cannot parse ${file.path}, so nothing was committed.\n${error.message}`);
    process.exit(1);
  }
}

if (reformatted.length > 0) {
  for (const { mode, path, text } of reformatted) {
    const blob = git(["hash-object", "-w", "--stdin"], text).trim();
    git(["update-index", "--cacheinfo", `${mode},${blob},${path}`]);
    // The working copy may hold unstaged edits, so it is formatted from its own text.
    if (!existsSync(path)) continue;
    const working = readFileSync(path, "utf8");
    const workingFormatted = await format(path, working).catch(() => working);
    if (workingFormatted !== working) writeFileSync(path, workingFormatted);
  }
  console.error(
    [
      `pre-commit: prettier reformatted ${reformatted.length} file(s). This is expected and is formatting only.`,
      "The working copies changed too, so re-read a file before you edit it again:",
      ...reformatted.map(({ path }) => `  ${path}`),
    ].join("\n"),
  );
  // `git commit <paths>` commits from a temporary index, and git would leave the unformatted text staged.
  if (basename(process.env.GIT_INDEX_FILE ?? "").startsWith("next-index")) {
    console.error("Nothing was committed yet: run the same `git commit` command again.");
    process.exit(1);
  }
}
