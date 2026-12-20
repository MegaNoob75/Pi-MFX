#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <vector>

namespace pimfx::poly {

using Strings = std::array<double, 6>;

// Search around each open string with a Hann-windowed Goertzel bank.
// A zero frequency means there was no convincing local peak for that string.
inline Strings analyse(const std::vector<float>& samples, double rate,
                       const Strings& targets, double threshold) {
    Strings result{};
    if (rate <= 0 || samples.size() < 1024) return result;
    constexpr double tau = 6.283185307179586;
    std::vector<double> window(samples.size());
    double energy = 0;
    for (size_t i = 0; i < samples.size(); ++i) {
        energy += double(samples[i]) * samples[i];
        window[i] = samples[i] * (0.5 - 0.5 * std::cos(tau * i / samples.size()));
    }
    const double rms = std::sqrt(energy / samples.size());
    if (!(rms >= threshold)) return result;
    const auto amplitude = [&](double hz) {
        const double coefficient = 2 * std::cos(tau * hz / rate);
        double a = 0, b = 0;
        for (double sample : window) {
            const double next = sample + coefficient * a - b;
            b = a;
            a = next;
        }
        return 4 * std::sqrt(std::max(0.0, a*a + b*b - coefficient*a*b)) / samples.size();
    };
    const double step = rate / samples.size() / 3;
    int independent = 0;
    for (size_t i = 0; i < targets.size(); ++i) {
        const double target = targets[i];
        if (!(target >= 55 && target <= 800)) return {};
        const int radius = static_cast<int>(std::ceil(target * 0.03 / step)) + 1;
        double peak = 0, frequency = 0;
        for (int k = -radius; k <= radius; ++k) {
            const double hz = target + k * step;
            const double level = amplitude(hz);
            if (level > peak) { peak = level; frequency = hz; }
        }
        if (peak < std::max(threshold, rms * 0.13)) continue;
        // Interpolate the log magnitude to resolve cents between bins.
        const double left = std::log(std::max(1e-12, amplitude(frequency - step)) / peak);
        const double right = std::log(std::max(1e-12, amplitude(frequency + step)) / peak);
        if (left >= 0 || right >= 0) continue;
        frequency += step * 0.5 * (left - right) / (left + right);
        if (std::abs(1200 * std::log2(frequency / target)) > 50) continue;
        result[i] = frequency;
        bool overtone = false;
        for (size_t j = 0; j < i; ++j) {
            if (!result[j]) continue;
            const double multiple = std::round(frequency / result[j]);
            if (std::abs(frequency - multiple * result[j]) < 2 * step) overtone = true;
        }
        if (!overtone) ++independent;
    }
    // A single low E can also produce peaks at B3 and E4.
    return independent >= 2 ? result : Strings{};
}

} // namespace pimfx::poly
