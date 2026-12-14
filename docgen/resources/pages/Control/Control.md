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

`repeat(item of list)` runs the block once for each item. `item` is what `let item = list[i]` gives, so assigning to it does not change the list. The length is read on each pass.

```
repeat(word of ["a", "b"]):
    print(word)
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

Thread cancellation (from `timeoutMs`) is never caught, so it always unwinds the thread.

## Testing a union

`x is T` asks which type a [union](/Floral/Types/Types.html) holds.

## Operators

| Operator | Meaning |
|----------|---------|
| `**` | exponentiation |
| `x += y` | short for `x = x + y`, the only one of its kind |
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

`cppType("name")` names a C++ type. `cppFunction(ReturnType, "name", ArgType, ...)` declares a C++ function, and calls to it are type checked. A namespaced function is called by its last name. C++ types are passed by reference, also to a new thread: nothing guards them there, keeping C++ values safe between threads is up to the C++ code.

```
cpp("#include <cmath>")
cpp("#include <ctime>")
cppFunction(Float, "std::hypot", Float, Float)

let cppType("std::tm") when
print(hypot(3.0, 4.0))
```

## GPU code (Metal)

`bud shaders.bud --metal -o shaders.metal` turns a file of functions into Metal Shading Language, so shaders can be written in Floral. The file is type checked like any other, and can import modules that the CPU side also uses (vector math, say).

GPU code is a subset: `Float` (32 bit on the GPU), `Int`, `Bool`, structs, functions, `let`/`const`, `if`, `while`, `repeat`, `break`/`continue`, the ternary, `math.*` and `.toFloat()`/`.toInteger()`. Lists, strings, classes, lambdas, optionals, `spawn`/`await` and `shared`/`unsafe` values are refused with an error. Metal also has no recursion.

Two things are still written in Metal: `declare def` names a function from an included `.metal` file (texture reads, say), and `cppInclude("file.metal")` pastes a file in place, which is where the entry points that call the Floral functions go. A struct that C++ (or Metal) defines can be named with `declare type`, the same way `declare def` names a function:

```
declare type Vec = {Float x, Float y, Float z} = "Vec3"   // C++: struct Vec3 { double x, y, z; }; Metal: float3
```

Floral checks its fields like any struct (`a.x`, `Vec{x: 1.0, y: 2.0, z: 3.0}`), but it is a plain C++ value, copied on assignment like a number: `let b = a` then `b.x = 5.0` leaves `a` alone. An ordinary struct is a shared handle to memory of its own, which is too slow for small math types made millions of times a second. In a module, `Vec` is that module's name for `Vec3`.

Each side takes only its own includes: `--metal` pastes `.metal` files and ignores the rest, and a normal build includes the rest and ignores `.metal` files. So the same file of functions can also be imported and run on the CPU, given a C++ file that defines the same names (`examples/longer/water/cpu_only` does this). `examples/longer/water` uses all of this.

```
import "vec" as v
cppInclude("prelude.metal")   // defines sample_red
declare def sampleRed(cppType("metal::texture2d<float>") t, Float u, Float w) -> Float = "sample_red"

def brightness(const v.Vec n, const v.Vec light) -> Float:
    return 0.3 + 0.7 * math.max(v.dot(n, light), 0.0)

cppInclude("entry.metal")     // fragment functions that call brightness()
```
