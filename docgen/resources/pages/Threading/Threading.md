# Threading

## spawn

Runs a function on a new thread and returns a handler.

```
let handle = spawn myFunction(arg1, arg2)
```

The spawned function runs concurrently. The handler is used to communicate with it and retrieve its return value.

`spawn` with a function and no call gives a function that spawns it and returns the handler:

```
let handles = jobs.map(spawn work)   // one thread per job
let results = await handles

let start = spawn serve              // nothing runs yet
let handle = start()
```

It takes the parameters that have no default. The function needs typed parameters and only one overload.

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

`await thread.children` blocks until every thread spawned by the current thread has finished, skipping the ones already awaited or cancelled by `timeoutMs`. Results are discarded.

```
repeat(let i = 0, 4):
    spawn worker(i)
end
await thread.children
```

Threads are awaited in the order they were spawned. If one failed, its error is thrown here and using `await thread.children` again waits for the rest. Threads spawned by a child belong to that child.

`thread.children.pending()` returns how many threads spawned by the current thread are still running, without waiting. A thread cancelled by `timeoutMs` is counted until it has actually stopped.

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

The condition should only read shared variables. Changes to anything else, including `unsafe` variables, messages (`thread.parent.canReceive()`) and `handle.done()`, do not wake it. A `waitUntil` inside a thread cancelled by `timeoutMs` stops waiting.

## What can go to another thread

A thread is only given objects that are `const` or `shared`, also inside lists and structs, and a spawned lambda (or one stored in a shared value, like a pool job) may only capture such objects. A method can also be spawned on a new object, which nothing else has yet: `spawn Worker().run()`.

## What cannot be spawned

These only make sense on the calling thread, so `spawn` on them is a compile error: the `thread.parent` methods and their short forms, `thread.children.pending`, `sleepMs`, `timeoutMs`, `waitUntil`, and the methods of handlers and signals.

## send / receive

Threads communicate with their parent through a message channel. Messages are strings; for other types use a [Channel](#channels).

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
- Futures can be stored in variables and lists (`List<Future<String>>`), and `await list` gives a `List<String?>`.
- Awaiting gives a `String?`: `None` when there is no parent, or the thread has finished with nothing left to send.

`timeoutMs(future, ms)` waits up to `ms` milliseconds and returns a `TimeoutResponse<String?>`. The future stays usable afterwards:

```
def worker:
    let msg = timeoutMs(thread.parent.receive(), 50)
    if(msg.fail):
        print("no message in 50 ms")
    else:
        print(msg.res)    // None: there will be no message
    end
end

await spawn worker()
```

`thread.parent.canReceive()` and `thread.parent.pending()` check for unread messages from the parent. `thread.parent` and the short forms can only be used inside a function. In a function that was called normally there is no parent: `send` does nothing, awaiting `receive()` gives `None` and `pending` returns 0. `thread` is a reserved name.

## Channels

A `Channel<T>` is a queue any number of threads send to and receive from. Each message goes to exactly one receiver.

```
def worker(shared Channel<Int> jobs, shared Channel<String> results):
    while (let n = await jobs.receive()):
        results.send("done ${n}")
    end
end

shared jobs = Channel<Int>()
shared results = Channel<String>()
let a = spawn worker(jobs, results)
let b = spawn worker(jobs, results)
repeat(let i = 0, 10):
    jobs.send(i)
end
jobs.close()
await a, b
```

- `send(x)` never waits. It is an error after `close()`.
- `await jobs.receive()` waits for a message and gives a `T?`: `None` once the channel is closed and empty. `timeoutMs(jobs.receive(), ms)` works as for [receive futures](#receive-futures), and a cancelled thread stops waiting.
- `T` is a number, String, Bool, list, struct, or an object that is `const` or `shared` (`Channel<shared Account>`), by the same rules as spawn arguments. A list is copied when sent.
- Messages between a thread and its parent stay Strings.

To wait on several channels at once, call `next()` on a list of them:

```
shared a = Channel<Int>()
shared b = Channel<Int>()
spawn worker(a)
spawn worker(b)
let results = [a, b]
while (let n = await results.next()):
    print(n)
end
```

`await results.next()` gives the next message of whichever channel has one, as a `T?`: `None` once every channel is closed and empty. If several have a message, the first of them in the list is taken, so a channel that is never empty keeps the later ones waiting. The channels must carry the same type. The list is not changed, and it cannot be `shared`. `timeoutMs` works on it as on `receive()`.

## onFinish

`handle.onFinish(fn)` runs `fn` on the handle's thread when it ends, so after a normal return it has run by the time `await handle` returns. On a thread that already ended it runs at once, on the caller. What `fn` captured follows the rules of `spawn`: it is copied, and shared values stay shared.

`fn` takes `(Int status, T? result, String? error)`, and may leave off trailing parameters. A thread that returns nothing passes `(status, error)`.

| status | meaning | result | error |
|---|---|---|---|
| 0 | returned | the value | None |
| 1 | error | None | the message |
| 2 | cancelled by a timeout | None | `cancelled by timeout` |

A cancelled thread runs `fn` when it notices the cancellation, which can be after `timeoutMs` has returned.

```
shared List<Int> log = []
handle.onFinish(lambda(Int status): log.push(status))
```

## cancelWhen

`cancelWhen(handle, lambda(): condition)` is `timeoutMs` waiting for a condition instead of a time: it cancels the thread once the condition is true, and returns when the thread ends by itself too. The result has the same `.fail` and `.res`. Like `waitUntil`, the condition is checked after each write to a shared variable.

```
shared Bool stop = false
let r = cancelWhen(spawn search(), lambda(): stop)
```

## Errors in threads

An error in a thread is thrown to whoever awaits it, and given to `onFinish`. When the handle is thrown away (`spawn work()` as its own statement) a warning is printed as soon as the error happens. A kept handle prints nothing.

## What a cancel stops

A cancelled thread stops at its next wait or call. A command run by `exec()` or `web.fetch` is killed with everything it started. Waiting for an object's lock ends only when the lock is free; the method then does not run.

## done / pending

```
while(!handle.done() || handle.pending()):
    let msg = await handle.receive()
    print(msg)
end
```

`done()` returns true once the thread has finished, and is a runtime error on a handler that has no thread. `pending()` returns the number of unread messages.

## timeoutMs

`timeoutMs(handle, ms)` waits up to `ms` milliseconds for a thread to finish and returns a `TimeoutResponse<T>` (see [Types](/Floral/Types/Types.html)). It also takes a receive future, which is not cancelled when the time runs out.

```
def worker() -> Integer:
    sleepMs(100)
    return 42

let result = timeoutMs(spawn worker(), 500)

if(result.fail):
    print("timed out")
else:
    print(result.res)
```

If the timeout fires, the child thread is signalled to stop. It is stopped at its next runtime operation, such as printing, using a shared variable or a pass through a loop (checked every 1024 passes), unless it reads `thread.cancelled`. A `sleepMs` in it wakes right away. Any call to `await` inside that thread will throw. You cannot await a handler after its timeout has expired.

```
let h = spawn worker()
let result = timeoutMs(h, 100)

if(result.fail):
    // h is no longer usable here, do not await it
    print("gave up")
```

## thread.cancelled

`thread.cancelled` is `true` once the current thread has been cancelled by `timeoutMs`. A thread that reads it, whatever the value, takes over stopping itself from then on: printing, shared variables, method calls, `spawn` and the like keep working, so it can leave its loop and clean up. Read it before the thread does anything that could stop it, typically as a loop condition:

```
shared stopped = false

def worker -> Int:
    while(!thread.cancelled):
        sleepMs(1)
    end
    stopped = true   // cleanup
    return 0
end

timeoutMs(spawn worker(), 50)
waitUntil(stopped)
```

A cancelled thread is still stopped by `await` (including `await thread.children`), and by `waitUntil`, a signal `wait` or `thread.parent.receive` if they would have to wait. Its `sleepMs` returns early instead of stopping it, so a `while(!thread.cancelled):` loop that sleeps leaves at once. A thread that reads `thread.cancelled` but ignores it keeps running, and the program waits for it before exiting.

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
Each statement is one step: `total = total + amount` reads and writes `total` without another thread getting in between. Two statements are two steps. Here another thread can take the last item between the check and the `pop`:

```
shared List<Int> jobs = [1, 2, 3]

if(jobs.length() > 0):
    jobs.pop()      // warning: 'jobs' is read on line 3 and changed here in a separate step
```

The compiler warns when a shared value is changed using something read from it in an earlier statement, through a local variable or an `if`/`while` condition. Fix it by writing the change as one statement, or by holding the lock for the whole block with `lock`. For a queue, `tryPop` and `tryPopFront` check and take in one step: `while(let job = jobs.tryPopFront()):`.

Top level code runs only on the main thread, so a shared global that no function writes has a single writer and does not warn there.

## lock

`lock(x):` holds the lock of a shared variable or field until the block ends, so every read and write of `x` inside it is one step. Other threads using `x` wait. The lock is let go at the end of the block, and also on `return`, `break` or an error.

```
shared List<Int> seen = []

def add():
    lock(seen):
        let n = seen.length()
        seen.push(n)
```

Keep the block short, and do not `await` inside it. A shared `Int`, `Float`, `Bool` or `Byte` has no lock (it is atomic), so `lock` refuses it: write its update as one statement, like `count = count - 1 if count > 0 else count`. Taking two locks in opposite orders in two threads deadlocks; the compiler does not check this.

## setIfChanged / compareSet

Two methods on a shared variable or field do a check and a set as one step, without a `lock` block. On a shared `Int`, `Float`, `Bool` or `Byte` they take no lock at all. Structs, lists and `T?` compare by their contents, as with `==`.

`x.setIfChanged(new)` sets `x` to `new` if it differs, and returns whether it did:

```
shared Size size = Size {w: 0, h: 0}

def resize(const Size next):
    if (size.setIfChanged(next)):
        relayout(next)   // runs once per change, outside any lock
```

If two threads resize to the same size at the same moment, only one of them gets `true`.

`x.compareSet(expected, new)` sets `x` to `new` only if it equals `expected`, and returns whether it did. Use it when the new value depends on the old one, and loop until it goes through:

```
shared Int total = 0

def add():
    let done = false
    while(!done):
        let old = total
        done = total.compareSet(old, old + 1)
```
