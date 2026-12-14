# Widget

Buttons, labels, sliders and layout, drawn with [SDL](/Floral/Libraries/SDL.html).

```
import <widget> as W

W.window("demo", 300, 200)   // before any widget
const gap = W.Padding{left: 6, top: 6, right: 6, bottom: 6}

shared status = W.Label("not clicked", gap)
let view = W.Widget(
    W.VStack([status, W.Button("Click", gap, lambda(): status.setText("clicked"))], gap),
    W.WidgetInfo{x: 0, y: 0, width: 300, height: 200, padding: W.NO_PADDING})

while(W.frame()):
    view.interact()
W.stop()
```

The loop must run on the main thread. `frame()` shows what was drawn and reads the mouse, and `interact()` lets each widget react.

| Widget | Made with |
|---|---|
| `Widget` | `(child, info)` or `(children, info)`: the root. `append(child)` adds one. |
| `VStack`, `HStack` | `(children, padding)`: splits its space evenly. |
| `Centererd` | `(child, padding)`: gives its child the space inside the padding. |
| `Panel` | `(child, padding)`: a darker box behind its child. |
| `Label` | `(text, padding)`, with `setText`. |
| `Button` | `(text, padding, onClick)`, with `setText`. |
| `Checkbox` | `(text, on, padding, onChange)`, with `isOn`, `setOn`, `setText`. |
| `Slider` | `(low, high, value, padding, onChange)`, with `getValue`, `setValue`. |
| `Progress` | `(fraction, padding)`, with `setFraction`. |
