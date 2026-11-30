#pragma once
#include "core/Json.h"
#include "core/SpscQueue.h"
#include <array>
#include <cstdint>
#include <atomic>
#include <chrono>
#include <mutex>
#include <string>

namespace pimfx {
struct TransportBlock;
// Generic, transient musical cues. Curricula and games remain outside the engine.
class MetronomeCues {
public:
    bool command(const Json& payload, std::string& error);
    Json state() const;
    void clearExpired();
    void beginBlock(unsigned frames, unsigned rate) noexcept;
    bool enabled() const noexcept { return audio_.enabled; }
    bool live() const noexcept { return leaseFrames_ > 0; }
    bool countingIn(const TransportBlock& block, unsigned offset) const noexcept;
    float sample(const TransportBlock& block, unsigned offset) const noexcept;
private:
    struct Cue { double beat=0; float frequency=1320, gain=.12f, seconds=.03f; };
    struct Program {
        bool enabled=false;
        double start=4, end=20, cycle=4;
        std::array<std::array<Cue,64>,3> cues{};
        std::array<unsigned,3> count{};
    };
    mutable std::mutex mutex_;
    std::string token_;
    bool configured_=false;
    std::chrono::steady_clock::time_point renewedAt_{};
    SpscQueue<Program> queue_{4};
    Program audio_{};
    std::atomic<uint32_t> renewal_{0};
    std::atomic<bool> live_{false};
    uint32_t appliedRenewal_=0;
    int64_t leaseFrames_=0;
};
}
