# Variables

## let

Declares a normal variable. Type is inferred from the right-hand side. An explicit type annotation is optional.

```
let x = 42
let name = "alice"
let List<String> words = ["hello", "world"]
let Int x = 10
```

## shared

Declares a variable as a shared reference. Shared variables can be safely read and written from multiple threads.

```
shared counter = 0
shared List<String> names = ["alice", "bob"]
```

Accessing an unshared global variable from inside a function produces a warning. Use `shared` for any variable that will be read or written across thread boundaries.

## const

Declares an immutable value. No warning is produced when accessing a global `const` from inside a function.

```
const MAX = 100
const GREETING = "hello"
```

The compiler rejects reassigning a `const`, assigning to its elements or fields, and calling `push`, `pop`, `pushFront`, `popFront`, `delete`, `resize` or `sort` on it. Lists and structs reached through it are `const` too. Parameters can be declared `const` in the same way:

```
type Box = {List<Int> items}

def count(const Box b) -> Int:
    // b.items.push(1) would not compile
    return b.items.length()

const box = Box { items: [1, 2] }
print(count(box))   // 2
```

Inside a thread, assigning a list or struct gives a reference: after `let b = a`, `b = a`, `let row = grid[0]`, `let xs = box.xs` or `let v = maybe!`, both names refer to the same data. A copy is made where a reference would get around a keyword or reach another thread:

- the value is `shared` (a reference would skip its lock), `const` or `restricted` (it would let the value be changed),
- the value is read from, or stored into, a plain field of a class that is not `local`, since other threads can reach the object,
- it is passed to a call or `spawn` (see [Functions](/Floral/Functions/Functions.html)).

To get a separate list or struct, use `copy(x)`. It copies everything nested inside too, and works on `shared` and `const` values. Class objects are never copied.

```
let snapshot = copy(scores)
snapshot.push(100)   // scores is unchanged
```

Using a const list or struct where it could be modified (storing it in another list or struct, passing it to a non-const parameter, returning it) also makes a deep copy. A `const` made from a mutable list is not a copy, so it still sees later changes.

## restricted

Declares a variable that can only be written to by the current functional scope (i.e. a `while` statement doesnt matter). This includes its items and fields, and methods that change it such as `push`. Other threads may read it, and it has no lock, so it is faster than `shared`.

A restricted `Int`, `Float`, `Bool` or `Byte` is atomic: a reader on another thread always sees a whole, current value. A restricted `String`, list, struct or object is several values in memory, and a reader on another thread can see it half replaced, so a global or a class field of those types gives a warning. Use `shared` for it, or declare it `unsafe restricted` to say that is intended and silence the warning.

```
restricted x = 100

def jon:
    print(x) // an atomic read
    // x = 123 <- not allowed, compiler throws error

repeat(let i = 0, 10):
    x = i // the only writer

unsafe restricted String status = "idle" // no warning, a reader may see it half written
```

## unsafe

A list or struct that any function or thread may read and write, with no lock. Use it when `shared` is too slow.

```
unsafe screen = genlist<Byte>(1024)

def paint(unsafe List<Byte> out, Int at):
    out[at] = (255).toByte()

paint(screen, 0)
await spawn paint(screen, 1)   // the same list, not a copy
```

Keeping it correct is up to you. Threads may write different items at the same time. Nothing may change a list's size, or touch an item another thread is writing, while threads use it: that can corrupt memory or crash.

`unsafe` can be used on variables, class fields and parameters. `let b = screen` refers to the same data, but `b` is not `unsafe`.
