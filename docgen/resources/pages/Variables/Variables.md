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

Changing an unshared global from inside a function or lambda is an error, and reading one produces a warning. Use `shared` for any variable that will be read or written across thread boundaries.

A plain list or struct parameter is a copy, so a function that changes it, or never changes it, is an error: mark it `shared` to change the caller's value, or `const` (and use `copy()` for a private copy). Putting a shared list inside another list is an error too: write `copy(x)` if a copy is meant.

A shared `Int`, `Float`, `Bool` or `Byte` needs no lock: reads and writes are atomic, and an update such as `counter = counter + 1` is a single atomic operation, so threads updating it at once lose nothing. It costs about as much as a plain variable. Other types (strings, lists, structs) are behind a lock.

In a hot loop, read a shared value into a local once (`let n = iters`) instead of on every step: each read has to fetch the current value.

The `restricted` keyword was removed: use `shared` for values other threads read, or `unsafe` for a list or struct you manage yourself.

## Globals inside functions

A global object, list or struct that is not `shared` (or `unsafe`) reads as `const` inside a function or lambda: it cannot be changed there, also through a local name, a parameter or a list callback, or stored for later. Declare it `shared` to change it.

## const

A `const` object cannot be put in a list, struct or field that could be changed. A `let` that received a `const` object stays read-only but may be given another one.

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

- the value is `shared` (a reference would skip its lock) or `const` (it would let the value be changed),
- the value is read from, or stored into, a plain field of a class that is not `local`, since other threads can reach the object,
- it is passed to a call or `spawn` (see [Functions](/Floral/Functions/Functions.html)).

To get a separate list or struct, use `copy(x)`. It copies everything nested inside too, and works on `shared` and `const` values. `copy()` of a class object copies it and what it holds (see Classes).

`shareCopy(x)` gives a new `shared` value holding such a copy. A `-> shared` method that returns a field which is not `shared` hands out a copy like that, and warns: write `return shareCopy(field)` to say that is meant, or make the field `shared`.

```
let snapshot = copy(scores)
snapshot.push(100)   // scores is unchanged
```

Using a const list or struct where it could be modified (storing it in another list or struct, passing it to a non-const parameter, returning it) also makes a deep copy. A `const` made from a mutable list is not a copy, so it still sees later changes.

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
