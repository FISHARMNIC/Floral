# Modules

Files can be imported and exported in a JS-like fashion

```
// file 1
export type Human = {String name, Int age}

export def worker(Int a, shared String shaStr, Human human):
    print("Got a: ${a}")
    shaStr = "OKAY"
    print("Hello ${human.name} who is ${human.age} years old")
```

```
// file 2
import "module_export" as myModule;

let a = 123
shared b = "hi"
let myModule.Human c = myModule.Human{name: "Nico", age: 19}

myModule.worker(a, b, c)
print(b)
```

A variable declared earlier can be exported by name:

```
let count = 0
export count
```

Variables, functions, types and classes can be exported. Everything a module exports is reached through its alias, types too (`myModule.Human`, `List<myModule.Human>`), so modules and the importing file can use the same names without clashing.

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