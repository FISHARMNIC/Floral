# Control Flow

## if / elif / else

```
if(x > 0):
    print("positive")
elif(x == 0):
    print("zero")
else:
    print("negative")
```

A `shared Bool` can be used directly as a condition:

```
shared Bool flag = false
if(flag):
    print("flag is set")
```

## a if cond else b

An `if ... else` inside an expression picks one of two values:

```
let label = "fast" if ms < 100 else "slow"
let grade = "A" if n >= 90 else "B" if n >= 80 else "C"
let Int? found = x if x > 10 else None
```

Both sides must have the same type, except that `None` on one side makes the result the other side's `T?`.
The `if` must be on the same line as the value before it.

## while

```
let i = 0
while(i < 10):
    print(i)
    i = i + 1
```

## repeat

`repeat(let i = start, n)` runs the block while the counter is less than `n`. The counter is a new `Integer` local to the loop, starts at `start`, and goes up by 1. The end value `n` is exclusive, it is not a count:

```
repeat(let i = 0, 3):
    print(i)        // prints 0, 1, 2
```

```
repeat(let i = 5, 8):
    print(i)        // prints 5, 6, 7
```

## break

Exits the nearest enclosing loop.

```
while(true):
    if(done):
        break
```

## continue

Skips the rest of the body and moves to the next iteration of the nearest enclosing `while` or `repeat`.

```
repeat(let i = 0, 5):
    if(i % 2 == 0):
        continue
    print(i)        // prints 1, 3
```

## try / catch

`try:` runs its block. If a runtime error is raised inside it, the `catch(e):` block runs and `e` is a `String` holding the error message.

```
try:
    let n = "abc".toInteger()
    print(n)
catch(e):
    print("could not convert:", e)
```

Thread cancellation (from `timeout`) is never caught, so it always unwinds the thread.

## Operators

| Operator | Meaning |
|----------|---------|
| `**` | exponentiation |
| `==, !=` | equality |
| `<, >, <=, >=` | comparison |
| `+, -, *, /, %` | arithmetic |
| `&&, \|\|` | logical and / or |
| `!` | logical not |

`**` is right associative and binds tighter than unary minus, so `-2 ** 2` is `-4` and `2 ** 3 ** 2` is `2 ** 9`. An `Integer ** Integer` is an `Integer`; if either operand is a `Float` the result is a `Float`. An `Integer` power with a negative exponent gives `0`.

`%` is the remainder (modulo). The result takes the sign of the left operand. If either operand is a `Float` the result is a `Float`. Dividing or taking the remainder of integers by zero is a runtime error that `try`/`catch` can handle.

```
print(7 % 3)        // 1
print(-7 % 3)       // -1
```

```
print(2 ** 10)      // 1024
print(2.0 ** 0.5)   // 1.4142...
```

## Inline C++

Raw C++ can be embedded with `cpp(...)`. To use an expression as a value, give its type first:

```
let raw = cpp(Int, "std::rand() % 100")
```

## Declaring C++ names

`declare` says that something already exists in C++. `const` values and functions can be declared, at the top level. Add `= "name"` when the C++ name differs, and `export` to use it from an importing file.

```
cpp("#include <climits>")
cpp("#include <cmath>")

declare const Int INT_MAX
declare def hypot(Float a, Float b) -> Float = "std::hypot"

print(INT_MAX, hypot(3.0, 4.0))
```

## C++ types and functions

`cppType("name")` names a C++ type. `cppFunction(ReturnType, "name", ArgType, ...)` declares a C++ function, and calls to it are type checked. A namespaced function is called by its last name. C++ types are passed by reference.

```
cpp("#include <cmath>")
cpp("#include <ctime>")
cppFunction(Float, "std::hypot", Float, Float)

let cppType("std::tm") when
print(hypot(3.0, 4.0))
```
