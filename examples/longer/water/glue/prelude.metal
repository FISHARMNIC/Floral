// Pasted at the top of generated/water.metal by shaders.bud: what Floral calls with `declare def`
constexpr metal::sampler linear_clamp(metal::filter::linear, metal::address::clamp_to_edge);

float sample_red(metal::texture2d<float> t, float u, float w) { return t.sample(linear_clamp, metal::float2(u, w), metal::level(0)).r; }
