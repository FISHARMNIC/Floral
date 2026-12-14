# Floral

Floral is a thread-focused language with a Python-like syntax that compiles to C++. Any function can be `spawn`ed and `await`ed, threads talk by message passing, and the compiler checks what threads share.

## Quick example

```
shared counter = 0

def worker(shared Int n, Int steps):
    repeat(let i = 0, steps):
        n = n + 1

let a = spawn worker(counter, 100)
let b = spawn worker(counter, 100)
await a, b
print("result:", counter)   // 200
```

## Where to look

- [Syntax](/Floral/Syntax/Syntax.html), [Variables](/Floral/Variables/Variables.html), [Control flow](/Floral/Control/Control.html), [Functions](/Floral/Functions/Functions.html), [Classes](/Floral/Classes/Classes.html)
- **Types**: [overview](/Floral/Types/Types.html), [numbers](/Floral/Types/Numbers.html), [strings](/Floral/Types/Strings.html), [lists](/Floral/Types/Lists.html), [structs](/Floral/Types/Structs.html), [signals](/Floral/Types/Signal.html)
- [Threading](/Floral/Threading/Threading.html) and [Modules](/Floral/Modules/modules.html)
- **Built in**, no import needed: [functions](/Floral/Builtins/Global.html), [file](/Floral/Builtins/File.html), [io](/Floral/Builtins/IO.html), [math](/Floral/Builtins/Math.html), [process](/Floral/Builtins/Process.html), [web](/Floral/Builtins/Web.html)
- **Libraries**, imported by name: [timer](/Floral/Libraries/Timer.html), [pool](/Floral/Libraries/Pool.html), [sdl](/Floral/Libraries/SDL.html), [widget](/Floral/Libraries/Widget.html)

## Running a program

```sh
bud --run main.bud            # build and run
bud main.bud -o app           # build a program
bud --run main.bud --watch    # run again on every save
bud main.bud --check          # errors and warnings only
bud main.bud --generate       # write the C++
```
