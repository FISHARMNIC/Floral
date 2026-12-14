# Compiler changes

Compiler-end todos only: nothing here changes what a Floral program can do. Not a priority. Changes shouldn't affect the language in any way except adding new features that don't break any existing programs nor concepts

Surveyed 2026-12-13 on `a5751bb`, the finished items removed the same day. 3 needs a decision, the rest is in no particular order.

## 2. Bad programs that reach clang or end badly

* two classes that call each other's methods fail with "Function 'B' not found": methods would have to be defined outside the class in C++
* a function reading a global cannot be called above the `let`, the error says the function is not found
* run `node dist/fuzz.js <folder>` now and then

## 3. Accepted without complaint

* `!5` is `false`: kept on purpose, numbers are true or false as in `if`

## 4. A value is a C++ string

* `body.name.includes("this->")` (`visitLambdaExpr`): kept, every place that emits `this` would have to count itself, and one missed is a dangling capture
* semicolons should come from the statement kind, not from how a line ends (`expressionStatement`): kept, `cpp("...")` text has no kind

## 5. Types

* a union is a `class` with empty methods; an optional too. Every place that handles classes has to remember to exclude them
* `StringifyType` returns `JSON.stringify(type)` when it fails
* `DTypes.resolve` returns an empty struct for a name it does not know (`@todo fix unknown`), and three places notice "no properties" and resolve again. Type aliases and imported types both hit this. Make forward references explicit
* `DTypes._declared` is global mutable state that `reset()` clears by a hardcoded list. Harmless while a process compiles one program
* each primitive is spelled out many times in DTypes.ts (the `@todo` at the top)

## 6. One way to check a call

Not started: the paths reject different programs today, so merging them changes what builds. Decide per difference.

Arguments are checked in `callFunction`, `callObjectMethod`, `visitExprCall`, the builtin-method half of `visitMethodCall`, `visitSpawnExpr` and `resolveCallTarget`. Each does a different subset of: order named arguments, count them, fill defaults, check types, check `const`/`shared`, track escapes, emit hints.

Differences found 2026-12-13:

| Call | What it skips | Seen |
|---|---|---|
| function value `g(x)` | `ref`/`copy` hints, `objectArgs` | code only |
| function value `g(x)` | stricter than a direct call: a held object cannot be passed at all | run |
| `Handler`, `Channel`, `T?` methods | defaults, `const` check (except `send`), hints | code only |

Named arguments, `const` into a `shared` parameter and the count on `spawn` behaved alike where tried.

* one function that takes a signature and arguments and does all of it, with a flag for spawn
* compare what each path checks now, before merging: a difference may be a bug (for example `visitExprCall` calls neither `objectArgs` nor `argHints`, `callFunction` calls both)
* `resolveCallTarget` and `visitMethodCall` find a method by two separate routes, with different error texts
* `copy` and `shareCopy` are special cases by C++ name inside `callFunction`: give builtins their own check function in the table

## 7. Split walker.ts

* the class itself is still about 2,400 lines: move out classes, calls, modules and imports, editor hints, and the thread safety methods (`origins`, `leaves`, `into`, `escapes`, `passed`, `flow`)
* method tables: DTypes.ts `_pseudoMethods` and `builtins.ts` are hundreds of lines of the same object shape. A helper like `stringMethod` covers most

## 8. Parser

* `cstPrinter.ts` reads the CST as `any` (66 places), so a grammar change fails at run time, not in `tsc`. Use Chevrotain's generated CST types
* `indent.ts` rewrites the source with regexes before lexing (comments, `end` insertion, `;`), and `bracketDelta` strips strings with another. An indent-aware lexer (INDENT/DEDENT tokens) would replace all of it. Large: only if this code keeps causing bugs
* `index.ts` finds imports by walking raw tokens before parsing

## 9. Diagnostics

* errors carry a line but no column, so the whole line is underlined, here and in the editor
* the line comes from a global stack set as the walker goes, so work done later reports wherever the walker is. Pass the node's position instead
* only the first error is reported. Carry on after a failed statement and report several

## 10. Build and layout

* `build.ts` is one script of top level statements: argument parsing, `--check` reporting, C++ template, caching, clang, running. Make each a function, so tools can call the compiler without spawning it
* the extension and tests spawn `dist/cli.js` for every check
* maybe compile modules to C++20 modules. Today imports are merged into one file as namespaces. The build speed this was for has since come from the precompiled runtime
