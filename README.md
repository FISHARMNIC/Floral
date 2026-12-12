# <img width="30px" alt="hyd-blue" src="https://github.com/user-attachments/assets/e3c2b8f3-ef33-4daa-8648-9281ceb6b981"/> Floral - A Parallel Scripting Language 
### 
* Fully compiled (C++ backend)
* Python-like syntax
* Designed around the concept that anything can be `spawn`ed and `await`ed
* Safe and easy memory access across threads  
* [Documentation](https://fisharmnic.github.io/Floral/)
<p align="center">

![WDE](docs/code.png)


</p>

<details>
<summary>See Output</summary>

```
All tasks exited in 105ms

JOB[SENSOR   ] EXIT[TIMEOUT!] 
JOB[TIMER    ] EXIT[FINISHED] 
JOB[HOUSEKEEP] EXIT[TIMEOUT!] 

(0  ) : job [SENSOR   ] working....
(1  ) : job [TIMER    ] working....
(2  ) : job [HOUSEKEEP] working....
(3  ) : job [SENSOR   ] working....
(4  ) : job [HOUSEKEEP] working....
(5  ) : job [TIMER    ] working....
(6  ) : job [SENSOR   ] working....
(7  ) : job [HOUSEKEEP] working....
(8  ) : job [TIMER    ] working....
(9  ) : job [SENSOR   ] working....
(10 ) : job [HOUSEKEEP] working....
(11 ) : job [TIMER    ] working....
(12 ) : job [SENSOR   ] working....
(13 ) : job [HOUSEKEEP] working....
(14 ) :         [DONE] TIMER    
(15 ) :         [WD]: KILLED HOUSEKEEP
(16 ) : job [SENSOR   ] working....
(17 ) : job [SENSOR   ] working....
(18 ) : job [SENSOR   ] working....
(19 ) : job [SENSOR   ] working....
(20 ) :         [WD]: KILLED SENSOR  
```

</details>

<details>
<summary>See Generated C++</summary>

```C++

module;
#include <cstdint>
#include <cstdio>
#include <runtime/runtime.hpp>
#include <string>

export module daisy_main_p;

export struct Job {
    Daisy::String name;
    Daisy::Integer timeout_ms;
    template <typename F>
    void _daisyEachField(F _daisyFn)
    {
        _daisyFn(this->name);
        _daisyFn(this->timeout_ms);
    }
    Daisy::String _daisyToString() const { return Daisy::String("Job {") + "name: " + Daisy::util::repr(this->name) + ", timeout_ms: " + Daisy::util::repr(this->timeout_ms) + "}"; }
    bool operator==(const Job &) const = default; // field by field, see checkOperands
};

export struct ExitStatus {
    Daisy::_Local<Job> job;
    Daisy::String message;
    Daisy::Integer status;
    template <typename F>
    void _daisyEachField(F _daisyFn)
    {
        _daisyFn(this->job);
        _daisyFn(this->message);
        _daisyFn(this->status);
    }
    Daisy::String _daisyToString() const { return Daisy::String("ExitStatus {") + "job: " + Daisy::util::repr(this->job) + ", message: " + Daisy::util::repr(this->message) + ", status: " + Daisy::util::repr(this->status) + "}"; }
    bool operator==(const ExitStatus &) const = default; // field by field, see checkOperands
};
export Daisy::SharedList<Daisy::String> task_log = Daisy::defaultShared<Daisy::SharedList<Daisy::String>>();
DAISY_FUNCTION(void, work, const Daisy::_Local<Job> job)
auto job_time = static_cast<Daisy::Integer>(Daisy::math::randomInt(static_cast<Daisy::Integer>(1), static_cast<Daisy::Integer>(20)));
{
    unsigned __daisyPasses = 0;
    for (Daisy::Integer i = static_cast<Daisy::Integer>(0); i < job_time; i++) {
        if (!(++__daisyPasses & 1023))
            Daisy::Threads::checkAlive();
        task_log->with([&](auto &__self) { return Daisy::util::listpush(__self, (Daisy::String("job [") + Daisy::util::toString(job.get().name) + Daisy::String("] working...."))); });
        Daisy::Timing::sleep_ms(static_cast<Daisy::Integer>(10));
    }
}
task_log->with([&](auto &__self) { return Daisy::util::listpush(__self, (Daisy::String("\t[DONE] ") + Daisy::util::toString(job.get().name))); });
}
export Daisy::LocalList<Daisy::_Local<Job>> jobs = {};
DAISY_FUNCTION(Daisy::_Local<ExitStatus>, watchdog_run, const Daisy::_Local<Job> job)
auto res = Daisy::Timing::timeout(Daisy::Threads::spawn(work, job.get()), job.get().timeout_ms);
if (res.fail) {
    task_log->with([&](auto &__self) { return Daisy::util::listpush(__self, (Daisy::String("\t[WD]: KILLED ") + Daisy::util::toString(job.get().name))); });
    return Daisy::_Local<ExitStatus>(((ExitStatus){.job = Daisy::deepCopy(job), .message = Daisy::String("TIMEOUT!"), .status = static_cast<Daisy::Integer>(1)})).get();
}
else {
    return Daisy::_Local<ExitStatus>(((ExitStatus){.job = Daisy::deepCopy(job), .message = Daisy::String("FINISHED"), .status = static_cast<Daisy::Integer>(0)})).get();
}
}
export Daisy::Timer timer = {};
export Daisy::LocalList<Daisy::Threads::Handler<Daisy::_Local<ExitStatus>>> wd_handles = {};
export Daisy::LocalList<Daisy::_Local<ExitStatus>> res = {};

extern "C++" {
int main()
{
    Daisy::builtin::file::_exe_path = "/Users/nico/Documents/DaisyLang/discard/p.bud";

    jobs = Daisy::LocalList<Daisy::_Local<Job>>(Daisy::List<Daisy::_Local<Job>>{Daisy::_Local<Job>(((Job){.name = Daisy::String("SENSOR   "), .timeout_ms = static_cast<Daisy::Integer>(100)})), Daisy::_Local<Job>(((Job){.name = Daisy::String("TIMER    "), .timeout_ms = static_cast<Daisy::Integer>(200)})), Daisy::_Local<Job>(((Job){.name = Daisy::String("HOUSEKEEP"), .timeout_ms = static_cast<Daisy::Integer>(50)}))});
    timer = Daisy::Timer();
    timer.start();
    wd_handles = Daisy::util::listmap(Daisy::deepCopy(jobs).get(), [&](auto job) { return Daisy::Threads::spawn(watchdog_run, job.get()); });
    res = Daisy::Threads::awaitAll(wd_handles.get());
    Daisy::builtin::io::print((Daisy::String("All tasks exited in ") + Daisy::util::toString(timer.elapsed()) + Daisy::String("ms\n")));
    Daisy::builtin::io::print(Daisy::util::listjoin(Daisy::util::listmap(res.get(), [&](auto status) { return (Daisy::String("JOB[") + Daisy::util::toString(status.get().job.get().name) + Daisy::String("] EXIT[") + Daisy::util::toString(status.get().message) + Daisy::String("] ")); }).get(), Daisy::String("\n")));
    Daisy::builtin::io::print((Daisy::String("\n") + Daisy::util::toString(Daisy::util::listjoin(task_log->with([&](auto &__self) { return Daisy::deepCopy(Daisy::util::listmap(__self, [&](auto s, auto i) { return (Daisy::String("(") + Daisy::util::toString(Daisy::util::strpadend(Daisy::util::toString(i), static_cast<Daisy::Integer>(3))) + Daisy::String(") : ") + Daisy::util::toString(s)); })); }).get(), Daisy::String("\n")))));

    Daisy::Threads::join_all();
    return 0;
}
}

```

</details>
<br><br>

## Usage
* install: `npm install -g && npm run build`
* run: `bud --run examples/showcase.bud`
* `examples/libs/exec.bud` runs `bud` itself, so it needs `bud` on your PATH (e.g. `npm link`)
* compile: `bud examples/showcase.bud -o a.out`
* rerun on every save: `bud --run examples/showcase.bud --watch`
* see generated code: `bud examples/showcase.bud --generate`  

## Status
* variables: `let, shared, const, declare`
* optionals: `Int? x`, `if(let n = x): ...` (also `elif`/`while`)
* control flow: `if, elif, else, while, repeat, break, continue`, `a if cond else b`
* locking: `lock(x): ...`, plus a warning on read-then-write races to shared variables
* error handling: `try: ... catch(e): ...`
* operators: `**` (exponentiation, Integer or Float)
* functions and lambdas: `lambda(Int n) -> String: ...`
* types
  * primitives: `Integer, String, Bool, Float, Byte, Complex, None`
  * templates: `Handler, Future, List, Timeout, Signal, Timer`, `genlist<Int>(n)`
  * custom structs: `type` (with `==`)
  * classes: `class Dog extends Animal:`, `this`, `local class`, field `exposes(get: ..., set: ...)`
  * string interpolation: `"my name is ${name}"`
* `unsafe` for opting out of the thread-safety checks
* threading: `spawn, await (also await a, b, c, or a list of handlers), timeout, signal`
* the `thread` object: `thread.parent.send/receive/..., await thread.children`, or just `send(), receive(), canReceive(), pending()`
* `receive()` gives a future: `await` it, or `timeout(receive(), ms)`
* spawned handler methods `.send, .receive, .done, .pending, ...etc`
* js-like methods: `.split, .join, .map, ...etc`
* type conversions: `.toInteger(), .toString(), ...etc` (first class versions too)
* built-in libraries: `web, io, file, process, math`, plus `<sdl>`, `<widget>`, `<pool>`
* import/export: `export def fn: ..., import "module" as myModule`, `import <sdl> as sdl`
* tooling: `bud --watch`, `bud --check`, `bud --metal` (Metal shaders written in Floral), VS Code extension

## AI Disclosure
Floral is sort of what I view as an ideal language, and takes from Dart, Swift, TS, and C++ (all my favorite languages). It's just something I'd rather use than implement myself, and such a lot of this project was done with the assistance of Claude.