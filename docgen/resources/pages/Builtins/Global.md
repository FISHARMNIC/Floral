# Built-in functions

These need no import.

| Function | Does |
|---|---|
| `print(a, b, ...)` | Writes its arguments, separated by spaces. |
| `toInteger(s)`, `toFloat(s)` | Parse a `String`. |
| `toString(x)` | Any value as text. |
| `copy(x)` | A deep copy of a list, struct, `T?` or class object, see [Variables](/Floral/Variables/Variables.html). |
| `shareCopy(x)` | A new `shared` value holding a deep copy. |
| `complex(re, im)` | A [Complex](/Floral/Types/Numbers.html) number. |
| `sleepMs(ms)` | Pauses this thread. |
| `waitUntil(condition)` | Waits for a condition on shared variables, see [Threading](/Floral/Threading/Threading.html). |
| `timeoutMs(handle, ms)` | Waits for a thread or a message for a limited time. |
| `cancelWhen(handle, condition)` | Cancels a thread once a condition is true. |

`send`, `receive`, `canReceive` and `pending` are short for the `thread.parent` methods inside a thread. A function of your own with one of these names takes precedence.
