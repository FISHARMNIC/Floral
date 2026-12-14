# Types

## Primitives

| Type | Description | Example |
|------|-------------|---------|
| `Integer` / `Int` | 64-bit signed integer | `42` |
| `Float` | 64-bit float | `3.14` |
| `String` | UTF-8 string | `"hello"` |
| `Bool` | true or false | `true` |
| `Byte` | 8-bit unsigned integer, 0-255 (`uint8_t`) | `let Byte b = (65).toByte()` |
| `Complex` | Complex number with `Float` parts | `complex(1.0, 2.0)` |
| `None` | No value (return type only) | |

Their methods and conversions are on [Numbers](/Floral/Types/Numbers.html) and [Strings](/Floral/Types/Strings.html).

`Float` values print with up to 17 significant digits: `3.5` prints as `3.5`, but `0.1` prints as `0.10000000000000001`.

## Generic types

Generic types take type parameters in angle brackets.

| Type | What it is |
|------|------------|
| `List<T>` | An ordered, resizable list |
| `T?` (`Optional<T>`) | A value or `None` |
| `Function<R, A, B, ...>` | A function that takes `A, B, ...` and returns `R` |
| `Handler<T>` | A running thread, from `spawn` |
| `Future<String>` | A message on its way, from `receive()` |
| `Channel<T>` | A queue between threads |
| `Signal<T>` | A value that threads wait for |
| `TimeoutResponse<T>` | What `timeoutMs` and `cancelWhen` return |

### `List<T>`

An ordered, resizable list of elements of type `T`. See [Lists](/Floral/Types/Lists.html) for methods and `genlist`.

```
let List<String> names = ["alice", "bob"]
let nums = [1, 2, 3]    // inferred as List<Integer>
```

An empty list has no elements to infer from, so it needs a type:

```
let List<Int> a = []
```

### `Function<R, A, B, ...>`

The type of a named function or lambda. The return type comes first, then the parameters. `Function<None>` takes nothing and returns nothing.

```
def add(Int a, Int b) -> Int:
    return a + b

let Function<Int, Int, Int> f = add
let Function<None, String> show = lam(String s): print(s)

show("${f(1, 2)}")   // 3
```

A function value takes positional arguments only. A parameter's `const` or `shared` is part of the type: `Function<None, shared Int>`.

### `Handler<T>`

Returned by `spawn`. A running thread whose return value will be a `T`, or `None` for a function that returns nothing.

```
def compute() -> Int:
    return 42

let h = spawn compute()
let result = await h    // result is an Int
```

| Method | Description |
|--------|-------------|
| `await h` | Waits for the thread and gives its value |
| `.done()` | `true` once the thread has finished |
| `.send(msg?)` | Sends a `String` to the thread |
| `.receive()` | A `Future<String>`: the thread's next message |
| `.canReceive()`, `.pending()` | Whether there are unread messages, and how many |
| `.onFinish(fn)` | Runs `fn` when the thread ends |

See [Threading](/Floral/Threading/Threading.html).

### `Future<String>`

What `receive()` gives. `await` it to get the message, see [Threading](/Floral/Threading/Threading.html).

### `Signal<T>`

A `Signal<T>` lets threads wait until another thread gives them a value. Declare it `shared` so every thread can reach it.

```
shared Signal<Int> sig

def worker:
    print("waiting...")
    let val = sig.wait()
    print("got", val)

let h = spawn worker()
sleepMs(10)   // a notify before the wait is not seen
sig.notify(42)
await h
```

| Method | Does |
|---|---|
| `wait()` | Blocks until the next `notify` and returns its value. |
| `notify(value)` | Sets the value and wakes every waiting thread. Without a value it uses the zero value of `T`. |

A `Signal` does not keep a value for later. To queue values, use a [Channel](/Floral/Threading/Threading.html).

### `Channel<T>`

A queue that any number of threads send to and receive from, see [Channels](/Floral/Threading/Threading.html).

### `TimeoutResponse<T>`

Returned by `timeoutMs`. Contains the result of a timed wait on a `Handler<T>` or a `Future<String>`.

| Field | Type | Description |
|-------|------|-------------|
| `fail` | `Bool` | `true` if the thread did not finish, or no message arrived, in time |
| `res` | `T` | The thread's return value - only valid when `fail` is `false` |

```
let result = timeoutMs(spawn compute(), 500)

if(result.fail):
    print("timed out")
else:
    print(result.res)
```

### `T?` (optional)

A value or nothing. `T?` and `Optional<T>` are the same type.

```
let Int? age = None
age = 30                       // a T converts to T? wherever one is expected

print(age?)                    // true if it holds a value
print(age!)                    // the value, throws a catchable error if empty
print(age.valueOr(0))          // the value, or the fallback
```

Inside `if(x?):` a local variable or parameter reads as its value, without `!`. That is not done for anything another thread could empty after the check: `shared` values, class fields, and globals read inside a function.

`if (let n = x):` reads the optional once and names its value. The branch runs only if there was one, and `n` cannot be reassigned. It works after `elif` too, and on any expression:

```
if(let user = find(id)):
    print(user.name)
elif(let guest = lastGuest):
    print("guest", guest.name)
```

`while (let n = x):` reads `x` again before every pass and stops once it is empty, which walks a chain without any `!`:

```
let walker = first.getNext()
while(let node = walker):
    print(node.getValue())
    walker = node.getNext()
```

`const n = x` works in both places: `n` is read only, as with a `const n = ...` declaration. It refers to the same value (a `shared x` is read as a copy), and storing it somewhere it could be changed copies a list or struct and is an error for an object.

```
if(const user = find(id)):
    print(user.name())
```

In the editor, `n` gets a `ref` hint when it names the same value as `x` (a class object, or a list in a plain local) and `copy` when `x` is shared, as for `let n = x`.

`f?.(args)` and `obj?.method(args)` call only when there is something to call; otherwise nothing happens and the arguments are not evaluated. The result is `R?` (never `R??`), and a call that returns nothing just runs or does not.

```
let Function<Int, Int>? twice = None
print(twice?.(4))    // None
```

A `shared T?` (a global, or a shared class field such as `shared Node? next`) takes its lock once for each `x?`, `x!`, `x.valueOr(d)` and assignment. `x!` gives a copy, so two of them can see different values, and `x!.push(1)` changes the value inside under the lock. Read a shared optional with `if (let n = x):`: `if(x?):` followed by `x!` warns, since another thread can empty it in between.

```
class Node:
    let value = 1
    shared Node? next

    def getValue() -> Int:
        return value

    def nextValue() -> Int:
        if(let n = next):      // one locked read
            return n.getValue()
        return -1
```

## Type aliases

`type Name = OtherType` is another name for a type. Like structs and classes, it can be used above its declaration.

```
type Id = Int | String
type Numbers = List<Int>

let Id id = 5
```


It cannot be generic, and `shared`, `const` and `unsafe` go on the variable, not on the alias. A union cannot be assigned to a wider union yet.

## Unions

`A | B` is a value that holds one of several types: `Int`, `Float`, `Bool`, `String`, `Byte`, and structs made only of those (and of unions of them). Lists, class objects, functions and `T?` cannot be in one.

A type may be wrapped in parentheses: `let (Int | Bool) flag = true` is the same as `let Int | Bool flag = true`.

```
type Resize = {Int width, Int height}
type Stop = {String why}

def handle(Int | Resize | Stop msg) -> String:
    if (msg is Stop):
        return "stop: ${msg.why}"
    elif (msg is Resize):
        return "resize to ${msg.width}x${msg.height}"
    else:
        return "add ${msg + 1}"          // only Int is left
```

A value of a member type goes wherever the union is expected, and a struct is copied on the way in. A union can be printed, passed on, returned, stored and sent over a `Channel`. To do anything else with it, ask which type it holds:

* `x is T` is `true` if it holds a `T`.
* Inside `if (x is T):` a local variable or parameter reads as a `T`, read only. In a later `elif` or `else` of the same chain it reads as the last type left.
* A field, or a global read inside a function, is not narrowed: copy it into a local first.

A union needs a value (there is no empty one) and cannot be `shared`. `const` goes in front: `const Int | String x`.

## C++ types

`cppType("name")` names a type that exists in C++, see [Control flow](/Floral/Control/Control.html).

## User-defined types (structs)

Define a struct with `type Name = {...}`. See [Structs](/Floral/Types/Structs.html). To group data with methods, see [Classes](/Floral/Classes/Classes.html).

## Shared types

Prefix a type with the word `shared` to make it a shared reference, safe to pass across threads.

```
def worker(shared Int n):
    n = n + 1

def worker2(shared String msg):
    print(msg)
```

`shared List<Int>` is a shared list. The `shared` modifier applies to the outermost type only - `List<shared Int>` is not valid. Class types are the exception: `List<shared Inbox>` is a list of [shared objects](/Floral/Classes/Classes.html).
