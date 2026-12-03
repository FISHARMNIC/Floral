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

Using a const list or struct where it could be modified (`let b = a`, storing it in another list or struct, passing it to a non-const parameter, returning it) makes a deep copy. A `const` made from a mutable list is not a copy, so it still sees later changes.

## restricted

Declares a variable that can only be written to by the current functional scope (i.e. a `while` statement doesnt matter). This is is not recommended to be used on important data (due to possible torn reads) and should only be used in programs that require more speed, as `shared` has an overhead

```
restricted x = 100

def jon:
    print(x) // non-atomic read
    // x = 123 <- not allowed, compiler throws error

repeat(let i = 0, 10):
    x = i // is allowed, but is not atomic
```
