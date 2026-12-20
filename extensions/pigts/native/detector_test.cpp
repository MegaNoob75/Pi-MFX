#include "detector.h"
#include <cmath>
#include <cstdio>
#include <stdexcept>
#include <vector>
#include <algorithm>

namespace {
constexpr double pi = 3.14159265358979323846;
void require(bool condition, const char* message) { if (!condition) throw std::runtime_error(message); }
struct Fixture {
    void* detector = gts_create();
    GtsReading reading{};
    uint64_t frame = 0;
    unsigned rate = 48000;
    double phase = 0;
    Fixture() { require(detector != nullptr, "allocation"); GtsConfig config{440,55,1400,.0025,.75,2.6,1,0,1}; gts_configure(detector,&config); }
    ~Fixture() { gts_destroy(detector); }
    void tone(double frequency, double seconds, double amplitude = .25, bool repeated = false) {
        const unsigned total = static_cast<unsigned>(seconds * rate);
        for (unsigned at = 0; at < total; at += 128) {
            std::vector<float> samples(std::min(128u, total - at));
            for (size_t i = 0; i < samples.size(); ++i) {
                phase += 2 * pi * frequency / rate;
                const double cycle = std::fmod((frame + i) / static_cast<double>(rate), .3);
                const double envelope = !repeated ? 1 : cycle > .20 ? 0 : std::exp(-cycle * 8);
                samples[i] = static_cast<float>(amplitude * envelope * (std::sin(phase) + .18 * std::sin(phase * 2)));
            }
            gts_process(detector, samples.data(), static_cast<uint32_t>(samples.size()), rate, frame, &reading);
            frame += samples.size();
        }
    }
};
}
int main() {
    try {
        require(gts_abi() == 4, "ABI version");
        {
            Fixture fixture;GtsConfig config{440,55,1400,.0025,.75,2.6,1,0,0};
            gts_configure(fixture.detector,&config);fixture.tone(110,.3);
            require(fixture.reading.valid,"plain pitch path failed");
            require(fixture.reading.timbreFrame==0,"plain pitch must not run timbre analysis");
        }
        for (double frequency : {65.406, 82.407, 110.0, 196.0, 329.628, 659.255, 1318.51}) {
            Fixture fixture; fixture.tone(frequency, .3);
            require(fixture.reading.valid, "pitch not detected");
            require(fixture.reading.timbreFrame > 0, "timbre frame missing");
            double harmonicTotal=0;
            for (double value:fixture.reading.harmonics) {
                require(std::isfinite(value) && value>=0, "invalid timbre feature");
                harmonicTotal+=value;
            }
            require(std::abs(harmonicTotal-1)<1e-6, "timbre features must be gain-normalized");
            require(std::abs(1200 * std::log2(fixture.reading.frequency / frequency)) < 20, "pitch intonation");
            fixture.tone(frequency, .15, 0);
            require(!fixture.reading.valid && !fixture.reading.noteActive, "silence must release note");
        }
        {
            Fixture fixture; fixture.tone(110, 2.4, .3, true);
            require(fixture.reading.onsetSerial >= 6, "same-pitch reattacks must remain distinct");
        }
        {
            Fixture fixture; GtsConfig config{442, 25, 1400, .001, .7, 2.6, 1, 0};
            gts_configure(fixture.detector, &config); fixture.tone(30.868, .4);
            require(fixture.reading.valid, "extended-range pitch");
            require(std::abs(1200 * std::log2(fixture.reading.frequency / 30.868)) < 25, "low pitch intonation");
        }
        {
            Fixture fixture; fixture.tone(110, .2); fixture.frame += 48000;
            float silence[128]{};
            gts_process(fixture.detector, silence, 128, fixture.rate, fixture.frame, &fixture.reading);
            require(!fixture.reading.valid, "gap must clear previous pitch");
        }
        {
            Fixture fixture; fixture.rate = 44100; fixture.tone(220, .3);
            require(fixture.reading.valid && std::abs(fixture.reading.frequency - 220) < 2, "44.1 kHz pitch");
        }
        {
            Fixture fixture; fixture.tone(110, .2, 1.1);
            require(fixture.reading.clipped, "clipping flag");
        }
        std::puts("Pi-GTS native pitch/onset/silence/rate/gap checks passed");
        return 0;
    } catch (const std::exception& error) {
        std::fprintf(stderr, "Pi-GTS detector test failed: %s\n", error.what());
        return 1;
    }
}
