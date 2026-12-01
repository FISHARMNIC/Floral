# PICKUP

Start here if you have no memory of earlier work on this repo.

## 1. What this repo is

Floral (also called DaisyLang) is a thread-focused, Python-like language.
It compiles `.bud` files to C++20, then builds them with a C++ runtime.

Main code:

- `src/cli.ts`: the CLI and build driver.
- `src/parser/`: lexer, Chevrotain parser, indent preprocessor (`indent.ts`).
- `src/compiler/walker.ts`: walks the AST, handles imports and scope.
- `src/generator/generator.ts`: emits C++.
- `cpp/runtime/`: the C++ runtime (threads, channels, shared values).
- `examples/`: sample programs and libs.
- `examples/tests/`: regression tests (one file per bug or feature).
- `docgen/`: source pages for the docs.

## 2. Current state

- Branch: `fix/audit-and-todos`.
- Changes are NOT committed. Check with `git status`.
- Test status (from CHANGES.md): 58 passed, 4 print-only, 3 skipped (helper files), 0 failed.
- To check it:

  ```
  npm run build
  node dist/test.js
  ```

  The suite runs every example and regression test.
  A file passes when its stdout matches its `@@@EXPECTS@@@` block.

## 3. Start here, in order

a. Read `CHANGES.md`. It lists what was done, the open issues, and the decisions.

b. Decide whether to commit the branch. Ask the user first. Do not commit on your own.

c. Pick the next open issue. The top three by impact:

   1. Diamond import duplicates module code. C++ redefinition error.
      File: `src/compiler/walker.ts`, `visitImportStatement`.
   2. Shared struct field read is not locked.
      File: `src/generator/generator.ts`, `propertyAccess`.
   3. `list.pop()` / `popFront()` on an empty list is undefined behaviour.
      File: `cpp/runtime/util/methods.hpp`.

d. For any new feature, write a regression test in `examples/tests/` first.

## 4. Rules the user set

- Use subagents for multi-part work.
- Keep changes lean. Delete over add.
- No new dependencies.
- Ask before pushing or committing.
- The `todos` file is the author's list. Update it when something is done.

## 5. Known traps

- `repeat(let i = s, n)` runs while `i < n`. The end is exclusive.
- `shared` values must be read through the lock. Generated code uses `get()`, which returns a copy made under the lock.
- The `end` keyword ends blocks. Indentation rules live in `src/parser/indent.ts`.
- `examples/libs/exec.bud` needs the `bud` command on PATH, or its test fails.
- `docs/` HTML is not regenerated from `docgen/` yet. Run `docgen/gen/main.js` only after checking where it writes.

## 6. Update this file

When a conversation finishes work, update the "Current state" section and the "Start here" list.
Keep this file under about 80 lines.
