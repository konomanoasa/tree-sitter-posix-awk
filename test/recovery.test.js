import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertDeterministicEdit,
  assertStatus,
  lines,
  parse,
} from "./support/parser.js";

for (const [name, operand] of [
  ["a literal source", "/[a-m-o]/"],
  ["a call argument", String.raw`f(/\133a-m-o\135/)`],
]) {
  test(`posix_awk: getline with shared ERE range endpoints in ${name} preserves surrounding rules and the next statement`, () => {
    const rejected = lines(
      "BEGIN { print 0 }",
      `{ getline $getline < ${operand} ++;`,
      "x = 1 }",
      "END { print 2 }",
    );
    const repaired = rejected.replace("a-m-o", "a-o");
    const byte = rejected.indexOf("a-m-o");
    const share = { byte, deleteBytes: 3, insert: "a-m-o" };
    for (const [stage, result] of Object.entries({
      fresh: parse(rejected),
      "after sharing an endpoint": parse(repaired, [share]),
    })) {
      assertStatus(stage, result, 1);
      assert.match(result.tree, /^0:0 +- 4:0 +•program$/m);
      assert.match(result.tree, /^0:0 +- 0:17 +item: item$/m);
      assert.match(result.tree, /^2:0 +- 2:5 +simple_statement$/m);
      assert.match(result.tree, /^3:0 +- 3:15 +item: item$/m);
      for (const line of result.tree.split("\n"))
        if (line.includes("•ERROR"))
          assert.match(line, /^1:[0-9]+ +- (1:[0-9]+|2:0) +/);
    }
    assertDeterministicEdit(name, rejected, repaired, [
      { byte, deleteBytes: 5, insert: "a-o" },
    ]);
  });
}
