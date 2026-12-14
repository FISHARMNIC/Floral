# Strings

Methods are called with dot syntax: `str.method(args)`.

A string cannot be indexed with `[]`, use `at`. `+` joins two strings, and `"${x}"` puts a value into one.

## length

Returns the number of characters.

```
let n = "hello".length()   // 5
```

## at

Returns the character at a given index. Negative indices count from the end.

```
let first = "hello".at(0)    // "h"
let last = "hello".at(-1)    // "o"
```

## slice

Returns a substring from `start` (inclusive) to `end` (exclusive). Negative indices count from the end. `end` defaults to the length of the string.

```
let word = "hello world".slice(6, 11)   // "world"
let rest = "hello".slice(1)             // "ello"
```

## padStart / padEnd

Pads the string to `length` characters, at the start or the end. `fill` defaults to a space and is repeated, and cut, to fit. A string already that long comes back unchanged.

```
let a = "7".padStart(3, "0")     // "007"
let b = "ab".padEnd(5)           // "ab   "
let c = "x".padStart(6, "ab")    // "ababax"
```

## includes / startsWith / endsWith

```
"hello".includes("ell")    // true
"hello".startsWith("he")   // true
```

## indexOf / lastIndexOf

The position of the first or last match, `-1` if there is none.

```
"hello".lastIndexOf("l")   // 3
```

## trim / trimStart / trimEnd

Removes spaces, tabs and newlines from both ends, the start or the end.

## toUpperCase / toLowerCase

Changes ASCII letters only.

## replace / replaceAll

`replace` changes the first match, `replaceAll` every one. There are no patterns: the text is taken as written.

```
"a-b-c".replaceAll("-", "+")   // "a+b+c"
```

## repeat

```
"ab".repeat(3)   // "ababab"
```

## split

Splits the string by a delimiter and returns a `List<String>`.

```
let parts = "a,b,c".split(",")   // ["a", "b", "c"]
```

## toInteger

Parses the number at the start of the string: `"12x"` gives 12. A string with no number there is an error that `try` can catch.

```
let n = "42".toInteger()   // 42
```

## toFloat

Parses the string as a float.

```
let f = "3.14".toFloat()
```

## toString

The string itself, so that code can call `toString()` on any simple value.
