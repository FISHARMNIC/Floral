# Timer methods

A stopwatch through the global `timer` object. Each thread has its own.

```
timer.start()
sleep_ms(100)
let ms = timer.finish()   // elapsed milliseconds as an Int
```

Calling `finish` before `start` is a runtime error.
