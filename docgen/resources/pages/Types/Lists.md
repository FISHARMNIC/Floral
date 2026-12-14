# Lists

Methods are called with dot syntax: `list.method(args)`. Waiting for the first of several threads or channels with `next()` is on [Threading](/Floral/Threading/Threading.html).

## Creating lists

`genlist<T>(n)` makes a list of `n` zero values of type `T` (`0` for `Int`, `""` for `String`, `false` for `Bool`):

```
let zeros = genlist<Int>(5)   // [0, 0, 0, 0, 0]
```

An empty list needs a type: `let List<Int> a = []`.

## Joining

`a + b` makes a new list with the items of both, and `a += b` is `a = a + b`: other names for the old list keep it as it was. `[x]` adds one item. The items are of one type (an `Int` list may be added to a `Float` list). As with `[x, y]`, the new list refers to the same nested lists, structs and objects; from a `const` list, nested lists and structs are copied.

```
let a = [1, 2]
let b = a + [3, 4]
```

## includes / indexOf / lastIndexOf

`includes(x)` says whether an item equals `x`, as `==` does. `indexOf(x)` and `lastIndexOf(x)` give its position, `-1` if there is none. Functions, handlers, channels and signals cannot be compared.

```
[1, 2, 3, 2].lastIndexOf(2)   // 3
```

## find / findIndex / some / every

The callback returns a `Bool`, and may take the index like the callback of `map`. `find` gives the first matching item as a `T?`, `findIndex` its position (`-1` if none), `some` and `every` a `Bool`.

```
let numbers = [1, 2, 3]
if (let n = numbers.find(lambda(Int x) -> Bool: x > 1)):
    print(n)   // 2
```

## at / slice

`at(i)` is the item at `i`, and `slice(start, end)` a new list of the items from `start` up to `end`, which defaults to the length. Negative positions count from the end.

```
[1, 2, 3].at(-1)      // 3
[1, 2, 3].slice(1)    // [2, 3]
```

## reverse / insert

Both change the list. `insert(i, x)` puts `x` before position `i`, `length()` puts it at the end.

```
let l = [1, 3]
l.insert(1, 2)   // [1, 2, 3]
l.reverse()      // [3, 2, 1]
```

## length

Returns the number of elements.

```
let n = [1, 2, 3].length()   // 3
```

## map

Applies a function to each element and returns a new list. The function is a lambda or a named function.

```
let nums   = [1, 2, 3]
let doubled = nums.map(lambda(Int x) -> Int: x * 2)

let strings = ["1", "2", "3"]
let parsed  = strings.map(toInteger)
```

## parallelMap

`list.parallelMap(fn)` spawns `fn(item)` for every item, awaits them all and returns the results in list order. It takes the name of a function; the same rules as for `spawn` apply to the items, and the first error is thrown as by `await`.

```
def work(Int n) -> Int:
    return n * n

let results = [1, 2, 3].parallelMap(work)
```

## filter

Returns a new list containing only elements for which the callback returns true.

```
let evens = [1, 2, 3, 4].filter(lambda(Int x) -> Bool: x % 2 == 0)
```

## forEach

Calls a function on each element. What the callback returns is ignored.

```
["a", "b"].forEach(lambda(String s): print(s))
[1, 2].forEach(print)
```

## The index

The callbacks of `map`, `filter` and `forEach` may take the item's index as a second `Int` parameter.

```
let numbered = ["a", "b"].map(lambda(String s, Int i) -> String: "${i}: ${s}")   // ["0: a", "1: b"]
```

## reduce

Folds the list into a single value. The callback takes an accumulator and the current item.

```
let sum = [1, 2, 3, 4].reduce(lambda(Int acc, Int x) -> Int: acc + x)
```

## join

Concatenates all elements into a string with a separator.

```
let s = ["a", "b", "c"].join(", ")   // "a, b, c"
```

## sort

Sorts the list in place (stable). Without arguments it works on lists of `Int`, `Byte`, `Float`, `String` or `Bool`, in ascending order. Other lists need a comparator that returns a number, like in JavaScript: negative puts `a` first.

```
let List<Int> nums = [3, 1, 2]
nums.sort()                                        // [1, 2, 3]
nums.sort(lambda(Int a, Int b) -> Int: b - a)      // [3, 2, 1]
```

## Changing a list

The methods below change the list, so they are not allowed on a `const` one.

## push

Appends an element to the end of the list. Mutates in place.

```
let List<Int> nums = [1, 2, 3]
nums.push(4)   // [1, 2, 3, 4]
```

## pop

Removes and returns the last element.

```
let x = nums.pop()   // x = 4, nums = [1, 2, 3]
```

## pushFront

Inserts an element at the beginning of the list. Mutates in place.

```
nums.pushFront(0)   // [0, 1, 2, 3]
```

## popFront

Removes and returns the first element.

```
let x = nums.popFront()   // x = 0, nums = [1, 2, 3]
```

## tryPop / tryPopFront

Like `pop` and `popFront`, but an empty list gives `None` instead of an error. On a shared list the check and the take are one step, so it is the safe way to take work from a queue that several threads use:

```
shared List<Int> jobs = [1, 2, 3]

while(let job = jobs.tryPopFront()):
    print(job)
```

## delete

Removes the element at the given index. Mutates in place.

```
nums.delete(1)   // removes index 1
```

## resize

Sets the length. New items are zero values.

```
let l = [1]
l.resize(3)   // [1, 0, 0]
```
