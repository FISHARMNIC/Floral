// SDL2 for sdl.bud, which also asks sdl2-config for the build flags
#include <SDL.h>
#include <cstdint>
#include <string>
#include <vector>

static SDL_Window *window;
static SDL_Renderer *renderer;
static SDL_Texture *texture;
static SDL_Event event;
static SDL_AudioDeviceID audio = 0;
static std::vector<float> audioBuffer;

// A texture is made only when pixelsWide > 0: a picture that size, stretched over the window
void cpp_sdl_window(const std::string &title, int64_t width, int64_t height, int64_t pixelsWide, int64_t pixelsHigh, bool vsync)
{
    SDL_Init(SDL_INIT_VIDEO);
    window = SDL_CreateWindow(title.c_str(), SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED, (int)width, (int)height, SDL_WINDOW_SHOWN);
    // no ACCELERATED flag, so SDL may fall back to software
    renderer = window ? SDL_CreateRenderer(window, -1, vsync ? SDL_RENDERER_PRESENTVSYNC : 0) : nullptr;
    if (renderer && pixelsWide > 0)
        texture = SDL_CreateTexture(renderer, SDL_PIXELFORMAT_RGB24, SDL_TEXTUREACCESS_STREAMING, (int)pixelsWide, (int)pixelsHigh);
    if (!window || !renderer || (pixelsWide > 0 && !texture)) {
        SDL_Log("SDL setup failed: %s", SDL_GetError());
        exit(1);
    }
}

void cpp_sdl_hint(const std::string &name, const std::string &value) { SDL_SetHint(name.c_str(), value.c_str()); }

// red, green, blue bytes, row by row
void cpp_sdl_show(const uint8_t *pixels, int64_t width)
{
    SDL_UpdateTexture(texture, nullptr, pixels, (int)width * 3);
    SDL_RenderCopy(renderer, texture, nullptr, nullptr);
    SDL_RenderPresent(renderer);
}

void cpp_sdl_clear(uint8_t r, uint8_t g, uint8_t b)
{
    SDL_SetRenderDrawColor(renderer, r, g, b, 255);
    SDL_RenderClear(renderer);
}

void cpp_sdl_line(float x1, float y1, float x2, float y2, uint8_t r, uint8_t g, uint8_t b)
{
    SDL_SetRenderDrawColor(renderer, r, g, b, 255);
    SDL_RenderDrawLineF(renderer, x1, y1, x2, y2);
}

void cpp_sdl_point(float x, float y, uint8_t r, uint8_t g, uint8_t b)
{
    SDL_SetRenderDrawColor(renderer, r, g, b, 255);
    SDL_RenderDrawPointF(renderer, x, y);
}

void cpp_sdl_rect(float x, float y, float w, float h, uint8_t r, uint8_t g, uint8_t b, bool filled)
{
    SDL_SetRenderDrawColor(renderer, r, g, b, 255);
    SDL_FRect rect{x, y, w, h};
    if (filled) SDL_RenderFillRectF(renderer, &rect);
    else SDL_RenderDrawRectF(renderer, &rect);
}

void cpp_sdl_present() { SDL_RenderPresent(renderer); }

void cpp_sdl_set_title(const std::string &title) { SDL_SetWindowTitle(window, title.c_str()); }
int64_t cpp_sdl_window_width() { int w; SDL_GetWindowSize(window, &w, nullptr); return w; }
int64_t cpp_sdl_window_height() { int h; SDL_GetWindowSize(window, nullptr, &h); return h; }
void cpp_sdl_resizable(bool on) { SDL_SetWindowResizable(window, on ? SDL_TRUE : SDL_FALSE); }
void cpp_sdl_fullscreen(bool on) { SDL_SetWindowFullscreen(window, on ? SDL_WINDOW_FULLSCREEN_DESKTOP : 0); }
void cpp_sdl_show_cursor(bool on) { SDL_ShowCursor(on ? SDL_ENABLE : SDL_DISABLE); }

void cpp_sdl_stop()
{
    if (audio) SDL_CloseAudioDevice(audio);
    if (texture) SDL_DestroyTexture(texture);
    if (renderer) SDL_DestroyRenderer(renderer);
    if (window) SDL_DestroyWindow(window);
    SDL_Quit();
}

// events: pollEvent() fills `event`, the others read it
bool cpp_sdl_poll()
{
    // a dropped file's path nobody asked for
    if (event.type == SDL_DROPFILE && event.drop.file) { SDL_free(event.drop.file); event.drop.file = nullptr; }
    return SDL_PollEvent(&event);
}
bool cpp_sdl_event_is(int64_t type) { return event.type == type; }
bool cpp_sdl_key_is(int64_t key) { return event.key.keysym.sym == key; }
int64_t cpp_sdl_key_code() { return event.key.keysym.sym; }
std::string cpp_sdl_key_name() { return SDL_GetKeyName(event.key.keysym.sym); }
bool cpp_sdl_key_mod(int64_t mod) { return event.key.keysym.mod & mod; }
bool cpp_sdl_key_repeat() { return event.key.repeat != 0; }
std::string cpp_sdl_text() { return event.text.text; }
int64_t cpp_sdl_mouse_button() { return event.button.button; }
int64_t cpp_sdl_clicks() { return event.button.clicks; }
int64_t cpp_sdl_event_x() { return event.type == SDL_MOUSEMOTION ? event.motion.x : event.button.x; }
int64_t cpp_sdl_event_y() { return event.type == SDL_MOUSEMOTION ? event.motion.y : event.button.y; }
int64_t cpp_sdl_window_event() { return event.window.event; }
int64_t cpp_sdl_event_width() { return event.window.data1; }
int64_t cpp_sdl_event_height() { return event.window.data2; }
// SDL hands over the path, to be freed
std::string cpp_sdl_dropped_file()
{
    if (event.type != SDL_DROPFILE || !event.drop.file) return "";
    std::string path = event.drop.file;
    SDL_free(event.drop.file);
    event.drop.file = nullptr;
    return path;
}
int64_t cpp_sdl_wheel_x() { return event.wheel.x; }
int64_t cpp_sdl_wheel_y() { return event.wheel.y; }
double cpp_sdl_pinch() { return event.mgesture.dDist; }
int64_t cpp_sdl_mouse_dx() { return event.motion.xrel; }
int64_t cpp_sdl_mouse_dy() { return event.motion.yrel; }

// The next key pressed: its character, -1 to quit, 0 when there is nothing left to handle
int64_t cpp_sdl_key()
{
    while (cpp_sdl_poll()) {
        if (event.type == SDL_QUIT) return -1;
        if (event.type == SDL_KEYDOWN) {
            if (event.key.keysym.sym == SDLK_ESCAPE) return -1;
            if (event.key.keysym.sym < 128) return event.key.keysym.sym;
        }
    }
    return 0;
}

// the mouse and keyboard right now
double cpp_sdl_mouse_x() { int x; SDL_GetMouseState(&x, nullptr); return x; }
double cpp_sdl_mouse_y() { int y; SDL_GetMouseState(nullptr, &y); return y; }
bool cpp_sdl_mouse_down(int64_t button) { return SDL_GetMouseState(nullptr, nullptr) & SDL_BUTTON(button); }
bool cpp_sdl_mouse_held() { return SDL_GetMouseState(nullptr, nullptr) != 0; }
bool cpp_sdl_key_held(int64_t scancode) { return SDL_GetKeyboardState(nullptr)[scancode]; }
bool cpp_sdl_mod_held(int64_t mod) { return SDL_GetModState() & mod; }
// hides the cursor and reports mouse movement only, for looking around
void cpp_sdl_capture_mouse(bool on) { SDL_SetRelativeMouseMode(on ? SDL_TRUE : SDL_FALSE); }

// Sound: a stereo float stream at `rate` samples a second, samples queued each frame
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
