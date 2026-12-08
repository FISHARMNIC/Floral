// shaders.bud's C++ side, when it runs on the CPU (cpu_only/); prelude.metal is the GPU's.
// Texture is a grid of doubles, read with filtering and clamped at the edges, like the GPU's linear_clamp sampler
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>

struct Texture {
    const double *data;
    int64_t width, height;
};

// shaders.bud's `declare type Hit`: where a ray leaves the hall
struct Hit {
    double t;
    int64_t surface;
};

inline Texture make_texture(const double *data, int64_t width, int64_t height) { return {data, width, height}; }

inline double sample_red(const Texture &t, double u, double w)
{
    // texel centers are at (i + 0.5) / width, as on the GPU
    double x = std::clamp(u * t.width - 0.5, 0.0, double(t.width - 1));
    double y = std::clamp(w * t.height - 0.5, 0.0, double(t.height - 1));
    int64_t x0 = int64_t(x), y0 = int64_t(y);
    int64_t x1 = std::min(x0 + 1, t.width - 1), y1 = std::min(y0 + 1, t.height - 1);
    double fx = x - x0, fy = y - y0;
    double top = t.data[y0 * t.width + x0] * (1 - fx) + t.data[y0 * t.width + x1] * fx;
    double bottom = t.data[y1 * t.width + x0] * (1 - fx) + t.data[y1 * t.width + x1] * fx;
    return top * (1 - fy) + bottom * fy;
}
