# Compiler changes

Compiler-end todos only: nothing here changes what a Floral program can do. Not a priority. Changes shouldn't affect the language in any way except adding new features that don't break any existing programs nor concepts

## Diagnostics

* errors carry a line but no column, so the whole line is underlined, here and in the editor
* the line comes from a global stack set as the walker goes, so work done later reports wherever the walker is. Pass the node's position instead
* only the first error is reported. Carry on after a failed statement and report several
* two classes that call each other's methods fail with "Function 'B' not found": the methods would have to be defined outside the class in C++
* a call above the `let` of a global the function reads says the function is not found, not why

## Types

* `DTypes.resolve` returns an empty struct for a name it does not know (`@todo fix unknown`), and several places notice "no properties" and resolve again. Make forward references explicit
* a union and an optional are a `class` with empty methods, so every place that handles classes has to exclude them
* each primitive is spelled out many times in DTypes.ts (the `@todo` at the top)
* `DTypes._declared` is global mutable state that `reset()` clears by a hardcoded list. Harmless while a process compiles one program
* `StringifyType` returns `JSON.stringify(type)` when it fails

## One way to check a call

Arguments are checked in `callFunction`, `callObjectMethod`, `callValue`, the builtin-method half of `visitMethodCall`, `visitSpawnExpr` and `resolveCallTarget`, each doing a different subset of: order named arguments, count them, fill defaults, check types, check `const`/`shared`, track escapes, emit hints. One function should do all of it, with a flag for spawn. Merging can change what builds, so decide each difference first:

| Call | What differs | Seen |
|---|---|---|
| function value `g(x)` | no `ref`/`copy` hints, no `objectArgs` | code only |
| function value `g(x)` | stricter than a direct call: a held object cannot be passed at all | run |
| `Handler`, `Channel`, `T?` methods | no defaults, no `const` check (except `send`), no hints | code only |

* `resolveCallTarget` and `visitMethodCall` find a method by two separate routes, with different error texts
* `copy` and `shareCopy` are special cases by C++ name inside `callFunction`: give builtins their own check function in the table

## Structure

* `walker.ts` is still 2,800 lines: move out classes, calls, modules and imports, editor hints, and the thread safety methods (`origins`, `leaves`, `into`, `escapes`, `passed`, `flow`)
* the method tables (`_pseudoMethods` in DTypes.ts, `builtins.ts`) are hundreds of lines of one object shape. A helper like `stringMethod` covers most
* `build.ts` is one script of top level statements: argument parsing, `--check` reporting, C++ template, caching, clang, running. Make each a function, so tools can call the compiler without spawning it (the extension and tests spawn `dist/cli.js` for every check)

## Parser

* `cstPrinter.ts` reads the CST as `any`, so a grammar change fails at run time, not in `tsc`. Use Chevrotain's generated CST types
* `indent.ts` rewrites the source with regexes before lexing, and `bracketDelta` strips strings with another. An indent-aware lexer would replace all of it. Large: only if this code keeps causing bugs
* `index.ts` finds imports by walking raw tokens before parsing

## Maybe

* compile modules to C++20 modules instead of merging them into one file as namespaces. The build speed this was for has since come from the precompiled runtime

## Looked at and kept

* `body.name.includes("this->")` in `visitLambdaExpr`: counting every place that emits `this` risks missing one, which is a dangling capture
* semicolons follow how a generated line ends (`expressionStatement`): `cpp("...")` text has no statement kind
* `!5` is `false`: numbers are true or false, as in `if`
