#pragma once
#include <algorithm>
#include <cmath>
#include <cstddef>

namespace pimfx::pitch {
struct Reading { bool valid = false; float frequency = 0, confidence = 0, level = 0; };

// Shared tuner/trainer YIN kernel. Scratch needs at least count / 2 + 1 doubles.
// All allocation and scheduling belong to the caller, outside the audio callback.
inline Reading analyse(const float* samples, size_t count, unsigned rate, float threshold,
                       float minimum, float maximum, double* difference) {
    Reading result;
    if (!samples || count < 128 || !rate || minimum <= 0 || maximum <= minimum) return result;
    double energy = 0;
    for (size_t i = 0; i < count; ++i) energy += static_cast<double>(samples[i]) * samples[i];
    result.level = static_cast<float>(std::sqrt(energy / count));
    if (!std::isfinite(result.level) || result.level < threshold) return result;
    const size_t first = std::max<size_t>(1, static_cast<size_t>(rate / maximum));
    const size_t last = std::min(count / 2, static_cast<size_t>(rate / minimum));
    if (last <= first) return result;
    for (size_t lag = 1; lag < last; ++lag) {
        double sum = 0;
        for (size_t i = 0; i + lag < count; ++i) {
            const double delta = static_cast<double>(samples[i]) - samples[i + lag];
            sum += delta * delta;
        }
        difference[lag] = sum;
    }
    double cumulative = 0, bestValue = 1;
    size_t best = 0;
    for (size_t lag = 1; lag < last; ++lag) {
        cumulative += difference[lag];
        difference[lag] = cumulative > 0 ? difference[lag] * lag / cumulative : 1;
    }
    for (size_t lag = first; lag < last; ++lag) {
        if (difference[lag] < bestValue) { bestValue = difference[lag]; best = lag; }
        if (difference[lag] < 0.18) {
            while (lag + 1 < last && difference[lag + 1] < difference[lag]) ++lag;
            best = lag; bestValue = difference[lag]; break;
        }
    }
    if (!best || bestValue > 0.32) return result;
    double refined = static_cast<double>(best);
    if (best > first && best + 1 < last) {
        const double denominator = difference[best - 1] - 2 * difference[best] + difference[best + 1];
        if (std::abs(denominator) > 1e-12)
            refined += 0.5 * (difference[best - 1] - difference[best + 1]) / denominator;
    }
    const double frequency = rate / refined;
    if (!std::isfinite(frequency) || frequency < minimum || frequency > maximum) return result;
    result.valid = true; result.frequency = static_cast<float>(frequency);
    result.confidence = static_cast<float>(std::clamp(1 - bestValue, 0.0, 1.0));
    return result;
}
} // namespace pimfx::pitch
