import assert from "node:assert/strict";
import { test } from "node:test";
import { assertStatus, createParser, parse } from "./support/parser.js";

test("posix_awk: comments, strings and regexes reject malformed input and preserves U+FFFD", () => {
  const parser = createParser();
  for (const [before, after] of [
    ["#a", "b\n"],
    ['"a', 'b"'],
    ['"\\', '"'],
    ["/a", "b/"],
    ["/[", "]/"],
    ["/\\", "/"],
    ["/[[.", ".]]/"],
  ]) {
    const bytes = Buffer.concat([
      Buffer.from(before),
      Buffer.from([0xff]),
      Buffer.from(after),
    ]);
    assert.equal(parse(bytes).status, 1);
    const source = `${before}\uFFFD${after}`;
    assert.equal(parse(source).status, 0);
    for (const unit of ["\uD800", "\uDC00"]) {
      assert.equal(
        parser.parse(`${before}${unit}${after}`).rootNode.hasError,
        true,
      );
    }
    assert.equal(
      parser.parse(`${before}😀${after}`, null, {
        bufferSize: before.length + 2,
      }).rootNode.hasError,
      false,
    );
  }
});

test("posix_awk: C locale parsing conditions are independent of the process locale", () => {
  const previous = process.env.LC_ALL;
  const sources = [
    String.raw`/[a-\377][\200-\377]/`,
    String.raw`/[\303\252-\303\251]/`,
    "/[é-ê][[.é.]]/",
  ];
  const trees = () =>
    sources.map((source) => {
      const result = parse(source);
      assert.equal(result.status, 0, result.output);
      return result.tree;
    });
  try {
    process.env.LC_ALL = "C";
    const expected = trees();
    process.env.LC_ALL = "C.UTF-8";
    assert.deepEqual(trees(), expected);
  } finally {
    if (previous === undefined) delete process.env.LC_ALL;
    else process.env.LC_ALL = previous;
  }
});

test("UTF-16 buffer boundaries preserve one regex character", () => {
  const parser = createParser();
  const source = "/a😀b/ { print }\n";
  const index = source.indexOf("😀");
  for (let bufferSize = 2; bufferSize <= index + 2; bufferSize++) {
    const root = parser.parse(source, null, { bufferSize }).rootNode;
    assert.equal(root.hasError, false, source);
    assert.equal(root.descendantForIndex(index).text, "😀", source);
  }
});

for (const { name, before, after } of [
  { name: "before a bracket", before: "", after: "[a-m-o]" },
  { name: "as a bracket member", before: "[", after: "a-m-o]" },
  { name: "after a backslash", before: "\\", after: "[a-m-o]" },
  { name: "in a collating symbol", before: "[[.", after: ".]a-m-o]" },
  { name: "as a range start", before: "[", after: "-aa-m-o]" },
]) {
  test(`posix_awk: shared endpoint detection continues after an undecodable byte ${name}`, () => {
    for (const [prefix, suffix] of [
      ["BEGIN { x = /", "/ }\n"],
      ["{ print /", "/ }\n"],
      ["/", "/\n"],
    ]) {
      const source = Buffer.concat([
        Buffer.from(prefix + before),
        Buffer.from([0x9b]),
        Buffer.from(after + suffix),
      ]);
      assertStatus(`${prefix}${before}\\x9b${after}`, parse(source), 1);
    }
  });
}
