// a texture of one float per texel, read through sample_red; cpu_only/ uses prelude.hpp instead
using Texture = metal::texture2d<float>;
// shaders.bud's `declare type Hit`: where a ray leaves the hall (prelude.hpp has the CPU's)
struct Hit {
    float t;
    int surface;
};
// Pasted at the top of generated/water.metal by shaders.bud: what Floral calls with `declare def`
constexpr metal::sampler linear_clamp(metal::filter::linear, metal::address::clamp_to_edge);

float sample_red(Texture t, float u, float w) { return t.sample(linear_clamp, metal::float2(u, w), metal::level(0)).r; }
