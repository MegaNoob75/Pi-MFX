#pragma once

#include "core/Json.h"
#include "core/SpscQueue.h"
#include <array>
#include <atomic>
#include <cstdint>
#include <mutex>
#include <condition_variable>
#include <string>
#include <thread>
#include <functional>

namespace pimfx {

// Optional application extensions. No extension code executes in the engine.
// The audio callback only writes fixed-size messages to a preallocated queue.
class ExtensionHost {
public:
    explicit ExtensionHost(std::string dataRoot);
    ~ExtensionHost();
    Json request(const std::string& action, const Json& payload, std::string& error);
    void stop();
    void capture(const float* input, unsigned frames, unsigned sampleRate, float gain,
                 int64_t timelineFrame, double bpm, bool playing, unsigned beats=4,unsigned unit=4) noexcept;
    Json audioStatus() const;
    void setEventListener(std::function<void(const Json&)> listener);
    void setStreamRequested(bool requested) {
        { std::lock_guard<std::mutex> lock(senderWakeMutex_); streamRequested_.store(requested, std::memory_order_release); }
        senderWake_.notify_all();
    }

private:
    static constexpr unsigned maximumFrames = 256;
    struct AudioPacket {
        // Wire protocol: little-endian, IEEE float32; documented in extensions/PROTOCOL.md.
        uint32_t magic = 0x31535447; // GTS1
        uint32_t version = 2;
        uint64_t frame = 0;
        int64_t timelineFrame = 0;
        uint32_t sampleRate = 0;
        uint32_t count = 0;
        double bpm = 120;
        uint64_t callbackTimeNs = 0;
        uint32_t flags = 0, reserved = 0;
        std::array<float, maximumFrames> samples{};
    };
    bool launch(std::string& error);
    void closeHelper();
    void sendAudio();
    std::string root_;
    std::mutex rpcMutex_;
    int process_ = -1, input_ = -1, output_ = -1;
    std::string received_;
    std::mutex endpointMutex_;
    std::string endpoint_;
    std::atomic<bool> enabled_{false}, stopping_{false};
    std::atomic<bool> streamRequested_{false};
    std::atomic<uint32_t> wireVersion_{1};
    std::mutex eventMutex_;
    std::function<void(const Json&)> eventListener_;
    SpscQueue<AudioPacket> audio_{16};
    std::thread sender_;
    std::mutex senderWakeMutex_;
    std::condition_variable senderWake_;
    uint64_t audioFrame_ = 0; // audio thread only, independent of transport jumps
    std::atomic<uint32_t> dropped_{0}, sent_{0};
};

} // namespace pimfx
