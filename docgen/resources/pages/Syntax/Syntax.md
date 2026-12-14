# Syntax

## Blocks

A block is a sequence of statements following a `:`. Indentation defines blocks: a block ends when the indentation returns to the level of its header, and inconsistent indentation is an error.

```
def greet(String name):
    print("hello", name)
    print("goodbye", name)
```

A short block can be written on the line of its header. It ends with the line, and takes no `end`:

```
let x = 5
if(x > 0): print("positive")
```

`end` on its own line is allowed after an indented block, and changes nothing.

A lambda is not a block: its body is one expression.

```
let double = lambda(Int x) -> Int: x * 2
```

## String literals

Strings can use double or single quotes. Single-quoted text may contain double quotes, and double-quoted text may contain single quotes:

```
let a = 'he said "hi"'
let b = "it's fine"
```

## Comments

Line comments start with `//`.

```
// this is a comment
let x = 1  // inline comment
```

Block comments use `/* */` and may span multiple lines.

```
/* this is a
block comment */

let x = /* inline block */ 1
```

## String interpolation

Embed expressions directly in strings using `${...}`:

```
let name = "Alice"
let age = 30
print("Hello ${name}, you are ${age} years old!")
```

Any expression works inside `${}`:

```
let x = 10
print("double is ${x * 2}")
print("type: ${x.toString()}")
```

## Assignment

`x = value` assigns, and `x += value` is short for `x = x + value` (also for strings and lists). There is no `-=`, `*=` or `++`.

```
let total = 1
total += 2
total = total * 3
```

## Semicolons

Semicolons are optional. They separate statements on one line.

```
let x = 1; let y = 2
```

## Identifiers

Identifiers start with a letter or underscore and contain letters, digits, and underscores. Type names conventionally start with an uppercase letter.
