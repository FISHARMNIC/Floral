// Pasted at the end of generated/water.metal by shaders.bud: the entry points gpu.mm runs. They only unpack their
// inputs and call the Floral functions above; the pipelines in main.bud name them
using namespace metal;

// laid out by main.bud's uniforms list, 4 floats each
struct Uniforms {
    float4 eye;     // camera position, w: time in seconds
    float4 forward; // w: how far the screen reaches sideways, at distance 1
    float4 right;   // w: the same, up and down
    float4 up;
    float4 sun;     // direction toward the sun
    float4 misc;    // x: size of one water cell in world units
};

struct ScreenOut {
    float4 pos [[position]];
    float2 screen;
};

struct CausticOut {
    float4 pos [[position]];
    float2 flatSpot;
    float2 spot;
};

static Scene sceneOf(constant Uniforms &u)
{
    return Scene{bud_vec_1::vec(u.eye.x, u.eye.y, u.eye.z), bud_vec_1::vec(u.forward.x, u.forward.y, u.forward.z),
                 bud_vec_1::vec(u.right.x, u.right.y, u.right.z), bud_vec_1::vec(u.up.x, u.up.y, u.up.z), u.forward.w, u.right.w,
                 bud_vec_1::vec(u.sun.x, u.sun.y, u.sun.z), u.eye.w, u.misc.x};
}

template <typename V> static float3 f3(V v) { return float3(v.x, v.y, v.z); }
static auto toVec(float3 p) { return bud_vec_1::vec(p.x, p.y, p.z); }
static auto toVec(float2 p) { return bud_vec_1::vec(p.x, 0, p.y); }

// one triangle that covers the screen; every pixel is ray traced
vertex ScreenOut screen_vertex(uint vid [[vertex_id]], const device packed_float3 *v [[buffer(0)]])
{
    float3 p = float3(v[vid]);
    return { float4(p.xy, 0, 1), p.xy };
}

fragment float4 screen_fragment(ScreenOut in [[stage_in]], constant Uniforms &u [[buffer(0)]],
                                texture2d<float> h [[texture(0)]], texture2d<float> c [[texture(1)]])
{
    return float4(f3(pixel(in.screen.x, in.screen.y, in.pos.x, in.pos.y, sceneOf(u), h, c)), 1);
}

vertex CausticOut caustics_vertex(uint vid [[vertex_id]], const device packed_float3 *v [[buffer(0)]], constant Uniforms &u [[buffer(1)]],
                                  texture2d<float> h [[texture(0)]])
{
    float3 p = float3(v[vid]);
    auto spot = causticSpot(toVec(p), sceneOf(u), h);
    auto clip = causticClip(spot);
    CausticOut out;
    out.flatSpot = p.xz;
    out.spot = float2(spot.x, spot.z);
    out.pos = float4(clip.x, clip.y, 0, 1);
    return out;
}

fragment float4 caustics_fragment(CausticOut in [[stage_in]])
{
    float b = causticBrightness(toVec(dfdx(in.flatSpot)), toVec(dfdy(in.flatSpot)), toVec(dfdx(in.spot)), toVec(dfdy(in.spot)));
    return float4(b, 0, 0, 0);
}
