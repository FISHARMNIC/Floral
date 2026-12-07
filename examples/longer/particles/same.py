"""
The same water simulation as main.bud, in Python with numpy, for comparison: same constants and the same
steps per frame (sort into a grid, collide, move, count density, smooth, color). Needs numpy and pygame.

    python3 same.py

Each step works on all particles at once with numpy instead of looping in Python, so it runs on one thread:
the worker threads of main.bud would gain little here.
Controls: mouse button = pull, space = burst, g = gravity, r = restart, Esc = quit
"""

import time

import numpy as np
import pygame

width, height = 640, 480
count = 60000

radius = 2.0
diameter = 2.0 * radius
grid_width, grid_height = 160, 120
cells = grid_width * grid_height
# shortcut: each cell keeps at most this many particles as collision partners, the rest are not seen by
# their neighbors. A 4x4 pixel cell rarely holds more than 4; raise it if a squashed pile leaks
slots = 8

surface = 0.03
depth = 0.08


def noise(i, salt):
    return ((i * 1103515245 + salt * 12345 + 7) % 2147483648) / 2147483648.0


ids = np.arange(count, dtype=np.int64)
px = py = vx = vy = np.zeros(count)


def restart():
    global px, py, vx, vy
    px = noise(ids, 1) * width * 0.35
    py = noise(ids, 2) * height
    vx = np.zeros(count)
    vy = np.zeros(count)


def burst():
    global vx, vy
    vx = vx + noise(ids, 5) * 16.0 - 8.0
    vy = vy + noise(ids, 6) * 16.0 - 8.0


def collide():
    """Pushes and kicks for every particle, from the particles in the 9 cells around it."""
    gx = np.clip((px / diameter).astype(np.int64), 0, grid_width - 1)
    gy = np.clip((py / diameter).astype(np.int64), 0, grid_height - 1)
    cell = gy * grid_width + gx

    # table[c, s] = the s-th particle in cell c, or -1
    order = np.argsort(cell, kind="stable")
    sorted_cells = cell[order]
    rank = np.arange(count) - np.searchsorted(sorted_cells, sorted_cells)
    keep = rank < slots
    table = np.full((cells, slots), -1, dtype=np.int64)
    table[sorted_cells[keep], rank[keep]] = order[keep]

    sx = np.zeros(count)
    sy = np.zeros(count)
    kx = np.zeros(count)
    ky = np.zeros(count)
    contacts = np.zeros(count)
    for oy in (-1, 0, 1):
        for ox in (-1, 0, 1):
            nx, ny = gx + ox, gy + oy
            inside = (nx >= 0) & (nx < grid_width) & (ny >= 0) & (ny < grid_height)
            neighbor = np.clip(ny, 0, grid_height - 1) * grid_width + np.clip(nx, 0, grid_width - 1)
            for s in range(slots):
                j = table[neighbor, s]
                valid = inside & (j >= 0) & (j != ids)
                j = np.where(valid, j, 0)
                dx = px - px[j]
                dy = py - py[j]
                d2 = dx * dx + dy * dy
                touch = valid & (d2 < diameter * diameter) & (d2 > 0.000001)
                d = np.sqrt(np.where(touch, d2, 1.0))
                ux = np.where(touch, dx / d, 0.0)
                uy = np.where(touch, dy / d, 0.0)
                contacts += touch
                overlap = (diameter - d) * 0.5
                sx += ux * overlap
                sy += uy * overlap
                closing = np.minimum((vx - vx[j]) * ux + (vy - vy[j]) * uy, 0.0)
                kx -= closing * 0.5 * ux
                ky -= closing * 0.5 * uy

    # push capped at one radius, kicks averaged over the contacts
    s = np.sqrt(sx * sx + sy * sy)
    scale = np.where(s > radius, radius / np.maximum(s, 1e-12), 1.0)
    n = np.maximum(contacts, 1.0)
    return sx * scale, sy * scale, kx / n, ky / n


def move(push_x, push_y, kick_x, kick_y, mouse, pull, gravity_on):
    global px, py, vx, vy
    ax = np.zeros(count)
    ay = np.full(count, 0.15 if gravity_on else 0.0)
    if pull:
        dx = mouse[0] - px
        dy = mouse[1] - py
        k = 60.0 / (dx * dx + dy * dy + 400.0)
        ax += dx * k
        ay += dy * k
    vx = (vx + kick_x + ax) * 0.998
    vy = (vy + kick_y + ay) * 0.998
    px = px + vx + push_x
    py = py + vy + push_y
    vx = vx + push_x * 0.5
    vy = vy + push_y * 0.5

    left = px < 0.0
    right = px >= width - 1
    px = np.where(left, -px, np.where(right, 2.0 * (width - 1) - px, px))
    vx = np.where(left | right, -vx * 0.8, vx)
    top = py < 0.0
    floor = py >= height - 1
    py = np.where(top, -py, np.where(floor, 2.0 * (height - 1) - py, py))
    vy = np.where(top | floor, -vy * 0.8, vy)
    # too slow to bounce: rests on the floor
    rest = floor & (vy > -1.0)
    vy = np.where(rest, 0.0, vy)
    vx = np.where(rest, vx * 0.9, vx)
    return int(left.sum() + right.sum() + top.sum() + (floor & ~rest).sum())


def draw():
    x = px.astype(np.int64)
    y = py.astype(np.int64)
    on = (x >= 0) & (x < width) & (y >= 0) & (y < height)
    total = np.bincount(y[on] * width + x[on], minlength=width * height).reshape(height, width).astype(np.float64)

    # 5x5 box blur: five shifted sums across, then five down
    padded = np.pad(total, 2)
    across = sum(padded[:, i:i + width] for i in range(5))
    w = sum(across[i:i + height, :] for i in range(5)) / 25.0

    rows = np.arange(height, dtype=np.float64)[:, None]
    a = np.minimum((w - surface) / depth, 1.0) * (0.5 + 0.5 * rows / height)
    water = np.stack([70.0 - a * 60.0, 170.0 - a * 110.0, 245.0 - a * 90.0], axis=-1)
    background = np.stack([np.full_like(w, 8.0), np.broadcast_to(12.0 + rows * 0.02, w.shape),
                           np.broadcast_to(24.0 + rows * 0.04, w.shape)], axis=-1)
    foam = np.array([170.0, 215.0, 255.0])
    image = np.where((w < surface)[..., None], background,
                     np.where((w < surface + 0.015)[..., None], foam, water))
    return image.astype(np.uint8)


pygame.init()
window = pygame.display.set_mode((width, height), vsync=1)
pygame.display.set_caption("Particles (Python + numpy)")
restart()

running = True
gravity_on = True
bounces = 0
frames = 0
timer = time.perf_counter()
while running:
    for event in pygame.event.get():
        if event.type == pygame.QUIT or (event.type == pygame.KEYDOWN and event.key == pygame.K_ESCAPE):
            running = False
        elif event.type == pygame.KEYDOWN:
            if event.key == pygame.K_SPACE:
                burst()
            elif event.key == pygame.K_g:
                gravity_on = not gravity_on
            elif event.key == pygame.K_r:
                restart()

    push_x, push_y, kick_x, kick_y = collide()
    bounces += move(push_x, push_y, kick_x, kick_y, pygame.mouse.get_pos(), pygame.mouse.get_pressed()[0], gravity_on)
    pygame.surfarray.blit_array(window, draw().transpose(1, 0, 2))
    pygame.display.flip()

    frames += 1
    if frames == 30:
        now = time.perf_counter()
        print(f"fps: {frames / (now - timer):.0f}  bounces so far: {bounces}", flush=True)
        frames, timer = 0, now

pygame.quit()
