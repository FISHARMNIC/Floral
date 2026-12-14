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

## Shared object fields set by the constructor (2026-12-14)

- `shared Box item` can be a class field without a value when every path through the constructor sets it, and a generic `shared T` field now takes a class `T`, whose objects are then shared ones (`cstPrinter.ts`, `DTypes.ts`, `walker.ts`). Tests: `tests/shared_object_field.bud`, `tests/shouldfail/shared_field_one_path.bud`, `generic_shared_class_*.bud`.
- Fixed: a `const` object field set on only some paths compiled and then crashed. It is now an error.
- A function value that returns an unshared object no longer passes where one returning a shared object is expected (`generator.ts`).

## Clearer errors for empty `shared` object fields (2026-12-14)

- The errors for a class object in a `shared` field with no value said "class objects cannot be shared", which is wrong, and named neither the field nor the class that declares it. Generic types in messages now read `Linked<Int>`, not `Linked<Daisy::Integer>` (`DTypes.ts`, `cstPrinter.ts`, `walker.ts`). Tests: `tests/shouldfail/generic_shared_class_*.bud`.

## `next()` on a list of channels (2026-12-14)

- `await channels.next()` gives the next message of whichever channel has one, `None` once all are closed and empty. It is a future like `receive()`, so `timeoutMs` works on it (`Spawn.hpp`, `DTypes.ts`, `walker.ts`). Test: `tests/select.bud`.

## Lock hints (2026-12-14)

- The editor marks each use of a shared value that takes a lock, as it does `ref` and `copy`. A shared number or `Bool` is atomic and gets none, and neither does anything inside `lock(...)` of that value. The generator records them where it writes the locking code (`generator.ts`, `walker.ts`, `extension.js`). Test: `tests/hints/lock_hints.bud`.

## Forward references (2026-12-13)

- **A function, type or class can be used above its declaration**, also functions that call each other and types that use each other (`order.ts`; `tests/forward_refs.bud`). A function that reads a global still has to come after it in use: the call cannot be above the `let`. Classes that call each other's methods are not supported.

## Compiler cleanup (2026-12-13)

- **Mistakes that reached clang or crashed the compiler are Floral errors now**: wrong operand and condition types, `await` of a plain value, `break`/`continue` outside a loop, printing a function, using a call that returns nothing, a type name or `None` where a value goes, two parameters, classes or types of one name, a declared type the value cannot be, a too large integer, `"x".constructor()` and friends (`walker.ts`, `rules.ts`; one `tests/shouldfail/` file each).
- **Arithmetic on a `Bool` and `return` at the top level are errors** (`true + true`, `true + 1`, `-true`). Both could build before; a top level `return 1` set the exit code.
- **A field named twice (in a type or a literal), a struct that needs itself to be made, and a second `type` alias of one name are errors.** All built before.
- **A call of a function held in a struct field is checked like any function value** (`callValue`, `walker.ts`). It did not check the number or types of arguments, and could pass an object only its class may use to another thread (`tests/shouldfail/field_call_held.bud`).
- **`bud --help` and `-h` print the usage** instead of crashing (`build.ts`).
- **Messages quote the source**, not the generated C++, and say `Int` rather than `Integer`. Syntax errors are one line and say when a word is reserved.
- **An error nothing catches** prints `error: ...` without the C++ library's `libc++abi: terminating` line.
- `@@@FAILS@@@` now takes the text the failure must print, and a clang error fails the test. `node dist/snapshot.js <folder>` records what the compiler makes of every test, `node dist/fuzz.js <folder>` hunts for programs that crash it or reach clang.
- Internal: `walker.ts` split into `rules.ts` and `safety.ts`, builtins moved to `builtins.ts`, built-in generic types are told apart by a tag. The generated C++ of the existing tests is unchanged.

## Overloading (2026-12-13)

- **Top level functions and class constructors can be overloaded** by parameter types (`pickOverload`, `walker.ts`; `tests/overload.bud`). A second `def` with the same name used to replace the first without saying so.
- `Widget` also takes a list of children; `HStack` and `VStack` pass theirs on to it (`lib/widget/widget.bud`).

## Unions (2026-12-13)

- **`A | B` types and `x is T`**, which narrows a local in that branch (`DTypes.union`, `visitIsExpr` in `walker.ts`, `cpp/runtime/types/Union.hpp`; `tests/union.bud`). Members are plain data only (numbers, `Bool`, `String`, structs of those), so a union is never shared and needs no lock or thread rules.
- `is` is now a keyword.
- A type may be wrapped in parentheses: `let (Int | Bool) flag = true`.

## `repeat(item of list)` (2026-12-13)

- Loops over a list's items (`visitForOfStatement`; `tests/for_of.bud`).
- The editor marks the item `ref` or `copy`, and hovering a narrowed variable shows the type it is narrowed to.

## Type aliases (2026-12-13)

- **`type Name = OtherType`**, exportable like any type (`visitTypeDef`; `tests/type_alias.bud`). A union that names another union takes in its members.

## More string and list methods (2026-12-13)

- **Strings:** `includes`, `startsWith`, `endsWith`, `lastIndexOf`, `trim`, `trimStart`, `trimEnd`, `toUpperCase`, `toLowerCase`, `replace`, `replaceAll`, `repeat`.
- **Lists:** `includes`, `indexOf`, `lastIndexOf`, `find`, `findIndex`, `some`, `every`, `at`, `slice`, `reverse`, `insert` (`tests/methods.bud`).
- `repeat` after a `.` is a method name, not the keyword.

## spawn without a call (2026-12-13)

- **Builtins work as values**, as in `jobs.forEach(print)`, which used to fail in the C++ compiler (`visitIdentifier` in `walker.ts`; `tests/builtin_value.bud`).

- **`spawn f` is a function that spawns `f`** and returns the handler, so `await jobs.map(spawn work)` works (`spawner` in `walker.ts`; `tests/spawner.bud`). On its own line it is an error, since it would start nothing.

## Speedups (branch `speedup`, 2026-12-12 to 2026-12-13)

No language changes. About 5x faster on a typical benchmark, far more where the old code did needless work. A 100x or 1000x gain across the board is not possible: `calls`, `spawn` and `messages` are within 1.2 to 1.6x of the same work written by hand in C++, and `mandelbrot` matches it.

### Fixes

- **Reading `list[i]` of a shared list copied the whole list** to get one item. It now copies that item (`_SharedData::at`, `Shared.hpp`, `generator.ts`).
- **`s = s + x` on a local String built a new string each time**, quadratic in a loop. It now appends in place (`concat` in `walker.ts`, `Statements.assignment` in `generator.ts`).
- **Every `spawn` scanned all earlier child threads.** The list is now pruned only when it has doubled. A finished child with children of its own stays, so a cancel still reaches them (`addChild`, `Channel.hpp`).
- **`x = x + n` / `x - n` on a shared `Int` was a compare-and-swap retry loop.** With `n` a literal or plain local it is one atomic add (`add` in `Shared.hpp`, `step` in `walker.ts`).
- **Copying a list of numbers or strings went item by item.** It is now one vector copy (`_isFlat`, `Local.hpp`).
- **Every call stored the thread's channel again**, which was already current. It is passed by const reference and not stored (`Spawn.hpp`, `generator.ts`).
- **Each struct and `T?` was a `malloc` and a `free`.** Each thread now keeps up to 32 freed blocks per size and reuses them (`_Blocks`, `Local.hpp`, `Optional.hpp`). Off under `--sanitize`.
- **Threads writing reference counts in one cache line ran 3x slower** with the reuse above, so a thread's first 64 blocks of each size get a whole line (128 bytes).
- Programs build with `-O3`, plus `-flto` on macOS (not tried elsewhere). An `-O` in `--cflags` still wins (`build.ts`).

### Timings

Best of 3 on an M-series Mac, `npm run bench`, old compiler to new:

| benchmark | before | after |
|---|---|---|
| shared_read | 697 ms | 7 ms |
| append | 214 ms | 3 ms |
| counter | 2178 ms | 230 ms |
| shared | 424 ms | 56 ms |
| lists | 1420 ms | 235 ms |
| copies | 854 ms | 170 ms |
| spawn | 1823 ms | 377 ms |
| calls | 1143 ms | 239 ms |
| chain | 638 ms | 171 ms |
| structs | 1074 ms | 280 ms |
| particles | 1420 ms | 430 ms |
| strings | 272 ms | 125 ms |
| messages | 519 ms | 500 ms |

At larger sizes: 1M string appends 21 s -> under 10 ms, 100k reads of a 100k item shared list 6.9 s -> under 10 ms, 100k spawns 10 s -> 1.2 s.

`mandelbrot` is not in the table: it first zoomed into a corner where every pixel escaped at once, so it did almost no maths. It now zooms into seahorse valley (330 ms -> 280 ms), and older times for it in `bench.log` are not comparable.

### Tests and benchmarks

- 11 new benchmarks in `tests/bench/`, among them a headless Mandelbrot.
- Tests: `speedup_paths.bud`, `block_reuse.bud`. The test runner always sanitizes, so it does not exercise the block reuse. 80 related test programs were also run without it and matched their expected output. The full suite was not run.

### Not fixed

- Freeing a very long linked list (300,000 nodes) overflows the stack and segfaults at exit, as before these changes.

## Unreleased

### Faster rebuilds (2026-12-13)

- The runtime is compiled once per set of flags and kept in the build cache: its headers precompiled and `util.cpp` as an object (`build.ts`). A rebuild after an edit took about 1.5 s here and takes about 0.6 s; a program with SDL, 2.65 s and 1.65 s. The first build after the runtime, `clang` or the flags change makes them.

### Spawn tree (2026-12-13)

- The VS Code extension has `Floral: Show Spawn Tree` (palette and editor title button): a tree from the top level code of what calls and spawns what, one more per class, spawns marked, sends and receives boxed and coloured by who is talking, an arrow box jumps to calls drawn elsewhere, `exposes` methods and the `toString` that printing runs included, drawn left to right, each function in a box with its collapsible source coloured by the active theme, Collapse all and Expand all, zoom (opens collapsed, fitted to the panel's height, at least 80%), click a `def` in the code or a name in the tree to show only what it reaches, animated, click to jump, pinned on the right and following the file on the left (`vscode-floral-highlight/spawntree.js`, test in `test.js`).
- Fixed in the VS Code extension: if the compiler command could not be started, the next check could signal the whole extension host process group.
- New `bud <file> --graph` prints the calls, spawns and functions passed as values, with their lines, as JSON (`walker.ts`, `build.ts`). Its own flag, so `--check` output is unchanged.

### Held-object rule gaps (2026-12-13)

- A field object assigned to a local further down a loop could still be returned (a real race). Locals are now checked again once everything is read (`walker.ts`). Tests: `shouldfail/handout_loop.bud`, `handout_loop_chain.bud`.
- `items.forEach(f)` and the other list methods given a function value could pass a field's objects out. A `def` is checked like a call, any other function value is refused. Tests: `shouldfail/handout_for_each.bud`, `handout_for_each_def.bud`.

### Cheaper shared objects (2026-12-13)

- **No locks while the program has one thread** (`Channel.hpp`, `Shared.hpp`): object locks and shared-value reads and plain writes are skipped until the first `spawn`, where running methods take their locks. Programs using C++ (`cppInclude`, `cppCall`, `cppFunction`, `cppFlags`, `declare` outside `Daisy::`) lock from the start. Test: `lock_at_first_spawn.bud`.
- **`Node?` of a class object is the object's pointer**, no box around it (`Optional.hpp`).
- Measured, one thread: shared method call 10 to 1.2 ns, shared list step 36 to 8 ns. No change with several threads.

### Todo cleanup (2026-12-13)

- **Functions named like libc ones** (`def exp()`) build (`walker.ts`). Test: `libc_names.bud`.
- **`list.map(myFunction)`** failed in the C++ build: the function's value accepted `(item, index)`. Same test.
- **`\${` is a literal `${`** (`cstPrinter.ts`, `generator.ts`). Same test.
- **`const` hole**: a method changing what another of its methods returns now counts as changing the object. Test: `shouldfail/const_method_return.bud`.
- **Errors for changing a `const` method result** no longer show generated C++.
- **`--watch`** also watches imported files in other folders (`watch.ts`). docs/ regenerated.
- **`a + b` joins lists** (`listconcat` / `listappend` in `Local.hpp`, `walker.ts`). `a = a + b` appends in place when nothing else refers to `a`; joins of temporaries move. Tests: `list_join.bud`, `shouldfail/list_plus_item.bud`, `bench/join.bud`.
- **Class objects print their fields** unless they have `toString()`; lists holding functions print `<opaque>` instead of failing to build, and `list.join()` no longer prints object addresses. **Breaking:** was `<Name>`. Test: `print_object.bud`.
- **HStack / VStack** with no children, and a zero width Slider, no longer divide by zero. Test: `widget_empty_stack.bud`.
- **Errors in a thrown away spawn** (`spawn f()` as a statement) are printed at once; the normal path is unchanged (`Spawn.hpp`). Test: `spawn_error_unheld.bud`.
- **Cancel** kills a running `exec()` / `web.fetch` command and its process group (`util.cpp`); Ctrl-C and SIGTERM are passed on to those groups. In a spawned thread a command no longer reads from the terminal. A thread cancelled while waiting for an object's lock does not run the method. Test: `lock_object.bud`.
- **`lock(obj):`** holds a shared object's lock over several calls. Same test.
- **Shared object hole closed:** a method of a non-`local` class may not hand out an object held in a plain `let` field (return, store, argument to something that keeps it, spawn, send, escaping lambda) (`walker.ts`). Declare the field `shared`. **Breaking.** Tests: `handout_allowed.bud`, `shouldfail/handout_*.bud`.
- **`Channel<T>`**: `send`, `await receive() -> T?`, `close` (`Spawn.hpp`, `Timing.hpp`, `DTypes.ts`, `walker.ts`). Tests: `channel.bud`, `shouldfail/channel_*.bud`.
- **`copy(obj)`** copies a class object with its nested objects and shared values (`_daisyClone`). Test: `copy_object.bud`.
- **`cancelWhen(handle, condition)`**. Tests: `cancel_when.bud`, `shouldfail/cancel_when_condition.bud`.
- **Read-then-write warning** also sees a local carried into the next loop pass. Test: `loop_step_warning.bud`.
- **`if (const n = x):` / `while (const n = x):`** bind a read only name, as a `const` declaration does. Tests: `if_const.bud`, `shouldfail/if_const_change.bud`.
- **`{text, time}`** is `{text: text, time: time}`. **`list.parallelMap(fn)`**. Tests: `parallel_map.bud`, `shouldfail/parallel_map_unshared.bud`.

### `this` can be shared, methods of `const` objects return `const` (2026-12-12)

- Inside a method `this` can go where a shared object is expected (`f(this)` with a `shared` parameter, `shared me = this`). The object locks from then on, and methods already running on it take the lock at that moment. It counts as changing the object, so it is not allowed on a `const` one. Files: `walker.ts`, `generator.ts`, `Channel.hpp`, `Optional.hpp`. Tests: `this_shared.bud`, `shouldfail/this_shared_const.bud`.
- Fixed: `shared me = this` (or `shared x = field`) in a method changed a `const` object, and left methods already running on it unlocked.
- **Breaking:** what a method of a `const` object returns is `const` when it holds objects, also a new object from a factory method. Test: `shouldfail/const_method_returns_part.bud`.
- **Lib:** `W.Button`'s `onClick` gets a `shared Button` again, and the first button in `examples/widget.bud` changes its own text.

### Thread safety holes closed, the unshared field warning removed (2026-12-12)

- Fixed: a `shared T` / `shared T?` object parameter takes a shared object or None and keeps the object, not the caller's variable (`examples/linked.bud` segfaulted). A new object (`Node()`) may go straight into a shared parameter or list of shared objects. Files: `cstPrinter.ts`, `generator.ts`. Test: `shared_object_params.bud`.
- **Breaking:** a `const` object cannot be put in a list, struct or field that can be changed, also not through a list, ternary or `valueOr`; objects read out of a `const` list, struct or object are `const`. `copy`/`shareCopy` of a list holding `const` objects is an error. Tests: `shouldfail/const_object_in_list.bud`, `shouldfail/const_list_element.bud`, `shouldfail/unshared_to_shared_optional.bud`.
- **Breaking:** lambda parameters need `const` or `shared` (lists and structs also allow `unsafe`), like function parameters. Test: `shouldfail/lambda_plain_object_param.bud`.
- A `let` that received a `const` object may be given another one (the object stays read-only), so a loop can walk a `const T?` chain. A `const` variable still cannot.
- A `local class` object needs no marker: a plain parameter may change it, a `const` one cannot be passed to it.
- **Breaking, lib:** widgets given to other widgets are shared objects, so `examples/widget.bud` declares its checkbox and slider with `shared`.
- The "method changes unshared field" warning is removed.

### Class object parameters must be `const` or `shared` (2026-12-12)

- **Breaking:** a class object parameter (also `T?`) must be marked `const` or `shared`, as lists and structs are. An override must mark its parameters as the base does. Files: `walker.ts`. Tests: `shouldfail/plain_object_param.bud`, `shouldfail/override_param_access.bud`.

### `onFinish` reports how the thread ended (2026-12-12)

- `handle.onFinish(fn)` now runs however the thread ends and passes `(Int status, T? result, String? error)`, or `(status, error)` for a thread with no result: 0 returned, 1 error, 2 cancelled by a timeout. Files: `Spawn.hpp`, `Channel.hpp`, `DTypes.ts`. Test: `on_finish.bud`.

### Thread safety holes, `?.`, default parameters, `onFinish`, renames (2026-12-12)

- **Breaking, renamed:** `sleep_ms` is `sleepMs`, `timeout` is `timeoutMs`.
- **Breaking:** `await` of a receive future gives `String?`. None means there is no parent, or the thread has finished with nothing left (was `"__DT_NO_SPAWN"` and a runtime error).
- **Breaking:** a spawned or shared-stored lambda may capture only `const`/`shared` objects. Returning a `const` object needs `-> const T`, a `shared` one `-> shared T`, and `let x = constObject` stays `const`. Inside a function or lambda an unshared global object, list or struct reads as `const`. An untyped parameter is `const` unless the argument is `shared`. Passing a `const` object to a parameter the function changes is an error.
- New: `f?.(args)`, `obj?.method(args)`; default values for typed `def` parameters; `handler.onFinish(fn)`; `spawn SomeClass().method()`; `shared b = shareCopy(x)`; `done()` on a handler with no thread is a runtime error.
- Fixed: a nested `def` failed in the C++ compiler, it is now a clear error.

### Shared objects, and thread safety rules as errors (2026-12-12)

- **`shared x = SomeClass()`** (and `shared T? x`) is allowed. Every method call on such an object holds the object's recursive lock; unshared objects only check a flag (`_ObjectGuard`, `Channel.hpp`). The lock is released in `sleep_ms`, `await`, `receive`, `Signal.wait`, `waitUntil`, `timeout`, `next`. A spawned method takes no lock and may only change shared fields. `shared Cls` parameters and `List<shared Cls>` only take shared objects. A `shared` object variable cannot be reassigned. `lib/pool.bud` is unchanged.
- **Breaking, now errors:** a function or lambda changing an unshared global (also through a changing method); passing an object that is not `const` or `shared` to another thread, also inside a list or struct, or as the receiver of `spawn`; a plain list or struct parameter (both "is a copy" and "never changed"); putting a shared list into a list. Updated `lib`-free call sites in `examples/widget.bud`, `examples/longer/mandlebrot` and tests.
- Not caught: a spawned stored lambda's captured objects, an object returned from a thread, an untyped (template) parameter that is copied, a method changing a global object through a local alias.

### `shareCopy(x)` and a warning for returning a plain field as shared (2026-12-12)

- **Warning** when a `-> shared` method returns a field that is not `shared`: the caller silently got a new shared copy (`visitReturnStatement`). A `shared` field is returned as before, without a warning.
- **`shareCopy(x)`** makes that copy explicitly: a new shared value with a deep copy of a number, String, Bool, list, struct or optional. Class objects are rejected. Files: `Scope.ts`, `callFunction` in `walker.ts`, `language.js`, Variables docs.

### `const` objects cannot be changed, `copy()` of an optional object (2026-12-12)

- **Breaking:** calling a method that changes the object on a `const` object is an error. No keyword: a method changes it if it writes a field (`shared` ones too), calls a changing method on itself or on a field, or a subclass override does (`changesObject` in `walker.ts`, checked at the end so declaration order does not matter). So `const t = Timer()` cannot `start()`. Changed to `let`: `examples/widget.bud`, `longer/particles`, `longer/water`, `tests/timer_lib.bud`. A `let` global used in a function may now get the unshared-global warning.
- **`copy(x)` on a `T?` holding a class object** is an error, as for `copy(object)`: it gave the same object.

### The whole test suite asks first (2026-12-11)

- `node dist/test.js` with no filter asks for "yes" at the terminal and exits otherwise. The answer is read from `/dev/tty`, not stdin, so a pipe cannot answer, and with no terminal it stops (`src/test.ts`). `node dist/test.js <text>` is unchanged.

### `<timer>` library (2026-12-11)

- **`import <timer> as T`**: `T.Timer()` is an object with a shared `started` field, so one `const` timer is read and restarted by any thread without a race (`lib/timer/timer.bud`, the clock is `Daisy::Timing::now_ms` in the runtime, no C++ file in the library). It starts when it is made; `start()` restarts it, `elapsed()` gives milliseconds. Test: `timer_lib.bud`. `examples/watchdog.bud` uses it.
- **The builtin `Timer` is removed** (breaking): `let Timer t`, `Timer()` without an import, `Daisy::Timer`, its docs and editor entries. Use `import Timer from <timer>` (or `import <timer> as T`). `Timer()` now starts the clock when made, so the `start()` call after it is not needed, and there is no "elapsed before start" error. A Timer is shared by reference, not copied per thread. Updated: `tests/timer_lib*.bud` (replace `timer.bud` and `shouldfail/const_timer_start.bud`), `examples/watchdog.bud`, `examples/longer/{mandlebrot,particles,water}`, `Timer.md`.

### Import names directly (2026-12-11)

- **`import Pair, Counter, twice, limit from "file"`** (or `from <lib>`) brings names in without the `m.` prefix: types, classes, functions and variables. The module still gets a hidden alias (`fromAlias`), so `import "file" as m` for the same file keeps working. `from` is an ordinary identifier, not a keyword. Files: `chevrotainParser.ts` (`importStatement`), `index.ts` (`loadImports`), `cstPrinter.ts` (types are registered under the bare name), `walker.ts` (`visitImportStatement` marks functions and variables). A missing export, a name already in use, or `from` together with `as` is an error. Tests: `import_names.bud`, `shouldfail/import_names_*.bud`.
- Editor: not done. Completion and hover do not know the bare names yet (`parseSymbols` has no way to load the other file).

### Runtime batch: cancel cascade, finished receive, index bounds (2026-12-11)

- **`timeout()` cancels the thread's children too** (`_Channel::kids`, `addChild`, `Channel.hpp`/`Spawn.hpp`): a child waiting on its parent used to hang the exit. A thread spawned by an already cancelled one is cancelled at once. Test: `timeout_cascade.bud` (hung before).
- **`await child.receive()` on a finished thread with nothing left** throws a catchable error (with `timeout(...)` it gives `fail`), instead of waiting forever (`_markEnded`). A loop like `while(!child.done() || child.pending())` that blocks in `receive()` just before the child ends now fails instead of hanging. Test: `receive_finished.bud`.
- **List indexing is bounds checked**: `list[i]` is `Daisy::at(list, i)`, reads and writes, also on shared lists. An out of range index (negative too) is a catchable error. Test: `index_bounds.bud`.
- Not done: errors from a spawn that is never awaited still vanish (needs a decision: log at exit, or rethrow).

### Todo batch 1: clearer errors and literal typing (2026-12-11)

- **`"n = " + n`** (String plus a number) is a Floral error suggesting `"${x}"` or `toString()`, not a C++ error (`checkStringPlusNumber`). Test: `shouldfail/string_plus_int.bud`.
- **`shared const`** is an error (`shouldfail/shared_const.bud`). `shared e = <shared value>` now says to spell out the type (`shouldfail/shared_alias_of_shared.bud`).
- **`Timer.start()` mutates**: `const t = Timer(); t.start()` is rejected, builtin class methods now go through the const check (`shouldfail/const_timer_start.bud`). `examples/watchdog.bud` uses `let timer`.
- **A top level variable named like a libc function** (`log`, `time`, `exp`, ...) built to `redefinition of 'log'`. The main file's globals now get a `_DaisyVar` C++ name (`LIBC_NAMES`; modules are namespaced already). Top level *functions* with such names are still not fixed. Test: `libc_global_names.bud`.
- **`list.length` for `list.length()`** says it is a method (`shouldfail/method_as_property.bud`).
- **A list literal takes its item type from where it is stored**: `State{keys: []}` and `List<Byte> px = [1, 2, 3]` now build (`visitExpected`). Test: `literal_from_type.bud`.
- **A struct literal must give every field** unless it is `T?` or a `Signal`: it was left zeroed (a null pointer for structs). Found two real cases in `lib/widget` (`padding`), now `NO_PADDING`. Test: `shouldfail/struct_missing_field.bud`.
- **Warning** when a shared list or struct is put or pushed in a list, since it is copied.
- Not changed: the formatter already runs only for `--generate`; struct names are already coloured by the syntax rule for mixed-case capitals.

### Extra closing bracket is reported where it is (2026-12-10)

- **A stray `)`, `]` or `}` gave `Unexpected indentation` lines later**: it threw off the bracket count that finds where statements start. It is now an error on its own line (`addEnds` in `src/parser/indent.ts`). Test: `shouldfail/unmatched_bracket.bud`.

### `push` checks every item type (2026-12-10)

- **A String pushed into a list of structs (or a wrong list into a list of lists) passed `--check` and failed in the C++ build** (`no matching function for call to 'listpush'`). The item check only covered numbers, strings, objects and optionals. Everything but number-to-number now has to match the item type (`checkItem` in `src/compiler/walker.ts`). Test: `shouldfail/push_wrong_struct.bud`.

### `Timer.finish()` is now `elapsed()` (2026-12-10)

- **Breaking:** `t.finish()` is renamed to `t.elapsed()`, with no alias: it never stopped the timer, each call gives the milliseconds since `start()`. Files: `cpp/runtime/util/methods.hpp`, `src/compiler/DTypes.ts`, the editor, Timer docs, examples. Test: `timer.bud`.

### Language: named arguments with `:`, `void`, shorter lambdas, assignments as values (2026-12-08)

- **Named arguments are written `f(size: 2)`**, not `f(size = 2)`: `=` in an argument is now an assignment, which gives the new value. The parser has an `argument` rule and a `NamedArg` node, so a named argument is no longer mistaken for an assignment to that name. Files: `src/parser/*`, `src/compiler/walker.ts`, every test that named arguments. Tests: `named_args.bud`.
- **`void expr`** runs `expr` and gives None, e.g. `lambda(): void spawn work()`. `void` is a keyword only before a name, `spawn` or `await`, so it stays usable as a variable name. Test: `void_expr.bud`.
- **A lambda may leave off trailing parameters** of the `Function` type it is passed as: its C++ ends in `auto...`. Test: `lambda_fewer_params.bud`, `shouldfail/lambda_too_many_params.bud`.
- **An assignment gives the new value**: `"${counter += 1}"` failed to build. The assignment code ended in `;`, and a shared variable's `modify()` returned nothing; it now returns the new value (`cpp/runtime/types/Shared.hpp`). Test: `assignment_in_expression.bud`.
- Editor: `name:` completions for the parameters of the call the cursor is in, shown on `(` and `,`; signature help highlights a named parameter; `void` is a keyword.

### Tests moved to `tests/` (2026-12-08)

- **`examples/tests` is now `tests/`** at the repo root, so `examples/` holds only programs that show the language. Same subfolders (`shouldfail`, `memory`, `hints`, `bench`). Updated: `src/test.ts` (names and the filter are now `tests/...` or `examples/...`), `src/bench.ts`, `.githooks/pre-commit`, `vscode-floral-highlight/test.js`, `PICKUP.md`, `todos`. Older entries below still say `examples/tests`.

### `lib/widget`: interaction, padding, ported widgets (2026-12-08)

- **`widget.window()` and `widget.frame()` on a spawned thread** crashed inside macOS (`nextEventMatchingMask should only be called from the Main Thread`). They now stop with a message saying to keep the loop on the main thread and spawn the other work (`guiOnMainThread` in `lib/widget/gui.cpp`).
- **`lib/gui` is removed** (`gui.bud`, `gui.cpp`), with its example `examples/longer/gui` and the unused copy `lib/widget/gui.bud`. `<widget>` replaces it; its font lives on in `lib/widget/gui.cpp`.

- **Widgets draw inside their padding** and hit-test the same area. Each widget's padding is its own, set when it is made; `render` takes only position and size from the parent.
- **`interact()`**, called once a frame after `frame()`, passes down the tree; interactive widgets redraw only themselves when their look changes. A widget clears its area with the background before drawing (the canvas keeps old pixels), draws itself before its children, and children redraw with their parent.
- **Ported from `lib/gui`'s immediate-mode widgets:** `Label` (`setText`), `Panel`, `Checkbox` (`isOn`, `onChange`), `Slider` (`getValue`, `onChange`), `Progress` (`setFraction`); `Button` gets hover and press colors and `onClick`. `examples/widget.bud` shows them all.

### `push` checks object and optional items (2026-12-08)

- **`children.push(newChild)` with `newChild` a `Widget?` failed in the C++ build** (`no matching function for call to 'listpush'`). The item check only covered lists of numbers and strings. It now also rejects a wrong object going into a list of objects and a `T?` going where a `T` is, and says to unwrap it (`checkItem` in `src/compiler/walker.ts`). Test: `shouldfail/push_optional_object.bud`.

### Compiler crash on a lambda taking its own class (2026-12-08)

- **`Converting circular structure to JSON`** when a constructor (or a method with the read-then-write or `while(true)` checks) held a lambda whose parameter is a class, as in `ch.forEach(lambda(Widget child): ...)` inside `Widget`. Those checks searched the AST as JSON text, and a class type refers back to itself through its methods. They now walk the AST, visiting each object once (`containsNode` in `src/compiler/walker.ts`, used by `assigns`, `alwaysReturns` and the constructor's const and `super` checks). Test: `class_self_lambda.bud`.

### `lib/widget` opens a window and draws (2026-12-08)

- **`<widget>` had no drawing code**: `state.bud` declared `cpp_gui_text` but nothing defined it, so programs failed in the C++ build. `lib/widget/gui.cpp` is `lib/gui/gui.cpp` (the pixel font) plus a canvas: the widgets draw only when they change, so they draw into a texture that keeps its pixels, and each frame copies it to the window. `state.bud` includes it and has `window`, `frame` (shows the canvas, reads mouse and keys, never clears) and `stop`; `widget.bud` exports the same three. `examples/widget.bud` opens the window first and loops on `widget.frame()`. The widget classes are unchanged.

### `return this`, lists of child classes, struct field order (2026-12-08)

- **`this` alone is the object inside a method**, so a method can `return this` and calls chain (`selfValue` in `src/compiler/walker.ts`). It was an error before. It is still an error outside a method (a field initializer runs before the object exists) and in generic classes. `shouldfail/this_bare.bud` now tests the field initializer.
- **`[Button(...), Button(...)]` goes where a `List<Widget>` is expected**, and `[Dog(...), Cat(...)]` is a `List<Animal>`: a list literal of objects is built as the expected class, or the nearest parent all its items share (`Widen` in `src/generator/generator.ts`, `sharedParent` and `visitListLiteral` in `walker.ts`). Also fixes `let List<Animal> zoo = [Dog(...), Cat(...)]` being built as the first item's class.
- **Struct literals with fields out of declaration order gave a C++ warning** (`WidgetInfo{width: ..., height: ..., x: 0, y: 0}`). The fields are now written in declaration order (`instanceStruct` in `generator.ts`). Known change: their values are now evaluated in that order, not as written.
- **`--check` errors and warnings use source type names** (`widget.Widget`, not `bud_widget_1::Widget`), as its types already did.
- Tests: `class_extends.bud`, `struct_equality.bud`. Docs: Classes. `lib/widget/widget.bud`: `appendMultiple` returns the widget.

### `bud --check` types use source names (2026-12-08)

- **`view.` listed nothing for `let view = widget.Widget()`.** `--check` reported the type as `bud_widget_1::Widget`, the module's C++ namespace, which replaced the editor's own `widget.Widget` and matched no class. Types are now written as the file writes them: `widget.Widget` where the file imports the module as `widget`, `Widget` inside the module itself (`sourceType` in `src/build.ts`, `session.aliases` filled in `loadImports` in `src/parser/index.ts`). Test: `vscode-floral-highlight/test.js` runs `--check` on `namespace_types.bud`.

### Extension: struct literal fields (2026-12-08)

- **`Name{` completes the struct's fields** that are not given yet, also for `m.Name{` from an imported module and across wrapped lines, and nothing after `field:` (`structCompletions` in `vscode-floral-highlight/language.js`, tests in `test.js`). Typing `{` opens the list.
- **A constructor call (`Widget()`, `widget.Widget()`) is colored as a type**, not a function (last `types` rule in `syntaxes/daisy.tmLanguage.json`). ALL_CAPS names stay constants. Test in `test.js`.

### `exposes(length: ...)` (2026-12-08)

- **`length` can be exposed** on a `List` or `String` field (`exposedMethods` in `src/parser/cstPrinter.ts`), as `-> Int`, under the field's lock when it is shared. It is a read, so it is allowed on const fields and gives no race warning on a plain one (`visitField` in `walker.ts`). Test: `exposes.bud`. Docs: Classes. Extension: completes the exposed method.
- **The `exposes` operations live in one table, `EXPOSE_OPS` in `src/parser/cstPrinter.ts`.** It gives the types each operation fits, whether it only reads, its signature and doc. The compiler's checks and error (which now lists the operations the field allows) and the race warning in `walker.ts` use it. `gen-methods.js` copies it into `methods.json`. The editor builds exposed methods' signatures from it and completes the allowed operations inside `exposes(` (`exposeCompletions` in `language.js`, tests in `test.js`). A new operation needs no editor change.

### Private methods inside the class (2026-12-08)

- **`child.__redraw()` inside `Widget` was refused as private.** A `__` method could only be called as `__redraw()` on the object itself. It can now be called on any object of the class, its parents or its children, from inside that class (`inClassFamily` in `src/compiler/walker.ts`). Test: `class_extends.bud`. Docs: Classes.

### `compareSet` and `setIfChanged` on shared values (2026-12-08)

- **`x.setIfChanged(new) -> Bool`** sets a shared value only if it differs from `new`, in one step (lock-free numbers use `exchange`). This covers the common check-then-set with one lock and no copy of the old value.
- **`x.compareSet(expected, new) -> Bool`** sets a shared variable or field only if it equals `expected`, in one step, so a check-then-set needs no `lock(x):` (from `todos`, for `lib/gui2/widget.bud`). `_SharedData::compareSet` in `cpp/runtime/types/Shared.hpp` uses `compare_exchange_strong` on the lock-free numbers, and lock, `==`, assign on everything else. Compiled by `compareSet` in `src/compiler/walker.ts`. Extension: offered after `x.` on a shared variable, field or parameter (`shared` is now kept on symbols in `language.js`). It is an error on a value that is not shared, inside `lock(x):`, or on a type holding a function. Tests: `compare_set.bud` (8 threads adding 8000 times through a CAS loop, and 8 threads resizing a widget give one render), `shouldfail/compare_set_not_shared.bud`. Docs: Threading.

### `super.method()` (2026-12-08)

- **`super.m(...)` calls the parent's version of a method** (`superMethod`, `callObjectMethod` in `src/compiler/walker.ts`), generated as `self->Parent::m(...)` on the object's `shared_ptr`, so `spawn super.m()` works and keeps the object alive while the thread runs (`resolveCallTarget`). It works for a method the child overrides and for one the parent itself inherited. A variable named `super` still wins. Tests: `class_extends.bud`, `shouldfail/class_super_no_parent.bud`. Docs: Classes. Extension: highlights `super.` and completes the parent's methods after it.

### `==` on structs (2026-12-08)

- **`a == b` on two structs failed in the C++ compiler.** The type check allowed it, but structs had no `operator==`. Each struct now gets a defaulted one (`Generator.Types.createStruct`), and `_Local` and `Optional` compare by value (`cpp/runtime/types/Local.hpp`, `Optional.hpp`), so nested structs, lists of structs and `T?` fields compare by their contents. Class fields compare by identity. A struct holding a `Function` gives a Floral error (`checkComparable`, `holdsFunction` in `src/compiler/walker.ts`). Tests: `struct_equality.bud`, `shouldfail/struct_equality_function.bud`. Docs: Structs.

### Extension: `valueOr` on optionals (2026-12-08)

- **`x.` on a `T?` offered `T`'s methods, and not `valueOr`.** The editor dropped the `?` from the type. It now offers `valueOr(T fallback) -> T`, and `x!.` offers the value's own methods (`typeMembers`, `members` in `vscode-floral-highlight/language.js`, test in `test.js`). The compiler already had `valueOr` for every `T?` (`DTypes.ts`, `Optional.hpp`).

### Class inheritance (2026-12-08)

- **`class Dog extends Animal`** (parser `classDef`, `CSTPrinter.parentOf`, `walker.visitClassDef`, `Generator.Types.createClass`, `isSubclass` in `src/generator/generator.ts`). The child gets the parent's fields and methods and may override a method with the same signature. Methods of a class with a parent or children are `virtual`, so a call through an `Animal` finds the override. A child's constructor must call `super(...)` when the parent has one. Without its own constructor, a child is built with the parent's. A `Dog` goes where an `Animal` is expected, but a `List<Dog>` does not go where a `List<Animal>` is. A child's methods get `this` as itself through `static_pointer_cast`, because `shared_from_this` gives the root class. Limits: single inheritance, the parent must be declared above in the same file, no generic classes, no downcasts. Local and non-local classes do not mix. Tests: `class_extends.bud`, `shouldfail/class_extends_*.bud`. Docs: Classes. Extension: highlights `extends` and `super(`, and completes inherited fields and methods after `dog.` and by name inside the child (`parseSymbols` in `vscode-floral-highlight/language.js` copies the parent's members into the child class).

### `timeout` stops loops that do only local work (2026-12-07)

- **A cancelled thread whose loop touched only local values ran to the end.** Cancellation was checked only at runtime operations (function entry, print, shared values, waits), and list or string methods on local values are none of those. Every `while`, `while(let ...)` and `repeat` now checks every 1024 passes (`Generator.Statements.loop` in `src/generator/generator.ts`), using a counter in a local variable: checking each pass through the `thread_local` channel cost 16% on the particles benchmark. Also fixes `while(true): x = x + 1` in a thread crashing with SIGTRAP: a C++ loop with no side effects is undefined behavior, and the check is one.
- **`sleep_ms` wakes on cancel** (`cpp/runtime/threading/Timing.hpp`): it waits on a condition variable registered with `_CancelWake`, then stops the thread, or just returns once the thread has read `thread.cancelled`, so its cleanup still runs.
- Test: `examples/tests/timeout_local_loop.bud`. Docs: Threading.
- **Build cache: source files passed in `--cflags` are hashed** (`src/build.ts`). Changing an Objective-C++ `.mm` given there reused the old binary.
- **A `.bconfig` script can be a list of lines**, joined with spaces (`readScripts` in `vscode-floral-highlight/extension.js`), so long commands stay readable. `--metal -o` creates the output folder.
- **`declare type Name = {fields} = "CppName"`** (parser `declareStatement`, `cstPrinter.visitDeclareStatement`, `walker.visitTypeDef`, `Generator.Types.declareStruct` and `instanceStruct`, `metal.ts`): a struct C++ defines, with fields Floral type checks, compiled as a plain value (no `_Local` heap handle) and copied on assignment. Registered at parse time, so it must come before its uses. `--metal` maps it to the same name, puts a module's `cppInclude`s before its namespace, and calls a module's own functions by their full name (so Metal's `dot`, `length`... found through `float3` are not ambiguous). `examples/longer/water` uses it for `Vec` (`Vec3` on the CPU, `float3` on the GPU) and `Hit`. Test: `examples/tests/declare_type.bud`. Docs: Control.
- **`bud --metal`: shaders written in Floral** (`src/generator/metal.ts`, flag in `src/build.ts`). A file of GPU functions is type checked as usual, then printed as Metal Shading Language: structs, functions, control flow, `math.*`, imported modules as namespaces (their constants too, `h.width`), `declare def` by its Metal name, `cppInclude` pasted in place. Lists, strings, classes, lambdas, optionals, threads and shared values are refused. Tests: `examples/tests/metal_emit.bud` and `shouldfail/metal_list.bud`, through a new `@@@METAL@@@` mode in `src/test.ts`. Docs: Control. `cppInclude` of a `.metal` file is only pasted by `--metal`, and other files only by the C++ build (`walker.ts`, `metal.ts`), so a shader file can also run on the CPU.
- **New example `examples/longer/water`: poolrooms**, a first-person walk through a long tiled hallway of shallow water, with sunlight through arched windows, nearly all in Floral. `main.bud` holds the wave simulation (16 workers on a 128 x 1024 grid), walking (WASD and mouse look), the wake you push, and drips; the waves take 90 steps a second whatever the frame rate. `shaders.bud` is a small ray tracer: vaulted hall, windows and alcoves recessed into thick walls (the sun has to pass both faces of a window, and the mouth of an alcove), glazed tiles (each a slightly tilted mirror with rounded edges, reflecting the windows), refraction and reflection off the water, caustics, sun let through by the windows, and beams marched through the air; `--metal` turns it into `generated/water.metal`. `hall.bud` (the hall's measurements) and `vec.bud` (vector math) are used by both. Left in `glue/`: `gpu.mm` (window, meshes, a height texture, passes, draws, built through `--cflags`), `funcs.cpp` (SDL input, relative mouse, held keys) and the shader entry points. `sound.bud` makes all the sound in Floral, sample by sample, queued through SDL each frame: drips as ringing bubbles placed left/right and by distance, splashes, a splosh at every stride (low falling gloops and a bubble or two), a low hum, and a Freeverb-style reverb ringing about 3 s like a big tiled room. About 110 FPS on an M-series Mac. macOS only. `cpu_only/` runs the same `shaders.bud` as ordinary C++ on 16 worker threads (no caustics), for comparison; it was very slow because every `Vec` was a heap allocation; `Vec` and `Hit` are now `declare type`s.
- **`import <name> as x`** imports a library installed with bud: `name.bud` or `name/name.bud` in `lib/` at the package root (`LIB_DIR`, `resolveLib` in `src/parser/index.ts`; `npm install -g` ships it, there is no `files` list). A `.bconfig` can add folders searched first with `"libs"` (the nearest one that has it, from the main file up). Parser `importStatement`, `session.mainFile`. The SDL examples use `import <sdl> as sdl`. Tests: `examples/tests/lib_import.bud` (imports `<pool>`) and `shouldfail/lib_missing.bud`. Docs: Modules. Extension: completions, hover and go to definition follow `<name>` the same way (`libPath` in `extension.js`, which finds lib/ through the `bud` on PATH), and `<name>` is coloured as a path.
- **`cppFlags(...)` and `cppFlagsFrom(program, args...)`**: a file (usually a library) names the C++ build flags it needs, so the program needs no `--cflags` for them. `cppFlags` passes flags as written, with `./` and `../` paths made relative to the .bud file; `cppFlagsFrom` runs the program at build time (`spawnSync`, no shell, never for `--check`) and uses its output, and a failure stops the build. Collected by the walker (`cppFlags`, `cppFlagCommands`, merged from imports like `localIncludes`), run and added before `--cflags` in `src/build.ts`; source files among them are hashed for the build cache. `--metal` skips them. `lib/sdl` uses `cppFlagsFrom("sdl2-config", "--cflags", "--libs")` and water's `lib.bud` names `glue/gpu.mm` and the Metal frameworks, so the example `run.bconfig` files now carry only `-O3` and friends. Tests: `examples/tests/cpp_flags.bud`, `shouldfail/cpp_flags_from_fails.bud`. Docs: Modules. Extension: highlighted as built-ins.
- **Library sources live in `lib/`, installed with bud, apart from the examples**: `lib/pool.bud` (was `lib/Pool.bud`, import it as `<pool>`) and `lib/sdl`. `examples/libs/` keeps only examples of the built-in libraries. The `examples/longer/pool` example was removed.
- **New library `lib/gui`** (`import <gui> as gui`): a small immediate-mode GUI on `<sdl>`. `while(gui.frame()):` shows the last frame, reads input and clears; `label`, `panel`, `button`, `checkbox`, `slider`, `progress`, `text`, `box`, `keyPressed`, `textWidth`. Text uses a built-in 5x7 pixel font (`gui.cpp`, capitals, digits, punctuation; lowercase is drawn as capitals). State is one `unsafe` struct, so importing it gives no thread warnings; main thread only. Example: `examples/longer/gui`. Checked headless (`SDL_VIDEODRIVER=dummy`) with scripted clicks on a button and a checkbox; slider dragging was not scripted (SDL cannot fake a held button).
- **`cpp("...")` as a statement inside a function or block ran in the wrong place**: it was added to the top-level code instead of where it was written, so a `cpp(...)` in a function body or an `if` ran once at startup (`visitFunctionCall` in `src/compiler/walker.ts`). It is now emitted in place; top-level `cpp(...)` still goes with the file's declarations. Test: `examples/tests/cpp_in_block.bud`.
- **`lib/sdl` filled out for general use**: all event kinds, window events, mouse buttons, keys (letters, digits, F1-F12, arrows, editing keys, modifiers, punctuation) as both `SDLK_` and `SDL_SCANCODE_`, `KMOD_` modifiers (207 constants). New: `point`, `rect`, `fillRect`; `setTitle`, `windowWidth/Height`, `resizable`, `fullscreen`, `showCursor`; of the current event `keyCode`, `keyName`, `keyMod`, `keyRepeat`, `text`, `mouseButton`, `clicks`, `eventX/Y`, `windowEvent`, `eventWidth/Height`, `droppedFile`; `modHeld`. Floral has no `&`, so modifiers are asked about with `keyMod(sdl.KMOD_SHIFT)`, not masked. `stop()` closes the audio device. Checked by compiling a program that uses every declaration and a headless run (`SDL_VIDEODRIVER=dummy`); not in the suite, which does not assume SDL.
- **The SDL examples share one library, `lib/sdl`** (`sdl.bud`, `sdl.cpp`): window with an optional pixel texture, lines, events, `key()`, mouse, held keys, relative mouse, hints and sound. Each example had its own `lib.bud` and `funcs.cpp` with the same code under different names; those are gone (water keeps only its GPU glue, now `glue/gpu.hpp`, and `cpu_only` its screenshot). SDL's flags come from `sdl2-config` (see `cppFlagsFrom`) instead of a fixed Homebrew Cellar path in each `run.bconfig`. The renderers no longer ask for `SDL_RENDERER_ACCELERATED` (SDL still picks the GPU first).
- **No "mark it 'const'" warning for `cppType` parameters**: C++ types are passed by reference, so they are never copied (`isPlainParam` in `src/compiler/walker.ts`). `const` in front of `cppType(...)` is still dropped by the parser.
- **`filter()` on a shared list, with a method chained on it, failed to compile in C++** (`done.filter(...).length()`). `filter` gave back the list's own type, shared flag included, so the chained call was generated as a shared access on what is a local list. It now gives `List<item type>`, like `map` (`src/compiler/DTypes.ts`). Test: `examples/tests/shared_filter_chain.bud`.

### String padding, `Timer()`, editor methods from the compiler, examples tidied (2026-12-07)

- **`padStart(length, fill?)` and `padEnd(length, fill?)` on strings**, like JS: `fill` defaults to a space and is repeated, then cut, to fit (`strpadstart`/`strpadend` in `cpp/runtime/util.cpp`). Lengths count bytes, like `length()`. Test: `examples/tests/string_methods.bud`. Docs: Strings.
- **`let t = Timer()` works.** `Timer` was only a type, so the call found no function. A `Timer` built-in in `src/compiler/Scope.ts` returns a fresh one. Test: `examples/tests/timer.bud`. Docs: Timer.
- **The extension's built-in methods come from the compiler.** `vscode-floral-highlight/gen-methods.js` reads `DTypes` from `dist/` and writes `methods.json`; `rebuild-extension.sh` builds the compiler and runs it. `language.js` keeps only the descriptions. Built-in functions, `math`, `file` and `thread.*` are still hand-written there.
- **`lib/Pool.bud` fixed and exported**: takes jobs with `tryPopFront`, sleeps when idle, and `destroy()` waits for the workers (the fixes `class_generic.bud` already had). `examples/longer/pool/pool.bud` now uses it; its older function-based pool was removed.
- **Examples:** `jobs.bud` removed (covered by `watchdog.bud`, which now also uses `Timer`). `showcase3.bud` renamed to `showcase.bud` (README, `bud` usage).

### Read-then-write warning and `lock(x):` (2026-12-07)

- **Warning when a shared value is changed using what an earlier statement read from it.** For example `if(let n = next): next = n.getNext()`, `if(count > 0): count = count - 1`, or `let n = items.length()` followed by `items.push(n)`. Another thread can change the value between the two statements. The walker logs every variable read, tracks which shared values each local came from, and also counts the reads in enclosing `if`/`elif`/`while` conditions. Each `let` and expression statement is checked against the shared writes `warnFieldWrite` already sees (`checkedStep` in `src/compiler/walker.ts`). A read in the same statement is fine (`x = f(x)` is one `modify`). Constructors are skipped. Test: `examples/tests/shared_read_write.bud`.
- **`lock(x):` holds a shared variable's or field's lock for the whole block.** `lock` is a keyword only in this form, so a function named `lock` still works. It generates `{ auto __lockN = x->lock(); ... }`, which uses a new `_SharedData::lock()` in `cpp/runtime/types/Shared.hpp`. The recursive mutex lets the reads and writes inside re-enter it. A lock-free shared `Int`/`Float`/`Bool`/`Byte` is refused. Lock order is not checked. Tests: `examples/tests/lock.bud`, `shouldfail/lock_lockfree.bud`, `shouldfail/lock_not_shared.bud`. Docs: Threading. Extension highlights `lock`.
- **Top-level code skips the warning for a global that only it writes.** Only the main thread runs top-level code, so a shared global that no function or lambda writes has one writer and can't change between its statements (for example the mandelbrot main loop). These warnings are held until the end of the walk and dropped when no function wrote the value (`topLevelSteps` in `src/compiler/walker.ts`). An importing module writing an exported global isn't seen. Fixed in the same change: reads in an earlier `if` branch's body no longer count as conditions of the later `elif`s.
- **`tryPop()` and `tryPopFront()` on lists return `T?`.** They give None when the list is empty, so on a shared list the check and the take are one step (`Daisy::util::listtryPop` in `cpp/runtime/util/methods.hpp`). `class_pool.bud` and `class_generic.bud` now take jobs with `while(let task = jobQueue.tryPopFront()):` instead of `length()` then `popFront()` inside a try. That old form raced, and the try also swallowed errors thrown by the jobs. `if_let.bud` holds `lock(box):`. Test: `examples/tests/try_pop.bud`. Docs: Lists, Threading.

### Parameter warning (2026-12-07)

- **The plain-parameter warning now says which fix applies.** A plain list or struct parameter the function never changes warns "mark it 'const'". One it changes warns that the caller will not see the change, and suggests `shared` or `const` plus a `let` copy. It is given after the body is walked, using the writes `warnFieldWrite` already traces (`warnPlainParams` in `src/compiler/walker.ts`). Typed parameters of templates keep the old general warning. Tests that change a copy on purpose now list the warning with `@@@WARNS@@@`. Docs: Functions.
- **Benchmarks** (`examples/tests/bench/`, `npm run bench`, `src/bench.ts`): each is built once, run 3 times, checked against its `@@@EXPECTS@@@`, and its best time appended to `bench.log` with the change from the last run. A git pre-commit hook (`.githooks/pre-commit`) runs them before every commit, stops it on wrong output, and adds the log to the commit. Benchmarks: `particles` (below), `counter` (8 threads on one lock-free shared Int, 4 pushing to a locked shared list), `lists` (map/filter/reduce/sort on a million items, struct copies through calls, `copy()`). The test suite does not run them.
- **Stress tests:** `examples/tests/bench/particles.bud` (headless, a benchmark: 20000 particles on 8 message-driven workers, 6.6 million contended `bounces = bounces + 1`, then the same run on one thread must match exactly) and `examples/longer/particles/` (SDL window: 30000 colliding particles drawn as water, starting as a dam break, sorted into a grid by the main thread each frame, then four message phases (collide, move, gather, draw) where each worker writes only its own particles and its own density grid, so no two threads write the same memory; mouse pull, burst, gravity toggle, fps printout). Collisions push overlapping particles apart (capped at one radius) and count the push as velocity, so a pile holds itself up instead of sinking into the floor. Draw smooths the particle density over 5x5 pixels and colors it by threshold (surface foam, then blue darkening with density and depth); the clearing moved to gather so draw only reads and can look past its own rows. Paced by vsync, and particles too slow to bounce rest on the floor: without that they jittered every frame and counted as millions of bounces.
- **`--generate` output is formatted** with `clang-format` using the repo's `.clang-format` (moved from `cpp/` to the root so clangd also uses it everywhere, `ColumnLimit: 0` so long lines are not wrapped). Skipped when `clang-format` is not installed (`formatCpp` in `src/cli.ts`).
- **`--generate` asks before replacing an existing `generated.cppm`:** type y/yes to replace it, or a new file name. Without a terminal (the extension, scripts, tests) it writes `generated-2.cppm`, `generated-3.cppm`... (`askLine` in `src/cli.ts`).
- **A `T?` holding a class object was deep copied when passed to a call or stored,** as in `Linked<Int>(2, third)`. The copy only copied the box around the object, which was still shared. `Isolate` in `src/generator/generator.ts` now leaves such values alone, which also covers assignments and `copy()`.
- **`x!` built a `String` of the variable's name on every read,** only for the error thrown when it is empty. Now a C string, turned into text only when it throws (`Optional::get` in `cpp/runtime/types/Optional.hpp`, `visitMethodCall` in `walker.ts`).
- **`let walker = next` emitted a useless `deepCopy`** when `next` was a class's field holding an object (`Linked<T>?`). The field copy rule now skips values that hold objects, which are references anyway (`assigned` in `walker.ts`, `examples/linked.bud`).
- **Extension: Run uses a `.bconfig` script when one next to the file runs it** (`bud --run main.bud --cflags ...`), so examples that need flags such as SDL's run from the button (`scriptFor` in `vscode-floral-highlight/extension.js`). Otherwise Run is plain `bud --run` as before.
- **`restricted` is removed; `shared` `Int`, `Float`, `Bool` and `Byte` are lock-free** (`shared_lockfree.bud`, `shouldfail/restricted_removed.bud`). On a class field `restricted` only meant atomic plus a warning, and its single-writer rule held only for globals. A shared number is now a `std::atomic` with the same methods as the locked one (`_SharedData` specialization in `cpp/runtime/types/Shared.hpp`), so generated code is unchanged and `x = x + 1` is a compare-and-swap loop. `Atomic.hpp`, `isAtomic`, `atomize`, `checkRestricted` and the restricted warnings are gone. `restricted` now gives an error naming `shared` and `unsafe`. `restricted_writes.bud` became `unsafe_fields.bud`; the `shouldfail/restricted_*` tests were deleted. The SDL examples use `shared` and read it once before hot loops. Docs: Variables, Classes, Threading. Extension: no longer a keyword. Known limit: under contention an update re-runs its expression, so a call inside it can run more than once.
- **A variable named like a function or builtin** (`shared T copy = last`) resolved to the function (`class_generic.bud`, broken by `copy(x)`). A variable in scope now wins (`visitIdentifier` in `walker.ts`).
- **`copy(x)`** makes a deep copy of a list, struct or `T?`, also of a `shared` or `const` one. On a class object it is an error (`copy.bud`, `shouldfail/copy_object.bud`, `BUILTIN_FUNCTIONS.copy` in `src/compiler/Scope.ts`, `callFunction` in `walker.ts` emits `Isolate`). The parameter warning now suggests `let pCopy = copy(p)`. Docs: Variables, Functions. Extension: listed in `language.js`.
- **Assignment gives a reference inside a thread** (decided 2026-12-07). `let b = x` and `b = x` used to share or copy depending on an internal mark on the value's type: `let row = nested[0]` copied when `nested` had a declared type and shared when it was inferred, `let xs = box.xs`, `let v = x!` and `b = a` copied, and `s2 = s1` copied the struct but shared its lists. Now all of them refer to the same data. They copy only from `shared`, `const` and `restricted` values, and when reading or storing a plain field of a class that is not `local` (`assigned`, `inObjectField` in `src/compiler/walker.ts`, `isLocalValue` and `Statements.assignment` in `src/generator/generator.ts`). Calls and `spawn` still copy. Fixes the open bug "restricted can be written through an alias made inside a function". A write through `let r = p` now counts as a write to `p` for the parameter warning (`aliases`). Docs: Variables. Scenarios: `discard/e.bud`.
- **`const b = a` copied the list or struct when `a` was a parameter**, though neither name can change it. `Variables.create` only reused values typed `local`, and a parameter is not typed that way (`isLocalValue` in `src/generator/generator.ts`, also used by `assignHint`). `let b = a` from a parameter still copies.
- **Copy hints on parameter declarations:** `ref` in front of a class (or class `T?`) parameter's type, `copy` in front of a plain list, struct or `T?` one, `ref` in front of a `shared`, `unsafe` or `const` one (a `const` one is still copied on `spawn`), so the declaration says what a call does (`paramTypes` in `src/compiler/walker.ts`, `def` hints in `vscode-floral-highlight/extension.js`). `checkHints` in `src/test.ts` ignores them, since they follow from the type alone. Docs: Functions states the rule.
- **Extension: `local` in `local class` has the same color as `class`** (it had the modifier color of `const`).
- **Extension: a type parameter before a field that uses `exposes`** (`shared T value exposes(...)`) was not highlighted as a type (`vscode-floral-highlight/syntaxes/daisy.tmLanguage.json`).
- **`const` did not protect an optional field: `b.items!.push(1)` compiled for a `const` struct `b`** (`shouldfail/const_optional_field.bud`). `inherit` only passed `const` on to lists and structs, not to `T?` (`src/compiler/walker.ts`).

### Optional values (2026-12-06)

- **A `const` field without a value is set by the constructor** and is read-only after that (`const_fields.bud`, `shouldfail/const_field_*.bud`). Its C++ member is not `const` so the constructor body can assign it, Daisy checks the rest. Leaving one unset in the constructor is an error (`constructorConsts`, `setsConstField` in `src/compiler/walker.ts`).
- **`local class` keeps its objects on one thread** (`local_class.bud`, `shouldfail/local_class_*.bud`). Its fields give no thread safety warnings. It is an error for a value holding one (directly, or in a list, struct, optional, generic argument or a lambda that uses one) to be passed to or returned from `spawn`, to be `shared`, to be a field of a class that is not local, or to be read through a global inside a function. Its methods cannot be spawned (`localClassIn`, `markLocalResult` in `walker.ts`). `local` is a keyword only before `class`, so existing names `local` still work.
- **A restricted `Int`, `Float`, `Bool` or `Byte` is atomic** (`restricted_atomic.bud`): it is a `Daisy::Atomic<T>` (`cpp/runtime/types/Atomic.hpp`), reads are generated as `.load()` and writes store, so another thread never sees a torn or stale value (`isAtomic`, `atomize` in `walker.ts`). A restricted global or class field of any other type warns that it can be read half written, and a method that reads and writes a restricted field warns that a change can be lost. **`unsafe restricted`** silences both. Docs updated (Variables, Classes).
- **`exposes` turns field operations into public methods**: `shared Int age exposes(get: getAge, set: setAge, update: updateAge)`, which may wrap over lines with a trailing comma (`exposes.bud`, `shouldfail/exposes_*.bud`). The operations are `get` (returns a copy), `set`, `update` (takes a `Function<T, T>`), and `push`/`pushFront` on lists. `CSTPrinter.exposedMethods` writes them as ordinary methods. On a shared field each one holds the field's lock, and `update` is a single `modify`, so `updateAge(f)` from two threads loses nothing, unlike `setAge(getAge() + 1)`. A field that is not shared warns when it exposes `set`, `update` or `push`, or is `restricted` (its writes do not warn by themselves). A `let` field exposing only `get` does not warn, since a method writing it already does. A const field may only expose `get`. The extension highlights `exposes` and lists the methods.
- **`this.x` and `this.m()` name a class's own field and method**, even where a parameter or local has the same name, as in `this.value = value` (`this.bud`, `shouldfail/this_*.bud`). `cstPrinter.ts` turns `this.x` into an identifier marked `self`; `Scope` looks it up only in the class and emits `this->x`. A bare `this` that is not a declared name, or `this.x` outside a class, is an error; `this` still works as an ordinary variable or parameter name (`cpp_keyword_names.bud`). Highlighted in the extension.
- **`T?` (or `Optional<T>`) holds a value or nothing** (`optional.bud`, `shouldfail/optional_*.bud`). `x?` is `x.hasValue()`, `x!` is `x.get()` and throws a catchable error when empty, `x.valueOr(v)` reads with a fallback. A `T` or `None` converts to `T?` wherever one is expected (`Widen` in `src/generator/generator.ts`). Parsed in `src/parser/chevrotainParser.ts` and `cstPrinter.ts`, typed in `src/compiler/DTypes.ts`, runtime in `cpp/runtime/types/Optional.hpp`. It is copied like a list: `let b = a` shares it, calls and `spawn` copy it (`isNested` in the generator, `deepCopy` in `Local.hpp`). `x!` is a reference, so `x!.push(1)` changes what is inside.
- **Trailing `T?` parameters can be left out**, they are then empty. Named arguments may skip them too (`DTypes.minParams`, `fillOptional` in `src/compiler/walker.ts`).
- **`if (x?):` lets the block read `x` as its value.** Only for locals and parameters the block does not reassign, not for fields or for globals read inside a function, which another thread could empty (`narrowable` in `src/compiler/walker.ts`).
- **`shared T?`** is allowed, for globals and class fields (`shared Node? next`). `x?`, `x!`, `x.valueOr(d)` and `x = v` / `x = None` each take the lock once; `x!` is a deep copy (a class object inside stays the same object), and `x!.push(1)` changes the value inside under the lock (`sharedOptional` in `generator.ts`, using `lockedRead`). A shared T? is a `_Shared<Optional<T>>`, created empty. Never narrowed by `if(x?):`, and `if(x?):` followed by `x!` warns (`warnSharedCheck`). Tests: `memory/optional_shared.bud` (also 400 threads setting and clearing one, clean under ASan), `shared_optional_check.bud`. Replaces `shouldfail/optional_shared.bud`.
- **`if (let n = x):`** reads an optional once and names its value for the branch; also after `elif`, on any expression (`if(let r = find(k)):`). `n` cannot be reassigned. Emitted as C++17 `if (auto __optN = x; __optN.hasValue())`, so the copy lives as long as the branch (`ifCondition` in `chevrotainParser.ts`, `visitIfStatement` in `walker.ts`, `if_let.bud`, `shouldfail/if_let_*.bud`). `--check` reports `n`'s type and the extension knows the name. Optionals are now documented (Types).
- **`while (let n = x):`** reads `x` before every pass and stops when it is empty; `continue` rereads it. Emitted as `while (true) { auto __optN = x; if (!__optN.hasValue()) break; ... }`. Shares `optionalBinding` in `walker.ts` with `if (let ...)` (`if_let.bud`, `shouldfail/while_let_not_optional.bud`).
- **Copy/ref hints on `if (let n = x)` and `while (let n = x)`**: `ref` when n names the same value (a class object, or a list or struct in a plain local), `copy` when x is shared; none for numbers or for a call's result, as with `let n = x`.
- **`bud --watch` (`-w`)** reruns the same command after every change to a `.bud`, `.bconfig` or C++ file in the source's folder, stopping the previous run first. `src/cli.ts` is now a small entry that sends `--watch` to `src/watch.ts` and everything else to `src/build.ts` (the old cli). Under watch, `--generate` replaces `generated.cppm` without asking.
- **Build cache**: a binary is reused when the generated C++, the compile flags, the runtime (`cpp/`) and the included `.cpp` files are all unchanged (`floral-cache` in the temp folder, keyed by their sha256). An unchanged `jobs.bud` went from 2.4 s to 0.4 s to start. Never pruned.
- **Editor: inline types** (off by default, setting `floral.inlineTypes`; hover shows the type anyway) in front of names declared without one, `let <List<Handler<ExitStatus>>> wd_handles = ...`, from the types `--check` reports.
- **Editor: "spawned at N places"** (off by default, setting `floral.spawnLens`) above each function or method this file spawns; clicking lists the spawn sites (`registerSpawnLens` in `extension.js`). Counts this file only, by name.
- **Examples trimmed**: `showcase.bud` and `showcase2.bud` removed (covered by `showcase3.bud`, which the README and `bud` usage now name). Test-like ones moved to `examples/tests/`: `list.bud` -> `shared_list_spawn.bud`, `shared.bud` -> `shared_vs_plain.bud`, `message2.bud` -> `message_drain.bud`, `timeout.bud` -> `timeout_result.bud`. Left as examples: jobs, watchdog, linked, message, raytracer, showcase3.
- **Editor: hover, completion and signature help follow whole chains** like `status.job.name`, `list[0].x`, `make().x` and `t.res.x`: each step takes the field's or method's declared type, with `T`/`item` filled in from the type's argument (`CHAIN`, `members`, `memberType` in `vscode-floral-highlight/language.js`). Before, only one name before the `.` was looked at.
- **Editor: lambda parameters are known** on the lambda's line, so `lambda(ExitStatus s): "${s.message}"` hovers and completes `s` (`parseSymbols` in `vscode-floral-highlight/language.js`).
- **An empty `${}` in a string is reported as such**, not as a parser error listing expected tokens (`parseEmbedded` in `cstPrinter.ts`, `shouldfail/empty_interpolation.bud`).
- **`join` works on lists of structs, objects and optionals**, printing each item as `print` does. Numbers and strings join as before (`listjoin` in `cpp/runtime/util/methods.hpp`, `join_struct.bud`).
- **Types in messages and the editor use Floral names**: built-in generics are rebuilt from their arguments (`List<Handler<ExitStatus>>`, not `List<Handler<_Local<ExitStatus>>>`), and `None` is no longer `void` (`StringifyType` in `generator.ts`).
- **A generic type written without arguments (`-> Handler`) is reported on its own line**, with `Type 'Handler' needs type arguments, as in 'Handler<Int>'`. It was raised while parsing without a line, so it showed on line 1 (`getType` in `cstPrinter.ts`, `shouldfail/lambda_type_line.bud`).
- **Editor completions use the compiler's types**: `bud --check` also reports each declared variable's type (severity `type`, `session.types`, written in `visitLet`), and the extension uses it over its own guess from the text, so `let r = timeout(...)` or `let x = f()` list their members. While the file has an error the last known types are kept. `src/test.ts` expects them in its `--check` cases.
- **Strings inside `${...}` may use the string's own quotes**: `"${"yes" if ok else "no"}"`. Before, the inner `"` ended the string (`StringLiteral` in `src/parser/lexer.ts`, one level of `{}` inside). Tested in `ternary.bud`.
- **`a if cond else b`**, a conditional expression as in Python (`ternary.bud`, `shouldfail/ternary_types.bud`). Both sides need one type; a `None` side makes it the other side's `T?`. It binds looser than `||` and chains to the right. The `if` must be on the line of the value before it, since newlines are skipped and an `if` statement on the next line would otherwise be read as one (`conditionalExpr` in `chevrotainParser.ts`, `visitTernaryExpr` in `walker.ts`). Documented in Control.
- **`Timer` replaces the global `timer`**: `let Timer t`, `t.start()`, `t.finish()` (milliseconds). Each is its own value, so timings can overlap; before there was one stopwatch per thread. `Daisy::Timer` in `cpp/runtime/util/methods.hpp`, the type in `DTypes.ts`, `timer.bud` updated, examples, docs (Methods/Timer) and the extension too. Code using `timer.start()` now fails with an unknown name.
- **`map`, `filter` and `forEach` callbacks may take the index** as a second `Int` parameter: `list.map(lambda(String s, Int i) -> String: ...)`. The walker adds the parameter to the expected callback type, the runtime passes it when the callback takes two (`_callItem` in `cpp/runtime/util/methods.hpp`, `list_index.bud`, `shouldfail/list_index_type.bud`). Documented in Methods/Lists.
- **`forEach` takes a callback that returns something** and ignores the result, so `jobs.forEach(lambda(Job j): spawn worker(j))` works. It also no longer claims to return a list (`DTypes.ts`, `foreach_result.bud`).
- **A variable given a value that returns nothing is an error** (`let res = await thread.children`, `let x = f()` for an `f` without a result), and so is an untyped `let x = None`. Before, clang failed on `void res` (`visitLet` in `walker.ts`, `shouldfail/let_no_result.bud`). To collect results, keep the handles: `let h = jobs.map(lambda(Job j): spawn worker(j))`, then `await h`.
- **`!x` on a `T?` is an error** that suggests `!x?`. Before, it reached clang as a C++ error (`NotExpr` in `src/compiler/walker.ts`, `shouldfail/not_optional.bud`).
- **`shared T?` is rejected for now.** `x?` and `x!` would need the variable's lock.
- **Printing a class object produced C++ errors.** Fix: `print`, `toString` and `"${...}"` call the object's own `toString` method, or print `<Name>` (`cpp/runtime/util/methods.hpp`, `_daisyName` in `Generator.Types.createClass`).
- **Terminal errors and warnings are formatted like clang's**: `file:line: error: message`, then the source line underlined (`src/compiler/DSError.ts`). The test runner now detects errors by `: error:` (`src/test.ts`).
- **`a += b`** is `a = a + b`, for strings and numbers (`src/parser/lexer.ts`, `chevrotainParser.ts`, `cstPrinter.ts`). Not yet covered by a test.
- **Copy hints in VS Code:** `copy` / `ref` shown in front of call and spawn arguments after the `=` of `let b = a` and `b = a`, and in front of existing values stored into list literals, struct literals and `push` (placed by the identifier's column, new `Identifier.column` in the AST), for lists, structs, `T?` and class objects. The walker records them with the same rules the generator uses (`argHints`, `assignHint` in `src/compiler/walker.ts`), `bud --check` outputs them with severity `hint`, and the extension shows them as inlay hints (`registerCopyHints` in `vscode-floral-highlight/extension.js`). Only the first call of a name on a line, and only calls that start on the hint's line, get them.
- **Copy hints are tested against the program** (`examples/tests/hints/copy_hints.bud`, `checkHints` in `src/test.ts`): each case changes a value on one side, prints whether the other side saw it, and the hint on its `// case` line must say the same. A hint on any unmarked line fails too. Fixed by it: a `T?` holding a class object was hinted `copy`, but it refers to the same object (`holdsObject` in `src/compiler/walker.ts`).
- **Memory test section** `examples/tests/memory/`: few, long files run under AddressSanitizer (copies, threads, references and lifetimes of `T?`). `node dist/test.js <text>` runs only the files whose path contains `<text>`, such as `memory` (`src/test.ts`).
- **Extension:** `T?` and `?` are highlighted, type parameters such as `T` get the type color, and `let Int? x` shows up in the outline (`vscode-floral-highlight/`).

### Fixes (2026-12-04)

- **An unknown type such as `List<int>` produced C++ errors** (`shouldfail/unknown_type.bud`). Unknown names were passed through to C++. Fix: `getType` in `src/parser/cstPrinter.ts` rejects them.
- **Pushing a `String` into a `List<Int>` produced C++ errors** (`shouldfail/push_wrong_type.bud`). Fix: `checkItem` in `src/compiler/walker.ts`.
- **Running a `.bconfig` script from VS Code printed pages of C++ errors.** A login shell found Apple's clang first. Fix: `bud` uses Homebrew's LLVM when `clang++` is Apple's (`src/cli.ts`), and scripts run in `/bin/sh` with the window's environment (`vscode-floral-highlight/extension.js`).
- **A value function without a `return` showed only a C++ warning and returned garbage** (`missing_return.bud`). Fix: Floral warns, and reaching the end throws (`fallThrough` in `src/compiler/walker.ts`).
- **`cppInclude` only worked when `bud` was started in that folder.** Fix: the path is relative to the including file (`src/compiler/walker.ts`).

### Editor support (2026-12-04)

- **`bud file.bud --check [--stdin]`** prints errors and warnings as JSON and compiles nothing (`src/cli.ts`, `src/compiler/DSError.ts`, `src/compiler/context.ts`). Tested at the end of `src/test.ts`.
- **VS Code extension 0.3.0** (`vscode-floral-highlight/`): errors as you type, completion, hover, go to definition, signature help, outline, build and show-C++ commands, snippets, updated highlighting. Run and `.bconfig` scripts are now VS Code tasks. The built-in signatures in `language.js` are a copy of `Scope.ts`/`DTypes.ts`. Tests: `node test.js` in that folder.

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
- `repeat(let i = start, n)` (`repeat_start_value.bud`). Runs while `i < n`. This is the only `repeat` form now; the old `repeat(i, n)` form is removed (its uses in `examples/` and `lib/` are migrated to `repeat(let i = 0, n)`).
- Names that start with a keyword prefix are identifiers (`keyword_prefix.bud`).
- `Boolean` accepted as an alias for `Bool`.
- Single-quoted strings (`quotes.bud`).
- Module variables accessed as `m.name` (`module_import_variable.bud`).
- `Daisy::String` literals (`string_concat_literals.bud`).
- `receive(ms)` and `handle.receive(ms)`: optional timeout in milliseconds. Returns `"__DT_TIMEOUT"` when no message arrives in time (`receive_timeout.bud`). Dated 2026-12-03. Files: `cpp/runtime/threading/Channel.hpp`, `cpp/runtime/threading/Spawn.hpp`, `src/compiler/DTypes.ts`, `src/compiler/Scope.ts`.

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

### Todo batch (2026-12-03)

- **Empty `pop()` / `popFront()` is undefined behaviour** (`pop_empty.bud`). Fix: throws "pop from empty list" in `cpp/runtime/util/methods.hpp`.
- **`Signal` wait not woken on timeout cancel** (`signal_cancel.bud`). Fix: `Signal::block` in `cpp/runtime/types/Shared.hpp` polls the cancel flag every 10 ms. Shortcut, see todos.
- **Global handler never awaited was not joined at exit** (`global_handler_exit.bud`). Fix: `cpp/runtime/threading/Spawn.hpp` registers the handler in the exit registry. Exit now waits for it.
- **Diamond import emitted a module twice** (`diamond_import.bud`). Fix: `src/compiler/walker.ts` emits each module's code once (`emittedModules`).
- **Export and local function with the same name silently overrode each other.** Fix: `src/compiler/walker.ts` gives a compile error ("conflicts with"). No runner test yet: the runner cannot express a compile failure with a message.
- **Shared struct field read had no lock.** Fix: `src/generator/generator.ts` `propertyAccess` reads through `with()`. Tests: `struct_shared_field_read.bud`, `struct_shared_const_param.bud`.
- **`List<List<String>>` with integer entries failed only in C++.** Fix: `src/compiler/walker.ts` `visitListLiteral` checks each entry against the declared type. Test: `shouldfail/list_literal_type.bud`.
- **`@@@FAILS@@@` test marker added** (`src/test.ts`). A file passes when it fails to compile or exits non-zero. `shouldfail/` is scanned.
- **Known failure:** `shouldfail/nonsharedlist.bud` runs cleanly. `const` parameters are not enforced on index assignment. Open in todos.
- **Highlighter:** the PascalCase catch-all rule is removed from `vscode-floral-highlight/syntaxes/daisy.tmLanguage.json`.
- **`file.remove` renamed to `file.delete`** (`file_delete.bud`). C++ name `fileDelete`, since `delete` is a keyword. Changed: `cpp/runtime/util.cpp`, `src/compiler/Scope.ts`, `docgen/resources/pages/Methods/Files.md`.
- **Docs:** Byte row in `Types.md`; parameter guidance in `Functions.md`. `docs/` HTML not regenerated.

### Todo batch 2 (2026-12-03)

- **Classes, phase 1 (non-generic)** (`class_basic.bud`, `class_pool.bud`, `shouldfail/class_private_method.bud`). Parser, walker, DTypes, generator. Page: `docgen/resources/pages/Classes/Classes.md`. Generic parameters and `export class` are rejected with an error. Function-valued variables can now be called and spawned.
- **`const` was not enforced** (`shouldfail/const_*.bud`, `const_reads.bud`). Index and field assignment, and mutating list methods (including `sort`), are errors on const values. `examples/longer/mandlebrot` declared `workers` as `const` and now uses `let`.
- **`print(struct)`** (`print_struct.bud`), **`list.sort()` / `sort(comparator)`** (`list_sort.bud`), **`timer.start()` / `timer.finish()`** in milliseconds (`timer.bud`).
- **`2 == 2 < 1` regrouped in C++, and `- -x` became `--x`** (`paren_grouping.bud`). Fix: `src/compiler/walker.ts`.
- **Block comments at column 0 or with code after the closer broke indentation** (`block_comment_indent.bud`). Fix: `src/parser/indent.ts`.
- **Warnings did not name the file** (`warn_location.bud`, new `@@@WARNS@@@` check in `src/test.ts`).
- **Second `timeout` or `await` on a timed-out handle aborted** (`timeout_twice.bud`). Fix: `cpp/runtime/threading/Spawn.hpp`, `Timing.hpp`.
- **Nested shared struct fields were read and written without the lock** (`struct_shared_nested_print.bud`).
- **`Signal` struct fields did not compile** (`signal_struct_field.bud`). Copies share one signal.

### Todo batch 3 (2026-12-03)

- **Generic and variadic classes** (`class_generic.bud`, `shouldfail/class_generic_*.bud`). `lib/Pool.bud` compiles unchanged (not instantiated). Also fixed: a class ending a file; `push` of functions with parameters.
- **`await_mine()` and `waitUntil(condition)`** (`await_mine.bud`, `wait_until.bud`). Spawning builtins that make no sense is a Bud error. `Signal` cancel polling replaced by a wake on cancel.
- **`const` alias bypass:** a `const` list or struct is deep-copied when it becomes mutable (`const_alias_copy.bud`). `sort` on a const list is an error.
- **Nested shared access is locked and copies out** (`struct_shared_nested_access.bud`).
- **`def main`** is a Bud error. **Mid-line block comments** and **printing self-containing structs** fixed.
- **`file.listDir`, Float `%`, Byte `%`** compile. Division or modulo by zero throws a catchable error. Extra generic arguments and `constructor<Int>` are errors. The `cpp()` doc example was corrected.
- **Docs:** `docs/` HTML regenerated (before the generic-class and last bug-fix merges, so regenerate again).

### Todo batch 4 (2026-12-03)

- **`thread` reflection object** (`await_list.bud`, `await_children.bud`, `thread_parent.bud`, `shouldfail/bare_receive.bud`, `shouldfail/thread_variable.bud`). `await` works on a list of handles. `await thread.children` replaces `await_mine()`. `thread.parent.send/receive/canReceive/pending` replace the bare builtins (**breaking**). `thread` is reserved.
- **`shared` declared without a value segfaulted** (`shared_no_value.bud`). Primitives, lists and structs now default-initialize.
- **`return` before a multi-line block comment returned nothing** (`return_block_comment.bud`).
- **Docs:** `docs/` regenerated after all merges.

### Todo batch 5 (2026-12-03)

- **Module namespaces** (`namespace_types.bud`, `namespace_generics.bud`). Each module is a C++ namespace. Imported types are written `m.Name` (**breaking**). `export class` works. An export and a local function may share a name. Exported untyped variables are an error.
- **Templated typedefs** `type Bob<T,Q> = {...}` (`type_generic.bud`). Exporting generic types is rejected.
- **Named arguments** `f(b = 2, a = 1)` (`named_args.bud`); **`cppFunction`** and shared `cppType` (`cpp_function.bud`). `Function<R, A...>` already worked. `share()` is not needed.
- **Returned lambdas read freed memory** (`lambda_escape.bud`). Lambdas now capture by value, except direct `map`/`filter`/`forEach`/`reduce`/`sort` callbacks. Assigning a captured plain local is an error (**breaking**).
- **C++ `const`** for const locals, parameters and literal globals (`const_cpp.bud`). **Int widens to Float** at declared destinations (`int_to_float.bud`).
- **`shared` values in plain contexts** such as `push` (`shared_plain_contexts.bud`); **same-named hoisted shared variables** no longer collide (`shared_name_clash.bud`). Top-level redeclaration is an error.
- **`examples/raytracer.bud`** added.

### Todo batch 6 (2026-12-03)

- **Spawned lambdas shared captured lists without a lock** (`spawn_lambda_copy.bud`). Captures and spawn arguments are deep-copied, as is every shared write.
- **Lambdas pushed into `Function` lists or produced by `map`** (`lambda_lists.bud`), **`shared s = nestedList` aliasing and `-> shared Int`** (`shared_deep_copy.bud`, `shared_return.bud`), **files named `int.bud` / `const.bud`**, and **construction inside `${...}` in modules** (`interpolation_types.bud`) are fixed.

### Todo batch 7 (2026-12-03)

- **`receive()` returns a `Future<String>`** (`receive_future.bud`): use `await`, or `timeout(f, ms)`. `receive(ms)` and `"__DT_TIMEOUT"` are removed (**breaking**). Shorthand `send`/`receive`/`canReceive`/`pending` are back (`shorthand_channel.bud`).
- **`thread.id`, `thread.cancelled`, `thread.children.pending()`** (`thread_id.bud`, `thread_cancelled.bud`). Reading `thread.cancelled` makes the thread cooperative; waits still unwind.
- **Untyped template parameters** (`templates.bud`, `shouldfail/template_*.bud`). Class methods cannot have them.
- **ThreadSanitizer fixes** (`thread_isolation.bud`): spawned lambdas set the thread channel, thread results and each `await` are copies, spawning a mutating method on a shared value is an error.
- **Builds use `-O2`;** an `-O` in `--cflags` wins (`src/cli.ts`).
- **Build folders in `$TMPDIR` were never deleted** and filled the disk. A killed CLI also left the program running. Fix: `exit` and signal handlers in `src/cli.ts`.
- **`shouldfail/list_literal_type.bud` was skipped** because it had no `@@@FAILS@@@` marker.
- Test status: 172 passed, 4 print-only, 13 skipped (helper files), 0 failed.

### Mandelbrot follow-up (2026-12-03)

- **A `const` list or struct set from a call, an `await` or an annotated literal failed in C++** (`const_from_value.bud`). Fix: `const` declarations get a local handle like `let` (`src/compiler/walker.ts`).
- **`examples/longer/mandlebrot/main.bud` ran slowly,** locking the shared image six times per pixel. Workers now return their own band and `draw()` assigns the frame once.
- Test status: 173 passed, 4 print-only, 13 skipped, 0 failed.

### `list.next()` (2026-12-03)

- **`await workers.next()`** waits for whichever thread in a list of handlers finishes first, removes it and gives its result (`next_finished.bud`, `shouldfail/next_*.bud`). Runtime in `cpp/runtime/threading/Spawn.hpp`.
- **Mandelbrot** builds each band with `genlist` and paints bands as their workers finish.

### `unsafe` and call copies (2026-12-03)

- **A call now has the same side effects as `spawn`** (`call_copies.bud`). Plain list and struct parameters get a full copy; nested data used to stay shared with the caller. `const` parameters are no longer copied at all on a call. **Breaking** for code that relied on a call changing nested data.
- **New `unsafe` keyword** for lists and structs: variables, class fields and parameters, no lock (`unsafe_basic.bud`, `shouldfail/unsafe_*.bud`).
- **`restricted` items, fields and mutating methods could be written inside functions** (`restricted_writes.bud`, `shouldfail/restricted_*.bud`). Now an error (**breaking**). Class methods may write their own fields.
- **Parameter warning** mentions the copy cost and `unsafe`.
- **Mandelbrot** uses `unsafe`: about 3 ms per frame headless, against about 28 ms on `main`.
- Test status: 189 passed, 4 print-only, 13 skipped, 0 failed.

### New demos and two compiler fixes (2026-12-03)

- **`math.pi()`, `math.random()` and `math.randomInt()` failed in C++** (`math_random.bud`). Fix: `cpp/runtime/runtime.hpp` includes `util/math.hpp`.
- **C++ keywords used as names failed in C++** (`new`, `delete`, `this`, ...; `cpp_keyword_names.bud`). Fix: they get a suffix as they are lexed (`src/parser/cppNames.ts`), removed again in messages and struct printing.
- **New demos:** `examples/longer/boids` and `examples/longer/reaction`.
- Test status: 191 passed, 4 print-only, 13 skipped, 0 failed.

### Class field warning (2026-12-03)

- **A method that changes a plain field now warns** (`class_field_warning.bud`), because every thread holding the object shares it. Constructors, `shared`, `restricted` and `unsafe` fields are exempt (`src/compiler/walker.ts`).

### Printing handles (2026-12-04)

- **`print(handle)` failed in C++.** It now prints `Handler(running)` or `Handler(done)` without waiting (`cpp/runtime/threading/Spawn.hpp`). Not tested yet.

### Mandelbrot SDL constants (2026-12-04)

- The `cppIdentifier` SDL constants moved from `examples/longer/mandlebrot/main.bud` to `lib.bud`, since importing them as `sdl.NAME` now works.
- The event accessors' inline C++ moved from `lib.bud` to `funcs.cpp`, so it no longer depends on generated parameter names. Not compiled or run.

### `declare` (2026-12-04)

- **New `declare const Type name` and `declare def name(...) -> Type`** for things defined in C++, with optional `= "cpp::name"` and `export` (`declare.bud`). Parser, `src/compiler/walker.ts`. `declare` is now a keyword. `cppIdentifier`, `cppFunction` and `cppCall` still work.
- `examples/longer/mandlebrot/lib.bud` uses `declare`.

## Open issues
- **`list + list` passes the type checker but fails in C++** (there is no list concatenation). It should be an error, or concatenate.
- **A global named like a C library function (`clock`, `time`, `index`, `signal`...) fails to compile in C++**: it clashes with the function from the C headers. Adding the names to `RESERVED` in `src/parser/cppNames.ts` breaks methods of the same name (`math.random()`, `file.read()`, `wait()` on signals), so only global variables should be renamed.
- **`restricted` can still be written through an alias** (`let b = r` inside a function, then `b[0] = 1`).
- **An `unsafe` list item passed to an `unsafe` parameter dangles** if the outer list is resized during the call.

- **Still shared across threads without copying:** globals used by lambdas, functions stored in shared containers, `cppFunction` and `cppType` spawn arguments. Receive futures have not run under ThreadSanitizer.
- **`timeout()` does not cancel the threads that the cancelled thread spawned.** If one of them waits for its parent, the program never exits. Needs an author decision.
- **Class methods cannot have untyped parameters;** uncalled template bodies are not checked.
- **Object-stored lambdas that use fields leak;** field-initializer lambdas do not keep objects alive.
- **Classes:** methods are not values; inheritance is single, same-file and non-generic; leaks and TSan not checked.
- **`timeout()` on a thread with no return value fails to compile in C++** (`TimeoutResponse<void>`).
- **Local values stored into shared ones can still alias.** A `const` made from a mutable list still sees changes. Self-containing structs leak.
- **`waitUntil` wakes only on shared writes;** conditions on `canReceive()`, `done()` or `restricted` can hang.
- **List methods on shared struct fields hold the lock while arguments and callbacks run,** so a blocking callback can deadlock.
- **`examples/longer/mandlebrot`** compiles against SDL2 (2026-12-04) but has not been run since. `__fix.bud` has an older syntax error.
- **Handler `done()` before spawn returns false.** Decide if this should be an error.
- **`examples/libs/exec.bud` needs the `bud` command on PATH.**
- **A top-level variable named like a C function (`log`, likely `sin`, `exp`...) produces C++ errors:** it clashes with `math.h`. Only C++ keywords are renamed (`src/parser/cppNames.ts`). Found 2026-12-06.
- **Remaining work:** see `/todos`.

## Decisions

- **`$` shared shorthand removed.** The todos say to get rid of `$`. Use the explicit shared form instead.
- **`Boolean` and `Bool` both accepted.** `Boolean` is an alias for `Bool`.
- **`type Name = {...}` is the struct syntax.** No new `struct` keyword.
- **`repeat(let i = s, n)` runs while `i < n`.** The end value is exclusive. This is the only `repeat` form; `repeat(i, n)` was removed.
- **`**` with a negative Integer exponent gives 0.** Integer results cannot hold fractions, so the result is 0.
- **Float printing uses 17 significant digits.** This is `max_digits10`, so a Float prints back to the same value.
- **`a = b = 9` is a syntax error.** It used to print `2 2` silently.
- **A receive future takes the next unread message when first awaited** and keeps it. A future that times out stays usable.
- **Class objects are references** (never copied), all fields are private from outside, and there is no automatic destructor. Pending author confirmation.
- **Struct print format:** `Item {name: "apple", qty: 2}`.
