# Timer

A stopwatch, from the `timer` library: `import <timer> as T`.

```
import <timer> as T

const t = T.Timer()      // the clock starts here
sleepMs(100)
let ms = t.elapsed()     // milliseconds since the start, an Int
t.start()                // start again from zero
```

Or bring the name in directly: `import Timer from <timer>`, then `Timer()`.

A `Timer` is an object, so every thread that sees it reads the same clock, and restarting it from any thread is safe. For a clock of your own, make one in each thread.
