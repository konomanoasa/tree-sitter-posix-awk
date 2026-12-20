(string_content) @string

(comment
  [
    "#"
    (comment_text)
  ] @comment)

"\\" @punctuation.special

[
  (number_digits)
  (decimal_point)
  (exponent_marker)
  (exponent_sign)
  (literal_suffix)
  (count_digits)
  (duplication_count
    !escape)
] @number

(name) @variable

(func_name) @function.call

(builtin_func_name) @function.builtin

[
  (begin_keyword)
  (break_keyword)
  (continue_keyword)
  (delete_keyword)
  (end_keyword)
  (exit_keyword)
  (getline_keyword)
  (next_keyword)
  (nextfile_keyword)
  (print_keyword)
  (printf_keyword)
] @keyword

[
  (do_keyword)
  (for_keyword)
  (while_keyword)
] @keyword.repeat

[
  (else_keyword)
  (if_keyword)
] @keyword.conditional

(function_keyword) @keyword.function

(return_keyword) @keyword.return

[
  (terminated_statement
    (in_keyword) @keyword.repeat)
  (unterminated_statement
    (in_keyword) @keyword.repeat)
]

(_
  operator: (in_keyword) @keyword.operator)

[
  (add_assign)
  (and)
  (append)
  (decr)
  (div_assign)
  (eq)
  (ge)
  (incr)
  (le)
  (mod_assign)
  (mul_assign)
  (ne)
  (no_match)
  (or)
  (pow_assign)
  (sub_assign)
  "!"
  "$"
  "%"
  "*"
  "+"
  "-"
  "/"
  ":"
  "<"
  "="
  ">"
  "?"
  "^"
  "|"
  "~"
] @operator

[
  ","
  ";"
] @punctuation.delimiter

[
  (action
    [
      "{"
      "}"
    ] @punctuation.bracket)
  (item
    [
      "("
      ")"
    ] @punctuation.bracket)
  (terminated_statement
    [
      "("
      ")"
    ] @punctuation.bracket)
  (unterminated_statement
    [
      "("
      ")"
    ] @punctuation.bracket)
  (terminatable_statement
    [
      "("
      ")"
    ] @punctuation.bracket)
  (simple_print_statement
    [
      "("
      ")"
    ] @punctuation.bracket)
  (non_unary_expr
    [
      "("
      ")"
    ] @punctuation.bracket)
  (non_unary_print_expr
    [
      "("
      ")"
    ] @punctuation.bracket)
  (ere_expression
    [
      "("
      ")"
    ] @punctuation.bracket)
  (ere_dupl_symbol
    [
      "{"
      "}"
    ] @punctuation.bracket)
]

(lvalue
  [
    "["
    "]"
  ] @punctuation.bracket)

(simple_statement
  [
    "["
    "]"
  ] @punctuation.bracket)

(string
  "\"" @punctuation.delimiter)

(ere
  "/" @punctuation.delimiter)

(ordinary_character
  !escape) @string.regexp

(end_range
  (collating_element_single) @string.regexp)

[
  (collating_symbol
    (collating_element_single) @character.special)
  (equivalence_class
    (collating_element_single) @character.special)
]

[
  (collating_element_multi)
  (collating_element_content)
  (meta_character)
  (class_name)
] @character.special

(one_char_or_coll_elem_ere
  "." @character.special)

(start_range
  "-" @operator)

(bracket_list
  "-" @string.regexp)

(range_expression
  "-" @string.regexp)

(bracket_expression
  [
    "["
    "]"
  ] @punctuation.bracket)

(character_class
  [
    "["
    "]"
  ] @punctuation.bracket)

(character_class
  ":" @punctuation.delimiter)

(collating_symbol
  [
    "["
    "]"
  ] @punctuation.bracket)

(collating_symbol
  "." @punctuation.delimiter)

(equivalence_class
  [
    "["
    "]"
  ] @punctuation.bracket)

(equivalence_class
  "=" @punctuation.delimiter)

[
  (quoted_character)
  (escaped_delimiter)
  (escape_introducer)
  (octal_digits)
  (escape_sequence
    !digits)
] @string.escape

(repetition_modifier) @operator

(item
  name: [
    (name)
    (func_name)
  ] @function)

(param_list
  (name) @variable.parameter)
