#include "transport/MusicalTransport.h"

#include <cassert>
#include <cmath>
#include <iostream>

using pimfx::MusicalTransport;

namespace {

bool closeTo(double left, double right, double tolerance = 0.0001) {
    return std::fabs(left - right) <= tolerance;
}

}

int main() {
    MusicalTransport transport;
    transport.setSampleRate(48000);
    transport.setBpm(120.0);
    transport.setTimeSignature(4, 4);

    auto stopped = transport.beginAudioBlock(64);
    assert(!stopped.playing);
    assert(stopped.frame == 0);
    assert(closeTo(stopped.framesPerBeat, 24000.0));

    const auto tapStart = std::chrono::steady_clock::time_point{};
    transport.tapAt(tapStart);
    const double tapped = transport.tapAt(tapStart + std::chrono::milliseconds(250));
    assert(closeTo(tapped, 240.0));
    transport.setBpm(120.0);

    MusicalTransport debounced;
    debounced.setBpm(90.0);
    debounced.tapAt(tapStart);
    assert(closeTo(debounced.tapAt(tapStart + std::chrono::milliseconds(50)), 90.0));
    assert(closeTo(debounced.tapAt(tapStart + std::chrono::milliseconds(500)), 120.0));

    transport.play(true);
    auto first = transport.beginAudioBlock(64);
    auto second = transport.beginAudioBlock(64);
    assert(first.playing);
    assert(first.frame == 0);
    assert(second.frame == 64);

    transport.setBpm(60.0);
    auto slower = transport.beginAudioBlock(64);
    assert(closeTo(slower.framesPerBeat, 48000.0));
    assert(slower.frame == 128);
    assert(!transport.setBpmIfStopped(90.0));
    assert(closeTo(transport.bpm(), 60.0));

    transport.setTimeSignature(3, 4);
    transport.restart();
    auto restarted = transport.beginAudioBlock(144000);
    auto nextBar = transport.beginAudioBlock(64);
    assert(restarted.bar == 0);
    assert(nextBar.bar == 1);
    assert(closeTo(nextBar.barBeat, 0.0));

    transport.setCountInBars(1);
    transport.restart();
    auto countIn = transport.beginAudioBlock(64);
    assert(countIn.countingIn);
    assert(countIn.timelineFrame == -144000);
    assert(countIn.frame == 0);

    transport.setMetronomeEnabled(true);
    transport.setQuantizationEnabled(true);
    auto json = transport.state();
    assert(json["metronomeEnabled"].asBool(false));
    assert(json["quantizationEnabled"].asBool(false));
    assert(json["beatsPerBar"].asInt(0) == 3);

    transport.stop();
    assert(transport.setBpmIfStopped(90.0));
    assert(closeTo(transport.bpm(), 90.0));
    auto finalBlock = transport.beginAudioBlock(64);
    assert(!finalBlock.playing);
    assert(finalBlock.speed == 0.0);

    transport.setBpm(120); transport.setTimeSignature(6, 8); transport.play(true);
    assert(transport.beginAudioBlock(64).timelineFrame == -72000); // Six eighth-note beats.
    pimfx::TransportBlock recorder;
    recorder.bpm = 96; recorder.beatsPerBar = 3; recorder.beatUnit = 8; recorder.countInBars = 2;
    recorder.timelineFrame = 12345; recorder.playing = true; recorder.looping = true; recorder.loopEnd = 20000;
    transport.followRecorder(&recorder, 16384);
    json = transport.state();
    assert(json["clockSource"].asString() == "recorder");
    assert(json["timelineSamplePosition"].asInt64() == 8729);
    assert(json["bpm"].asInt() == 96 && json["beatsPerBar"].asInt() == 3 && json["beatUnit"].asInt() == 8);
    transport.followRecorder(nullptr, 0);
    assert(transport.state()["clockSource"].asString() == "internal");

    // Transient cue scheduling, silent gaps, ownership and bounded lease.
    {
        pimfx::MetronomeCues cues;
        std::string error;
        auto events=pimfx::Json::array();
        events.push(pimfx::Json::object({{"voice",0},{"quarter",0},{"frequency",1000},{"gain",.1},{"seconds",.03}}));
        auto program=pimfx::Json::object({{"token","owner"},{"startQuarter",4},{"endQuarter",20},{"cycleQuarters",8},{"cues",events}});
        assert(cues.command(program,error));cues.beginBlock(64,48000);
        pimfx::TransportBlock block;block.playing=true;block.bpm=120;block.framesPerSecond=48000;block.timelineFrame=4*24000+12;
        assert(!cues.countingIn(block,0));assert(cues.sample(block,0)>.05f);
        block.timelineFrame=8*24000+12;assert(closeTo(cues.sample(block,0),0)); // Silent half of cycle.
        block.timelineFrame=12*24000+12;assert(cues.sample(block,0)>.05f); // Same grid in next cycle.
        block.timelineFrame=20*24000+12;assert(closeTo(cues.sample(block,0),0)); // Finite guide end.
        assert(!cues.command(pimfx::Json::object({{"action","clear"},{"token","other"}}),error));
        assert(!cues.command(pimfx::Json::object({{"action","renew"},{"token","other"}}),error));
        for(int i=0;i<3;++i)cues.beginBlock(48000,48000);
        assert(!cues.live());block.timelineFrame=4*24000+12;assert(closeTo(cues.sample(block,0),0));
        assert(cues.command(pimfx::Json::object({{"action","renew"},{"token","owner"}}),error));cues.beginBlock(64,48000);assert(cues.live());
        assert(cues.command(pimfx::Json::object({{"action","clear"},{"token","owner"}}),error));cues.beginBlock(64,48000);assert(!cues.enabled());
        auto bad=program;bad.set("cycleQuarters",0);assert(!cues.command(bad,error));
        events.push(events.at(0));program.set("cues",events);assert(!cues.command(program,error));
    }
    // Earlier repertoire/ear packages used duration; retain their intended tone length.
    {
        pimfx::MetronomeCues cues;std::string error;
        auto events=pimfx::Json::array();
        events.push(pimfx::Json::object({{"voice",1},{"quarter",0},{"frequency",1000},{"gain",.1},{"duration",.2}}));
        assert(cues.command(pimfx::Json::object({{"token","legacy"},{"startQuarter",4},{"endQuarter",8},{"cycleQuarters",4},{"cues",events}}),error));
        cues.beginBlock(64,48000);
        pimfx::TransportBlock block;block.playing=true;block.bpm=120;block.framesPerSecond=48000;block.timelineFrame=4*24000+4812;
        assert(cues.sample(block,0)>.02f); // Still audible at 100 ms, rather than a default 30 ms blip.
        block.timelineFrame=4*24000+10012;assert(closeTo(cues.sample(block,0),0));
    }
    std::cout << "MusicalTransport tests passed\n";
    return 0;
}
