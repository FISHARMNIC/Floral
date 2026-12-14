# Modules

Files import from each other much as in JavaScript.

```
// file 1
export type Human = {String name, Int age}

export def worker(Int a, shared String shaStr, const Human human):
    print("Got a: ${a}")
    shaStr = "OKAY"
    print("Hello ${human.name} who is ${human.age} years old")
```

```
// file 2
import "module_export" as myModule

let a = 123
shared b = "hi"
let myModule.Human c = myModule.Human{name: "Nico", age: 19}

myModule.worker(a, b, c)
print(b)
```

The path is relative to the importing file. A library kept elsewhere is imported by name, in angle brackets:

```
import <sdl> as sdl
```

Libraries come with `bud`, in the `lib/` folder of its install: `import <name>` finds `name.bud` or `name/name.bud` there. They are [timer](/Floral/Libraries/Timer.html), [pool](/Floral/Libraries/Pool.html), [sdl](/Floral/Libraries/SDL.html) and [widget](/Floral/Libraries/Widget.html).

Your own library folders can be added with a `"libs"` entry in a `.bconfig`: a folder, or a list of folders, relative to it. `bud` uses the nearest `.bconfig` that has one, from the main file's folder up, and looks there before its own `lib/`.

```
{
    "libs": "../shared",
    "scripts": { "run": "bud --run main.bud" }
}
```

A library that wraps C or C++ code brings in its source with `cppInclude` and can name the build flags it needs, so programs that import it need no extra `--cflags`:

```
cppInclude("./sdl.cpp")
cppFlagsFrom("sdl2-config", "--cflags", "--libs")   // runs the program when building, its output are the flags
cppFlags("./glue/gpu.mm", "-framework", "Metal")    // flags as written; ./ and ../ are files next to this .bud
```

`cppFlagsFrom` runs the program directly (no shell), and only when building, never for `--check`. If it fails, the build stops.

A variable declared earlier can be exported by name:

```
let count = 0
export count
```

Variables, functions, types and classes can be exported. Everything a module exports is reached through its alias, types too (`myModule.Human`, `List<myModule.Human>`), so modules and the importing file can use the same names without clashing.

To use some of them without the alias, name them: `import Counter, twice from "counter"`. Types, classes, functions and variables all work, and the alias form can still be used for the same file. A name that is already taken in the importing file is an error, and so is naming one the module does not export.

```
import Pair, twice from "helper"
let Pair p = Pair{a: 1, b: 2}
print(twice(p.a))
```

```
// file 1
export class Counter:
    let count = 0
    def next -> Int:
        count = count + 1
        return count
```

```
// file 2
import "counter" as c

let c.Counter a = c.Counter()
print(a.next())
```

A generic class is constructed the same way: `c.Box<Int>()`.