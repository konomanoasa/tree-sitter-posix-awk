import assert from "node:assert/strict";
import { test } from "node:test";
import AWK from "@konomanoasa/tree-sitter-posix-awk";
import Parser from "tree-sitter";
import {
  clean,
  contains,
  continuationMarker,
  dirty,
  matchingLineCount,
} from "./support/cst.js";
import {
  assertDeterministicEdit,
  assertStatus,
  determinismTest,
  editHistoryTest,
  lines,
  parse,
  parseSummary,
} from "./support/parser.js";
import { normalWorkloads } from "./support/workloads.js";

function excludes(tree, unexpected) {
  assert.ok(
    !tree.includes(unexpected),
    `Expected CST not to contain: ${unexpected}\n${tree}`,
  );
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

for (const { name, before, after } of [
  { name: "ASCII endpoints", before: "[a-z]", after: "[z-a]" },
  { name: "Unicode endpoints", before: "[é-ê]", after: "[ê-é]" },
  {
    name: "octal endpoints",
    before: String.raw`[\141-\172]`,
    after: String.raw`[\172-\141]`,
  },
  {
    name: "successive octal bytes remain independent",
    before: String.raw`[\303\252-\303\251]`,
    after: String.raw`[\303\377-\303\251]`,
  },
  {
    name: "mixed raw code point and octal byte endpoints",
    before: String.raw`[é-\377]`,
    after: String.raw`[ê-\200]`,
  },
  {
    name: "ascending and descending high bytes",
    before: String.raw`[\200-\377]`,
    after: String.raw`[\377-\200]`,
  },
  {
    name: "ASCII and high byte endpoints",
    before: String.raw`[a-\303]`,
    after: String.raw`[\303-a]`,
  },
  {
    name: "named escapes",
    before: String.raw`[\t-\n]`,
    after: String.raw`[\n-\t]`,
  },
  {
    name: "octal wraparound",
    before: String.raw`[\400-a]`,
    after: String.raw`[a-\400]`,
  },
  {
    name: "quoted versus decoded hyphens",
    before: String.raw`[z\-a]`,
    after: String.raw`[z\055a]`,
  },
  {
    name: "decoded bracket delimiters",
    before: String.raw`\133a-z\135`,
    after: String.raw`\133z-a\135`,
  },
  {
    name: "a decoded closing bracket",
    before: String.raw`[a\135z-a]`,
    after: String.raw`[a\134\135z-a]`,
  },
  {
    name: "a decoded backslash quotes a decoded hyphen",
    before: String.raw`[z\134\055a]`,
    after: String.raw`[z\055a]`,
  },
  {
    name: "a decoded backslash quotes a retained backslash",
    before: String.raw`[a\134\-z]`,
    after: String.raw`[a\134\-!]`,
  },
  {
    name: "collating symbol endpoints",
    before: "[[.é.]-[.ê.]]",
    after: "[[.ê.]-[.é.]]",
  },
  {
    name: "escaped collating symbol endpoints",
    before: String.raw`[[.\141.]-[.\172.]]`,
    after: String.raw`[[.\172.]-[.\141.]]`,
  },
  {
    name: "a range after a multi-character collating symbol",
    before: "[[.ab.]a-z]",
    after: "[[.ab.]z-a]",
  },
  {
    name: "a range after a character class",
    before: "[[:alpha:]a-z]",
    after: "[[:alpha:]z-a]",
  },
  {
    name: "a range after an equivalence class",
    before: "[[=a=]a-z]",
    after: "[[=a=]z-a]",
  },
  {
    name: "a range from an equivalence class",
    before: "[[=a=]z]",
    after: "[[=a=]-z]",
  },
]) {
  test(`posix_awk: range edits preserve source structure for ${name}`, () => {
    const prefix = "BEGIN { x = /";
    const suffix = '/; y = "after" }\nBEGIN { print "next" }\n';
    const initial = prefix + before + suffix;
    const final = prefix + after + suffix;
    const byte = Buffer.byteLength(prefix);
    assertDeterministicEdit(name, initial, final, [
      { byte, deleteBytes: Buffer.byteLength(before), insert: after },
    ]);
    assertDeterministicEdit(`${name} undo`, final, initial, [
      { byte, deleteBytes: Buffer.byteLength(after), insert: before },
    ]);
  });
}

determinismTest(
  "a second range cannot reuse the endpoint before a trailing hyphen in a decoded bracket",
  String.raw`/\133a-c-/`,
  String.raw`/\133a-c-e/`,
  [{ byte: 9, deleteBytes: 0, insert: "e" }],
  undefined,
  1,
);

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

for (const { source, spelling, kind, start } of [
  { source: "{ x += y }", spelling: "+=", kind: "add_assign", start: 4 },
  { source: "{ x -= y }", spelling: "-=", kind: "sub_assign", start: 4 },
  { source: "{ x *= y }", spelling: "*=", kind: "mul_assign", start: 4 },
  { source: "{ x /= y }", spelling: "/=", kind: "div_assign", start: 4 },
  { source: "{ x %= y }", spelling: "%=", kind: "mod_assign", start: 4 },
  { source: "{ x ^= y }", spelling: "^=", kind: "pow_assign", start: 4 },
  { source: "{ x || y }", spelling: "||", kind: "or", start: 4 },
  { source: "{ x && y }", spelling: "&&", kind: "and", start: 4 },
  { source: "{ x !~ y }", spelling: "!~", kind: "no_match", start: 4 },
  { source: "{ x == y }", spelling: "==", kind: "eq", start: 4 },
  { source: "{ x <= y }", spelling: "<=", kind: "le", start: 4 },
  { source: "{ x >= y }", spelling: ">=", kind: "ge", start: 4 },
  { source: "{ x != y }", spelling: "!=", kind: "ne", start: 4 },
  { source: "{ print x >> y }", spelling: ">>", kind: "append", start: 10 },
]) {
  test(`posix_awk: ${kind} is contiguous and cannot span a continuation`, () => {
    const result = parse(source);
    assertStatus(kind, result, 0);
    clean(result.tree);
    const leaves = [
      ...result.tree.matchAll(
        /^0:([0-9]+) +- +0:([0-9]+) +(?:operator: )?([a-z_]+) `([^`]*)`$/gm,
      ),
    ]
      .filter((match) => match[3] === kind)
      .map((match) => [Number(match[1]), Number(match[2]), match[4]]);
    assert.deepEqual(leaves, [[start, start + 2, spelling]]);
    const split = `${source.slice(0, start + 1)}\\\n${source.slice(start + 1)}`;
    const separated = parse(split);
    assert.ok(separated.status === 0 || separated.status === 1);
    dirty(separated.tree);
    assert.equal(separated.tree.includes(`${kind} \`${spelling}\``), false);
  });
}

test("posix_awk: blanks before a raw newline end an unterminated literal", () => {
  for (const literal of [
    '"broken',
    "/[[:",
    "/[[.a",
    "/[[=",
    "/[[=a",
    "/a{1",
    "/a{1,",
    "/[[: }",
  ]) {
    for (const blanks of [" ", "\t", " \t"]) {
      const source = lines(
        `BEGIN { x = ${literal}${blanks}`,
        'BEGIN { print "s" ~ /b/ }',
      );
      const result = parse(source);
      dirty(result.tree);
      assert.match(result.tree, /^1:15 +- +1:16 +string_content `s`$/m, source);
      assert.match(
        result.tree,
        /^1:21 +- +1:22 +ordinary_character `b`$/m,
        source,
      );
    }
  }
});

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

determinismTest(
  "semicolons change for-in to a membership expression in a classic for",
  "{ for (k in a); }",
  "{ for (k in a;;); }",
  [{ byte: 13, deleteBytes: 0, insert: ";;" }],
  (tree) => {
    contains(tree, "initializer: simple_statement");
    excludes(tree, "variable: name");
  },
);

determinismTest(
  "removing semicolons changes a classic for to for-in",
  "{ for (k in a;;); }",
  "{ for (k in a); }",
  [{ byte: 13, deleteBytes: 2, insert: "" }],
  (tree) => {
    contains(tree, "variable: name `k`");
    contains(tree, "array: name `a`");
    excludes(tree, "initializer: simple_statement");
  },
);

determinismTest(
  "nested input source ownership is restored with a getline keyword",
  lines("{$getlin y < $getline y < $getline y < $getline y < $getline y < x}"),
  lines("{$getline y < $getline y < $getline y < $getline y < $getline y < x}"),
  [{ byte: 8, deleteBytes: 0, insert: "e" }],
  (tree) => {
    assert.equal(matchingLineCount(tree, /target: lvalue$/), 5, tree);
    assert.equal(matchingLineCount(tree, /source: expr$/), 5, tree);
  },
);

for (const { label, initial, final, before, insert } of [
  {
    label: "function body after a continuation and comment",
    initial: lines("before {}", "function f() \\", "#", "END {}"),
    final: lines("before {}", "function f() \\", "#", "{}", "END {}"),
    before: "END",
    insert: "{}\n",
  },
  {
    label: "function body after a continuation and newline",
    initial: lines("before {}", "function f() \\", "", "END {}"),
    final: lines("before {}", "function f() \\", "", "{}", "END {}"),
    before: "END",
    insert: "{}\n",
  },
  {
    label: "special pattern action before a comment's newline",
    initial: lines("before {}", "BEGIN \\", "#", "{}", "END {}"),
    final: lines("before {}", "BEGIN \\", "{} #", "{}", "END {}"),
    before: "#",
    insert: "{} ",
  },
]) {
  test(`posix_awk: restoring a missing ${label} matches a fresh parse`, () => {
    const tree = assertDeterministicEdit(label, initial, final, [
      { byte: initial.indexOf(before), deleteBytes: 0, insert },
    ]);
    contains(tree, continuationMarker);
  });
}

for (const { name, initial, final, edits, update, status } of [
  {
    name: "a postfix increment invalidates a committed getline name target",
    status: 1,
    initial: "getline x",
    final: "getline x++",
    edits: [{ byte: 17, deleteBytes: 0, insert: "++" }],
    update: "incr",
  },
  {
    name: "a postfix decrement invalidates a committed getline array target",
    status: 1,
    initial: "getline a[1]",
    final: "getline a[1]--",
    edits: [{ byte: 20, deleteBytes: 0, insert: "--" }],
    update: "decr",
  },
  {
    name: "a postfix increment invalidates a committed getline field target",
    status: 1,
    initial: "getline $i",
    final: "getline $i++",
    edits: [{ byte: 18, deleteBytes: 0, insert: "++" }],
    update: "incr",
  },
  {
    name: "a postfix increment invalidates a committed numbered field target",
    status: 1,
    initial: "getline $1",
    final: "getline $1++",
    edits: [{ byte: 18, deleteBytes: 0, insert: "++" }],
    update: "incr",
  },
  {
    name: "a postfix decrement invalidates a committed piped getline target",
    status: 1,
    initial: "command | getline x",
    final: "command | getline x--",
    edits: [{ byte: 27, deleteBytes: 0, insert: "--" }],
    update: "decr",
  },
]) {
  determinismTest(
    name,
    lines(`BEGIN { ${initial} }`),
    lines(`BEGIN { ${final} }`),
    edits,
    (tree) => {
      if (status === 1) return;
      contains(tree, `operator: ${update}`);
      excludes(tree, "target:");
    },
    status ?? 0,
  );
}

determinismTest(
  "removing a postfix update restores the getline target",
  lines("BEGIN { getline x++ }"),
  lines("BEGIN { getline x }"),
  [{ byte: 17, deleteBytes: 2, insert: "" }],
  (tree) => contains(tree, "target: lvalue"),
);

for (const target of ["$1", "$x"]) {
  const source = lines(`BEGIN { getline ${target}++ }`);
  determinismTest(
    `removing an update restores the getline ${target} target`,
    source,
    lines(`BEGIN { getline ${target} }`),
    [{ byte: source.indexOf("++"), deleteBytes: 2, insert: "" }],
    (tree) => contains(tree, "target: lvalue"),
  );
}

for (const { name, initial, final, edits, number } of [
  {
    name: "joining a floating suffix replaces concatenation with one number",
    initial: "1.0 f",
    final: "1.0f",
    edits: [{ byte: 17, deleteBytes: 1, insert: "" }],
    number: "1.0f",
  },
  {
    name: "completing an exponent includes its floating suffix",
    initial: "1.0eF",
    final: "1.0e2F",
    edits: [{ byte: 18, deleteBytes: 0, insert: "2" }],
    number: "1.0e2F",
  },
  {
    name: "adding a decimal point makes the following letter a floating suffix",
    initial: "1l",
    final: "1.l",
    edits: [{ byte: 15, deleteBytes: 0, insert: "." }],
    number: "1.l",
  },
  {
    name: "separating a floating suffix restores concatenation",
    initial: "1.L",
    final: "1. L",
    edits: [{ byte: 16, deleteBytes: 0, insert: " " }],
    number: "1.",
  },
]) {
  determinismTest(
    name,
    lines(`BEGIN { print ${initial} }`),
    lines(`BEGIN { print ${final} }`),
    edits,
    (tree) =>
      assert.match(
        tree,
        new RegExp(`^0:14 +- +0:${14 + number.length} +number$`, "m"),
      ),
  );
}

for (const [label, initial, final] of [
  [
    "expression",
    lines("BEGIN { value = a + /b/ + c }"),
    lines("BEGIN { value = a   /b/ + c }"),
  ],
  [
    "print expression with a continuation",
    lines("BEGIN { print a + \\", "/b/ + c }"),
    lines("BEGIN { print a   \\", "/b/ + c }"),
  ],
  [
    "top-level pattern",
    lines("a + /b/ + c { print }"),
    lines("a   /b/ + c { print }"),
  ],
]) {
  determinismTest(
    `removing an operator reclassifies ERE slashes as division in the ${label}`,
    initial,
    final,
    [{ byte: initial.indexOf("+"), deleteBytes: 1, insert: " " }],
    (tree) => {
      excludes(tree, "extended_reg_exp");
      assert.equal(
        matchingLineCount(tree, /^[ \t0-9:-]*"\/"$/),
        2,
        "Expected both slashes to be division tokens in the valid expression",
      );
    },
  );
}

const membershipBeforeLogicalAnd = lines("BEGIN { x = (a in b) && c }");

const membershipBeforeMatch = lines("BEGIN { x = (a in b) ~ c }");

determinismTest(
  "membership logical and to match",
  membershipBeforeLogicalAnd,
  membershipBeforeMatch,
  [{ byte: 21, deleteBytes: 2, insert: "~" }],
  (tree) => {
    contains(tree, '"~"');
    excludes(tree, "operator: and");
  },
);

determinismTest(
  "membership match to logical and",
  membershipBeforeMatch,
  membershipBeforeLogicalAnd,
  [{ byte: 21, deleteBytes: 1, insert: "&&" }],
  (tree) => {
    contains(tree, "operator: and");
    excludes(tree, '"~"');
  },
);

const plainMembership = lines("BEGIN { x = (a in b) }");

const concatenatedMembership = lines("BEGIN { x = (a in b) c }");

determinismTest(
  "insert membership concatenation operand",
  plainMembership,
  concatenatedMembership,
  [{ byte: 20, deleteBytes: 0, insert: " c" }],
  (tree) => {
    assert.match(tree, /^[ \t0-9:-]+right: name `b`$/m);
    assert.match(tree, /^[ \t0-9:-]+right: non_unary_expr$/m);
  },
);

const plainBracketList = lines("BEGIN { print /[+]?[a]/ }");

const trailingHyphenBracketList = lines("BEGIN { print /[+-]?[a]/ }");

determinismTest(
  "insert trailing bracket hyphen",
  plainBracketList,
  trailingHyphenBracketList,
  [{ byte: 17, deleteBytes: 0, insert: "-" }],
  (tree) => {
    assert.equal(
      matchingLineCount(tree, /^[ \t0-9:-]+bracket_expression$/),
      2,
      "Expected trailing bracket hyphen source to contain two bracket expressions",
    );
    contains(tree, "ere_dupl_symbol");
    excludes(tree, "range_expression");
  },
);

const shortRangeEre = lines("BEGIN { print /[%-@]/ }");

const hyphenEndedRangeEre = lines("BEGIN { print /[%--@]/ }");

determinismTest(
  "insert range ending hyphen",
  shortRangeEre,
  hyphenEndedRangeEre,
  [{ byte: 18, deleteBytes: 0, insert: "-" }],
  (tree) => {
    assert.equal(
      matchingLineCount(tree, /^[ \t0-9:-]+range_expression$/),
      1,
      "Expected one range expression ending at the inserted hyphen",
    );
    assert.equal(
      matchingLineCount(tree, /^[ \t0-9:-]+collating_element_single `/),
      2,
      "Expected the range start and the following element only",
    );
  },
);

determinismTest(
  "delete range ending hyphen",
  hyphenEndedRangeEre,
  shortRangeEre,
  [{ byte: 18, deleteBytes: 1, insert: "" }],
  (tree) => {
    assert.equal(
      matchingLineCount(tree, /^[ \t0-9:-]+collating_element_single `/),
      2,
      "Expected a plain range between two collating elements",
    );
  },
);

determinismTest(
  "deleting the ERE body removes its expression node",
  "/a/",
  "//",
  [{ byte: 1, deleteBytes: 1, insert: "" }],
  (tree) => {
    contains(tree, "ere");
    excludes(tree, "extended_reg_exp");
  },
);

determinismTest(
  "inserting an ERE body creates its expression node",
  "//",
  "/a/",
  [{ byte: 1, deleteBytes: 0, insert: "a" }],
  (tree) => contains(tree, "expression: extended_reg_exp"),
);

determinismTest(
  "a closing slash completes an empty ERE at EOF",
  "/",
  "//",
  [{ byte: 1, deleteBytes: 0, insert: "/" }],
  (tree) => {
    contains(tree, "ere");
    excludes(tree, "extended_reg_exp");
  },
);

determinismTest(
  "deleting an ERE group body leaves only its delimiters",
  "/(a)/",
  "/()/",
  [{ byte: 2, deleteBytes: 1, insert: "" }],
  (tree) => {
    assert.equal(matchingLineCount(tree, /expression: extended_reg_exp$/), 1);
    excludes(tree, "body: extended_reg_exp");
    excludes(tree, "ordinary_character");
  },
);

determinismTest(
  "inserting an ERE group body adds a body field inside the host expression",
  "/()/",
  "/(a)/",
  [{ byte: 2, deleteBytes: 0, insert: "a" }],
  (tree) => {
    assert.equal(matchingLineCount(tree, /expression: extended_reg_exp$/), 1);
    assert.equal(matchingLineCount(tree, /body: extended_reg_exp$/), 1);
    contains(tree, "ordinary_character");
  },
);

determinismTest(
  "escaping an empty ERE group's closer moves it into the group body",
  lines("/())/"),
  lines(String.raw`/(\))/`),
  [{ byte: 2, deleteBytes: 0, insert: "\\" }],
  (tree) => contains(tree, "quoted_character"),
);

determinismTest(
  "unescaping an ERE group's closer leaves the unmatched parenthesis outside",
  lines(String.raw`/(\))/`),
  lines("/())/"),
  [{ byte: 2, deleteBytes: 1, insert: "" }],
  (tree) => {
    excludes(tree, "quoted_character");
    contains(tree, "ordinary_character");
  },
);

editHistoryTest(
  "an ERE group opening reclassifies its closing parenthesis and back",
  lines("/a))/"),
  [{ byte: 1, deleteBytes: 0, insert: "(" }],
);

const plainEreDelimiter = lines("BEGIN { print /ab/ }");

const escapedEreDelimiter = lines(String.raw`BEGIN { print /ab\/c/ }`);

determinismTest(
  "escape ERE closing slash",
  plainEreDelimiter,
  escapedEreDelimiter,
  [{ byte: 17, deleteBytes: 1, insert: String.raw`\/c/` }],
  (tree) => {
    contains(tree, "escaped_delimiter");
  },
);

determinismTest(
  "restore ERE closing slash",
  escapedEreDelimiter,
  plainEreDelimiter,
  [{ byte: 17, deleteBytes: 4, insert: "/" }],
  (tree) => excludes(tree, "escaped_delimiter"),
);

const threeDigitOctalEre = lines(String.raw`BEGIN { print /\124/ }`);

const octalFollowedByCharacterEre = lines(String.raw`BEGIN { print /\1234/ }`);

determinismTest(
  "split ERE octal at three digits",
  threeDigitOctalEre,
  octalFollowedByCharacterEre,
  [{ byte: 18, deleteBytes: 0, insert: "3" }],
  (tree) => {
    contains(tree, "escape_sequence");
    assert.match(tree, /^[ \t0-9:-]+ordinary_character `/m);
  },
);

determinismTest(
  "join ERE octal at three digits",
  octalFollowedByCharacterEre,
  threeDigitOctalEre,
  [{ byte: 18, deleteBytes: 1, insert: "" }],
  (tree) => {
    contains(tree, "escape_sequence");
    excludes(tree, "ordinary_character");
  },
);

const greedyEre = lines("BEGIN { print /a*/ }");

const shortestEre = lines("BEGIN { print /a*?/ }");

determinismTest(
  "insert ERE repetition modifier",
  greedyEre,
  shortestEre,
  [{ byte: 17, deleteBytes: 0, insert: "?" }],
  (tree) => contains(tree, "repetition_modifier"),
);

determinismTest(
  "delete ERE repetition modifier",
  shortestEre,
  greedyEre,
  [{ byte: 17, deleteBytes: 1, insert: "" }],
  (tree) => excludes(tree, "repetition_modifier"),
);

const equivalenceEre = lines("BEGIN { print /[[=a=]]/ }");

determinismTest(
  "a collating caret becomes a meta character when replaced by a hyphen",
  lines("/[[.^.]]/"),
  lines("/[[.-.]]/"),
  [{ byte: 4, deleteBytes: 1, insert: "-" }],
  (tree) => contains(tree, "meta_character `-`"),
);

determinismTest(
  "an equivalence class accepts a caret in place of a raw hyphen",
  lines("/[[=-=]]/"),
  lines("/[[=^=]]/"),
  [{ byte: 4, deleteBytes: 1, insert: "^" }],
  (tree) => {
    contains(tree, "equivalence_class");
    contains(tree, "collating_element_single `^`");
    excludes(tree, "meta_character");
  },
);

determinismTest(
  "a multi-character equivalence payload can begin with a closing bracket",
  lines("/[[=]=]]/"),
  lines("/[[=]a=]]/"),
  [{ byte: 5, deleteBytes: 0, insert: "a" }],
  (tree) => {
    contains(tree, "equivalence_class");
    contains(tree, "collating_element_multi");
    excludes(tree, "meta_character");
  },
);

for (const marker of [".", "="]) {
  const plain = lines(`/[[${marker}aé日${marker}]]/`);
  const escaped = lines(`/[[${marker}a\\né日${marker}]]/`);
  determinismTest(
    `inserting the first ${marker} compound escape splits the raw payload`,
    plain,
    escaped,
    [{ byte: 5, deleteBytes: 0, insert: String.raw`\n` }],
    (tree) => {
      contains(tree, "element: collating_element\n");
      contains(tree, "collating_element_content `a`");
      contains(tree, "collating_element_content `é日`");
      excludes(tree, "collating_element_multi");
    },
  );
  determinismTest(
    `deleting the last ${marker} compound escape restores one raw payload leaf`,
    escaped,
    plain,
    [{ byte: 5, deleteBytes: 2, insert: "" }],
    (tree) => {
      contains(tree, "element: collating_element_multi `aé日`");
      excludes(tree, "collating_element_content");
    },
  );
  determinismTest(
    `extending a single Unicode ${marker} compound payload changes its lexical class`,
    lines(`/[[${marker}é${marker}]]/`),
    lines(`/[[${marker}é日${marker}]]/`),
    [{ byte: 6, deleteBytes: 0, insert: "日" }],
    (tree) => contains(tree, "element: collating_element_multi `é日`"),
  );
}

for (const { name, escaped, plain } of [
  {
    name: "collating symbol",
    escaped: lines(String.raw`/[[.a\né\141 \e\/日.]]/`),
    plain: lines(String.raw`/[[.aé\141 \e\/日.]]/`),
  },
  {
    name: "equivalence class",
    escaped: lines(String.raw`/[[=a\né\141 \e\/日=]]/`),
    plain: lines(String.raw`/[[=aé\141 \e\/日=]]/`),
  },
]) {
  determinismTest(
    `inserting a ${name} escape preserves neighboring Unicode content leaves`,
    plain,
    escaped,
    [{ byte: 5, deleteBytes: 0, insert: String.raw`\n` }],
    (tree) => {
      contains(tree, "collating_element_content `a`");
      contains(tree, "collating_element_content `é`");
      contains(tree, "collating_element_content `日`");
    },
  );
  determinismTest(
    `deleting a ${name} escape preserves neighboring Unicode content leaves`,
    escaped,
    plain,
    [{ byte: 5, deleteBytes: 2, insert: "" }],
  );
  editHistoryTest(
    `a ${name} regains its content leaves after delimiter and Unicode repairs`,
    escaped,
    [
      { byte: 21, deleteBytes: 1, insert: "" },
      { byte: 16, deleteBytes: 1, insert: "" },
      { byte: 7, deleteBytes: 2, insert: "🙂" },
    ],
  );
}

const classEre = lines("BEGIN { print /[[:alpha:]]/ }");

for (const [kind, marker] of [
  ["collating symbol", "."],
  ["equivalence class", "="],
]) {
  determinismTest(
    `inserting an escape repairs an empty ${kind}`,
    `/[[${marker}${marker}]]/`,
    `/[[${marker}\\n${marker}]]/`,
    [{ byte: 4, deleteBytes: 0, insert: String.raw`\n` }],
    (tree) => contains(tree, "escape_sequence"),
  );
}

determinismTest(
  "changing compound markers restores the correct lexical mode",
  "/[[.alpha.]]/",
  "/[[:alpha:]]/",
  [
    { byte: 3, deleteBytes: 1, insert: ":" },
    { byte: 9, deleteBytes: 1, insert: ":" },
  ],
  (tree) => contains(tree, "class_name `alpha`"),
);

for (const [first, second, operand, kind] of [
  ["/", "=", "5", "div_assign"],
  ["+", "=", "5", "add_assign"],
  ["-", "=", "5", "sub_assign"],
  ["*", "=", "5", "mul_assign"],
  ["%", "=", "5", "mod_assign"],
  ["^", "=", "5", "pow_assign"],
  ["|", "|", "5", "or"],
  ["&", "&", "5", "and"],
  ["+", "+", "", "incr"],
  ["-", "-", "", "decr"],
]) {
  determinismTest(
    `removing a continuation joins ${kind} characters into one token`,
    `{x${first}\\\n${second}${operand}}`,
    `{x${first}${second}${operand}}`,
    [{ byte: 3, deleteBytes: 2, insert: "" }],
    (tree) => {
      contains(tree, `operator: ${kind}`);
      excludes(tree, continuationMarker);
    },
  );
}

for (const [marker, kind] of [
  ["=", "equivalence_class"],
  [".", "collating_symbol"],
]) {
  determinismTest(
    `removing an internal continuation repairs a ${kind} closer`,
    `/[[${marker}a${marker}\\\n]]/`,
    `/[[${marker}a${marker}]]/`,
    [{ byte: 6, deleteBytes: 2, insert: "" }],
    (tree) => {
      contains(tree, kind);
      excludes(tree, continuationMarker);
    },
  );
}

determinismTest(
  "equivalence to character class",
  equivalenceEre,
  classEre,
  [{ byte: 16, deleteBytes: 5, insert: "[:alpha:]" }],
  (tree) => {
    contains(tree, "character_class");
    contains(tree, "class_name");
    excludes(tree, "equivalence_class");
  },
);

determinismTest(
  "character class to equivalence",
  classEre,
  equivalenceEre,
  [{ byte: 16, deleteBytes: 9, insert: "[=a=]" }],
  (tree) => {
    contains(tree, "equivalence_class");
    excludes(tree, "character_class");
  },
);

const literalOpenBracketEre = lines("BEGIN { print /[[]/ }");

const collatingSymbolEre = lines("BEGIN { print /[[.x.]]/ }");

determinismTest(
  "literal bracket to collating symbol",
  literalOpenBracketEre,
  collatingSymbolEre,
  [{ byte: 17, deleteBytes: 0, insert: ".x.]" }],
  (tree) => {
    contains(tree, "collating_symbol");
  },
);

determinismTest(
  "collating symbol to literal bracket",
  collatingSymbolEre,
  literalOpenBracketEre,
  [{ byte: 17, deleteBytes: 4, insert: "" }],
  (tree) => {
    contains(tree, "collating_element_single");
    excludes(tree, "collating_symbol");
  },
);

const outputPipe = lines("BEGIN { print value | command }");

const logicalOrPrint = lines("BEGIN { print value || command }");

determinismTest(
  "output pipe to logical or",
  outputPipe,
  logicalOrPrint,
  [{ byte: 21, deleteBytes: 0, insert: "|" }],
  (tree) => {
    contains(tree, "operator: or");
    excludes(tree, "output_redirection");
  },
);

const printArguments = lines("BEGIN { print (key, entry) }");

const printMembership = lines("BEGIN { print (key, entry) in table }");

determinismTest(
  "print arguments to tuple membership",
  printArguments,
  printMembership,
  [{ byte: 26, deleteBytes: 0, insert: " in table" }],
  (tree) => {
    contains(tree, "arguments: print_expr_list");
    contains(tree, "left: multiple_expr_list");
  },
);

determinismTest(
  "tuple membership to print arguments",
  printMembership,
  printArguments,
  [{ byte: 26, deleteBytes: 9, insert: "" }],
  (tree) => {
    contains(tree, "arguments: multiple_expr_list");
    excludes(tree, "print_expr_list");
  },
);

const plainAppend = lines("BEGIN { print value >> archive }");

const continuedAppend = lines("BEGIN { print value \\", ">> archive }");

determinismTest(
  "insert append line continuation",
  plainAppend,
  continuedAppend,
  [{ byte: 20, deleteBytes: 0, insert: "\\\n" }],
  (tree) => {
    contains(tree, "redirection: output_redirection");
    contains(tree, "append");
    contains(tree, continuationMarker);
  },
);

const sameLineItems = lines("BEGIN {} END {}");

const separatedItems = lines("BEGIN {}", "END {}");

determinismTest(
  "insert item terminator between items",
  sameLineItems,
  separatedItems,
  [{ byte: 8, deleteBytes: 1, insert: "\n" }],
  (tree) => contains(tree, "terminator: terminator"),
);

const blankCall = lines("BEGIN { f (value) }");

const continuedCall = lines("BEGIN { f\\", "(value) }");

determinismTest(
  "blank to line continuation preserves concatenation",
  blankCall,
  continuedCall,
  [{ byte: 9, deleteBytes: 1, insert: "\\\n" }],
  (tree) => {
    contains(tree, "name `f`");
    excludes(tree, "func_name");
    contains(tree, continuationMarker);
  },
);

const plainAddAssign = lines("BEGIN { value += other }");

const continuedAddAssign = lines("BEGIN { value \\", "+= other }");

determinismTest(
  "insert add assign line continuation",
  plainAddAssign,
  continuedAddAssign,
  [{ byte: 14, deleteBytes: 0, insert: "\\\n" }],
  (tree) => {
    contains(tree, "add_assign");
    contains(tree, continuationMarker);
  },
);

const plainAdditive = lines("BEGIN { left + right }");

const continuedAdditive = lines("BEGIN { left\\", "+ right }");

determinismTest(
  "insert additive operator line continuation",
  plainAdditive,
  continuedAdditive,
  [{ byte: 12, deleteBytes: 1, insert: "\\\n" }],
  (tree) => {
    contains(tree, '"+"');
    contains(tree, continuationMarker);
  },
);

const plainComparison = lines("BEGIN { left < right }");

const continuedComparison = lines("BEGIN { left\\", "< right }");

determinismTest(
  "insert comparison operator line continuation",
  plainComparison,
  continuedComparison,
  [{ byte: 12, deleteBytes: 1, insert: "\\\n" }],
  (tree) => {
    contains(tree, '"<"');
    contains(tree, continuationMarker);
  },
);

const continuedGetlineRedirect = lines(
  "BEGIN { getline target\\",
  "< source }",
);

const continuedGetlineComparison = lines(
  "BEGIN { getline target\\",
  "<= source }",
);

determinismTest(
  "continued getline redirect to comparison",
  continuedGetlineRedirect,
  continuedGetlineComparison,
  [{ byte: 25, deleteBytes: 0, insert: "=" }],
  (tree) => {
    contains(tree, "operator: le");
    excludes(tree, "source: expr");
    contains(tree, continuationMarker);
  },
);

const plainConditional = lines("BEGIN { condition ? yes : no }");

const continuedConditional = lines("BEGIN { condition ? yes\\", ": no }");

determinismTest(
  "insert conditional colon line continuation",
  plainConditional,
  continuedConditional,
  [{ byte: 23, deleteBytes: 1, insert: "\\\n" }],
  (tree) => {
    contains(tree, "alternative: expr");
    contains(tree, continuationMarker);
  },
);

const plainLogical = lines("BEGIN { left && right }");

const continuedLogical = lines("BEGIN { left\\", "&& right }");

determinismTest(
  "insert logical operator line continuation",
  plainLogical,
  continuedLogical,
  [{ byte: 12, deleteBytes: 1, insert: "\\\n" }],
  (tree) => {
    contains(tree, "and");
    contains(tree, continuationMarker);
  },
);

const plainPipeGetline = lines("BEGIN { source | getline target }");

const continuedPipeGetline = lines("BEGIN { source\\", "| getline target }");

determinismTest(
  "insert input pipe line continuation",
  plainPipeGetline,
  continuedPipeGetline,
  [{ byte: 14, deleteBytes: 1, insert: "\\\n" }],
  (tree) => {
    contains(tree, "non_unary_input_function");
    contains(tree, continuationMarker);
  },
);

const unaryPipeGetline = lines("BEGIN { -source | getline target }");

const fieldPipeGetline = lines("BEGIN { $source | getline target }");

determinismTest(
  "unary to field pipe getline",
  unaryPipeGetline,
  fieldPipeGetline,
  [{ byte: 8, deleteBytes: 1, insert: "$" }],
  (tree) => {
    assert.match(tree, /^[ \t0-9:-]*non_unary_input_function$/m);
  },
);

const hashString = lines('BEGIN { print "#"', "}");

const hashComment = lines('BEGIN { print #"', "}");

determinismTest(
  "string to comment",
  hashString,
  hashComment,
  [{ byte: 14, deleteBytes: 1, insert: "" }],
  (tree) => {
    contains(tree, "comment");
    excludes(tree, "string");
  },
);

determinismTest(
  "comment to string",
  hashComment,
  hashString,
  [{ byte: 14, deleteBytes: 0, insert: '"' }],
  (tree) => {
    contains(tree, "string_content");
    excludes(tree, "comment");
  },
);

const hashEre = lines("BEGIN { print /#/", "}");

const hashEreComment = lines("BEGIN { print #/", "}");

determinismTest(
  "ERE to comment",
  hashEre,
  hashEreComment,
  [{ byte: 14, deleteBytes: 1, insert: "" }],
  (tree) => {
    contains(tree, "comment");
    excludes(tree, "ere");
  },
);

determinismTest(
  "comment to ERE",
  hashEreComment,
  hashEre,
  [{ byte: 14, deleteBytes: 0, insert: "/" }],
  (tree) => {
    assert.match(tree, /^[ \t0-9:-]+ordinary_character `/m);
    excludes(tree, "comment");
  },
);

const plainEscape = lines('BEGIN { print "an" }');

const backslashEscape = lines(String.raw`BEGIN { print "a\n" }`);

determinismTest(
  "insert string escape backslash",
  plainEscape,
  backslashEscape,
  [{ byte: 16, deleteBytes: 0, insert: "\\" }],
  (tree) => contains(tree, "escape_sequence"),
);

determinismTest(
  "delete string escape backslash",
  backslashEscape,
  plainEscape,
  [{ byte: 16, deleteBytes: 1, insert: "" }],
  (tree) => excludes(tree, "escape_sequence"),
);

const topLevelErePattern = lines("/ready/ { print }");

const topLevelDivisionPattern = lines("total / count { print }");

determinismTest(
  "top level ERE to division pattern",
  topLevelErePattern,
  topLevelDivisionPattern,
  [{ byte: 0, deleteBytes: 7, insert: "total / count" }],
  (tree) => {
    contains(tree, "normal_pattern");
    excludes(tree, "extended_reg_exp");
    assert.equal(
      matchingLineCount(tree, /^[ \t0-9:-]*"\/"$/),
      1,
      "Expected one division slash in the top-level normal pattern",
    );
  },
);

determinismTest(
  "top level division to ERE pattern",
  topLevelDivisionPattern,
  topLevelErePattern,
  [{ byte: 0, deleteBytes: 13, insert: "/ready/" }],
  (tree) => {
    contains(tree, "normal_pattern");
    contains(tree, "extended_reg_exp");
    assert.equal(
      matchingLineCount(tree, /^[ \t0-9:-]*"\/"$/),
      2,
      "Expected opening and closing slashes in the top-level ERE pattern",
    );
  },
);

const adjacentFunctionName = lines("function compute(value) {}");

const continuedSpacedFunctionName = lines("function compute \\", "(value) {}");

determinismTest(
  "adjacent to continued spaced function name",
  adjacentFunctionName,
  continuedSpacedFunctionName,
  [{ byte: 16, deleteBytes: 0, insert: " \\\n" }],
  (tree) => {
    assert.match(tree, /^[ \t0-9:-]*name:[ \t]+name[ \t]+`compute`$/m);
    excludes(tree, "func_name");
    contains(tree, continuationMarker);
  },
);

determinismTest(
  "continued spaced to adjacent function name",
  continuedSpacedFunctionName,
  adjacentFunctionName,
  [{ byte: 16, deleteBytes: 3, insert: "" }],
  (tree) => {
    assert.match(tree, /^[ \t0-9:-]*name:[ \t]+func_name[ \t]+`compute`$/m);
    excludes(tree, continuationMarker);
  },
);

const compactRangePattern = lines("start,stop {}");

const multilineRangePattern = lines("start,", "stop {}");

determinismTest(
  "insert range pattern newline",
  compactRangePattern,
  multilineRangePattern,
  [{ byte: 6, deleteBytes: 0, insert: "\n" }],
  (tree) => {
    contains(tree, "normal_pattern");
    contains(tree, "left: expr");
    contains(tree, "right: expr");
    contains(tree, "newline_opt");
    assert.equal(
      matchingLineCount(tree, /^[ \t0-9:-]+newline_opt$/),
      1,
      "Expected one range-pattern newline_opt owner",
    );
  },
);

determinismTest(
  "delete range pattern newline",
  multilineRangePattern,
  compactRangePattern,
  [{ byte: 6, deleteBytes: 1, insert: "" }],
  (tree) => {
    excludes(tree, "newline_opt");
  },
);

const separatedClosedItems = "BEGIN {}\nEND {}";

const directOpenActionItem = "BEGIN {END {}";

determinismTest(
  "restore action close and item terminator",
  directOpenActionItem,
  separatedClosedItems,
  [{ byte: 7, deleteBytes: 0, insert: "}\n" }],
  (tree) => {
    contains(tree, "terminator: terminator");
  },
);

const bareBuiltinConcat = lines('BEGIN { x = length "" }');

const continuedBuiltinConcat = lines("BEGIN { x = length\\", '"" }');

determinismTest(
  "insert builtin concat line continuation",
  bareBuiltinConcat,
  continuedBuiltinConcat,
  [{ byte: 18, deleteBytes: 1, insert: "\\\n" }],
  (tree) => {
    contains(tree, "builtin_func_name");
    contains(tree, continuationMarker);
  },
);

const separatedEmptyStatement = lines("BEGIN {", "; x", "}");

const continuedEmptyStatement = lines("BEGIN {", ";\\", "x", "}");

determinismTest(
  "insert statement gap line continuation",
  separatedEmptyStatement,
  continuedEmptyStatement,
  [{ byte: 9, deleteBytes: 1, insert: "\\\n" }],
  (tree) => {
    contains(tree, continuationMarker);
  },
);

determinismTest(
  "a parameter newline becomes a line continuation",
  lines("function f(first,", "second) {}"),
  lines("function f(first,\\", "second) {}"),
  [{ byte: 17, deleteBytes: 0, insert: "\\" }],
  (tree) => contains(tree, continuationMarker),
);

determinismTest(
  "a parameter continuation becomes a raw newline",
  lines("function f(first,\\", "second) {}"),
  lines("function f(first,", "second) {}"),
  [{ byte: 17, deleteBytes: 1, insert: "" }],
  (tree) => {
    contains(tree, "parameters: param_list");
    contains(tree, "newline_opt");
    excludes(tree, continuationMarker);
  },
);

determinismTest(
  "removing a parameter newline preserves a valid function",
  lines("function f(first,", "second) {}"),
  lines("function f(first,second) {}"),
  [{ byte: 17, deleteBytes: 1, insert: "" }],
  (tree) => excludes(tree, "newline_opt"),
);

determinismTest(
  "inserting a parameter newline preserves a valid function",
  lines("function f(first,second) {}"),
  lines("function f(first,", "second) {}"),
  [{ byte: 17, deleteBytes: 0, insert: "\n" }],
  (tree) => contains(tree, "newline_opt"),
);

determinismTest(
  "restoring a parameter after a newline repairs the function header",
  lines("function f(first,", ") {}"),
  lines("function f(first,", "second) {}"),
  [{ byte: 18, deleteBytes: 0, insert: "second" }],
  (tree) => {
    contains(tree, "parameters: param_list");
    contains(tree, "newline_opt");
  },
);

for (const { name, initial, changed, remove, insert, expected } of [
  {
    name: "editing a name after a continuation keeps the preceding name separate",
    initial: lines("BE\\", "GIN { print 1 }"),
    changed: lines("BE\\", "GUN { print 1 }"),
    remove: "GIN",
    insert: "GUN",
    expected: "name",
  },
  {
    name: "editing a call name after a continuation keeps the preceding name separate",
    initial: lines("BEGIN { print len\\", "gth(x) }"),
    changed: lines("BEGIN { print len\\", "gtx(x) }"),
    remove: "gth",
    insert: "gtx",
    expected: "func_name",
  },
  {
    name: "editing a name after a number keeps the continuation outside the number",
    initial: lines("BEGIN { print 1\\", "e+2 }"),
    changed: lines("BEGIN { print 1\\", "e+x }"),
    remove: "e+2",
    insert: "e+x",
    expected: "integer: number_digits `1`",
  },
]) {
  determinismTest(
    name,
    initial,
    changed,
    [
      {
        byte: initial.indexOf(remove),
        deleteBytes: remove.length,
        insert,
      },
    ],
    (tree) => contains(tree, expected),
  );
  determinismTest(`${name} and changes back`, changed, initial, [
    {
      byte: changed.indexOf(insert),
      deleteBytes: insert.length,
      insert: remove,
    },
  ]);
}

for (const { operator, replacementByte } of [
  { operator: "<", replacementByte: 47 },
  { operator: "~", replacementByte: 47 },
  { operator: "&&", replacementByte: 48 },
  { operator: "||", replacementByte: 48 },
]) {
  determinismTest(
    `an inserted update invalidates the getline target before ${operator}`,
    `{ getline $getline < x ~ y | getline z ${operator} "f" ++ }\n`,
    `{ getline $getline < x ~ y | getline z++ ${operator} "f" getline }\n`,
    [
      { byte: 38, deleteBytes: 0, insert: "++" },
      { byte: replacementByte, deleteBytes: 2, insert: "getline" },
    ],
    undefined,
    1,
  );
}

const expressionCases = [
  { expression: "-getline x++", expectedStatus: 1 },
  { expression: "a + getline x++", expectedStatus: 1 },
  { expression: "a getline x++", expectedStatus: 1 },
  { expression: "q = $-getline x++", expectedStatus: 1 },
  { expression: "a ^ getline x++", expectedStatus: 1 },
  { expression: "getline $-getline x++", expectedStatus: 1 },
  { expression: "++$getline x--", expectedStatus: 1 },
  { expression: "print $-getline x++ tline y-- z", expectedStatus: 0 },
  { expression: "x getline y++ | getline", expectedStatus: 1 },
  { expression: "print $getline x++", expectedStatus: 1 },
  { expression: "print $-getline a[1]-- ++y z", expectedStatus: 1 },
  { expression: "getline $-x++", expectedStatus: 0 },
  { expression: "getline (x)", expectedStatus: 0 },
  { expression: '$getline < "f" ++', expectedStatus: 0 },
  { expression: '$getline < "f" --', expectedStatus: 0 },
  { expression: '$getline < ("f") ++', expectedStatus: 0 },
  { expression: "$getline < -1 ++", expectedStatus: 0 },
  { expression: "$getline < f() ++", expectedStatus: 0 },
  { expression: "$getline < /f/ ++", expectedStatus: 0 },
  { expression: "$getline < ++y ++", expectedStatus: 0 },
  { expression: '$getline x < "f" ++', expectedStatus: 0 },
  { expression: '$getline $-x < "f" ++', expectedStatus: 0 },
  { expression: 'print $getline < "f" ++', expectedStatus: 0 },
  { expression: 'printf $getline $-x < "f" --', expectedStatus: 0 },
  { expression: '$getline < "f" ++ | getline', expectedStatus: 0 },
  { expression: '$getline < "f" ++y', expectedStatus: 0 },
  { expression: "$getline < y++", expectedStatus: 0 },
  { expression: "$getline < y++++", expectedStatus: 0 },
  { expression: "$getline < y + 1 ++", expectedStatus: 0 },
  { expression: '$getline < (x = "f") ++', expectedStatus: 0 },
  { expression: '$getline < (a < "f") ++', expectedStatus: 0 },
  { expression: "$getline < getline x++", expectedStatus: 1 },
  { expression: "$getline < (a < getline x++) < y", expectedStatus: 1 },
  { expression: "$getline < (a < getline x--) < y", expectedStatus: 1 },
  { expression: "$getline < $getline < getline x++++", expectedStatus: 1 },
  {
    expression: "$getline < $getline < $getline < getline x++++++",
    expectedStatus: 1,
  },
  { expression: "getline $getline < (a < getline x++) < y", expectedStatus: 1 },
  { expression: "print ($getline < (a < getline x++) < y)", expectedStatus: 1 },
  { expression: "f($getline < (a < getline x++) < y)", expectedStatus: 1 },
  { expression: "x[$getline < (a < getline x++) < y]", expectedStatus: 1 },
  { expression: "$getline < f(getline x++)++ < y", expectedStatus: 1 },
  { expression: '$getline $getline < "f" ++', expectedStatus: 0 },
  { expression: 'getline $getline $-x < "f" ++', expectedStatus: 0 },
  { expression: 'getline line < dir "/" name', expectedStatus: 0 },
  { expression: "getline < file > 0", expectedStatus: 0 },
  { expression: "getline x++ $getline y++", expectedStatus: 1 },
  { expression: "getline a[i/2]++ y", expectedStatus: 0 },
  { expression: "getline a[i++ / 2]++", expectedStatus: 1 },
  { expression: 'getline $getline < "f"', expectedStatus: 0 },
  { expression: 'getline $getline < "f" ++', expectedStatus: 0 },
  { expression: "getline $getline < x++", expectedStatus: 0 },
  { expression: "getline $getline < x++++", expectedStatus: 0 },
  { expression: "getline $getline < (x | getline) ++", expectedStatus: 0 },
  { expression: "getline $getline < (a ? x : (y))++", expectedStatus: 0 },
  { expression: "getline $getline < 1e++", expectedStatus: 0 },
  { expression: "getline $getline < a && # source\n x++", expectedStatus: 0 },
  { expression: "getline $getline < (1 &&\\\n\n1)++", expectedStatus: 0 },
  {
    expression: "getline $getline < (1 ||\\\n# source\n1)--",
    expectedStatus: 0,
  },
  {
    expression: "getline $getline < (1 && # first\n\\\n# second\n1)++",
    expectedStatus: 0,
  },
  { expression: "getline x++ $getline $getline < 1 ++", expectedStatus: 0 },
  {
    expression: "getline $getline < getline $getline < x++++",
    expectedStatus: 0,
  },
  {
    expression: "getline $getline < (($getline < 1 in a) 1)++",
    expectedStatus: 0,
  },
  {
    expression: 'getline $getline < (($getline < x in a) < "f") ++',
    expectedStatus: 0,
  },
  {
    expression: "getline $getline < (x < (y < z | getline)) ++",
    expectedStatus: 0,
  },
  {
    expression: "getline $getline < (x ~ (y ~ 1 | getline)) ++",
    expectedStatus: 0,
  },
  {
    expression: 'getline $getline < (x ~ y | getline z ~ "f") ++',
    expectedStatus: 1,
  },
  { expression: "getline $getline $-x < (x | getline) ++", expectedStatus: 0 },
  { expression: "$getline $-getline < 1 ++", expectedStatus: 0 },
  { expression: "$getline $!getline < x -- ++", expectedStatus: 0 },
  { expression: "$getline $--$getline < 1 ++", expectedStatus: 0 },
  { expression: "getline $getline $-getline < 1 ++", expectedStatus: 0 },
  { expression: "getline $getline $!getline < x -- ++", expectedStatus: 0 },
  { expression: "getline $getline $--$getline < 1 ++", expectedStatus: 0 },
  { expression: "$getline < ((x) in a) -- x ++", expectedStatus: 0 },
  { expression: "getline $getline < ((x) in a) -- x ++", expectedStatus: 0 },
];

for (const { expression, expectedStatus } of expressionCases) {
  test(`posix_awk: each byte restoration preserves status ${expectedStatus} for ${expression}`, () => {
    const source = `{ ${expression} }\n`;
    const fresh = parse(source);
    assertStatus(expression, fresh, expectedStatus);
    if (expectedStatus === 0) clean(fresh.tree);
    else dirty(fresh.tree);
    for (let byte = 0; byte < source.length; byte += 1) {
      const initial = source.slice(0, byte) + source.slice(byte + 1);
      assertDeterministicEdit(
        `restore byte ${byte} in getline expression`,
        initial,
        source,
        [{ byte, deleteBytes: 0, insert: source[byte] }],
        expectedStatus,
      );
    }
  });
}

for (const { label, before, after, status } of [
  {
    label: "a target update",
    before: "{ getline x }",
    after: "{ getline x++ }",
    status: 1,
  },
  {
    label: "a field update",
    before: "{ $getline x }",
    after: "{ $getline x++ }",
    status: 1,
  },
  {
    label: "a nested source",
    before: "{ $(getline $(x)) }",
    after: "{ $(getline $(x) < y) }",
  },
  {
    label: "an update inside a target",
    before: "{ getline $(x) }",
    after: "{ getline $(x++) }",
  },
  {
    label: "a pipe inside a print condition",
    before: "{ print a ? (b) : c }",
    after: "{ print a ? (b | getline) : c }",
  },
]) {
  let byte = 0;
  while (before[byte] === after[byte]) byte++;
  const insert = after.slice(byte, byte + after.length - before.length);
  const edit = { byte, deleteBytes: 0, insert };
  determinismTest(
    `expression selection changes after inserting ${label}`,
    before,
    after,
    [edit],
    undefined,
    status ?? 0,
  );
  editHistoryTest(
    `expression selection survives undo and redo of ${label}`,
    before,
    [edit],
  );
}

for (const [label, broken] of [
  ["a separate action", "{ $a[] ++ }\n{ $getline x++ }"],
  ["the preceding statement", "{ $a[] ++; $getline x++ }"],
]) {
  const repaired = broken.replace("[]", "[1]");
  determinismTest(
    `repair ${label} before a getline field`,
    broken,
    repaired,
    [{ byte: 5, deleteBytes: 0, insert: "1" }],
    undefined,
    1,
  );
  editHistoryTest(
    `undo and redo the repair in ${label}`,
    repaired,
    [{ byte: 5, deleteBytes: 1, insert: "" }],
    1,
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

for (const { name, source, successful } of normalWorkloads()) {
  test(`posix_awk: ${name} recovers or completes through EOF`, () => {
    assert.equal(parseSummary(source).successful, successful, name);
  });
}

test("posix_awk: a long builtin call continuation gap parses through EOF", () => {
  const source = `{ length ${"\\\n".repeat(builtinContinuationCount)}(1) }`;
  assert.equal(parseSummary(source).successful, true);
});

for (const { initial, final, byte, insert } of [
  { initial: "1", final: "1.", byte: 1, insert: "." },
  { initial: "1.", final: "1.L", byte: 2, insert: "L" },
  { initial: "1F", final: "1e2F", byte: 1, insert: "e2" },
  { initial: "1e2", final: "1e-2", byte: 2, insert: "-" },
]) {
  const prefix = "{getline x < ";
  const start = `${prefix}${initial}}`;
  const end = `${prefix}${final}}`;
  determinismTest(
    `getline decimal edit from ${initial} to ${final}`,
    start,
    end,
    [{ byte: prefix.length + byte, deleteBytes: 0, insert }],
    clean,
  );
  determinismTest(
    `getline decimal edit from ${final} to ${initial}`,
    end,
    start,
    [{ byte: prefix.length + byte, deleteBytes: insert.length, insert: "" }],
    clean,
  );
}

test("posix_awk: length is the only built-in function without required parentheses", () => {
  const parser = new Parser();
  parser.setLanguage(AWK);
  for (const name of [
    "atan2",
    "close",
    "cos",
    "exp",
    "fflush",
    "gsub",
    "index",
    "int",
    "length",
    "log",
    "match",
    "rand",
    "sin",
    "split",
    "sprintf",
    "sqrt",
    "srand",
    "sub",
    "substr",
    "system",
    "tolower",
    "toupper",
  ]) {
    for (const source of [
      `{ x = ${name} }`,
      `{ print ${name}, 1 }`,
      `{ x = ${name} < getline }`,
    ])
      assert.equal(
        parser.parse(source).rootNode.hasError,
        name !== "length",
        source,
      );
    for (const source of [`{ x = ${name}() }`, `{ x = ${name} () < getline }`])
      assert.equal(parser.parse(source).rootNode.hasError, false, source);
  }
});

test("numeric leaves partition the first literal at dialect-specific boundaries", () => {
  const parser = new Parser();
  parser.setLanguage(AWK);
  const spellings = {
    "0x4489": ["0"],
    "0755": ["0755"],
    "1e2foo": ["1", "e", "2", "f"],
    ".5F": [".", "5", "F"],
    "1.L": ["1", ".", "L"],
    "1f": ["1"],
  };
  for (const [source, parts] of Object.entries(spellings)) {
    const tree = parser.parse(source);
    assert.equal(tree.rootNode.hasError, false, source);
    const [number] = tree.rootNode.descendantsOfType("number");
    assert.deepEqual(
      number.namedChildren.map((child) => child.text),
      parts,
      source,
    );
    assert.equal(number.text, parts.join(""), source);
  }
});

test("posix_awk: ERE interval counts reject every escape that does not spell a digit", () => {
  const parser = new Parser();
  parser.setLanguage(AWK);
  for (const count of [
    String.raw`1\q`,
    String.raw`1\ `,
    String.raw`1\101`,
    String.raw`1\0`,
    String.raw`1\,2`,
    String.raw`1\q,2`,
    String.raw`1,2\q`,
    String.raw`1,\q`,
    String.raw`\061\q`,
    String.raw`\8\101`,
    "1\\\rq",
  ]) {
    const source = `/a{${count}}/`;
    assert.equal(parser.parse(source).rootNode.hasError, true, source);
  }
});

test("posix_awk: an equivalence class starts a range but does not end one", () => {
  const parser = new Parser();
  parser.setLanguage(AWK);
  for (const [source, ranges] of Object.entries({
    "/[[=a=]-z]/": ["[=a=]-z"],
    "/[^x[=a=]-[.c.]y]/": ["[=a=]-[.c.]"],
    "/[a-b[=c=]-d]/": ["a-b", "[=c=]-d"],
    "/[[=+=]--]/": ["[=+=]--"],
    "/[[=a=]-]/": [],
  })) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      root.descendantsOfType("range_expression").map((node) => node.text),
      ranges,
      source,
    );
  }
  const [start] = parser
    .parse("/[[=a=]-z]/")
    .rootNode.descendantsOfType("start_range");
  assert.equal(
    start.toString(),
    "(start_range start: (end_range (equivalence_class element: (collating_element_single))))",
  );
  for (const source of [
    "/[a-[=c=]]/",
    "/[[=a=]-[=c=]]/",
    "/[[=a=]-[:alpha:]]/",
    "/[[=a=]-c-e]/",
    String.raw`/[[=a=]\055c-e]/`,
  ])
    assert.equal(parser.parse(source).rootNode.hasError, true, source);
});

test("posix_awk: a control character after a backslash follows GNU Awk", () => {
  const parser = new Parser();
  parser.setLanguage(AWK);
  for (let code = 1; code < 128; code++) {
    const character = String.fromCharCode(code);
    const rejected = code < 7 || (code > 13 && code < 32) || code === 127;
    for (const [open, close, checked] of [
      ['"', '"', true],
      ["/", "/", false],
      ["/[", "]/", false],
    ]) {
      for (const carriageReturn of ["", "\r"]) {
        const source = `${open}a\\${carriageReturn}${character}b${close}`;
        assert.equal(
          parser.parse(source).rootNode.hasError,
          character === "\n" ||
            (rejected && (checked || carriageReturn !== "")),
          JSON.stringify(source),
        );
      }
    }
  }
});

test("posix_awk: a carriage return after a backslash belongs to the escape", () => {
  const parser = new Parser();
  parser.setLanguage(AWK);
  for (const { source, kind, leaves } of [
    { source: '"a\\\r"b"', kind: "escape_sequence", leaves: ['\\\r"'] },
    { source: '"a\\\r\\"', kind: "escape_sequence", leaves: ["\\\r\\"] },
    {
      source: '"a\\\r1012"',
      kind: "escape_sequence",
      leaves: ["\\\r", "101"],
    },
    { source: "/a\\\r/b/", kind: "escaped_delimiter", leaves: ["\\\r/"] },
    { source: "/a\\\r+/", kind: "quoted_character", leaves: ["\\\r+"] },
    { source: "/[a\\\r]b]/", kind: "escape_sequence", leaves: ["\\\r]"] },
    {
      source: "/a{\\\r062}/",
      kind: "escape_sequence",
      leaves: ["\\\r", "062"],
    },
    { source: "/a{1\\\r9}/", kind: "escape_sequence", leaves: ["\\\r9"] },
  ]) {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, JSON.stringify(source));
    const [node, ...others] = root.descendantsOfType(kind);
    assert.deepEqual(others, [], JSON.stringify(source));
    assert.deepEqual(
      node.childCount ? node.children.map((child) => child.text) : [node.text],
      leaves,
      JSON.stringify(source),
    );
  }
  for (const source of [
    '"a\\\r"',
    "/a\\\r/",
    "/[a\\\r055m\\\r055o]/",
    '"a\\\r\n"',
    "/a\\\r\n/",
  ]) {
    assert.equal(
      parser.parse(source).rootNode.hasError,
      true,
      JSON.stringify(source),
    );
  }
});

test("ERE intervals retain long digit runs and the source spelling of escaped digits", () => {
  const parser = new Parser();
  parser.setLanguage(AWK);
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
