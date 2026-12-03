# Threading

## spawn

Runs a function on a new thread and returns a handler.

```
let handle = spawn myFunction(arg1, arg2)
```

The spawned function runs concurrently. The handler is used to communicate with it and retrieve its return value.

## await

Blocks until the thread finishes and returns its return value.

```
let result = await handle
```

Several handlers can be awaited in one statement. They are awaited in order and their results are discarded, so use separate `let ... = await` statements to keep values:

```
await a, b, c
```

A list of handlers can be awaited as a whole. A `List<Handler<T>>` gives a `List<T>` in the same order, a `List<Handler<None>>` gives nothing:

```
let List<Handler<Int>> workers = []
repeat(let i = 0, 4):
    workers.push(spawn square(i))
end
let results = await workers
```

The handlers are awaited in list order and the first error is thrown. A shared list is copied first, so other threads can use it during the wait.

## await thread.children

`await thread.children` blocks until every thread spawned by the current thread has finished, skipping the ones already awaited or cancelled by `timeout`. Results are discarded.

```
repeat(let i = 0, 4):
    spawn worker(i)
end
await thread.children
```

Threads are awaited in the order they were spawned. If one failed, its error is thrown here and using `await thread.children` again waits for the rest. Threads spawned by a child belong to that child.

## waitUntil

`waitUntil(condition)` blocks until the condition is true. The condition is re-checked after every write to a shared variable.

```
shared finished = 0

def worker:
    finished = finished + 1
end

spawn worker()
spawn worker()
waitUntil(finished == 2)
```

The condition should only read shared variables. Changes to anything else, including `restricted` variables, messages (`thread.parent.canReceive()`) and `handle.done()`, do not wake it. A `waitUntil` inside a thread cancelled by `timeout` stops waiting.

## What cannot be spawned

These only make sense on the calling thread, so `spawn` on them is a compile error: the `thread.parent` methods, `sleep_ms`, `timeout`, `waitUntil`, `timer.start`, `timer.finish`, and the methods of handlers and signals.

## send / receive

Threads communicate with their parent through a message channel. Messages are strings.

Inside a spawned function, `thread.parent` is the channel to the thread that spawned it. `thread.parent.send` sends a message to the parent:

```
def worker(Int n) -> Int:
    thread.parent.send("halfway")
    return n * 2
end
```

The parent calls `.receive()` on the handler to block until a message arrives:

```
let handle = spawn worker(5)
let msg = handle.receive()   // blocks until worker sends
let val = await handle
```

`thread.parent.receive()` and `handle.receive()` take an optional timeout in milliseconds. If no message arrives in time, the call returns the string `"__DT_TIMEOUT"` instead of blocking. Without a timeout, the call blocks as before:

```
def worker:
    let msg = thread.parent.receive(50)
    if(msg == "__DT_TIMEOUT"):
        print("no message in 50 ms")
    end
end

let handle = spawn worker()
let reply = handle.receive(50)   // "__DT_TIMEOUT" if the worker has not sent yet
await handle
```

The same also works vice-versa:

```
def worker:
    let res = thread.parent.receive()
    print("Got:", res)
end

let handle = spawn worker()
handle.send("okay")
await handle
```

`thread.parent.canReceive()` and `thread.parent.pending()` check for unread messages from the parent. `thread.parent` can only be used inside a function. In a function that was called normally there is no parent: `send` does nothing, `receive` returns `"__DT_NO_SPAWN"` and `pending` returns 0. `thread` is a reserved name.

## done / pending

```
while(!handle.done() || handle.pending()):
    let msg = handle.receive()
    print(msg)
end
```

`done()` returns true once the thread has finished. `pending()` returns the number of unread messages.

## timeout

`timeout(handle, ms)` waits up to `ms` milliseconds for a thread to finish and returns a `TimeoutResponse<T>` (see [Types](/Floral/Types/Types.html)).

```
def worker() -> Integer:
    sleep_ms(100)
    return 42

let result = timeout(spawn worker(), 500)

if(result.fail):
    print("timed out")
else:
    print(result.res)
```

If the timeout fires, the child thread is signalled to stop. Any call to `await` inside that thread will throw. You cannot await a handler after its timeout has expired.

```
let h = spawn worker()
let result = timeout(h, 100)

if(result.fail):
    // h is no longer usable here, do not await it
    print("gave up")
```

## Shared variables

Pass shared variables into a spawned function to share state between threads.

```
shared total = 0

def accumulate(shared Int total, Int amount):
    total = total + amount
end

let h = spawn accumulate(total, 42)
await h
print(total)   // 42
```

All accesses to a shared variable are atomic.
