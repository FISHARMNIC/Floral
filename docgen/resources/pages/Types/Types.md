# Types

## Primitives

| Type | Description | Example |
|------|-------------|---------|
| `Integer` / `Int` | 64-bit signed integer | `42` |
| `Float` | 64-bit float | `3.14` |
| `String` | UTF-8 string | `"hello"` |
| `Bool` | true or false | `true` |
| `Byte` | 8-bit unsigned integer, 0-255 (`uint8_t`) | `let Byte b = 65.toByte()` |
| `None` | No value (return type only) | |

`Float` values print with up to 17 significant digits: `3.5` prints as `3.5`, but `0.1` prints as `0.10000000000000001`.

## Generic types

Generic types take a type parameter in angle brackets.

### `List<T>`

An ordered, resizable list of elements of type `T`. See [Lists](/Floral/Methods/Lists.html) for methods and `genlist`.

```
let List<String> names = ["alice", "bob"]
let nums = [1, 2, 3]    // inferred as List<Integer>
```

An empty list has no elements to infer from, so it needs a type:

```
let List<Int> a = []
```

### `Handler<T>`

Returned by `spawn`. Represents a running thread whose return value will be of type `T`.

```
def compute() -> Integer:
    return 42

let h = spawn compute()
let result = await h    // result is Integer
```

### `Future<String>`

What `receive()` gives. `await` it to get the message, see [Threading](/Floral/Threading/Threading.html).

### `Signal<T>`

A synchronisation primitive for broadcasting a value to waiting threads. Declare as `shared` so multiple threads can access it.

| Method | Description |
|--------|-------------|
| `.wait()` | Blocks until `.notify()` is called; returns the value of type `T` |
| `.notify(value?)` | Wakes all waiting threads and sets the carried value; defaults to zero value of `T` |

```
shared Signal<String> sig

def listener:
    let msg = sig.wait()
    print("received:", msg)

spawn listener()
sig.notify("hello")
```

### `TimeoutResponse<T>`

Returned by `timeout`. Contains the result of a timed wait on a `Handler<T>` or a `Future<String>`.

| Field | Type | Description |
|-------|------|-------------|
| `fail` | `Bool` | `true` if the thread did not finish, or no message arrived, in time |
| `res` | `T` | The thread's return value - only valid when `fail` is `false` |

```
let result = timeout(spawn compute(), 500)

if(result.fail):
    print("timed out")
else:
    print(result.res)
```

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

`shared List<Int>` is a shared list. The `shared` modifier applies to the outermost type only - `List<shared Int>` is not valid.
