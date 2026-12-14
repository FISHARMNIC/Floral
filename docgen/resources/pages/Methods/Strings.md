# String methods

Methods are called with dot syntax: `str.method(args)`.

## length

Returns the number of characters.

```
let n = "hello".length()   // 5
```

## at

Returns the character at a given index. Negative indices count from the end.

```
let ch = "hello".at(0)    // "h"
let ch = "hello".at(-1)   // "o"
```

## slice

Returns a substring from `start` (inclusive) to `end` (exclusive). Negative indices count from the end. `end` defaults to the length of the string.

```
let s = "hello world".slice(6, 11)   // "world"
let s = "hello".slice(1)             // "ello"
```

## padStart / padEnd

Pads the string to `length` characters, at the start or the end. `fill` defaults to a space and is repeated, and cut, to fit. A string already that long comes back unchanged.

```
let s = "7".padStart(3, "0")     // "007"
let s = "ab".padEnd(5)           // "ab   "
let s = "x".padStart(6, "ab")    // "ababax"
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

Parses the string as an integer.

```
let n = "42".toInteger()   // 42
```

## toFloat

Parses the string as a float.

```
let f = "3.14".toFloat()
```

