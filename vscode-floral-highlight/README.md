**!!NOTICE!! (Extension was made by AI)**

# Floral Language

VS Code support for the Floral programming language (`.bud` files).

## Features

- **Errors and warnings** from the real compiler, as you type
- **Completion** for keywords, your declarations, built-ins, methods after `.`, and imported modules
- **Hover** with signatures and the `//` comments above a declaration, and the narrowed type of a union inside `if (x is T):`
- **Inline hints** showing where a value is passed as a `ref` or a `copy`, and where a `lock` is taken
- **Go to definition**, including into imported files
- **Signature help** while typing arguments
- **Outline** and breadcrumbs
- **Spawn tree** (`Floral: Show Spawn Tree`, or the button above a `.bud` file): what calls and spawns what, drawn left to right and coloured with your theme.
  - The top level code is `main`, and each class of the file has a tree of its own. A file without top level code has no `main`
  - A box shows the line it is called from and the function's name; open it for the parameters and source. The line number jumps to the call
  - The line into a spawned function is squiggly. Where a function's calls are already drawn, the arrow box beside it takes you there
  - `send` and `receive` have boxes too. Everything said between one parent and child (or over one `Channel`) shares a bracket colour, and lights up when you hover one
  - Click a function's name in its `def`, or in the tree, to show only what it reaches. The breadcrumb, `Esc` or a click elsewhere in your top level code goes back
  - It opens with every box closed, fitted to the height but no smaller than 80%. Zoom with − and +, pinch or `Cmd`+scroll, and go back with `Fit`
  - The panel stays on the right (its editor group is locked) and follows the `.bud` file you switch to, except one the shown file imports: press the button there to show that one
- **Run** (`Cmd+F5`), run with Address Sanitizer, build a binary, show the generated C++
- **Bud Scripts** view for the `scripts` in `.bconfig` files
- Syntax highlighting, indentation, folding and snippets

## Requirements

The `bud` compiler, built from this repository (`npm run build && npm link`). If VS Code cannot find it, set `floral.compilerPath`.

## Settings

| Setting | Default | |
|---------|---------|---|
| `floral.compilerPath` | `bud` | Compiler command or path |
| `floral.check` | `onType` | `onType`, `onSave` or `off` |
| `floral.runArguments` | `[]` | Extra arguments for run and build |

## Limits

The compiler stops at the first error. Errors that only the C++ compiler finds appear when you run or build. Completion and navigation read declarations from the text, so the type of a computed value may be unknown; every method is then offered.

The spawn tree is read from the source (`bud --graph`), so it shows what can run, not what did. A call or spawn of a function value or lambda variable is marked unknown, a method call on a base class shows the base class's method, and outside classes, functions nothing calls are not shown. It refreshes as `floral.check` says, and keeps the last whole tree while the file has an error.

## Development

`node test.js` checks the extension. `./rebuild-extension.sh` packages the `.vsix`; install it from Extensions > `...` > Install from VSIX.

## License

MIT
