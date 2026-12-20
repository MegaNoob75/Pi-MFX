#include "audio/PolyTuner.h"

#include <iostream>

int main() {
    using namespace pimfx::poly;
    const Strings targets{82.407, 110, 146.832, 195.998, 246.942, 329.628};
    const Strings cents{-18, 0, 12, -7, 4, 22};
    for (unsigned rate : {44100u, 48000u}) {
        std::vector<float> samples(rate * 3 / 10);
        const auto addTone = [&](double hz, double gain) {
            for (size_t n = 0; n < samples.size(); ++n) {
                samples[n] += static_cast<float>(gain * std::sin(6.283185307179586 * n * hz / rate));
            }
        };
        if (analyse(samples, rate, targets, 0.0025) != Strings{}) return 1;
        for (int h = 1; h <= 4; ++h) addTone(targets[0] * h, 0.1 / h);
        if (analyse(samples, rate, targets, 0.0025) != Strings{}) return 2;
        std::fill(samples.begin(), samples.end(), 0.0f);
        for (size_t i = 0; i < targets.size(); ++i) {
            addTone(targets[i] * std::exp2(cents[i] / 1200), 0.1);
        }
        const auto measured = analyse(samples, rate, targets, 0.0025);
        for (size_t i = 0; i < targets.size(); ++i) {
            const double error = 1200 * std::log2(measured[i] / targets[i]) - cents[i];
            if (!(std::abs(error) < 1)) {
                std::cerr << "String " << 6 - i << " at " << rate << " Hz off by " << error << " cents\n";
                return 3;
            }
        }
    }
}
