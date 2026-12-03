# Threading

## spawn

Runs a function on a new thread and returns a handler.

```
let handle = spawn myFunction(arg1, arg2)
```

The spawned function runs concurrently. The handler is used to communicate with it and retrieve its return value.

## await

Blocks until the thread finishes and returns its return value. `await` also takes a receive future (see send / receive below).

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

`thread.children.pending()` returns how many threads spawned by the current thread are still running, without waiting. A thread cancelled by `timeout` is counted until it has actually stopped.

## next

`list.next()` waits until any thread in a list of handlers has finished, removes its handle from the list and returns it. Use `await` on it to get the result. This handles results in the order the threads finish:

```
while(workers.length() > 0):
    const result = await workers.next()
    print(result)
```

If several threads have already finished, the first of them in the list is taken. If the thread failed, `await` throws its error. Calling `next` on an empty list is an error. It cannot be called on a `const` or `shared` list.

## thread.id

`thread.id` is an `Integer` that is different for every thread. The main thread is 0. It can be read anywhere, including top level code and class methods.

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

These only make sense on the calling thread, so `spawn` on them is a compile error: the `thread.parent` methods and their short forms, `thread.children.pending`, `sleep_ms`, `timeout`, `waitUntil`, `timer.start`, `timer.finish`, and the methods of handlers and signals.

## send / receive

Threads communicate with their parent through a message channel. Messages are strings.

Inside a spawned function, `thread.parent` is the channel to the thread that spawned it. `thread.parent.send` sends a message to the parent:

```
def worker(Int n) -> Int:
    thread.parent.send("halfway")
    return n * 2
end
```

`.receive()` on the handler, or `thread.parent.receive()` in the thread, gives a `Future<String>`: the next message, once it is there. `await` it to block until it arrives:

```
let handle = spawn worker(5)
let msg = await handle.receive()   // blocks until worker sends
let val = await handle
```

The same also works vice-versa:

```
def worker:
    let res = await thread.parent.receive()
    print("Got:", res)
end

let handle = spawn worker()
handle.send("okay")
await handle
```

Inside a function, `send`, `receive`, `canReceive` and `pending` are short for the `thread.parent` methods. A function of your own with one of these names takes precedence.

```
def worker:
    send("ready")
    print(await receive())
end
```

### Receive futures

- A message is taken only when a future is successfully awaited. A future that is never awaited, or that times out, loses nothing.
- A future is not tied to one message when it is made: it takes the next unread one at the time it is awaited.
- Awaiting the same future again gives the same string.
- Futures can be stored in variables and lists (`List<Future<String>>`), and `await list` gives a `List<String>`.

`timeout(future, ms)` waits up to `ms` milliseconds and returns a `TimeoutResponse<String>`. The future stays usable afterwards:

```
def worker:
    let msg = timeout(thread.parent.receive(), 50)
    if(msg.fail):
        print("no message in 50 ms")
    else:
        print(msg.res)
    end
end

await spawn worker()
```

`thread.parent.canReceive()` and `thread.parent.pending()` check for unread messages from the parent. `thread.parent` and the short forms can only be used inside a function. In a function that was called normally there is no parent: `send` does nothing, awaiting `receive()` gives `"__DT_NO_SPAWN"` and `pending` returns 0. `thread` is a reserved name.

## done / pending

```
while(!handle.done() || handle.pending()):
    let msg = await handle.receive()
    print(msg)
end
```

`done()` returns true once the thread has finished. `pending()` returns the number of unread messages.

## timeout

`timeout(handle, ms)` waits up to `ms` milliseconds for a thread to finish and returns a `TimeoutResponse<T>` (see [Types](/Floral/Types/Types.html)). It also takes a receive future, which is not cancelled when the time runs out.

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

If the timeout fires, the child thread is signalled to stop. It is stopped at its next runtime operation, such as printing or using a shared variable, unless it reads `thread.cancelled`. Any call to `await` inside that thread will throw. You cannot await a handler after its timeout has expired.

```
let h = spawn worker()
let result = timeout(h, 100)

if(result.fail):
    // h is no longer usable here, do not await it
    print("gave up")
```

## thread.cancelled

`thread.cancelled` is `true` once the current thread has been cancelled by `timeout`. A thread that reads it, whatever the value, takes over stopping itself from then on: printing, shared variables, method calls, `spawn` and the like keep working, so it can leave its loop and clean up. Read it before the thread does anything that could stop it, typically as a loop condition:

```
shared stopped = false

def worker -> Int:
    while(!thread.cancelled):
        sleep_ms(1)
    end
    stopped = true   // cleanup
    return 0
end

timeout(spawn worker(), 50)
waitUntil(stopped)
```

A cancelled thread is still stopped by `await` (including `await thread.children`), and by `waitUntil`, a signal `wait` or `thread.parent.receive` if they would have to wait. A thread that reads `thread.cancelled` but ignores it keeps running, and the program waits for it before exiting.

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
