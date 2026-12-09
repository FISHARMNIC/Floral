// A thin Metal layer for Floral: a window, meshes, one height texture, render passes and draws.
// Everything about the scene (simulation, camera, picking) is decided in main.bud; this only moves data to the GPU.
// Built next to the program through cppFlags in ../lib.bud (Objective-C++, so it cannot be a cppInclude).
#include <cmath> // before Metal: Homebrew clang needs INFINITY declared for Apple's headers
#include <cstdint>
#include <cstdio>
#include <string>
#include <vector>
#import <Metal/Metal.h>
#import <QuartzCore/CAMetalLayer.h>
#include <SDL.h>

static SDL_Window *window;
static SDL_MetalView view;
static CAMetalLayer *layer;
static id<MTLDevice> device;
static id<MTLCommandQueue> queue;
static id<MTLLibrary> library;
static id<MTLDepthStencilState> depthOn, depthOff;
static id<MTLTexture> depthTexture, heightTexture, causticTexture;
static int64_t heightWidth = 0, heightHeight = 0;

static std::vector<id<MTLBuffer>> meshes;
static std::vector<int64_t> meshVertices;
struct Pipeline { id<MTLRenderPipelineState> state; int64_t target; bool cull; };
static std::vector<Pipeline> pipelines;
static std::vector<float> uniforms;

static id<MTLCommandBuffer> commands;
static id<MTLRenderCommandEncoder> encoder;
static id<CAMetalDrawable> drawable;
static int64_t passTarget = 0;

// target 0: the caustics texture, target 1: the window
static const int64_t CAUSTICS = 0;

static void fail(const char *what, NSError *error)
{
    fprintf(stderr, "gpu: %s%s%s\n", what, error ? ": " : "", error ? [[error localizedDescription] UTF8String] : "");
    exit(1);
}

static void makeDepth()
{
    int w, h;
    SDL_Metal_GetDrawableSize(window, &w, &h);
    if (depthTexture && (int)depthTexture.width == w && (int)depthTexture.height == h) return;
    MTLTextureDescriptor *d = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatDepth32Float width:w height:h mipmapped:NO];
    d.usage = MTLTextureUsageRenderTarget;
    d.storageMode = MTLStorageModePrivate;
    depthTexture = [device newTextureWithDescriptor:d];
    layer.drawableSize = CGSizeMake(w, h);
}

void cpp_gpu_setup(int64_t width, int64_t height, const std::string &title, const std::string &shaderPath, int64_t causticWidth, int64_t causticHeight)
{
    SDL_SetHint(SDL_HINT_RENDER_DRIVER, "metal");
    SDL_Init(SDL_INIT_VIDEO);
    window = SDL_CreateWindow(title.c_str(), SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED, (int)width, (int)height,
                              SDL_WINDOW_SHOWN | SDL_WINDOW_METAL | SDL_WINDOW_ALLOW_HIGHDPI);
    if (!window) fail(SDL_GetError(), nil);
    view = SDL_Metal_CreateView(window);
    layer = (__bridge CAMetalLayer *)SDL_Metal_GetLayer(view);

    device = MTLCreateSystemDefaultDevice();
    if (!device) fail("no Metal device", nil);
    if (!device.supports32BitFloatFiltering) fprintf(stderr, "gpu: this GPU cannot filter float textures, the water will look blocky\n");
    layer.device = device;
    layer.pixelFormat = MTLPixelFormatBGRA8Unorm;
    layer.framebufferOnly = NO; // so screenshot() can read it back
    queue = [device newCommandQueue];

    NSError *error = nil;
    NSString *source = [NSString stringWithContentsOfFile:[NSString stringWithUTF8String:shaderPath.c_str()] encoding:NSUTF8StringEncoding error:&error];
    if (!source) fail(("cannot read " + shaderPath).c_str(), error);
    library = [device newLibraryWithSource:source options:nil error:&error];
    if (!library) fail("shader compile failed", error);

    MTLDepthStencilDescriptor *dd = [MTLDepthStencilDescriptor new];
    dd.depthCompareFunction = MTLCompareFunctionLess;
    dd.depthWriteEnabled = YES;
    depthOn = [device newDepthStencilStateWithDescriptor:dd];
    dd.depthCompareFunction = MTLCompareFunctionAlways;
    dd.depthWriteEnabled = NO;
    depthOff = [device newDepthStencilStateWithDescriptor:dd];

    MTLTextureDescriptor *cd = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatR16Float width:causticWidth height:causticHeight mipmapped:NO];
    cd.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead;
    cd.storageMode = MTLStorageModePrivate;
    causticTexture = [device newTextureWithDescriptor:cd];
    makeDepth();
}

// a triangle list: x, y, z per vertex
void cpp_gpu_mesh(int64_t slot, const double *xyz, int64_t count)
{
    std::vector<float> data(xyz, xyz + count);
    if ((int64_t)meshes.size() <= slot) { meshes.resize(slot + 1); meshVertices.resize(slot + 1); }
    meshes[slot] = [device newBufferWithBytes:data.data() length:data.size() * sizeof(float) options:MTLResourceStorageModeShared];
    meshVertices[slot] = count / 3;
}

// a grid of heights, `width` across, row by row
void cpp_gpu_heights(const double *heights, int64_t width, int64_t height)
{
    if (width != heightWidth || height != heightHeight) {
        MTLTextureDescriptor *d = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatR32Float width:width height:height mipmapped:NO];
        d.usage = MTLTextureUsageShaderRead;
        heightTexture = [device newTextureWithDescriptor:d];
        heightWidth = width;
        heightHeight = height;
    }
    std::vector<float> data(heights, heights + width * height);
    [heightTexture replaceRegion:MTLRegionMake2D(0, 0, width, height) mipmapLevel:0 withBytes:data.data() bytesPerRow:width * sizeof(float)];
}

// the same block of floats goes to every shader (buffer 1 for vertex shaders, buffer 0 for fragment shaders)
void cpp_gpu_uniforms(const double *values, int64_t count) { uniforms.assign(values, values + count); }

void cpp_gpu_pipeline(int64_t slot, const std::string &vertexFn, const std::string &fragmentFn, int64_t target, bool additive, bool cull)
{
    MTLRenderPipelineDescriptor *d = [MTLRenderPipelineDescriptor new];
    d.vertexFunction = [library newFunctionWithName:[NSString stringWithUTF8String:vertexFn.c_str()]];
    d.fragmentFunction = [library newFunctionWithName:[NSString stringWithUTF8String:fragmentFn.c_str()]];
    if (!d.vertexFunction || !d.fragmentFunction) fail(("no shader function " + vertexFn + " or " + fragmentFn).c_str(), nil);
    d.colorAttachments[0].pixelFormat = target == CAUSTICS ? MTLPixelFormatR16Float : MTLPixelFormatBGRA8Unorm;
    if (target != CAUSTICS) d.depthAttachmentPixelFormat = MTLPixelFormatDepth32Float;
    if (additive) {
        d.colorAttachments[0].blendingEnabled = YES;
        d.colorAttachments[0].sourceRGBBlendFactor = MTLBlendFactorOne;
        d.colorAttachments[0].destinationRGBBlendFactor = MTLBlendFactorOne;
    }
    NSError *error = nil;
    id<MTLRenderPipelineState> state = [device newRenderPipelineStateWithDescriptor:d error:&error];
    if (!state) fail("pipeline failed", error);
    if ((int64_t)pipelines.size() <= slot) pipelines.resize(slot + 1);
    pipelines[slot] = {state, target, cull};
}

void cpp_gpu_begin(int64_t target)
{
    if (!commands) commands = [queue commandBuffer];
    MTLRenderPassDescriptor *pass = [MTLRenderPassDescriptor renderPassDescriptor];
    pass.colorAttachments[0].loadAction = MTLLoadActionClear;
    pass.colorAttachments[0].storeAction = MTLStoreActionStore;
    if (target == CAUSTICS) {
        pass.colorAttachments[0].texture = causticTexture;
        pass.colorAttachments[0].clearColor = MTLClearColorMake(0, 0, 0, 0);
    } else {
        makeDepth();
        drawable = [layer nextDrawable];
        pass.colorAttachments[0].texture = drawable.texture;
        pass.colorAttachments[0].clearColor = MTLClearColorMake(0, 0, 0, 1);
        pass.depthAttachment.texture = depthTexture;
        pass.depthAttachment.loadAction = MTLLoadActionClear;
        pass.depthAttachment.storeAction = MTLStoreActionDontCare;
        pass.depthAttachment.clearDepth = 1.0;
    }
    passTarget = target;
    encoder = [commands renderCommandEncoderWithDescriptor:pass];
    [encoder setDepthStencilState:target == CAUSTICS ? depthOff : depthOn];
}

void cpp_gpu_draw(int64_t mesh, int64_t pipeline)
{
    const Pipeline &p = pipelines[pipeline];
    [encoder setRenderPipelineState:p.state];
    [encoder setCullMode:p.cull ? MTLCullModeBack : MTLCullModeNone];
    [encoder setFrontFacingWinding:MTLWindingCounterClockwise];
    [encoder setVertexBuffer:meshes[mesh] offset:0 atIndex:0];
    [encoder setVertexBytes:uniforms.data() length:uniforms.size() * sizeof(float) atIndex:1];
    [encoder setFragmentBytes:uniforms.data() length:uniforms.size() * sizeof(float) atIndex:0];
    [encoder setVertexTexture:heightTexture atIndex:0];
    [encoder setFragmentTexture:heightTexture atIndex:0];
    if (passTarget != CAUSTICS) [encoder setFragmentTexture:causticTexture atIndex:1];
    [encoder drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:meshVertices[mesh]];
}

void cpp_gpu_end()
{
    [encoder endEncoding];
    encoder = nil;
}

// shortcut: waits for the GPU every frame, so the next upload never races a draw still reading the heights;
// triple buffer the height texture if the CPU side ever needs that time back
void cpp_gpu_present()
{
    [commands presentDrawable:drawable];
    [commands commit];
    [commands waitUntilCompleted];
    commands = nil;
}

// writes the last presented frame as a binary PPM
void cpp_gpu_screenshot(const std::string &path)
{
    id<MTLTexture> t = drawable.texture;
    std::vector<uint8_t> bgra(t.width * t.height * 4);
    [t getBytes:bgra.data() bytesPerRow:t.width * 4 fromRegion:MTLRegionMake2D(0, 0, t.width, t.height) mipmapLevel:0];
    FILE *f = fopen(path.c_str(), "wb");
    if (!f) return;
    fprintf(f, "P6\n%lu %lu\n255\n", (unsigned long)t.width, (unsigned long)t.height);
    for (size_t i = 0; i < t.width * t.height; i++) {
        uint8_t rgb[3] = {bgra[i * 4 + 2], bgra[i * 4 + 1], bgra[i * 4]};
        fwrite(rgb, 1, 3, f);
    }
    fclose(f);
}

void cpp_gpu_stop()
{
    SDL_Metal_DestroyView(view);
    SDL_DestroyWindow(window);
    SDL_Quit();
}
