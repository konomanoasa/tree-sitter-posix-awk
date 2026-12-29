import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import Parser from "tree-sitter";
import language from "../../bindings/node/index.js";
import { buildParser, createTreeSitter } from "../../scripts/tree-sitter.js";
import {
  clean as assertClean,
  assertContinuationRanges,
  dirty as assertDirty,
  hasRecovery,
  parseCst,
  sourceEndPoint,
} from "./cst.js";

export function createParser() {
  const parser = new Parser();
  parser.setLanguage(language);
  return parser;
}

export function applyEdits(source, edits) {
  let bytes = Buffer.from(source);
  for (const edit of edits) {
    const { byte, deleteBytes, insert } = edit;
    const description = JSON.stringify(edit);
    assert.ok(
      Number.isSafeInteger(byte) && byte >= 0,
      `invalid byte offset: ${description}`,
    );
    assert.ok(
      Number.isSafeInteger(deleteBytes) && deleteBytes >= 0,
      `invalid deletion length: ${description}`,
    );
    assert.equal(typeof insert, "string", `invalid insertion: ${description}`);
    assert.ok(
      byte <= bytes.length && deleteBytes <= bytes.length - byte,
      `edit exceeds ${bytes.length} source bytes: ${description}`,
    );
    bytes = Buffer.concat([
      bytes.subarray(0, byte),
      Buffer.from(insert),
      bytes.subarray(byte + deleteBytes),
    ]);
  }
  return bytes;
}

function formatEdit({ byte, deleteBytes, insert }) {
  return `${byte} ${deleteBytes} ${insert}`;
}

let runner;
let library;

before(() => {
  runner = createTreeSitter();
  library = buildParser(runner);
});
after(() => runner?.close());

export { library as nativeLibrary, runner as runtime };

const commandTimeoutMs = 60_000;
const cstOutputLimitBytes = 16 * 1024 * 1024;

function runParserCommand(args, options = {}) {
  const result = runner.run(args, {
    timeout: commandTimeoutMs,
    ...options,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.ok(
    result.status === 0 || result.status === 1,
    (result.stdout ?? "") + result.stderr,
  );
  return result;
}

export function lines(...sourceLines) {
  return `${sourceLines.join("\n")}\n`;
}

let sourceSequence = 0;

export function writeSource(source) {
  const path = join(runner.directory, `${sourceSequence++}.awk`);
  writeFileSync(path, source);
  return path;
}

export const getlineComparisons = [
  {
    name: "getline source chain ending in a comparison/64",
    source: `{ ${"getline $getline $getline < ".repeat(64)}y < x++++ }\n`,
  },
  {
    name: "getline source chain ending in two comparisons/24",
    source: `{ ${"getline $getline < ".repeat(24)}y < z < x++++ }\n`,
  },
];

const summaryTimeoutMicros = 10_000_000;

function runParse(source, edits, flags, options = {}) {
  const path = writeSource(source);
  const args = [
    "parse",
    "--lib-path",
    library,
    "--lang-name",
    "posix_awk",
    ...flags,
  ];
  if (edits.length) args.push("--edits", ...edits.map(formatEdit), "--");
  args.push(path);
  return runParserCommand(args, options);
}

export function parse(source, edits = []) {
  const bytes = applyEdits(source, edits);
  const result = runParse(source, edits, ["--cst"], {
    maxBuffer: cstOutputLimitBytes,
  });
  const tree = parseCst(result.stdout, bytes, result.status);
  if (result.status === 0 && !hasRecovery(tree))
    assertContinuationRanges(tree, bytes);
  return { ...result, tree, output: result.stdout + result.stderr };
}

export function parseSummary(
  source,
  edits = [],
  { timeoutMicros = summaryTimeoutMicros, completionOnly = false } = {},
) {
  const result = runParse(source, edits, [
    "--quiet",
    "--json-summary",
    ...(completionOnly ? [] : ["--timeout", String(timeoutMicros)]),
  ]);
  const start = result.stdout.indexOf("{\n");
  assert.notEqual(start, -1, result.stdout + result.stderr);
  const { parse_summaries: summaries } = JSON.parse(result.stdout.slice(start));
  assert.equal(summaries?.length, 1, "parser produced no complete root");
  const summary = summaries[0];
  const final = applyEdits(source, edits);
  assert.equal(
    `${summary.end.row}:${summary.end.column}`,
    sourceEndPoint(final),
    "root must reach the edited source end",
  );
  assert.equal(summary.bytes, final.length, "parser omitted source bytes");
  assert.equal(summary.successful, result.status === 0);
  return summary;
}

function parseDescription(label, result) {
  return `${label}\nExit status: ${result.status}\n${result.stdout}${result.stderr}`;
}

export function assertStatus(label, result, expectedStatus) {
  assert.equal(result.status, expectedStatus, parseDescription(label, result));
}

export function assertDeterministicEdit(
  testName,
  initialSource,
  finalSource,
  edits,
  expectedStatus = 0,
) {
  assert.deepEqual(
    applyEdits(initialSource, edits),
    Buffer.from(finalSource),
    `${testName}: edits do not produce the final source`,
  );

  const incremental = parse(initialSource, edits);
  const fresh = parse(finalSource);
  for (const [label, result] of Object.entries({
    "native incremental parse": incremental,
    "native fresh parse": fresh,
  })) {
    assertStatus(`${testName} ${label}`, result, expectedStatus);
    if (expectedStatus === 0) assertClean(result.tree);
    else assertDirty(result.tree);
  }
  assert.equal(
    incremental.tree,
    fresh.tree,
    `${testName}: native incremental and fresh CSTs differ`,
  );
  return fresh.tree;
}

export function determinismTest(
  name,
  initial,
  final,
  edits,
  assertions,
  expectedStatus = 0,
) {
  test(`posix_awk: ${name}`, () => {
    const tree = assertDeterministicEdit(
      name,
      initial,
      final,
      edits,
      expectedStatus,
    );
    assertions?.(tree);
  });
}

export function editHistoryTest(name, source, edits, expectedStatus = 0) {
  const reverts = [];
  let current = Buffer.from(source);
  for (const edit of edits) {
    const { byte, deleteBytes, insert } = edit;
    const deleted = current.subarray(byte, byte + deleteBytes).toString("utf8");
    reverts.unshift({
      byte,
      deleteBytes: Buffer.byteLength(insert),
      insert: deleted,
    });
    current = applyEdits(current, [edit]);
  }
  determinismTest(
    name,
    source,
    source,
    [...edits, ...reverts],
    undefined,
    expectedStatus,
  );
}
