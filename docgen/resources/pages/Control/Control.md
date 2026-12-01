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

## while

```
let i = 0
while(i < 10):
    print(i)
    i = i + 1
```

## repeat

Runs the block once per value of a counter. The counter is a new `Integer` local to the loop.

```
repeat(i, 3):
    print(i)        // prints 0, 1, 2
```

Start the counter at a given value with `let`. The loop runs while the counter is less than the second argument (the upper bound is exclusive, it is not a count):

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
repeat(i, 5):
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

```
print(2 ** 10)      // 1024
print(2.0 ** 0.5)   // 1.4142...
```

## Inline C++

Raw C++ expressions can be embedded with `cpp(...)`:

```
let raw = cpp("std::rand() % 100")
```
