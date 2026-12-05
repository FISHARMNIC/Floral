**!!NOTICE!! (Extension was made by AI)**

# Floral Language

VS Code support for the Floral programming language (`.bud` files).

## Features

- **Errors and warnings** from the real compiler, as you type
- **Completion** for keywords, your declarations, built-ins, methods after `.`, and imported modules
- **Hover** with signatures and the `//` comments above a declaration
- **Go to definition**, including into imported files
- **Signature help** while typing arguments
- **Outline** and breadcrumbs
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

## Development

`node test.js` checks the extension. `./rebuild-extension.sh` packages the `.vsix`; install it from Extensions > `...` > Install from VSIX.

## License

MIT
