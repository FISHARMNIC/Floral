// For state.bud: a 5 by 7 pixel font, each font pixel drawn as a filled square through sdl.cpp,
// and the canvas the widgets draw into
#include <SDL.h>
#include <cctype>
#include <cstdint>
#include <string>

void cpp_sdl_rect(float x, float y, float w, float h, uint8_t r, uint8_t g, uint8_t b, bool filled);

// 7 rows of 5, top to bottom. Lowercase is drawn as capitals; a character not here is drawn as a box
struct GuiGlyph { char c; const char *rows; };
static const GuiGlyph guiFont[] = {
    {'A', ".###." "#...#" "#...#" "#####" "#...#" "#...#" "#...#"},
    {'B', "####." "#...#" "#...#" "####." "#...#" "#...#" "####."},
    {'C', ".###." "#...#" "#...." "#...." "#...." "#...#" ".###."},
    {'D', "###.." "#..#." "#...#" "#...#" "#...#" "#..#." "###.."},
    {'E', "#####" "#...." "#...." "####." "#...." "#...." "#####"},
    {'F', "#####" "#...." "#...." "####." "#...." "#...." "#...."},
    {'G', ".###." "#...#" "#...." "#.###" "#...#" "#...#" ".####"},
    {'H', "#...#" "#...#" "#...#" "#####" "#...#" "#...#" "#...#"},
    {'I', ".###." "..#.." "..#.." "..#.." "..#.." "..#.." ".###."},
    {'J', "..###" "...#." "...#." "...#." "...#." "#..#." ".##.."},
    {'K', "#...#" "#..#." "#.#.." "##..." "#.#.." "#..#." "#...#"},
    {'L', "#...." "#...." "#...." "#...." "#...." "#...." "#####"},
    {'M', "#...#" "##.##" "#.#.#" "#.#.#" "#...#" "#...#" "#...#"},
    {'N', "#...#" "#...#" "##..#" "#.#.#" "#..##" "#...#" "#...#"},
    {'O', ".###." "#...#" "#...#" "#...#" "#...#" "#...#" ".###."},
    {'P', "####." "#...#" "#...#" "####." "#...." "#...." "#...."},
    {'Q', ".###." "#...#" "#...#" "#...#" "#.#.#" "#..#." ".##.#"},
    {'R', "####." "#...#" "#...#" "####." "#.#.." "#..#." "#...#"},
    {'S', ".####" "#...." "#...." ".###." "....#" "....#" "####."},
    {'T', "#####" "..#.." "..#.." "..#.." "..#.." "..#.." "..#.."},
    {'U', "#...#" "#...#" "#...#" "#...#" "#...#" "#...#" ".###."},
    {'V', "#...#" "#...#" "#...#" "#...#" "#...#" ".#.#." "..#.."},
    {'W', "#...#" "#...#" "#...#" "#.#.#" "#.#.#" "#.#.#" ".#.#."},
    {'X', "#...#" "#...#" ".#.#." "..#.." ".#.#." "#...#" "#...#"},
    {'Y', "#...#" "#...#" ".#.#." "..#.." "..#.." "..#.." "..#.."},
    {'Z', "#####" "....#" "...#." "..#.." ".#..." "#...." "#####"},
    {'0', ".###." "#...#" "#..##" "#.#.#" "##..#" "#...#" ".###."},
    {'1', "..#.." ".##.." "..#.." "..#.." "..#.." "..#.." ".###."},
    {'2', ".###." "#...#" "....#" "...#." "..#.." ".#..." "#####"},
    {'3', "#####" "...#." "..#.." "...#." "....#" "#...#" ".###."},
    {'4', "...#." "..##." ".#.#." "#..#." "#####" "...#." "...#."},
    {'5', "#####" "#...." "####." "....#" "....#" "#...#" ".###."},
    {'6', "..##." ".#..." "#...." "####." "#...#" "#...#" ".###."},
    {'7', "#####" "....#" "...#." "..#.." ".#..." ".#..." ".#..."},
    {'8', ".###." "#...#" "#...#" ".###." "#...#" "#...#" ".###."},
    {'9', ".###." "#...#" "#...#" ".####" "....#" "...#." ".##.."},
    {'.', "....." "....." "....." "....." "....." ".##.." ".##.."},
    {',', "....." "....." "....." "....." ".##.." "..#.." ".#..."},
    {':', "....." ".##.." ".##.." "....." ".##.." ".##.." "....."},
    {';', "....." ".##.." ".##.." "....." ".##.." "..#.." ".#..."},
    {'!', "..#.." "..#.." "..#.." "..#.." "..#.." "....." "..#.."},
    {'?', ".###." "#...#" "....#" "...#." "..#.." "....." "..#.."},
    {'-', "....." "....." "....." "#####" "....." "....." "....."},
    {'+', "....." "..#.." "..#.." "#####" "..#.." "..#.." "....."},
    {'=', "....." "....." "#####" "....." "#####" "....." "....."},
    {'*', "....." "..#.." "#.#.#" ".###." "#.#.#" "..#.." "....."},
    {'/', "....." "....#" "...#." "..#.." ".#..." "#...." "....."},
    {'%', "##..." "##..#" "...#." "..#.." ".#..." "#..##" "...##"},
    {'#', ".#.#." ".#.#." "#####" ".#.#." "#####" ".#.#." ".#.#."},
    {'(', "...#." "..#.." ".#..." ".#..." ".#..." "..#.." "...#."},
    {')', ".#..." "..#.." "...#." "...#." "...#." "..#.." ".#..."},
    {'[', ".###." ".#..." ".#..." ".#..." ".#..." ".#..." ".###."},
    {']', ".###." "...#." "...#." "...#." "...#." "...#." ".###."},
    {'<', "...#." "..#.." ".#..." "#...." ".#..." "..#.." "...#."},
    {'>', ".#..." "..#.." "...#." "....#" "...#." "..#.." ".#..."},
    {'_', "....." "....." "....." "....." "....." "....." "#####"},
    {'|', "..#.." "..#.." "..#.." "..#.." "..#.." "..#.." "..#.."},
    {'\'', "..#.." "..#.." "....." "....." "....." "....." "....."},
    {'"', ".#.#." ".#.#." "....." "....." "....." "....." "....."},
};
static const char *guiUnknown = "#####" "#...#" "#...#" "#...#" "#...#" "#...#" "#####";

static const char *guiGlyph(char c)
{
    c = (char)std::toupper((unsigned char)c);
    for (const GuiGlyph &g : guiFont) if (g.c == c) return g.rows;
    return guiUnknown;
}

void cpp_gui_text(double x, double y, const std::string &text, int64_t scale, uint8_t r, uint8_t g, uint8_t b)
{
    for (size_t i = 0; i < text.size(); i++) {
        if (text[i] == ' ') continue;
        const char *rows = guiGlyph(text[i]);
        for (int row = 0; row < 7; row++)
            for (int col = 0; col < 5; col++)
                if (rows[row * 5 + col] == '#')
                    cpp_sdl_rect(x + (i * 6 + col) * scale, y + row * scale, scale, scale, r, g, b, true);
    }
}

// a character is 5 font pixels and a gap of 1, without the gap after the last
int64_t cpp_gui_text_width(const std::string &text, int64_t scale) { return text.empty() ? 0 : (int64_t)(text.size() * 6 - 1) * scale; }

// The widgets draw only when they change, so they draw into a canvas that keeps its pixels between frames.
// Each frame copies it to the window (sdl.cpp's renderer, included before this file)
static SDL_Texture *guiCanvas = nullptr;

// macOS lets only the main thread touch windows and their events; say so instead of AppKit's crash
#ifdef __APPLE__
#include <pthread.h>
static void guiOnMainThread(const char *what)
{
    if (pthread_main_np()) return;
    SDL_Log("widget.%s() must run on the main thread, not inside a spawned function: macOS only lets the main thread use windows. Spawn the other work instead.", what);
    exit(1);
}
#else
static void guiOnMainThread(const char *) {}
#endif

void cpp_gui_canvas_begin(uint8_t r, uint8_t g, uint8_t b)
{
    guiOnMainThread("window");
    int w, h;
    SDL_GetRendererOutputSize(renderer, &w, &h);
    guiCanvas = SDL_CreateTexture(renderer, SDL_PIXELFORMAT_RGBA8888, SDL_TEXTUREACCESS_TARGET, w, h);
    if (!guiCanvas) {
        SDL_Log("gui canvas failed: %s", SDL_GetError());
        exit(1);
    }
    SDL_SetRenderTarget(renderer, guiCanvas);
    SDL_SetRenderDrawColor(renderer, r, g, b, 255);
    SDL_RenderClear(renderer);
}

void cpp_gui_canvas_show()
{
    guiOnMainThread("frame");
    SDL_SetRenderTarget(renderer, nullptr);
    SDL_RenderCopy(renderer, guiCanvas, nullptr, nullptr);
    SDL_RenderPresent(renderer);
    SDL_SetRenderTarget(renderer, guiCanvas);
}
