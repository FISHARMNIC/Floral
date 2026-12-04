#include <SDL.h>
#include <inttypes.h>

SDL_Window *window;
SDL_Renderer *renderer;
SDL_Texture *texture;

void rd_setup(uint32_t width, uint32_t height, uint32_t scale)
{
    SDL_Init(SDL_INIT_VIDEO);
    window = SDL_CreateWindow("Reaction-diffusion", SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED, width * scale, height * scale, SDL_WINDOW_SHOWN);
    renderer = SDL_CreateRenderer(window, -1, SDL_RENDERER_ACCELERATED);
    texture = SDL_CreateTexture(renderer, SDL_PIXELFORMAT_RGB24, SDL_TEXTUREACCESS_STREAMING, width, height);
}

void rd_render(const uint8_t *pixels, uint32_t width)
{
    SDL_UpdateTexture(texture, nullptr, pixels, width * 3);
    SDL_RenderCopy(renderer, texture, nullptr, nullptr);
    SDL_RenderPresent(renderer);
}

// The next key pressed: its character, -1 to quit, 0 when there is nothing left to handle
int64_t rd_key()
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

// The cell under the mouse while a button is held, otherwise -1
int64_t rd_brush(uint32_t width, uint32_t scale)
{
    int x, y;
    if (!SDL_GetMouseState(&x, &y)) return -1;
    return (y / scale) * width + (x / scale);
}

void rd_stop()
{
    SDL_DestroyTexture(texture);
    SDL_DestroyRenderer(renderer);
    SDL_DestroyWindow(window);
    SDL_Quit();
}
