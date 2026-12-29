import assert from "node:assert/strict";
import { test } from "node:test";
import { clean, contains } from "./support/cst.js";
import {
  assertStatus,
  createParser,
  determinismTest,
  editHistoryTest,
  parse,
  parseSummary,
} from "./support/parser.js";

const largeRepeatedItems = 16_000;

const timeoutStatementCount = 16_000;
const immediateParserTimeoutMicros = 1;

test("posix_awk: a parser timeout cannot pass as complete recovery", () => {
  assert.throws(() =>
    parseSummary(`BEGIN { ${"x++;".repeat(timeoutStatementCount)} }\n`, [], {
      timeoutMicros: immediateParserTimeoutMicros,
    }),
  );
});

for (const [name, source] of [
  [
    "many names separated by continuations",
    `BEGIN { print ${"x\\\n".repeat(largeRepeatedItems)}x }\n`,
  ],
  [
    "many numbers separated by continuations",
    `BEGIN { print ${"1\\\n".repeat(largeRepeatedItems)}1 }\n`,
  ],
  [
    "many string escapes",
    `BEGIN { print "${String.raw`\n`.repeat(largeRepeatedItems)}x" }\n`,
  ],
]) {
  test(`posix_awk: ${name} parse through EOF`, () => {
    assert.equal(parseSummary(source).successful, true, name);
  });
}

const scalingWorkloads = [
  {
    name: "long strings",
    sizes: [5000, 20000, 80000],
    source: (n) => `BEGIN { print "${"x".repeat(n)}" }\n`,
  },
  {
    name: "statement lists",
    sizes: [1000, 4000, 16000],
    source: (n) => `BEGIN { ${"x++;".repeat(n)} }\n`,
  },
];

for (const { name, sizes, source } of scalingWorkloads) {
  for (const size of sizes) {
    test(`posix_awk: ${name}/${size} completes through EOF`, () => {
      assert.equal(parseSummary(source(size)).successful, true, name);
    });
  }
}

const longContinuationCount = 16_384;
const longNumberDigits = 65_536;
const getlineSourceFieldCount = 1_000;
const getlineSourceGrowthFields = 20;

function freshTest(name, source, assertions) {
  test(`posix_awk: ${name}`, () => {
    const result = parse(source);
    assertStatus(name, result, 0);
    clean(result.tree);
    assertions(result.tree);
  });
}

freshTest(
  "a long continuation gap preserves a for-in header",
  `{ for (k in array ${"\\\n".repeat(longContinuationCount)}); }`,
  (tree) => {
    contains(tree, "variable: name `k`");
    contains(tree, "array: name `array`");
  },
);

freshTest(
  "a long integer owns one continuous digit run",
  `{ print ${"1".repeat(longNumberDigits)} }\n`,
  (tree) => {
    const numbers = [
      ...tree.matchAll(
        /^0:([0-9]+) +- +0:([0-9]+) +(?:number$|integer: number_digits )/gm,
      ),
    ];
    assert.deepEqual(
      numbers.map((match) => [Number(match[1]), Number(match[2])]),
      [
        [8, 8 + longNumberDigits],
        [8, 8 + longNumberDigits],
      ],
    );
  },
);

for (const count of [
  getlineSourceFieldCount,
  getlineSourceFieldCount + getlineSourceGrowthFields,
]) {
  const innerSource = `1${" + $a".repeat(count)} + $y--`;
  const source = `{ getline $getline < ${innerSource} < 1 < 2 }`;
  freshTest(
    `getline source ownership survives ${count} intervening fields`,
    source,
    (tree) => {
      const sources = [
        ...tree.matchAll(/^0:([0-9]+) +- +0:([0-9]+) +source: expr$/gm),
      ].map((match) => source.slice(Number(match[1]), Number(match[2])));
      assert.deepEqual(sources, [innerSource, "1"]);
    },
  );
}

{
  const prefix = `{ getline $getline < 1${" + $a".repeat(getlineSourceFieldCount)}`;
  const tail = " + $y-- < 1 < 2 }";
  const edit = {
    byte: prefix.length,
    deleteBytes: 0,
    insert: " + $a".repeat(getlineSourceGrowthFields),
  };
  determinismTest(
    "source ownership survives adding fields to a long source",
    prefix + tail,
    prefix + edit.insert + tail,
    [edit],
  );
  editHistoryTest(
    "source ownership survives undoing growth in a long source",
    prefix + tail,
    [edit],
  );
}

const largeLiteralCharacters = 80_000;
const builtinContinuationCount = 32_768;
const nestedBlockDepth = 2_000;
const getlineTargetCount = 2_000;
const concatenatedOperandCount = 32_000;
const additiveOperandCount = 16_000;
const expressionDepth = 16_000;
const nestedGetlineCount = 1_600;
const incompleteGetlineCount = 1_200;
const incompleteOperatorCount = 4_000;

test("posix_awk: deep blocks and long getline expressions parse through EOF", () => {
  for (const [name, source] of [
    [
      "deep blocks",
      `BEGIN ${"{".repeat(nestedBlockDepth)}print 1;${"}".repeat(nestedBlockDepth)}\n`,
    ],
    [
      "getline fields chained by prefix updates",
      `{ ${"getline x ++ $ ".repeat(getlineTargetCount)}getline y }\n`,
    ],
    [
      "a long concatenated getline source without a pipe",
      `{ getline $getline < ${"a ".repeat(concatenatedOperandCount)}x }\n`,
    ],
    [
      "a long additive getline source with a pipe",
      `{ getline $getline < ${"a + ".repeat(additiveOperandCount)}x | getline }\n`,
    ],
  ]) {
    assert.equal(
      parseSummary(source, [], { completionOnly: true }).successful,
      true,
      name,
    );
  }
});

test("posix_awk: long unterminated strings parse through EOF with native recovery", () => {
  const source = `BEGIN { print "${"x".repeat(largeLiteralCharacters)}`;
  assert.equal(parseSummary(source).successful, false);
});

test("posix_awk: 16000 operators or nested expressions parse through EOF", () => {
  const count = expressionDepth;
  for (const [label, expression] of [
    ["addition", `${"x + ".repeat(count)}x`],
    ["assignment", `${"x = ".repeat(count)}1`],
    ["conditional", `${"a ? b : ".repeat(count)}1`],
    ["parenthesis", `${"(".repeat(count)}x${")".repeat(count)}`],
    ["function call", `${"f(".repeat(count)}x${")".repeat(count)}`],
    ["subscript", `${"a[".repeat(count)}x${"]".repeat(count)}`],
    ["field", `${"$(".repeat(count)}x${")".repeat(count)}`],
    ["getline field", `${"getline $(".repeat(count)}x${")".repeat(count)}`],
    ["field of getline", `${"$(getline ".repeat(count)}x${")".repeat(count)}`],
  ]) {
    assert.equal(
      parseSummary(`{ ${expression} }\n`, [], { completionOnly: true })
        .successful,
      true,
      label,
    );
  }
});

test("posix_awk: 1600 nested getline sequences finish without truncation", () => {
  for (const expression of [
    "$getline $-getline < 1 ++ ",
    "$getline $-getline < 1 ",
  ]) {
    assert.equal(
      parseSummary(`{ ${expression.repeat(nestedGetlineCount)}}\n`, [], {
        completionOnly: true,
      }).successful,
      true,
      expression,
    );
  }
});

test("posix_awk: repeated incomplete expressions recover through EOF", () => {
  for (const source of [
    `${") getline < ".repeat(incompleteGetlineCount)}\n`,
    `BEGIN { ${"] ^ getline < , 1 ".repeat(incompleteGetlineCount)}}\n`,
    `${"$ , ".repeat(incompleteOperatorCount)}\n`,
    `${"$ ) ".repeat(incompleteOperatorCount)}\n`,
    `${"! , ".repeat(incompleteOperatorCount)}\n`,
    `${"!! , ".repeat(incompleteOperatorCount)}\n`,
    `${"x = , ".repeat(incompleteOperatorCount)}\n`,
  ]) {
    assert.equal(
      parseSummary(source, [], { completionOnly: true }).successful,
      false,
    );
  }
});

test("posix_awk: a long builtin call continuation gap parses through EOF", () => {
  const source = `{ length ${"\\\n".repeat(builtinContinuationCount)}(1) }`;
  assert.equal(parseSummary(source).successful, true);
});

test("ERE intervals retain long digit runs and the source spelling of escaped digits", () => {
  const parser = createParser();
  const digits = "9".repeat(longNumberDigits);
  for (const [source, bounds] of Object.entries({
    [`/a{${digits},1}/`]: [digits, "1"],
    "/a{\\061}/": ["\\061"],
    "/a{\\8,\\071}/": ["\\8", "\\071"],
    "/a{1\\060,25\\066}/": ["1\\060", "25\\066"],
    "/a{\\062,\\061}/": ["\\062", "\\061"],
    "/a{25\\066}/": ["25\\066"],
  })) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      root.descendantsOfType("duplication_count").map((node) => node.text),
      bounds,
    );
  }
});
