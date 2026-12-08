// The Metal side, defined in gpu.mm next to this file, built and linked through cppFlags in ../lib.bud. Input and sound: lib/sdl
#include <cstdint>
#include <string>

void cpp_gpu_setup(int64_t width, int64_t height, const std::string &title, const std::string &shaderPath, int64_t causticWidth, int64_t causticHeight);
void cpp_gpu_mesh(int64_t slot, const double *xyz, int64_t count);
void cpp_gpu_heights(const double *heights, int64_t width, int64_t height);
void cpp_gpu_uniforms(const double *values, int64_t count);
void cpp_gpu_pipeline(int64_t slot, const std::string &vertexFn, const std::string &fragmentFn, int64_t target, bool additive, bool cull);
void cpp_gpu_begin(int64_t target);
void cpp_gpu_draw(int64_t mesh, int64_t pipeline);
void cpp_gpu_end();
void cpp_gpu_present();
void cpp_gpu_screenshot(const std::string &path);
void cpp_gpu_stop();
