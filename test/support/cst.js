import assert from "node:assert/strict";

export function sourceEndPoint(source) {
  const bytes = Buffer.from(source);
  let row = 0;
  for (const byte of bytes) if (byte === 0x0a) row++;
  return `${row}:${bytes.length - bytes.lastIndexOf(0x0a) - 1}`;
}

function readRoot(cst, expectedEnd) {
  const root =
    /^[0-9]+:[0-9]+ +- +([0-9]+:[0-9]+) +(•?)([^ \n]+)(?: |\n|$)/.exec(cst);
  assert.ok(root, "parser produced no CST root");
  assert.equal(root[1], expectedEnd, "root must reach the edited source end");
  return { kind: root[3], hasError: root[2] === "•" };
}

export function parseCst(stdout, source, status) {
  assert.ok(
    status === 0 || status === 1,
    `parser exited with status ${status}\n${stdout}`,
  );
  const tree = stdout
    .split("\n")
    .filter((line) => /^[0-9]+:[0-9]+ +- +/.test(line))
    .join("\n");
  const root = readRoot(tree, sourceEndPoint(source));
  if (status === 0) assert.equal(root.kind, "program", tree);
  return tree;
}

const recoveryMarker = /^[0-9: \t-]+•/m;

export function hasRecovery(cst) {
  return recoveryMarker.test(cst);
}

export function clean(tree) {
  assert.doesNotMatch(tree, recoveryMarker, tree);
}

export function dirty(tree) {
  assert.match(tree, recoveryMarker, tree);
}

export function contains(tree, expected) {
  assert.ok(
    tree.includes(expected),
    `Expected CST to contain: ${expected}\n${tree}`,
  );
}

export function matchingLineCount(tree, pattern) {
  return tree.split("\n").filter((line) => pattern.test(line)).length;
}

export const continuationMarker = JSON.stringify("\\");

export function continuationRanges(tree) {
  const ranges = [];
  for (const line of tree.split("\n")) {
    const match = /^([0-9]+):([0-9]+) +- +([0-9]+):([0-9]+) +(.+)$/.exec(line);
    if (match?.[5] === continuationMarker)
      ranges.push(match.slice(1, 5).map(Number));
  }
  return ranges;
}

export function assertContinuationRanges(tree, source) {
  const bytes = Buffer.from(source);
  const lineStarts = [0];
  for (let byte = 0; byte < bytes.length; byte++) {
    if (bytes[byte] === 0x0a) lineStarts.push(byte + 1);
  }
  for (const [startRow, startColumn, endRow, endColumn] of continuationRanges(
    tree,
  )) {
    assert.equal(
      endRow,
      startRow,
      "a continuation marker must exclude its newline",
    );
    assert.equal(
      endColumn,
      startColumn + 1,
      "a continuation marker must span one byte",
    );
    const byte = lineStarts[startRow] + startColumn;
    assert.deepEqual(
      bytes.subarray(byte, byte + 2),
      Buffer.from("\\\n"),
      "a continuation marker must span its backslash before a newline",
    );
    assert.equal(
      lineStarts[startRow + 1],
      byte + 2,
      "a continuation marker must end its physical source line",
    );
  }
}
