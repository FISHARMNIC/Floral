# Compiler changes

Compiler-end todos only: nothing here changes what a Floral program can do. Not a priority. Changes shouldn't affect the language in any way except adding new features that don't break any existing programs nor concepts

* maybe compile modules to C++20 modules. Today imports are merged into one file as namespaces. The build speed this was for has since come from the precompiled runtime
* semicolon insertion is lazy: the generator adds `;` by checking how each line ends. Worst case use clang-tidy, or a preprocessor that inserts `;` into the .bud source for the walker to read and the generator to write
* a syntax error can list every token sequence the parser would accept, about 150 lines for `hs.forEach(await)`. Say what was unexpected and where
