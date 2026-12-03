# PICKUP

Start here if you have no memory of earlier work on this repo.

## 1. What this repo is

Floral (also called DaisyLang) is a thread-focused, Python-like language.
It compiles `.bud` files to C++20, then builds them with a C++ runtime.

- `src/cli.ts`: the CLI and build driver (builds with `-O2`).
- `src/parser/`: lexer, Chevrotain parser, indent preprocessor (`indent.ts`).
- `src/compiler/walker.ts`: walks the AST, handles imports, scope and types.
- `src/generator/generator.ts`: emits C++.
- `cpp/runtime/`: the C++ runtime (threads, channels, shared values).
- `examples/tests/`: regression tests. `shouldfail/` holds files that must fail.
- `docgen/`: docs source. `docs/` is generated from it.

## 2. Current state (2026-12-03)

- Branch: `fix/audit-and-todos`. Nothing is pushed.
- Last work: the commit after `86cebec`: `unsafe` keyword, full copies on calls,
  `restricted` writes
  blocked, Mandelbrot on `unsafe`. Suite on it: 189 passed, 0 failed.
- Suite: `npm run build && node dist/test.js`. Takes several minutes.
  Do not switch branches while it runs; the runner crashes on the missing files.

## 3. Start here, in order

a. Open items waiting on the author:
   - should `timeout()` also cancel the cancelled thread's children? Today one that waits
     on its parent hangs the exit.
   - `handler.onFinish`: before or after `await` returns?
   - atomics / lock-free shared values and queues.
   - confirm class semantics (see CHANGES.md Decisions).

b. Open bugs reported but not fixed:
   - `restricted` can be written through an alias made inside a function.
   - `cppType` spawn arguments stay shared across threads.
   - Class methods cannot have untyped parameters; unused template bodies are unchecked.
   - Receive futures: never run under ThreadSanitizer.
   - Object-stored lambdas that use fields leak.
   - See `CHANGES.md` "Open issues" for older ones.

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
- `repeat(let i = s, n)` runs while `i < n`. It is the only `repeat` form.
- `receive()` returns a future: use `await`, or `timeout(f, ms)`.
- Imported types are written `m.Name`. `thread` is a reserved name.
- A plain list/struct parameter is a full copy; `const`, `shared`, `unsafe` are not.
- Lambdas capture by value, except direct `map`/`filter`/`forEach`/`reduce`/`sort` callbacks.
- The `end` keyword ends blocks. Indentation rules live in `src/parser/indent.ts`.

## 6. Update this file

When a conversation finishes work, update "Current state" and "Start here".
Keep this file under about 80 lines.
