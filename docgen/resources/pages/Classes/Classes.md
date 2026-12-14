# Classes

A class groups fields with the methods that use them. Fields are declared with `let`, `shared`, `unsafe` or `const`. Methods are declared with `def`.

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

Inside a method, fields and other methods are used by name, without a prefix, or as `this.name` and `this.name()`. `this` alone is the object itself, so a method can `return this` to let calls chain: `Box().add(1).add(2)`. `this` can also be given to a `shared` parameter, as in `onClick(this)`: the object is shared from then on and its methods lock. `this.name` always means the field, also where a parameter has the same name (`this.name = name`). `constructor` is optional and runs when the object is created with `Counter(...)`.

## Visibility

Methods are called from outside with `object.method()`. Methods whose names start with `__` are private: only the class's own code calls them, also on other objects of the class (`child.__redraw()`), and so do its parent and child classes. Fields are private too: add a method to read or change them.

## References

Objects are references. Assigning an object, passing it to a function, or passing it to a spawned function never copies it. A parameter that takes an object is marked `const` (only read it) or `shared` (may change it), also in a lambda. Only `const` or `shared` objects can go to another thread, also inside a list or struct. A function or lambda cannot call a changing method on a global object unless it is `shared`.

## Shared objects

`shared inbox = Inbox()` makes an object every thread can use: each method call locks the object until it returns, so its plain fields need no `shared` and a check-then-change inside one method is atomic. A parameter or list item that must be such an object is written `shared Inbox`, `List<shared Inbox>`, or `shared Inbox?` for the object or `None`. Storing such a parameter keeps the object itself. A new object can be passed straight in (`add(Inbox())`, `[Inbox()]`), it becomes shared. A shared object variable cannot be given another object later.

```
class Node:
    shared Node? next
    def constructor(shared Node? n):
        next = n

shared tail = Node(None)
let head = Node(tail)
```

- The lock is released while the method waits in `sleepMs`, `await`, `receive` or `Signal` `wait`, so other threads can change the object meanwhile.
- A spawned method (`spawn inbox.run()`) takes no lock and may only change `shared` fields.
- An object in a plain `let` field (also inside a list, struct or `T?`) stays inside: the lock only covers this object's methods, so they may not return it, store it where others reach it, give it to a thread or send it. This holds for every class that is not `local`. Declare the field `shared` to hand it out; `shared` and `const` fields, new objects, `copy(field)` and `this` are unaffected. Private (`__`) methods may return it to the class's own code.
- Two calls are not atomic together, and two objects whose methods call each other can deadlock.

A `shared` `Int`, `Float`, `Bool` or `Byte` field is lock-free, see [shared](/Floral/Variables/Variables.html), so a flag or counter costs almost nothing, and `count = count + 1` in a method loses no change when threads call it at once.

## Locking across calls

Each method call locks a shared object by itself. `lock(obj):` holds that lock for a whole block, so several calls are one step for other threads. It is let go while the thread waits (`sleepMs`, `await`, `receive`, a signal), and two threads locking two objects in opposite orders block each other for good.

```
lock(account):
    if(account.balance() >= 10):
        account.take(10)
```

## Printing and copying

`print(obj)`, `"${obj}"` and `toString(obj)` show the class and its fields, `Dog(name: "rex", age: 3)`. A class with a `toString()` method shows what that returns instead. An object already being printed shows as `Name(...)`.

`copy(obj)` makes an independent object of the same class: its fields are copied too, nested objects and shared values included, and references among them stay the same shape. A function stored in a field still sees the objects it captured. `copy()` of a list or struct copies the lists and structs in it, and keeps referring to the objects in it.

## Const objects

A `const` object only allows methods that leave it unchanged. The compiler works this out: a method changes the object if it writes a field, also a `shared` one, calls such a method on itself or on a field, shares `this`, or a subclass overrides it with one that does.

```
const c = Counter("hits")
c.add(1)       // error: add changes total. Use `let c`
```

A `const` object stays `const` wherever it goes. It cannot be put in a list, struct or field that could be changed (a `const List<Counter>` may hold it), and what is read out of a `const` list, struct or object is `const` too, including what its methods return. A `let` that received a `const` object may be given another one, for example to walk a chain of them; a `const` variable may not.

```
let w = start            // start is a const Node
while(let n = w):
    w = n.after()        // after() returns const Node?
```

## Const fields

A `const` field without a value is set by the constructor, once, and is read-only after that. It needs no lock, so it is the best choice for anything that does not change after the object is made.

```
class Dog:
    const String name

    def constructor(String name):
        this.name = name
```

An object in a `const` field, and in a `shared` field, can be left to the constructor in the same way:

```
class Box:
    let Int n = 0
end

class Holder:
    shared Box item

    def constructor(shared Box b):
        item = b
    end
end
```

The constructor must set it on every path, before anything that could read it: using the field or `this`, calling a method, returning, or `super()` when this class overrides a method of the parent or has a child class of its own. A `shared` one takes a shared object or a new one, and cannot be given another object later.

A generic class with a `shared T` field can hold objects when its constructor sets that field. `Slot<Box>` then takes only shared or new `Box` objects, and the field can be given another of them.

## Exposed fields

`exposes` turns operations on a field into public methods, instead of writing getters and setters by hand:

```
class Dog:
    shared Int age exposes(get: getAge, set: setAge, update: updateAge)
    shared List<String> places exposes(
        get: getPlaces,
        push: addPlace,
    )

rio.updateAge(lambda(Int a) -> Int: a + 1)
```

The operations are `get` (returns a copy), `set`, `update` (takes a function from the old value to the new one), `length` on lists and strings, and `push` and `pushFront` on lists. On a shared field each runs under the field's lock, and `update` reads and writes in one step, so `updateAge(f)` from two threads never loses a change, unlike `setAge(getAge() + 1)`. Exposing a write on a field that is not shared warns. A const field can only expose `get` and `length`.

## Local classes

A `local class` keeps its objects on the thread that made them. Its fields need no lock and give no warnings. The compiler checks that no object of it reaches another thread: it cannot be passed to or returned from `spawn`, stored in something `shared`, held by a class that is not local, or used by a function through a global. Passing one to a normal function call is fine, the call runs on the same thread. Its parameters need no `const` or `shared`: `def bump(Path p)` may change the object, and a `const` one cannot be passed to it.

```
local class Path:
    let List<Int> steps = []
    def add(Int s):
        steps.push(s)
```

## Threads

A method can be spawned from outside (`spawn c.add(1)`) or from inside the class (`spawn __log()`). The thread keeps the object alive while it runs.

There is no automatic destructor. If a class starts threads that loop, give it a method that tells them to stop and call it, otherwise the program waits for them at exit.

```
class Worker:
    shared stop = false
    let List<Handler<None>> handlers = []

    def __run:
        while(!stop):
            sleepMs(1)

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

## Inheritance

A class can extend one other class from the same file. It gets the parent's fields and methods, and can replace a method by declaring one with the same name, parameter types and return type.

```
class Animal:
    const String name

    def constructor(String name):
        this.name = name

    def sound -> String:
        return "..."

    def describe -> String:
        return "${name} says ${sound()}"

class Dog extends Animal:
    def constructor(String name):
        super(name)

    def sound -> String:
        return "woof"

def show(const Animal a):
    print(a.describe())

show(Dog("rex"))
```

`show` prints `rex says woof`: a method called on an `Animal` runs the version of the object's own class. A `Dog` can be passed or stored wherever an `Animal` is expected, also in a `List<Animal>` (a literal `[Dog(...), Cat(...)]` is one), but a `List<Dog>` cannot be passed as a `List<Animal>`. An `Animal` cannot go where a `Dog` is expected.

Inside a child, `super.name(...)` calls the parent's version of a method, also one the child overrides: `return "${super.sound()}!"`.

If the parent has a constructor, a child's constructor must call it with `super(...)`. A child without a constructor of its own is created with the parent's arguments. A child cannot reuse a parent's field or method name for a field. A `local class` can only extend, or be extended by, another `local class`.

## Order

A class can be used above its declaration, also by the class it extends from being declared after it. The one thing that does not work yet is two classes calling each other's methods.

## Not supported yet

Using a method as a value. Overloading methods (constructors can be overloaded). Inheritance from or by generic classes or classes of other modules, and turning an `Animal` back into a `Dog`.
