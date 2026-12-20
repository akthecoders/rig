// One local model, one fresh Whisper state per recording. No file or network
// inputs other than the verified model. PCM and UTF-8 use bounded pipe frames.
#include <whisper.h>
#include <ggml-backend.h>
#include <stdio.h>
#include <stdint.h>
#include <string.h>
#include <stdlib.h>

static int transcribe(struct whisper_context *model, uint32_t count) {
    if (!count || count > 480000) return 1;
    int16_t *input = malloc(count * sizeof(*input));
    float *audio = malloc(count * sizeof(*audio));
    if (!input || !audio || fread(input,sizeof(*input),count,stdin) != count) return 1;
    for (uint32_t i=0; i<count; i++) audio[i] = input[i]/32768.0f;
    memset_s(input,count*sizeof(*input),0,count*sizeof(*input));
    free(input);

    struct whisper_state *state = whisper_init_state(model);
    if (!state) return 1;
    struct whisper_full_params p = whisper_full_default_params(WHISPER_SAMPLING_BEAM_SEARCH);
    p.n_threads = 4;
    p.beam_search.beam_size = 5;
    p.no_context = true;
    p.no_timestamps = true;
    p.suppress_nst = true;
    p.print_progress = p.print_realtime = p.print_timestamps = false;
    p.language = "en";
    int rc = whisper_full_with_state(model,state,p,audio,(int)count);
    memset_s(audio,count*sizeof(*audio),0,count*sizeof(*audio));
    free(audio);
    if (rc) return 1;
    char text[4096];
    uint32_t used = 0;
    for (int i=0; i<whisper_full_n_segments_from_state(state); i++) {
        const char *part = whisper_full_get_segment_text_from_state(state,i);
        if (!part || strlen(part) > sizeof(text)-used) return 1;
        memcpy(text+used,part,strlen(part));
        used += (uint32_t)strlen(part);
    }
    whisper_free_state(state);
    if (fwrite(&used,sizeof(used),1,stdout)!=1 || fwrite(text,1,used,stdout)!=used || fflush(stdout)) return 1;
    memset_s(text,sizeof(text),0,sizeof(text));
    return 0;
}

int main(int argc, char **argv) {
    // The parent chooses digest-verified CPU and BLAS backends. Avoid loading
    // GPU backends in this CPU-only, network-denied worker.
    if (argc != 4 || !ggml_backend_load(argv[2]) || !ggml_backend_load(argv[3])) return 1;
    struct whisper_context_params params = whisper_context_default_params();
    params.use_gpu = false;
    struct whisper_context *model = whisper_init_from_file_with_params_no_state(argv[1],params);
    if (!model) return 1;
    uint32_t count = 0;
    if (fwrite(&count,sizeof(count),1,stdout)!=1 || fflush(stdout)) return 1;
    while (fread(&count,sizeof(count),1,stdin) == 1)
        if (transcribe(model,count)) return 1;
    whisper_free(model);
    return ferror(stdin) ? 1 : 0;
}
