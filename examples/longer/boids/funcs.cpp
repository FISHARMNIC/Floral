#include <SDL.h>
#include <string>

SDL_Window *window;
SDL_Renderer *renderer;
SDL_Event event;

void cpp_sdl_setup(const std::string &title, int width, int height)
{
    SDL_Init(SDL_INIT_VIDEO);
    window = SDL_CreateWindow(title.c_str(), SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED, width, height, SDL_WINDOW_SHOWN);
    // vsync paces the main loop. No ACCELERATED flag, so SDL may fall back to software
    renderer = SDL_CreateRenderer(window, -1, SDL_RENDERER_PRESENTVSYNC);
    if (!window || !renderer) {
        SDL_Log("SDL setup failed: %s", SDL_GetError());
        exit(1);
    }
}

void cpp_sdl_clear()
{
    SDL_SetRenderDrawColor(renderer, 12, 14, 24, 255);
    SDL_RenderClear(renderer);
}

void cpp_sdl_line(float x1, float y1, float x2, float y2, uint8_t r, uint8_t g, uint8_t b)
{
    SDL_SetRenderDrawColor(renderer, r, g, b, 255);
    SDL_RenderDrawLineF(renderer, x1, y1, x2, y2);
}

void cpp_sdl_present()
{
    SDL_RenderPresent(renderer);
}

int cpp_sdl_mouse_x()
{
    int x;
    SDL_GetMouseState(&x, nullptr);
    return x;
}

int cpp_sdl_mouse_y()
{
    int y;
    SDL_GetMouseState(nullptr, &y);
    return y;
}

bool cpp_sdl_poll() { return SDL_PollEvent(&event); }
bool cpp_sdl_event_is(long long type) { return event.type == type; }
bool cpp_sdl_key_is(long long key) { return event.key.keysym.sym == key; }
bool cpp_sdl_mouse_down(long long button) { return SDL_GetMouseState(nullptr, nullptr) & SDL_BUTTON(button); }

void cpp_sdl_stop()
{
    SDL_DestroyRenderer(renderer);
    SDL_DestroyWindow(window);
    SDL_Quit();
}
