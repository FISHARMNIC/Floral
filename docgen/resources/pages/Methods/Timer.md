# Timer

A stopwatch. Declare one, start it, and `finish` gives the milliseconds since `start`.

```
let Timer t
t.start()
sleep_ms(100)
let ms = t.elapsed()   // elapsed milliseconds as an Int
```

`let t = Timer()` makes one too.

Each `Timer` is its own value, so several can run at once, and a copy keeps timing on its own.
Calling `finish` before `start` is a runtime error.
