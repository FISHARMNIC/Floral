# Functions

Functions are declared with `def` or `function`. Parameters require explicit types. The return type follows `->` and defaults to `None` if omitted.

```
def add(Int a, Int b) -> Int:
    return a + b

def greet(String name):
    print("hello", name)
```

## Parameters

Each parameter is written as `Type name`. Shared parameters use `shared Type`:

```
def increment(shared Int counter):
    counter = counter + 1
```

A local struct or list parameter's mutations won't be visible across spawn/call boundaries. Declare such parameters `shared` or `const` instead:

```
def fill(shared List<Int> items):
    items.push(1)
```

## Named arguments

Arguments can be passed by parameter name. Positional arguments come first, and every parameter without a default must be given. Function values, `print` and other variadic builtins, and `cppFunction` declarations only take positional arguments.

```
def box(Int width, Int height):
    print(width, height)

box(height = 2, width = 1)
box(1, height = 2)
```

## Function types

`Function<Return, Arg1, Arg2, ...>` is the type of a function value:

```
def total(String a, String b) -> Int:
    return "${a}${b}".length()

let Function<Int, String, String> f = total
```

## Return type

```
def clamp(Int x, Int lo, Int hi) -> Int:
    if(x < lo): 
        return lo
    if(x > hi): 
        return hi
    return x
```

## Lambdas

Anonymous functions are written with `lam` or `lambda`. A return type annotation is required when passing to methods like `map`.

```
let double = lambda(Int x) -> Int: x * 2

let nums = [1, 2, 3]
let tripled = nums.map(lambda(Int x) -> Int: x * 3)
```

A lambda body is a single expression. Lambdas capture the surrounding scope by reference.

## First-class functions

Named functions and built-in converters can be passed directly without wrapping in a lambda:

```
let strings = ["1", "2", "3"]
let nums = strings.map(toInteger)
```
