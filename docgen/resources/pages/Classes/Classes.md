# Classes

A class groups fields with the methods that use them. Fields are declared with `let`, `shared`, `restricted` or `const`. Methods are declared with `def`.

```
class Counter:
    shared total = 0
    let name = ""

    def constructor(String label):
        name = label

    def __log:
        print("${name}: ${total}")

    def add(Int n):
        total = total + n
        __log()

let c = Counter("hits")
c.add(2)
```

Inside a method, fields and other methods are used by name, without a prefix. `constructor` is optional and runs when the object is created with `Counter(...)`.

## Visibility

Methods are called from outside with `object.method()`. Methods whose names start with `__` are private. Fields are private too: add a method to read or change them.

## References

Objects are references. Assigning an object, passing it to a function, or passing it to a spawned function never copies it. Make a field `shared` if more than one thread writes it. A method that changes a plain field (by assigning it, its items, or calling `push` and similar) gives a warning, except in the constructor. Objects themselves cannot be declared `shared`.

A `restricted` field can be written by the class's methods. As with other restricted variables, access from several threads is not atomic.

## Threads

A method can be spawned from outside (`spawn c.add(1)`) or from inside the class (`spawn __log()`). The thread keeps the object alive while it runs.

There is no automatic destructor. If a class starts threads that loop, give it a method that tells them to stop and call it, otherwise the program waits for them at exit.

```
class Worker:
    restricted stop = false
    let List<Handler<None>> handlers = []

    def __run:
        while(!stop):
            sleep_ms(1)

    def constructor:
        handlers.push(spawn __run())

    def destroy:
        stop = true
        await handlers[0]

let w = Worker()
w.destroy()
```

## Generic classes

Type parameters go after the class name. The last one may be variadic (`...Args`), for use inside `Function<...>` or another generic class's type arguments.

```
class Box<T>:
    let List<T> items = []

    def add(T item):
        items.push(item)

class Runner<R,...Args>:
    let List<Function<R,...Args>> jobs = []

    def add(Function<R,...Args> job):
        jobs.push(job)

let b = Box<Int>()
b.add(1)
let r = Runner<None>()
```

Type arguments are always written out, and cannot be shared types. Generic classes compile to C++ templates, so misuse of a value of type `T` inside the class (such as `item + 1` when `T` cannot be added) is reported by the C++ compiler. If the class calls a variadic function, for example `job()`, the number of types given for `...Args` must match the number of arguments in that call.

## Not supported yet

Inheritance and using a method as a value.
