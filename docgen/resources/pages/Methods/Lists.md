# Lists

Methods are called with dot syntax: `list.method(args)`.

## Creating lists

`genlist<T>(n)` makes a list of `n` zero values of type `T` (`0` for `Int`, `""` for `String`, `false` for `Bool`):

```
let zeros = genlist<Int>(5)   // [0, 0, 0, 0, 0]
```

An empty list needs a type: `let List<Int> a = []`.

## length

Returns the number of elements.

```
let n = [1, 2, 3].length()   // 3
```

## map

Applies a function to each element and returns a new list. The callback must have an explicit return type.

```
let nums   = [1, 2, 3]
let doubled = nums.map(lambda(Int x) -> Int: x * 2)

let strings = ["1", "2", "3"]
let parsed  = strings.map(toInteger)
```

## filter

Returns a new list containing only elements for which the callback returns true.

```
let evens = [1, 2, 3, 4].filter(lambda(Int x) -> Bool: x % 2 == 0)
```

## forEach

Calls a function on each element. What the callback returns is ignored.

```
jobs.forEach(lambda(const Job job): spawn worker(job))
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
