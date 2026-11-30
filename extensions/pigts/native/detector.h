#pragma once
#include <cstdint>
#if defined(_WIN32)
#define GTS_API __declspec(dllexport)
#else
#define GTS_API __attribute__((visibility("default")))
#endif

// C ABI; Python ctypes uses exactly this field order. No STL crosses the ABI.
struct GtsConfig {
    double reference, minimum, maximum, gate, confidence, onsetRatio;
    int32_t pitchEnabled, chordEnabled;
};
struct GtsReading {
    uint64_t frame, onsetFrame;
    uint32_t onsetSerial, noteSerial;
    int32_t valid, midi, noteActive, clipped;
    double frequency, midiFloat, cents, confidence, rms, peak, windowMs, analysisMs;
    double chroma[12];
};
extern "C" {
GTS_API int gts_abi();
GTS_API void* gts_create();
GTS_API void gts_destroy(void*);
GTS_API void gts_reset(void*);
GTS_API void gts_configure(void*, const GtsConfig*);
GTS_API void gts_process(void*, const float*, uint32_t, uint32_t, uint64_t, GtsReading*);
}
