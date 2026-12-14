# PICKUP

Start here if you have no memory of earlier work on this repo.

## 1. What this repo is

Floral (also called DaisyLang) is a thread-focused, Python-like language.
It compiles `.bud` files to C++20, then builds them with a C++ runtime.

- `src/cli.ts`, `src/build.ts`: the CLI and build driver (builds with `-O2`).
- `src/parser/`: lexer, Chevrotain parser, indent preprocessor (`indent.ts`), declaration ordering
  for forward references (`order.ts`).
- `src/compiler/`: `walker.ts` walks the AST (imports, scope, types); `rules.ts` holds the stateless
  language rules, `safety.ts` the thread safety ones, `builtins.ts` what exists before a program declares anything.
- `src/generator/generator.ts`: emits C++.
- `cpp/runtime/`: the C++ runtime (threads, channels, shared values).
- `lib/`: the importable libraries (timer, pool, sdl, widget).
- `tests/`: regression tests. `shouldfail/` holds files that must fail, each naming the text it fails with.
- `docgen/`: docs source (`cd docgen/gen && node main.js` rebuilds `docs/`, which it wipes first).

## 2. Current state (2026-12-14)

- Branch: `compiler-cleanup` (commit `6701c40`), not pushed or merged. The docs rewrite is on top of it.
- The author ran the full suite on 2026-12-13 before that commit: all passed.
- Suite: `npm run build && node dist/test.js`. Takes several minutes. `node dist/test.js <text>` runs a subset.
  The whole suite asks for "yes" at a real terminal (/dev/tty): a pipe cannot answer, so an agent cannot
  run it; ask the user to. Do not loop over filters to get around this.
- Checking a refactor: `node dist/snapshot.js <folder>` before and after, then `diff -r`.
  `node dist/fuzz.js <folder>` hunts for programs that crash the compiler or reach clang.
- Benchmarks: `npm run bench` (tests/bench, about 10 s). The pre-commit hook (`.githooks`, enabled with
  `git config core.hooksPath .githooks`) runs them and commits the new line of `bench.log`.
  Do not switch branches while it runs; the runner crashes on the missing files.

## 3. What is open

- `todos`: the author's list of fixes, tooling and features.
- `COMPILER-CHANGES.md`: compiler-end work that changes nothing in the language.
- `CHANGES.md` "Open issues": older reports.

## 4. Rules the user set

- Use subagents for multi-part work. Keep working through `todos`; ask only on conflicts.
- Keep changes lean. Delete over add. No new dependencies.
- Ask before pushing or committing.
- The `todos` file is the author's list. Update it when something is done.

## 5. Known traps

- Parallel agents: give each a full copy of the branch (not `isolation: worktree`, which
  starts from `main`), keep scratch work in their own folder, merge with `git merge-file`.
- `bud` on PATH is a global npm link to this repo. `examples/libs/exec.bud` uses it.
- `floral-build-*` folders in `$TMPDIR` once filled the disk (94 GB). The CLI now removes
  them on exit and on signals; only `kill -9` leaves one.
- `repeat(let i = s, n)` runs while `i < n`; `repeat(item of list)` is the other form.
- `receive()` returns a future: use `await`, or `timeoutMs(f, ms)`.
- Imported types are written `m.Name`. `thread` is a reserved name.
- A plain list/struct parameter is a full copy; `const`, `shared`, `unsafe` are not.
- Inside a thread, `let b = x` / `b = x` refer to x's list or struct; copies only from shared, const,
  or a non-local class's plain field. See Variables docs.
- `restricted` was removed (2026-12-07). `shared` Int/Float/Bool/Byte are lock-free (`_SharedData` specialization).
- Lambdas capture by value, except direct `map`/`filter`/`forEach`/`reduce`/`sort` callbacks.
- A one-line block takes no `end`: `if(x): break end` is a syntax error.
- The `end` keyword ends blocks. Indentation rules live in `src/parser/indent.ts`.

## 6. Update this file

When a conversation finishes work, update "Current state" and "Start here".
Keep this file under about 80 lines.
