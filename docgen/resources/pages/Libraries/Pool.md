# Pool

A fixed number of worker threads that run the jobs you give them, in any order.

```
import <pool> as P

def job:
    print("working on thread", thread.id)

let pool = P.Pool<None>(4)
repeat(let i = 0, 8):
    pool.append(job)
pool.destroy()   // waits for every job, then for the workers
```

| Member | Does |
|---|---|
| `Pool<R, ...Args>(workers)` | Starts the workers. `R` is what a job returns, `Args` what it takes. |
| `append(job)` | Queues a function. |
| `destroy()` | Finishes the queued jobs and stops the workers. Call it, or the program waits for them forever. |

A job's result is thrown away. A lambda given as a job may only capture `const` or `shared` objects, as with `spawn`.
