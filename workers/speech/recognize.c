#include <errno.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <unistd.h>
#include "whisper.h"

#define LIMIT (16000 * 120)
#ifndef MODEL_DIR
#define MODEL_DIR "/opt/speech/"
#endif
static float samples[LIMIT];
static uint8_t pcm[LIMIT * 2 + 1];

static void quiet(enum ggml_log_level level, const char *text, void *data) {
    (void) level;
    (void) text;
    (void) data;
}

int main(int argc, char **argv) {
    if (argc != 2) return 2;
    const char *model = NULL;
    if (!strcmp(argv[1], "base")) model = MODEL_DIR "ggml-base.bin";
    if (!strcmp(argv[1], "small")) model = MODEL_DIR "ggml-small.bin";
    if (!model) return 2;
    const struct rlimit cpu = { 125, 130 }, memory = { 1900UL << 20, 1900UL << 20 };
    const struct rlimit zero = { 0, 0 };
    const pid_t parent = getppid();
    if (parent < 1 || prctl(PR_SET_PDEATHSIG, SIGKILL) || getppid() != parent ||
        prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) || setrlimit(RLIMIT_CPU, &cpu) ||
        setrlimit(RLIMIT_AS, &memory) || setrlimit(RLIMIT_CORE, &zero) ||
        setrlimit(RLIMIT_FSIZE, &zero)) return 2;
    size_t bytes = fread(pcm, 1, sizeof(pcm), stdin);
    if (ferror(stdin) || !feof(stdin) || bytes < 3200 || bytes % 2 || bytes > LIMIT * 2) return 2;
    size_t count = bytes / 2;
    for (size_t i = 0; i < count; i++)
        samples[i] = (int16_t)(pcm[i * 2] | (pcm[i * 2 + 1] << 8)) / 32768.0f;
    whisper_log_set(quiet, NULL);
    struct whisper_context_params options = whisper_context_default_params();
    options.use_gpu = false;
    struct whisper_context *ctx = whisper_init_from_file_with_params(model, options);
    if (!ctx) return 3;
    struct whisper_full_params params = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
    params.n_threads = 1;
    params.language = "ru";
    params.no_context = true;
    params.print_progress = params.print_realtime = params.print_timestamps = false;
    params.temperature_inc = 0;
    params.greedy.best_of = 1;
    if (whisper_full(ctx, params, samples, (int)count)) return 3;
    struct rusage usage;
    if (getrusage(RUSAGE_SELF, &usage)) return 3;
    long ms = (usage.ru_utime.tv_sec + usage.ru_stime.tv_sec) * 1000
              + (usage.ru_utime.tv_usec + usage.ru_stime.tv_usec) / 1000;
    printf("%ld\n", ms);
    for (int i = 0; i < whisper_full_n_segments(ctx); ++i) {
        const int tokens = whisper_full_n_tokens(ctx, i);
        double quality = 0;
        for (int j = 0; j < tokens; j++) quality += whisper_full_get_token_p(ctx, i, j);
        if (!tokens || whisper_full_get_segment_no_speech_prob(ctx, i) > 0.65f ||
            quality / tokens < 0.55) fputs(" [неразборчиво]", stdout);
        else printf(" %s", whisper_full_get_segment_text(ctx, i));
    }
    whisper_free(ctx);
    return ferror(stdout) ? 3 : 0;
}
