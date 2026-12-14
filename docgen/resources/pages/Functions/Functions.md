# Functions

Functions are declared with `def` or `function`. The return type follows `->` and defaults to `None` if omitted, except for functions with [untyped parameters](#untyped-parameters).

```
def add(Int a, Int b) -> Int:
    return a + b

def greet(String name):
    print("hello", name)
```

Functions, types and classes can be used above their declaration, so functions can call each other in any order. Two limits: a function that reads a global cannot be called above that global's `let`, and two classes cannot call each other's methods.

## Parameters

A parameter is written as `Type name`, or just `name` (see below). Shared parameters use `shared Type`:

```
def increment(shared Int counter):
    counter = counter + 1
```

Lists and structs are copied when they cross a call or `spawn`; class objects never are. In the editor, a parameter's declaration shows `copy` or `ref` in front of its type.

A call and a `spawn` have the same effect on the caller. For a list or struct parameter:

| Parameter | What the function gets | Copied |
|---|---|---|
| `List<T> x` | its own full copy, nested data included. Changes are not seen by the caller | yes |
| `const List<T> x` | read-only access | no on a call, yes on `spawn` |
| `shared List<T> x` | the caller's shared value, locked | no |
| `unsafe List<T> x` | the caller's [unsafe](/Floral/Variables/Variables.html) data, no lock | no |

Class objects are always references, so a parameter that takes one must be marked: `const` to only read it, `shared` to change it (the argument is then made with `shared x = ...`, or is a new object such as `Bag()`; `shared Bag?` also takes `None`). An override marks its parameters as the base does. A `const` parameter is not copied on a call, so if the same data is changed during the call (through a global, say) the function sees the change.

Only `unsafe` data can be passed to an `unsafe` parameter. Such a parameter cannot be reassigned, change its items or fields instead, and a function that has one cannot be used as a value.

A plain list or struct parameter is an error when the function never changes it (copying it on every call would be wasted: mark it `const`), and when it does change it (the caller would not see the change): use `shared` to change the caller's value, or take it as `const` and copy it with `copy()` when a copy is what you want:

```
def fill(shared List<Int> items):
    items.push(1)

def withBonus(const List<Int> scores) -> List<Int>:
    let mine = copy(scores)
    mine.push(100)
    return mine
```

Builtin methods such as `forEach` hand their callback the list's own items.

## Default values

A typed parameter of a `def` can have a default. It is evaluated again on every call that leaves the argument out, with names meaning what they mean where the function is defined. `shared` and `unsafe` parameters cannot have one.

```
def add(Int x, Int y = 1) -> Int:
    return x + y

add(2)          // 3
add(2, 5)       // 7
```

## Overloading

Several top level functions, or several constructors of a class, can share a name when their parameter types differ. `const`, `shared` and `unsafe` alone do not tell two apart.

```
def show(Int x):
    print("number", x)

def show(String s):
    print("text", s)
```

A call picks the one whose parameter types are exactly the argument types, else the only one that takes them. If none does, or more than one, it is an error that lists them. Methods cannot be overloaded yet, a function with untyped parameters cannot be, and an overloaded name cannot be used as a value: wrap it in a lambda.

## Returning objects

A `const` object stays `const` and a `shared` one stays `shared` when returned, so the return type says so: `-> const Bag`, `-> shared Bag`.

## Nesting

`def` cannot be nested inside a function or block: move it to the top level or use a lambda.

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
- A shared argument stays shared inside the function. Any other list, struct or object is `const` there: it is not copied, and changing it is an error (use `copy()` for a private list or struct).
- Such a function must be declared at the top level. It can be exported, called and spawned, but not used as a value: wrap it in a lambda with typed parameters.
- Class methods do not support untyped parameters yet.
- A body that is never called is not checked.

## Named arguments

Arguments can be passed by parameter name, written `name: value`. Positional arguments come first, and every parameter without a default must be given. Function values, `print` and other variadic builtins, and `cppFunction` declarations only take positional arguments.

```
def box(Int width, Int height):
    print(width, height)

box(height: 2, width: 1)
box(1, height: 2)
```

`x = 5` in an argument is an assignment, and passes the new value: `print(x = 5)`.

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

Anonymous functions are written with `lam` or `lambda`. The return type can usually be left out. Parameters that take an object, list or struct are marked `const` or `shared` like function parameters (lists and structs also allow `unsafe`).

```
let double = lambda(Int x) -> Int: x * 2

let nums = [1, 2, 3]
let tripled = nums.map(lambda(Int x) -> Int: x * 3)
```

A lambda body is a single expression. A lambda keeps the values its local variables had when it was made. Lists, structs and objects are the same ones, not copies, and globals and `shared` values are read when it runs.

```
def demo:
    let n = 1
    let f = lam() -> Int: n
    n = 2
    print(f())   // 1

demo()
```

## Functions as values

A named function, or a builtin such as `print`, `toString` or `toInteger`, can be passed where a function is expected:

```
let strings = ["1", "2", "3"]
let nums = strings.map(toInteger)
nums.forEach(print)
```

A function can also be kept in a variable or a struct field and called there. `spawn f` without a call is a function that starts `f` on a new thread, see [Threading](/Floral/Threading/Threading.html).
