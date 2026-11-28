/* Forces ggml's dynamic backend scan inside processes that never call
 * ggml_backend_load_all() themselves — notably the prebuilt llama-server,
 * whose llama_backend_init() skips the scan once the static CPU backend has
 * registered, leaving libggml-cuda.so unloaded (silent CPU fallback).
 * LD_PRELOADed into llama-server; linked against libggml so the dynamic
 * loader guarantees libggml is initialized before this constructor runs. */

extern void ggml_backend_load_all(void);

__attribute__((constructor)) static void openllm_load_backends(void) {
    ggml_backend_load_all();
}
