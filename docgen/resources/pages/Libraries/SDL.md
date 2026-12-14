# SDL

A window to draw in, with keyboard, mouse and sound. It needs SDL2 installed.

```
import <sdl> as sdl

sdl.window("demo", 400, 300, 0, 0, true)
let running = true
while(running):
    while(sdl.pollEvent()):
        if(sdl.eventIs(sdl.SDL_QUIT)):
            running = false
    sdl.clear(sdl.Color{red: 0, green: 0, blue: 0})
    sdl.line(0.0, 0.0, sdl.mouseX(), sdl.mouseY(), sdl.Color{red: 255, green: 255, blue: 255})
    sdl.present()
sdl.stop()
```

Window calls belong on the main thread.

## Window and drawing

| Function | Does |
|---|---|
| `window(title, width, height, pixelsWide, pixelsHigh, vsync)` | Opens the window. The pixel size is for `show`, 0 to draw shapes. |
| `clear(color)`, `present()` | Start and show a frame of shapes. |
| `line(x1, y1, x2, y2, color)`, `point(x, y, color)` | |
| `rect(x, y, w, h, color)`, `fillRect(...)` | Outline or filled. |
| `show(pixels, width)` | Shows an `unsafe List<Byte>` of red, green, blue bytes, row by row. |
| `setTitle`, `windowWidth`, `windowHeight`, `resizable`, `fullscreen`, `showCursor` | |
| `hint(name, value)` | An SDL hint, before `window`. |

## Events

Call `pollEvent()` until it is false, and ask about each event with `eventIs(sdl.SDL_...)`. Then `keyCode`, `keyName`, `keyMod`, `keyRepeat`, `text`, `mouseButton`, `clicks`, `eventX`, `eventY`, `windowEvent`, `eventWidth`, `eventHeight`, `droppedFile`, `wheelX`, `wheelY`, `pinch`, `mouseDX` and `mouseDY` tell about it.

For the state right now: `mouseX`, `mouseY`, `mouseDown(button)`, `mouseHeld`, `keyHeld(scancode)`, `modHeld(mod)` and `captureMouse(on)`. `key()` is a simpler way to read keys: the next character pressed, -1 to quit, 0 when there is none.

## Sound

`audioOpen(rate)` opens stereo output, `audioQueue(samples)` adds an `unsafe List<Float>` of samples (left, right, left, ...), and `audioQueued()` says how much is still waiting.
