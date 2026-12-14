# Structs

Define a named struct with `type`:

```
type Point = {Integer x, Integer y}
type Person = {String name, Integer age}
```

## Instantiation

Use `StructName { field: value, ... }` to create an instance:

```
let p = Point { x: 10, y: 20 }
let alice = Person { name: "Alice", age: 30 }
```

A struct type can be used above its declaration, and two structs can refer to each other through a `T?` or a list. A struct that needs itself to be made (`type N = {N next}`) is an error, and so is naming a field twice.

A field given by a variable of the same name can be written once: `LogEntry{text, time}` is `LogEntry{text: text, time: time}`.

## Field access

```
print(alice.name)   // Alice
print(alice.age)    // 30
```

## Field assignment

```
alice.age = 31
```

## Printing

`print` shows the type name and every field. Nested structs and lists work too, and a shared struct is read under its lock.

```
print(alice)   // Person {name: "Alice", age: 31}
```

## Comparing

`==` and `!=` compare every field: nested structs, lists and `T?` fields by their contents, class objects by whether they are the same object. A shared struct is read under its lock. A struct holding a `Function` cannot be compared. `<` and the other orderings do not work on structs.

```
let a = Person {name: "Alice", age: 31}
print(a == alice)   // true, the same fields
```

## Shared structs

Declare with `shared` to make the whole struct shared across threads.

```
shared bob = Person { name: "Bob", age: 25 }

def birthday(shared Person p):
    p.age = p.age + 1

spawn birthday(bob)
```

Individual fields cannot be marked shared, share the whole struct instead.

## Structs and threads

A struct is copied when passed to a spawned function. Use `shared` only if the thread needs to change the same value the caller holds.

## Generic structs

```
type Pair<A, B> = {A first, B second}

let p = Pair<Int, String>{first: 1, second: "one"}
```
