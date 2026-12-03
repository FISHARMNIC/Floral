# Functions

Functions are declared with `def` or `function`. The return type follows `->` and defaults to `None` if omitted, except for functions with [untyped parameters](#untyped-parameters).

```
def add(Int a, Int b) -> Int:
    return a + b

def greet(String name):
    print("hello", name)
```

## Parameters

A parameter is written as `Type name`, or just `name` (see below). Shared parameters use `shared Type`:

```
def increment(shared Int counter):
    counter = counter + 1
```

A local struct or list parameter's mutations won't be visible across spawn/call boundaries. Declare such parameters `shared` or `const` instead:

```
def fill(shared List<Int> items):
    items.push(1)
```

## Untyped parameters

A function with a parameter that has no type is compiled once for each combination of argument types, and its body is checked for each of them. Typed and untyped parameters can be mixed:

```
def add(a, b):
    return a + b

add(1, 2)
add("a", "b")
add(1, "b")    // error: Operator '+' cannot be used with 'Integer' and 'String'
```

- Without `->` the return type is inferred, and all returns must agree. A recursive call needs `->`, or an earlier non-recursive `return`.
- A shared argument stays shared inside the function. A const argument is copied, as for a typed parameter.
- Such a function must be declared at the top level. It can be exported, called and spawned, but not used as a value: wrap it in a lambda with typed parameters.
- Class methods do not support untyped parameters yet.
- A body that is never called is not checked.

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
