#include <SDL.h>
#include <inttypes.h>

SDL_Window *window;
SDL_Renderer *renderer;
SDL_Texture *texture;
SDL_Event event;

void cpp_sdl_setup(uint32_t width, uint32_t height)
{
    SDL_Init(SDL_INIT_VIDEO);
    SDL_SetHint(SDL_HINT_MOUSE_TOUCH_EVENTS, "1");

    window = SDL_CreateWindow("Mandelbrot", SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED, width, height, SDL_WINDOW_SHOWN);
    renderer = SDL_CreateRenderer(window, -1, SDL_RENDERER_ACCELERATED);
    texture = SDL_CreateTexture(renderer, SDL_PIXELFORMAT_RGB24, SDL_TEXTUREACCESS_STREAMING, width, height);
}

void cpp_sdl_render(const uint8_t* pixels, uint32_t width, uint32_t height)
{
    SDL_UpdateTexture(texture, nullptr, pixels, width * 3);
    SDL_RenderCopy(renderer, texture, nullptr, nullptr);
    SDL_RenderPresent(renderer);
}

void cpp_sdl_stop()
{
    SDL_DestroyTexture(texture);
    SDL_DestroyRenderer(renderer);
    SDL_DestroyWindow(window);
    SDL_Quit();
}

bool cpp_sdl_poll() { return SDL_PollEvent(&event); }
bool cpp_sdl_event_is(long long type) { return event.type == type; }
bool cpp_sdl_key_is(long long key) { return event.key.keysym.sym == key; }
long long cpp_sdl_scroll_x() { return event.wheel.x; }
long long cpp_sdl_scroll_y() { return event.wheel.y; }
double cpp_sdl_pinch() { return event.mgesture.dDist; }
