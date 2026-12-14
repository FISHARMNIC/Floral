# Signals

A `Signal<T>` lets threads wait until another thread gives them a value. Declare it `shared` so every thread can reach it.

```
shared Signal<Int> sig

def worker:
    print("waiting...")
    let val = sig.wait()
    print("got", val)

let h = spawn worker()
sleepMs(10)   // a notify before the wait is not seen
sig.notify(42)
await h
```

| Method | Does |
|---|---|
| `wait()` | Blocks until the next `notify` and returns its value. |
| `notify(value)` | Sets the value and wakes every waiting thread. Without a value it uses the zero value of `T`. |

A `Signal` does not keep a value for later. To queue values, use a [Channel](/Floral/Threading/Threading.html).
