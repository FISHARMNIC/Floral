#include <SDL.h>
#include <inttypes.h>

SDL_Window *window;
SDL_Renderer *renderer;
SDL_Texture *texture;

void pt_setup(uint32_t width, uint32_t height)
{
    SDL_Init(SDL_INIT_VIDEO);
    window = SDL_CreateWindow("Particles", SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED, width, height, SDL_WINDOW_SHOWN);
    // vsync: one frame, and so one physics step, per screen refresh on any machine
    renderer = SDL_CreateRenderer(window, -1, SDL_RENDERER_ACCELERATED | SDL_RENDERER_PRESENTVSYNC);
    texture = SDL_CreateTexture(renderer, SDL_PIXELFORMAT_RGB24, SDL_TEXTUREACCESS_STREAMING, width, height);
    if (!window || !renderer || !texture) {
        SDL_Log("SDL setup failed: %s", SDL_GetError());
        exit(1);
    }
}

void pt_render(const uint8_t *pixels, uint32_t width)
{
    SDL_UpdateTexture(texture, nullptr, pixels, width * 3);
    SDL_RenderCopy(renderer, texture, nullptr, nullptr);
    SDL_RenderPresent(renderer);
}

// The next key pressed: its character, -1 to quit, 0 when there is nothing left to handle
int64_t pt_key()
{
    SDL_Event event;
    while (SDL_PollEvent(&event)) {
        if (event.type == SDL_QUIT) return -1;
        if (event.type == SDL_KEYDOWN) {
            if (event.key.keysym.sym == SDLK_ESCAPE) return -1;
            if (event.key.keysym.sym < 128) return event.key.keysym.sym;
        }
    }
    return 0;
}

double pt_mouse_x()
{
    int x;
    SDL_GetMouseState(&x, nullptr);
    return x;
}

double pt_mouse_y()
{
    int y;
    SDL_GetMouseState(nullptr, &y);
    return y;
}

bool pt_mouse_down() { return SDL_GetMouseState(nullptr, nullptr) != 0; }

void pt_stop()
{
    SDL_DestroyTexture(texture);
    SDL_DestroyRenderer(renderer);
    SDL_DestroyWindow(window);
    SDL_Quit();
}
