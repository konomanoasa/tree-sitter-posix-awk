import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXPRESSION,
  FILE_SOURCE_TIER,
  INPUT_PIPE_PRECEDENCE,
} from "../grammar.js";
import tokens from "../src/tokens.json" with { type: "json" };

export const root = resolve(import.meta.dirname, "..");
export const packageName = JSON.parse(
  readFileSync(join(root, "package.json"), "utf8"),
)
  .name.split("/")
  .at(-1);
const configuration = JSON.parse(
  readFileSync(join(root, "tree-sitter.json"), "utf8"),
);
if (
  configuration.grammars.length !== 1 ||
  configuration.grammars[0].name !== "posix_awk"
)
  throw new Error("tree-sitter.json must define only the posix_awk grammar.");
export const grammars = configuration.grammars.map((grammar) => {
  const {
    name,
    path,
    scope,
    highlights,
    "external-files": externalFiles,
  } = grammar;
  if (
    ![name, path, scope].every(
      (value) => typeof value === "string" && value.length > 0,
    )
  )
    throw new Error("Each grammar requires a name, path and scope.");
  return {
    name,
    path,
    scope,
    highlights: [].concat(highlights ?? []),
    externalFiles: externalFiles ?? [],
  };
});
const [grammar] = grammars;

const buildTimeoutMs = 60_000;
const commandOutputLimitBytes = 256 * 1024 * 1024;
const fuzzOutputLimitBytes = 16 * 1024 * 1024;
const fuzzTimeoutMs = 600_000;
const queryTimeoutMs = 60_000;
const missingCliMessage = "Tree-sitter CLI is missing; run npm ci.";

function treeSitterExecutable() {
  try {
    return join(
      dirname(
        fileURLToPath(import.meta.resolve("tree-sitter-cli/package.json")),
      ),
      process.platform === "win32" ? "tree-sitter.exe" : "tree-sitter",
    );
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ERR_MODULE_NOT_FOUND"
    ) {
      throw new Error(missingCliMessage, { cause: error });
    }
    throw error;
  }
}

function resultStatus(result, command = "Tree-sitter CLI") {
  if (result.error) {
    if (command === "Tree-sitter CLI" && result.error.code === "ENOENT")
      throw new Error(missingCliMessage, { cause: result.error });
    throw result.error;
  }
  if (result.signal) {
    process.stderr.write(`${command} terminated by ${result.signal}.\n`);
    return 1;
  }
  return result.status ?? 1;
}

export function createTreeSitter() {
  const scratch = mkdtempDisposableSync(join(tmpdir(), `${packageName}-`));
  const directory = scratch.path;
  const parsers = join(directory, "parsers");
  const configPath = join(directory, "config.json");
  const library = join(directory, "lib");
  try {
    mkdirSync(parsers);
    mkdirSync(library);
    symlinkSync(root, join(parsers, packageName), "junction");
    writeFileSync(
      configPath,
      JSON.stringify({ "parser-directories": [parsers] }),
    );
  } catch (error) {
    scratch.remove();
    throw error;
  }

  let closed = false;
  function close() {
    if (!closed) scratch.remove();
    closed = true;
  }
  return {
    directory,
    configPath,
    close,
    [Symbol.dispose]: close,
    run(args, options = {}) {
      if (closed) throw new Error("Tree-sitter runner is closed.");
      return spawnSync(treeSitterExecutable(), args, {
        cwd: root,
        encoding: "utf8",
        maxBuffer: commandOutputLimitBytes,
        windowsHide: true,
        killSignal: "SIGKILL",
        ...options,
        env: {
          ...process.env,
          ...(process.platform === "darwin"
            ? { CC: process.env.CC ?? "/opt/homebrew/opt/llvm/bin/clang" }
            : {}),
          APPDATA: directory,
          LOCALAPPDATA: directory,
          XDG_CACHE_HOME: directory,
          XDG_CONFIG_HOME: directory,
          NO_COLOR: "1",
          TMPDIR: directory,
          TMP: directory,
          TEMP: directory,
          TREE_SITTER_DIR: directory,
          TREE_SITTER_LIBDIR: library,
          TREE_SITTER_SEED: process.env.TREE_SITTER_SEED ?? "1",
          ...options.env,
        },
      });
    },
  };
}

function replaceScannerBlock(source, name, generated) {
  const opening = `// BEGIN generated ${name}.`;
  const closing = `// END generated ${name}.`;
  const start = source.indexOf(opening);
  const end = source.indexOf(closing, start + opening.length);
  if (start < 0 || end < 0) {
    throw new Error(`src/scanner.c is missing its generated ${name} block.`);
  }
  return `${source.slice(0, start)}${opening}\n${generated}\n${closing}${source.slice(end + closing.length)}`;
}

function scannerReservedWords(source) {
  const entries = Object.entries(tokens.reservedWords).flatMap(
    ([kind, words]) =>
      words.map((word) => [word, `WORD_${kind.toUpperCase()}`]),
  );
  return replaceScannerBlock(
    source,
    "reserved words",
    `enum {
  MAX_RESERVED_WORD_LENGTH = ${Math.max(...entries.map(([word]) => word.length))},
};

static const ReservedWord RESERVED_WORDS[] = {
${entries.map(([word, kind]) => `  {"${word}", ${kind}},`).join("\n")}
};`,
  );
}

function scannerExpressionRules(source) {
  const symbol = (name) => `EXPR_${name.toUpperCase()}`;
  const entries = Object.entries(EXPRESSION);
  const generated = `enum ExpressionPrecedence {
${entries.map(([name, { precedence }]) => `  ${symbol(name)} = ${precedence},`).join("\n")}
  EXPR_FILE_SOURCE = ${symbol(FILE_SOURCE_TIER)},
  EXPR_INPUT_PIPE = ${INPUT_PIPE_PRECEDENCE},
};

static int expression_right_precedence(int precedence) {
  switch (precedence) {
${entries
  .filter(([, rule]) => rule.associativity === "right")
  .map(
    ([name, rule]) =>
      `    case ${symbol(name)}:\n      return ${symbol(rule.rightOperand ?? name)};`,
  )
  .join("\n")}
    default:
      return precedence + 1;
  }
}

static bool expression_non_associative(int precedence) {
  switch (precedence) {
${entries
  .filter(([, rule]) => rule.associativity === "none")
  .map(([name]) => `    case ${symbol(name)}:`)
  .join("\n")}
      return true;
    default:
      return false;
  }
}`;
  return replaceScannerBlock(source, "expression rules", generated);
}

export function tokenName(external) {
  if (external.type === "SYMBOL")
    return external.name.replace(/^_/, "").toUpperCase();
  if (
    external.type === "IMMEDIATE_TOKEN" &&
    external.content.type === "STRING" &&
    external.content.value === "\\"
  )
    return "CONTINUATION_BACKSLASH";
  throw new Error(
    `Missing scanner enumerator for ${JSON.stringify(external)}.`,
  );
}

function tokenHeader(externals) {
  return [
    "/* Generated by npm run generate. */",
    "#ifndef TREE_SITTER_POSIX_AWK_TOKENS_H_",
    "#define TREE_SITTER_POSIX_AWK_TOKENS_H_",
    "",
    "enum TokenType {",
    ...externals.map((token) => `  ${tokenName(token)},`),
    "  TOKEN_TYPE_COUNT,",
    "};",
    "",
    "#endif",
    "",
  ].join("\n");
}

export function generateParser(outputRoot = root) {
  using runner = createTreeSitter();
  const output = join(outputRoot, grammar.path, "src");
  mkdirSync(output, { recursive: true });
  const result = runner.run(
    [
      "generate",
      join(root, grammar.path, "grammar.js"),
      "--abi",
      "latest",
      "--output",
      output,
    ],
    { stdio: "inherit" },
  );
  if (resultStatus(result) !== 0)
    throw new Error(`Parser generation failed for ${grammar.name}.`);
  const { externals } = JSON.parse(
    readFileSync(join(output, "grammar.json"), "utf8"),
  );
  writeFileSync(join(output, "tokens.h"), tokenHeader(externals));
  const scanner = readFileSync(
    join(root, grammar.path, "src", "scanner.c"),
    "utf8",
  );
  const generated = scannerExpressionRules(scannerReservedWords(scanner));
  if (outputRoot !== root || generated !== scanner) {
    writeFileSync(join(output, "scanner.c"), generated);
  }
}

export function buildParser(runner, directory = runner.directory) {
  const output = join(
    directory,
    `${grammar.name}.${process.platform === "win32" ? "dll" : "so"}`,
  );
  mkdirSync(directory, { recursive: true });
  const result = runner.run(
    ["build", "--output", output, join(root, grammar.path)],
    {
      timeout: buildTimeoutMs,
    },
  );
  if (resultStatus(result) !== 0)
    throw new Error(result.stderr || result.stdout || "Parser build failed.");
  return output;
}

function copyFiles(paths, destinationRoot) {
  for (const path of new Set(paths)) {
    const destination = join(destinationRoot, path);
    mkdirSync(dirname(destination), { recursive: true });
    cpSync(join(root, path), destination, { recursive: true });
  }
}

function testCorpus(runner, args) {
  const update = args.some(
    (arg) => arg === "--update" || /^-[dD0rh]*u/.test(arg),
  );
  if (
    !update &&
    args.some(
      (arg) =>
        ["--debug-graph", "--open-log"].includes(arg) || /^-[d0rh]*D/.test(arg),
    )
  ) {
    throw new Error("Use tree-sitter test directly to keep debug output.");
  }
  const cwd = update ? root : join(runner.directory, "corpus");
  if (!update) {
    copyFiles(
      [
        "package.json",
        ...grammars.flatMap(({ path, externalFiles, highlights }) => [
          join(path, "grammar.js"),
          join(path, "src"),
          ...externalFiles,
          ...highlights,
        ]),
        "test/corpus",
        "tree-sitter.json",
      ],
      cwd,
    );
  }
  return resultStatus(runner.run(["test", ...args], { cwd, stdio: "inherit" }));
}

function fuzzParser(runner, args) {
  const library = buildParser(runner);
  const result = runner.run(
    ["fuzz", "--lib-path", library, "--lang-name", grammar.name, ...args],
    {
      cwd: process.cwd(),
      maxBuffer: fuzzOutputLimitBytes,
      timeout: fuzzTimeoutMs,
    },
  );
  process.stdout.write(result.stdout ?? "");
  process.stderr.write(result.stderr ?? "");
  const status = resultStatus(result);
  if (status !== 0) return status;
  if (
    /^[1-9][0-9]* .+ corpus tests failed fuzzing$/m.test(
      result.stdout + result.stderr,
    )
  )
    return 1;
  return 0;
}

function checkQueries() {
  const result = spawnSync("ts_query_ls", ["check", "--format", "queries"], {
    cwd: root,
    timeout: queryTimeoutMs,
    killSignal: "SIGKILL",
    stdio: "inherit",
  });
  return resultStatus(result, "ts_query_ls");
}

function main(args) {
  const [command, ...rest] = args;
  if (
    ["generate-all", "build-all", "check-queries"].includes(command) &&
    rest.length !== 0
  )
    throw new Error(`Usage: node scripts/tree-sitter.js ${command}`);
  if (command === "generate-all") {
    generateParser();
    return 0;
  }
  if (command === "check-queries") return checkQueries();
  using runner = createTreeSitter();
  if (command === "build-all") {
    buildParser(runner, join(root, "parsers"));
    return 0;
  }
  if (command === "test-corpus") return testCorpus(runner, rest);
  if (command === "fuzz-all") return fuzzParser(runner, rest);
  return resultStatus(
    runner.run(args, { cwd: process.cwd(), stdio: "inherit" }),
  );
}

if (import.meta.main === undefined)
  throw new Error("Node.js 24.21.0 or later is required.");
if (import.meta.main) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
