# CHANGES: branch `fix/audit-and-todos`

This branch is a code audit of Floral (the language that compiles to C++20). It fixes bugs found in the audit, adds small language features from `todos`, cleans up dead code, and adds regression tests.

- Date: 2026-12-01
- Status: all example and regression tests pass
- Test status: `node dist/test.js` on a clean build: 58 passed, 4 print-only, 3 skipped (helper files), 0 failed

## How to keep this file up to date

- Every change gets a dated entry under **Unreleased**, in the matching section.
- Each entry says what changed, which file(s) changed, and why, in one line if possible.
- A bug fix names the symptom and the cause, and points to its regression test in `examples/tests/`.
- When an open item is fixed, move it from **Open issues** to the right section above and note the date.

## Unreleased

### Audit fixes

Each bug below was confirmed in the original code. Each has a regression test in `examples/tests/`.

- **`if` on a shared variable always ran the body** (`shared_if.bud`). The condition used the shared pointer, not its value, and a pointer is always true. Fix: `if` and `while` conditions unwrap shared values (`src/generator/generator.ts`, `if_` / `while_`).
- **`await` or a compound update on a shared value deadlocked** (`shared_self_assign.bud`). The mutex was not recursive, so the same thread locked it twice. Fix: recursive mutex in `cpp/runtime/types/Shared.hpp`.
- **Three threads pushing into one shared list crashed** (`push_race.bud`). The list method ran outside the lock. Fix: `with()` runs the builtin under the lock (`src/compiler/walker.ts` receiver `__self`, `src/generator/generator.ts` `methodCall`).
- **Threads not awaited crashed at exit** (`detached_spawn.bud`). The thread registry was not locked. Fix: mutex in `cpp/runtime/threading/Spawn.hpp` and a drain loop in `join_all`.
- **A timed-out thread blocked in `receive()` kept the program from exiting** (`recv_timeout.bud`). Fix: `receive` in `cpp/runtime/threading/Channel.hpp` wakes on cancel, and `cpp/runtime/threading/Timing.hpp` sends the notify.
- **`web.fetch` passed the URL to a shell** (`web_injection.bud`). Fix: the URL is single-quoted in `cpp/runtime/util.cpp`.
- **Big integers lost precision** (`bigint.bud`). The literal went through a double. Fix: the literal is kept as text.
- **Double quotes inside single-quoted strings did not compile** (`quotes.bud`). Fix: string escaping in `src/generator/generator.ts` `stringLiteral`.
- **`let Float x = 7` made an integer, so `7 / 2` gave 3** (`float_div.bud`). Fix: `static_cast` in `Variables.create`; const declarations pass their type.
- **Empty list literal crashed the compiler** (`empty_list.bud`). Fix: the empty list takes its type from the declaration. A bare `[]` now gives a clear error.
- **Chained method calls were wrong**: `s.toString().slice(1,4)` (`chain_method.bud`). The old CST printer gave arguments to the wrong call. Fix: parser rewrite with a suffix rule (`src/parser/chevrotainParser.ts`, `src/parser/cstPrinter.ts`).
- **A comment on the first line, a comment after `if(...):`, and CRLF line endings broke the preprocessor** (`comment_first_line.bud`, `comment_after_colon.bud`, `crlf.bud`). Fix: `src/parser/indent.ts` rewritten. Comments are stripped first, lines inside brackets are joined, and CRLF is turned into LF.
- **Keyword prefixes were lexed as keywords** (`keyword_prefix.bud`): `format`, `iffy`, `elsewhere`. Fix: keywords use `longer_alt` in `src/parser/lexer.ts`, so a longer name is an identifier.
- **`else` attached to the wrong `if`** (`else_nested.bud`). Fix: the grammar allows `elif` and `else` only when the previous block was closed by `end` (`blockEnded` in `src/parser/chevrotainParser.ts`).
- **Test runner stopped at the first failure, exited 0 on failure, and had no timeout.** Fix: `src/test.ts` rewritten. It runs every test, exits 1 on any failure, and has a 60 second timeout per file.
- **Build used one shared temp folder and `bash -c` with interpolated paths.** Fix: `src/cli.ts` uses `mkdtemp` and `spawn` with an argument list. The `_exe_path` string is JSON-escaped.
- **Circular imports recursed forever.** Fix: `src/compiler/walker.ts` tracks imports in progress and skips a cycle with a warning. Known gap: see Open issues (diamond import).
- **Every handler destructor took a lock and pushed during exit.** A missing brace in `cpp/runtime/threading/Spawn.hpp` caused this. Found during the work and fixed.
- **Runtime fixes** (from the runtime review):
  - `Handler` holds a `shared_future`, so awaiting twice no longer crashes (`cpp/runtime/threading/Spawn.hpp`).
  - `Signal` wait and notify no longer lose a notify that comes before the wait. A generation counter and a pending flag fix this (`cpp/runtime/types/Shared.hpp`).
  - Shared `get()` returns a copy made under the lock, so there is no unlocked read (`cpp/runtime/types/Shared.hpp`).
  - `process::exec` returns `""` when `popen` fails (`cpp/runtime/util/methods.hpp` or `cpp/runtime/util.cpp`).
  - Dead commented code removed from the runtime headers.

### Parser and preprocessor

- `src/parser/indent.ts` rewritten: comments are stripped first, lines inside brackets are joined, and CRLF is normalised. Why: the old version broke on the three cases in Audit fixes.
- `src/parser/lexer.ts`: keywords use `longer_alt`. Why: `format` must not lex as `for`-style keyword plus `mat`.
- `src/parser/chevrotainParser.ts`: suffix rule for calls and chained methods; `elif`/`else` gated on `blockEnded`; `await` takes a comma list (`await a, b, c`); `a = b = 9` is now a syntax error. Why: the old parser silently printed `2 2` for it.
- `src/parser/ast.ts`, `src/parser/index.ts`: AST and entry point updated for the new grammar.
- `src/parser/cstPrinter.ts`: argument assignment fixed for chained calls.
- The `$` shared shorthand was removed from the grammar. Why: the todos say to get rid of `$`. See Decisions.

### Compiler (walker and generator)

- `src/compiler/walker.ts`: circular import guard (in-progress tracking, warning on cycle). Why: circular imports recursed forever.
- `src/compiler/walker.ts`: receiver `__self` for `with()` so builtins run under the lock. Why: the push race.
- `src/compiler/walker.ts`: import of a module variable as `m.name` (`module_import_variable.bud`).
- `src/compiler/walker.ts`: `Daisy::String` literals, so `"a" + "bc"` compiles (`string_concat_literals.bud`).
- `src/generator/generator.ts`: `if_` and `while_` unwrap shared values. Why: `if` on a shared variable always ran.
- `src/generator/generator.ts`: `stringLiteral` escapes double quotes. Why: `quotes.bud`.
- `src/generator/generator.ts`: `methodCall` runs under the lock for shared receivers.
- `src/generator/generator.ts`: `**` power operator, `continue`, `try`/`catch` (runtime errors only; cancellation is never caught), `genlist<T>(n)`, `repeat(let i = start, n)`, and `export name` for a variable declared earlier.
- `src/generator/generator.ts`: big integer literal kept as text.
- `src/compiler/DTypes.ts`, `src/compiler/Scope.ts`: unused functions removed (see Cleanup).

### Runtime (C++)

- `cpp/runtime/types/Shared.hpp`: recursive mutex; `Signal` generation counter and pending flag; `get()` returns a copy under the lock.
- `cpp/runtime/threading/Spawn.hpp`: registry mutex; drain loop in `join_all`; `Handler` uses `shared_future`; missing brace in the destructor fixed.
- `cpp/runtime/threading/Channel.hpp`: `receive` wakes on cancel. Why: a timed-out thread blocked the exit.
- `cpp/runtime/threading/Timing.hpp`: sends the notify that wakes `receive`.
- `cpp/runtime/types/Types.hpp`, `cpp/runtime/runtime.hpp`: small type and include changes; dead code removed.
- `cpp/runtime/util.cpp`: `web.fetch` single-quotes the URL. Why: shell injection.
- `cpp/runtime/util/methods.hpp`: list method changes; `process::exec` returns `""` when `popen` fails.
- Float printing uses 17 significant digits (`max_digits10`). See Decisions.

### CLI and test runner

- `src/cli.ts`: `mkdtemp` for the build folder; `spawn` with an argument list; `_exe_path` JSON-escaped. Why: shared temp folder and shell injection.
- `src/test.ts`: rewritten. Runs all tests, exits 1 on any failure, 60 second timeout per file. Why: it stopped at the first failure and exited 0.
- `package.json`, `package-lock.json`: `cli-spinners` removed (see Dependencies).

### Language features added

Each has a test in `examples/tests/`.

- `**` power operator (`power.bud`). A negative Integer exponent gives 0 (see Decisions).
- `continue` (`continue_loop.bud`).
- `try` / `catch` for runtime errors (`try_catch.bud`). Cancellation is never caught.
- `genlist<T>(n)` (`genlist.bud`).
- `await a, b, c` (`multi_await.bud`).
- `export name` for a variable declared earlier (`export_declared_var.bud`).
- `repeat(let i = start, n)` (`repeat_start_value.bud`). Runs while `i < n`.
- Names that start with a keyword prefix are identifiers (`keyword_prefix.bud`).
- `Boolean` accepted as an alias for `Bool`.
- Single-quoted strings (`quotes.bud`).
- Module variables accessed as `m.name` (`module_import_variable.bud`).
- `Daisy::String` literals (`string_concat_literals.bud`).

### Docs and highlighting

- `docgen/resources/pages/`: control flow (`Control/Control.md`), functions, lists, modules, syntax, threading, structs, types, and the README status. Why: the docs were out of date with the code.
- `README.md`: status updated.
- `vscode-floral-highlight/syntaxes/daisy.tmLanguage.json`: added `repeat`, `continue`, `try`, `catch`, `genlist`, and `**`; removed `for`, `match`, `include`. Why: those are the current keywords.
- `docs/` HTML is NOT regenerated yet (see Open issues).

### Tests added

- 48 new `.bud` files in `examples/tests/`, one per bug or feature listed above. Names: `bigint`, `bool_print`, `byte_print`, `chain_method`, `comment_after_colon`, `comment_first_line`, `continue_loop`, `crlf`, `detached_spawn`, `else_nested`, `empty_list`, `export_declared_var`, `exports_helper`, `float_div`, `genlist`, `keyword_prefix`, `lambda_capture_local`, `list_filter_boolean`, `list_map_filter_reduce`, `list_mutation`, `list_of_structs`, `logic_short_forms`, `module_import_function_type`, `module_import_variable`, `multi_await`, `nested_break_inner`, `nested_function_calls`, `power`, `push_race`, `quotes`, `recv_timeout`, `repeat_start_value`, `return_no_value`, `shared_if`, `shared_self_assign`, `signal_wait_notify`, `string_concat_literals`, `string_equality`, `string_interpolation`, `string_literal_compare`, `string_methods`, `string_parse_index`, `struct_literal_fields`, `struct_shared_param`, `struct_shared_thread`, `try_catch`, `web_injection`, `while_break`.
- Existing: `examples/tests/recursivespawn.bud` and `examples/tests/shouldfail/` are tracked and not changed by this branch.
- `examples/libs/web.bud` (changed): checks for "Example Domain" instead of exact live page markup, so the test does not depend on the exact page.

### Cleanup and dead code removed

- Unused functions removed: `Variables.read` and `Functions.threadCall` (`src/generator/generator.ts`), plus unused code in `src/compiler/Scope.ts` and `src/compiler/DTypes.ts`.
- Tracked binaries removed with `git rm` (staged): `cpp/bin/generated.out`, `cpp/tests/bin/a.out`, `cpp/tests/t.pcm`.
- `examples/__old/mandlebrot/` (`_todo.bud`, `lib.bud`, `main.bud`, `stb_image_write.h`) deleted in the working tree, not staged. Old example, no longer used.
- Kept, not referenced, lead to decide: `cpp/tests/build.sh`, `cpp/tests/t.cppm`, `cpp/tests/w.h`, `cpp/tests/t2.cpp`, `cpp/tests/t3.cppm`, `cpp/tests/test.txt`.
- `todos` (file) updated with what was done.

### Dependencies

- `cli-spinners` removed from `package.json` (unused). `package-lock.json` updated to match.

## Open issues

- **Diamond import duplicates module code.** If module A and module B both import C, C is emitted twice and the build fails. File: `src/compiler/walker.ts` `visitImportStatement`. Symptom: C++ compile error about redefinition.
- **Shared struct field read is not locked.** Reads use `->value.field` with no lock. File: `src/generator/generator.ts` `propertyAccess`.
- **A Handler held in a global and never awaited is not joined at exit.** File: `cpp/runtime/threading/Spawn.hpp`, `main` in `src/cli.ts`.
- **`Signal::wait()` is not woken when its thread is cancelled by timeout.** File: `cpp/runtime/types/Shared.hpp`.
- **`list.pop()` / `popFront()` on an empty list is undefined behaviour.** File: `cpp/runtime/util/methods.hpp`. Fix either in the generator (check first) or in the runtime (throw).
- **Handler `done()` before spawn returns false.** File: `cpp/runtime/threading/Spawn.hpp`. Decide if this should be an error.
- **Generic-type registry: check it still works.** File: `src/compiler/DTypes.ts` (`_generics`).
- **`examples/libs/exec.bud` needs the `bud` command on PATH.** The test depends on the environment.
- **Untracked `lib/Pool.bud`.** Not part of the planned changes. Lead to decide whether to keep it.
- **Docs disagree on Integer.** Docs say Integer is 64-bit signed (fixed). Check for any remaining mention of unsigned.
- **`docs/` HTML not regenerated.** Run the docs build (not done on this branch).
- **Todos not done (still in `/todos`):** `receive` as a future with timeout and `await`; allow timeout on `receive`; a non-spawnable flag; classes; templates with untyped parameters; a restricted redesign; struct printing; the rest of the list in `/todos`.

## Decisions

- **`$` shared shorthand removed.** The todos say to get rid of `$`. Use the explicit shared form instead.
- **`Boolean` and `Bool` both accepted.** `Boolean` is an alias for `Bool`.
- **`type Name = {...}` is the struct syntax.** No new `struct` keyword.
- **`repeat(let i = s, n)` runs while `i < n`.** The end value is exclusive.
- **`**` with a negative Integer exponent gives 0.** Integer results cannot hold fractions, so the result is 0.
- **Float printing uses 17 significant digits.** This is `max_digits10`, so a Float prints back to the same value.
- **`a = b = 9` is a syntax error.** It used to print `2 2` silently.
