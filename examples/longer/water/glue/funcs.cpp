// Input through SDL, like the other examples. The Metal side is in gpu.mm next to this file, built and linked by run.bconfig
#include <SDL.h>
#include <cstdint>
#include <string>
#include <vector>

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

SDL_Event event;
bool cpp_sdl_poll() { return SDL_PollEvent(&event); }
bool cpp_sdl_event_is(int64_t type) { return event.type == type; }
bool cpp_sdl_key_is(int64_t key) { return event.key.keysym.sym == key; }
int64_t cpp_sdl_mouse_x() { return event.type == SDL_MOUSEMOTION ? event.motion.x : event.button.x; }
int64_t cpp_sdl_mouse_y() { return event.type == SDL_MOUSEMOTION ? event.motion.y : event.button.y; }
int64_t cpp_sdl_wheel_y() { return event.wheel.y; }
int64_t cpp_sdl_mouse_dx() { return event.motion.xrel; }
int64_t cpp_sdl_mouse_dy() { return event.motion.yrel; }
// whether a key is down right now, by scancode, for walking
bool cpp_sdl_key_held(int64_t scancode) { return SDL_GetKeyboardState(nullptr)[scancode]; }
// hides the cursor and reports mouse movement only, for looking around
void cpp_sdl_capture_mouse(bool on) { SDL_SetRelativeMouseMode(on ? SDL_TRUE : SDL_FALSE); }

// Sound: a stereo float stream at `rate` samples a second. Floral makes the samples and queues them each frame
static SDL_AudioDeviceID audio = 0;
static std::vector<float> audioBuffer;
void cpp_audio_open(int64_t rate)
{
    SDL_InitSubSystem(SDL_INIT_AUDIO);
    SDL_AudioSpec want{};
    want.freq = (int)rate;
    want.format = AUDIO_F32SYS;
    want.channels = 2;
    want.samples = 512;
    audio = SDL_OpenAudioDevice(nullptr, 0, &want, nullptr, 0);
    if (!audio) { SDL_Log("no sound: %s", SDL_GetError()); return; }
    SDL_PauseAudioDevice(audio, 0);
}
// left, right, left, right...
void cpp_audio_queue(const double *samples, int64_t count)
{
    if (!audio || count <= 0) return;
    audioBuffer.assign(samples, samples + count);
    SDL_QueueAudio(audio, audioBuffer.data(), (Uint32)(count * sizeof(float)));
}
// stereo frames waiting to be played
int64_t cpp_audio_queued() { return audio ? SDL_GetQueuedAudioSize(audio) / (2 * sizeof(float)) : 0; }
