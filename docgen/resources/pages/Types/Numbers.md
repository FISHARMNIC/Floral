# Numbers

`Int`, `Float`, `Byte` and `Bool`, and how to convert between them.

```
let n = 42
let f = 2.5
print(n + f)     // 44.5, an Int and a Float give a Float
print(7 / 2)     // 3, two Ints give an Int
print(7.0 / 2)   // 3.5
```

A `Bool` takes no arithmetic: `true + 1` and `-true` are errors.

## Methods

| Method | On | Gives |
|---|---|---|
| `toString()` | `Int`, `Float`, `Bool` | `String` |
| `toFloat()` | `Int` | `Float` |
| `toInteger()` | `Float` | `Int`, rounded toward zero |
| `toByte()` | `Int`, `Float` | `Byte`, keeping the low 8 bits |

A number literal needs parentheses before a method:

```
print((42).toString())   // "42"
print((-2.7).toInteger())   // -2
print((300).toByte())    // 44
```

A `Byte` has no methods. It converts to `Int` wherever one is expected.

## Complex

`complex(real, imag)` makes a `Complex`, which works with `+`, `-` and `*`.

```
let c = complex(3.0, 4.0)
print(c * c)      // -7.000000+24.000000i
print(c.abs())    // 5
```

| Method | Gives |
|---|---|
| `real()`, `imag()` | the parts, as `Float` |
| `abs()` | the distance from 0 |
| `norm()` | `abs()` squared |
| `arg()` | the angle, in radians |
| `conj()` | the `Complex` with the imaginary part negated |

Math functions are on [math](/Floral/Builtins/Math.html).
