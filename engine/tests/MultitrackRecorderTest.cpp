#include "recorder/MultitrackRecorder.h"
#include "recorder/RecorderAutomation.h"
#include "core/Paths.h"

#include <algorithm>
#include <cassert>
#include <chrono>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <thread>
#include <vector>

using pimfx::Json;
using pimfx::MultitrackRecorder;

int main() {
    const auto root = std::filesystem::temp_directory_path()
        / ("pimfx-recorder-test-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
    MultitrackRecorder recorder(root.string());
    recorder.prepare(100, 16);
    recorder.setSourceAvailable(MultitrackRecorder::Source::Backing, true);
    recorder.start();

    std::string error;
    assert(recorder.command("project/new", Json::object({{"name", "Session"}}), error));
    assert(recorder.command("track/add", Json::object({{"source", "raw"}, {"name", "Dry"}}), error));
    assert(!recorder.command("track/add", Json::object({{"source", "drum"}, {"name", "Drums"}}), error));
    error.clear();
    assert(recorder.command("record/start", Json::object({{"playBacking", true}}), error));
    recorder.releaseBacking(); // Engine releases the prepared backing player at the shared start gate.

    std::vector<float> raw(10, 0.25f), wetLeft(10, 0.5f), wetRight(10, -0.5f);
    std::vector<float> backingLeft(10, 0.1f), backingRight(10, -0.1f);
    const float* rawPointers[] = {raw.data()};
    const float* wetPointers[] = {wetLeft.data(), wetRight.data()};
    const float* backingPointers[] = {backingLeft.data(), backingRight.data()};
    for (int block = 0; block < 8; ++block) {
        assert(recorder.beginCapture(10, block * 10));
        recorder.captureSource(MultitrackRecorder::Source::Raw, rawPointers, 1, 10);
        recorder.captureSource(MultitrackRecorder::Source::Processed, wetPointers, 2, 10);
        recorder.captureSource(MultitrackRecorder::Source::Backing, backingPointers, 2, 10);
        recorder.finishCapture();
    }
    assert(recorder.command("record/stop", Json::object(), error));
    for (int attempt = 0; attempt < 200 && recorder.state()["status"].asString() != "stopped"; ++attempt)
        std::this_thread::sleep_for(std::chrono::milliseconds(10));

    Json state = recorder.state();
    assert(state["status"].asString() == "stopped");
    assert(state["tracks"].size() == 3);
    assert(state["tracks"].at(0)["source"].asString() == "processed");
    assert(state["tracks"].at(2)["source"].asString() == "backing");
    assert(state["tracks"].at(0)["clips"].size() == 1);
    assert(state["tracks"].at(0)["clips"].at(0)["length"].asInt64() == 80);
    assert(state["droppedBlocks"].asInt64() == 0);

    assert(recorder.command("playback/play", Json::object(), error));
    std::vector<float> playbackLeft(10), playbackRight(10);
    float* playbackPointers[] = {playbackLeft.data(), playbackRight.data()};
    bool heardPlayback = false;
    for (int attempt = 0; attempt < 100 && !heardPlayback; ++attempt) {
        std::fill(playbackLeft.begin(), playbackLeft.end(), 0.0f);
        std::fill(playbackRight.begin(), playbackRight.end(), 0.0f);
        recorder.renderPlayback(playbackPointers, 2, 10);
        heardPlayback = std::any_of(playbackLeft.begin(), playbackLeft.end(), [](float sample) { return std::abs(sample) > 0.01f; });
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
    assert(heardPlayback);
    assert(recorder.command("track/update", Json::object({
        {"id", state["tracks"].at(0)["id"]}, {"level", 0.75}
    }), error));
    assert(recorder.state()["playbackStatus"].asString() == "playing");
    assert(recorder.command("playback/pause", Json::object(), error));
    assert(recorder.state()["playbackStatus"].asString() == "paused");
    assert(recorder.command("playback/stop", Json::object(), error));

    const std::string clipId = state["tracks"].at(0)["clips"].at(0)["id"].asString();
    assert(recorder.command("clip/split", Json::object({{"id", clipId}, {"position", 40}}), error));
    state = recorder.state();
    assert(state["tracks"].at(0)["clips"].size() == 2);

    std::string path, name;
    assert(recorder.exportFile("mix", "", path, name, error));
    assert(std::filesystem::is_regular_file(path));
    assert(std::filesystem::file_size(path) == 44 + 80 * 4);

    // Arrangement edits are transactional, reversible, and source-preserving.
    assert(recorder.command("undo", Json::object(), error));
    assert(recorder.state()["tracks"].at(0)["clips"].size() == 1);
    assert(recorder.command("redo", Json::object(), error));
    assert(recorder.state()["tracks"].at(0)["clips"].size() == 2);
    const auto revision = recorder.state()["revision"].asInt64();
    assert(!recorder.command("clip/set", Json::object({{"id", clipId}, {"length", 100000}}), error));
    assert(recorder.state()["revision"].asInt64() == revision);
    assert(recorder.state()["tracks"].at(0)["clips"].at(0)["length"].asInt64() == 40);
    assert(!recorder.command("clip/move", Json::object({{"id", clipId}, {"start", 10}, {"revision", revision - 1}}), error));
    assert(recorder.command("clip/repeat", Json::object({{"id", clipId}, {"count", 2}}), error));
    assert(recorder.state()["tracks"].at(0)["clips"].size() == 4);
    assert(recorder.command("undo", Json::object(), error));
    assert(recorder.state()["tracks"].at(0)["clips"].size() == 2);
    assert(recorder.command("clip/set", Json::object({{"id", clipId}, {"locked", true}}), error));
    assert(!recorder.command("clip/trim", Json::object({{"id", clipId}, {"trimStart", 1}}), error));
    assert(recorder.command("clip/set", Json::object({{"id", clipId}, {"locked", false}}), error));

    const std::string originalTrack = recorder.state()["tracks"].at(0)["id"].asString();
    assert(recorder.command("track/add", Json::object({{"source", "processed"}, {"name", "Moved"}}), error));
    const std::string destination = recorder.state()["tracks"].at(3)["id"].asString();
    assert(recorder.command("clip/move", Json::object({{"id", clipId}, {"track", destination}}), error));
    assert(recorder.state()["tracks"].at(3)["clips"].at(0)["sourceTrack"].asString() == originalTrack);
    assert(recorder.command("track/delete", Json::object({{"id", originalTrack}, {"confirmed", true}}), error));
    assert(recorder.exportFile("stem", destination, path, name, error));
    std::ifstream movedAudio(path, std::ios::binary);
    movedAudio.seekg(44);
    char firstSample[4]{}; movedAudio.read(firstSample, 4);
    assert(firstSample[0] != 0 || firstSample[1] != 0); // Media survived removal of its original track.
    movedAudio.close();
    assert(recorder.command("undo", Json::object(), error));
    assert(recorder.command("undo", Json::object(), error));
    assert(recorder.command("undo", Json::object(), error));

    assert(recorder.command("project/settings", Json::object({{"bpm", 96}, {"beatsPerBar", 3},
        {"loopStart", 20}, {"loopEnd", 40}, {"loopEnabled", true}}), error));
    assert(recorder.command("playback/play", Json::object(), error));
    int loopsHeard = 0;
    for (int attempt = 0; attempt < 100 && loopsHeard < 12; ++attempt) {
        std::fill(playbackLeft.begin(), playbackLeft.end(), 0.0f);
        std::fill(playbackRight.begin(), playbackRight.end(), 0.0f);
        recorder.renderPlayback(playbackPointers, 2, 10);
        if (std::abs(playbackLeft[0]) > 0.01f) ++loopsHeard;
        assert(recorder.state()["playbackFrame"].asInt64() <= 40);
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
    assert(loopsHeard == 12); // Repeated past the end of the original recording without EOF.
    assert(recorder.command("playback/stop", Json::object(), error));
    assert(recorder.command("project/open", Json::object({{"id", "Session"}}), error));
    assert(recorder.state()["settings"]["bpm"].asInt() == 96);
    assert(recorder.state()["settings"]["loopEnabled"].asBool());
    assert(recorder.state()["canUndo"].asBool()); // History survives project reopening.

    assert(!recorder.canReconfigure(200, error));
    assert(recorder.canReconfigure(100, error));
    MultitrackRecorder mismatched(root.string());
    mismatched.prepare(200, 16);
    assert(!mismatched.command("project/open", Json::object({{"id", "Session"}}), error));
    std::string manifest;
    assert(pimfx::readFile((root / "Session" / "project.json").string(), manifest));
    assert(Json::parse(manifest)["sampleRate"].asInt() == 100);

    // Stop arriving after admission must wait for the last callback, including
    // sources populated after Stop has returned to the control thread.
    assert(recorder.command("project/new", Json::object({{"name", "Tail"}}), error));
    assert(recorder.command("record/start", Json::object(), error));
    assert(recorder.beginCapture(10, 0));
    assert(recorder.command("record/stop", Json::object(), error));
    std::this_thread::sleep_for(std::chrono::milliseconds(40));
    assert(recorder.state()["status"].asString() == "finalizing");
    recorder.captureSource(MultitrackRecorder::Source::Processed, wetPointers, 2, 10);
    recorder.finishCapture();
    for (int attempt = 0; attempt < 200 && recorder.state()["status"].asString() != "stopped"; ++attempt)
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
    state = recorder.state();
    assert(state["tracks"].at(0)["clips"].at(0)["length"].asInt64() == 10);
    assert(recorder.exportFile("mix", "", path, name, error));
    assert(std::filesystem::file_size(path) == 44 + 10 * 4);

    // A blocked atomic-save target must be reported to the caller, without
    // replacing the last stored project with a successful-looking update.
    assert(pimfx::readFile((root / "Tail" / "project.json").string(), manifest));
    std::filesystem::create_directory(root / "Tail" / "project.json.tmp");
    assert(!recorder.command("track/update", Json::object({{"id", state["tracks"].at(0)["id"]}, {"level", 0.25}}), error));
    assert(!error.empty());
    std::string unchanged;
    assert(pimfx::readFile((root / "Tail" / "project.json").string(), unchanged));
    assert(unchanged == manifest);
    assert(std::abs(recorder.state()["tracks"].at(0)["level"].asDouble() - 1.0) < 0.0001);

    // Loop capture keeps each pass as a nondestructive slice of one source file.
    recorder.stop(); recorder.prepare(100, 4); recorder.start();
    assert(recorder.command("project/new", Json::object({{"name", "Passes"}}), error));
    assert(recorder.command("project/settings", Json::object({{"loopStart", 0}, {"loopEnd", 20},
        {"loopEnabled", true}, {"loopRecordMode", "takes"}}), error));
    assert(recorder.command("record/start", Json::object(), error));
    for (int block = 0; block < 13; ++block) {
        bool admitted = false;
        for (int attempt = 0; attempt < 100 && !admitted; ++attempt) {
            admitted = recorder.beginCapture(4, block * 4);
            if (!admitted) std::this_thread::sleep_for(std::chrono::milliseconds(2));
        }
        assert(admitted);
        recorder.captureSource(MultitrackRecorder::Source::Processed, wetPointers, 2, 4);
        recorder.finishCapture();
        recorder.renderPlayback(playbackPointers, 2, 4);
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
    assert(recorder.command("playback/stop", Json::object(), error));
    for (int attempt = 0; attempt < 200 && recorder.state()["status"].asString() != "stopped"; ++attempt)
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
    state = recorder.state();
    assert(state["tracks"].at(0)["clips"].size() == 3);
    assert(state["tracks"].at(0)["clips"].at(0)["muted"].asBool());
    assert(state["tracks"].at(0)["clips"].at(1)["muted"].asBool());
    assert(!state["tracks"].at(0)["clips"].at(2)["muted"].asBool());
    assert(state["tracks"].at(0)["clips"].at(2)["offset"].asInt64() == 40);
    assert(state["tracks"].at(0)["clips"].at(2)["length"].asInt64() == 12);
    assert(recorder.command("undo", Json::object(), error));
    assert(recorder.state()["tracks"].at(0)["clips"].size() == 0);
    assert(recorder.command("redo", Json::object(), error));
    assert(recorder.state()["tracks"].at(0)["clips"].size() == 3);

    // Hiding the newest completed take restores the previous visible take,
    // including after finalization at an exact loop boundary.
    assert(recorder.command("project/new", Json::object({{"name", "HiddenTake"}}), error));
    assert(recorder.command("project/settings", Json::object({{"loopStart", 0}, {"loopEnd", 20},
        {"loopEnabled", true}, {"loopRecordMode", "takes"}}), error));
    assert(recorder.command("record/start", Json::object(), error));
    for (int block = 0; block < 10; ++block) {
        bool admitted = false;
        for (int attempt = 0; attempt < 100 && !admitted; ++attempt) {
            admitted = recorder.beginCapture(4, block * 4);
            if (!admitted) std::this_thread::sleep_for(std::chrono::milliseconds(2));
        }
        assert(admitted);
        recorder.captureSource(MultitrackRecorder::Source::Processed, wetPointers, 2, 4);
        recorder.finishCapture();
        recorder.renderPlayback(playbackPointers, 2, 4);
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
    assert(recorder.command("undo", Json::object(), error));
    assert(recorder.command("playback/stop", Json::object(), error));
    for (int attempt = 0; attempt < 200 && recorder.state()["status"].asString() != "stopped"; ++attempt)
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
    state = recorder.state();
    assert(state["tracks"].at(0)["clips"].size() == 2);
    assert(!state["tracks"].at(0)["clips"].at(0)["muted"].asBool());
    assert(state["tracks"].at(0)["clips"].at(1)["muted"].asBool());

    // Count-in can finish partway through an audio callback. Only the samples
    // after the boundary belong in the source take.
    recorder.stop(); recorder.prepare(100, 16); recorder.start();
    assert(recorder.command("project/new", Json::object({{"name", "CountIn"}}), error));
    assert(recorder.command("project/settings", Json::object({{"bpm", 120}, {"beatsPerBar", 1}, {"countInBars", 1}}), error));
    assert(recorder.command("record/start", Json::object({{"overdub", true}}), error));
    std::vector<float> countInInput(16, 0.4f), countInLeft(16), countInRight(16);
    const float* countInSource[] = {countInInput.data(), countInInput.data()};
    float* countInOutput[] = {countInLeft.data(), countInRight.data()};
    recorder.renderPlayback(countInOutput, 2, 0); // Acknowledge the new playback generation without advancing it.
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
    for (int block = 0; block < 5; ++block) {
        const bool admitted = recorder.beginCapture(16, block * 16);
        assert(admitted == (block >= 3));
        if (admitted) {
            recorder.captureSource(MultitrackRecorder::Source::Processed, countInSource, 2, 16);
            recorder.finishCapture();
        }
        recorder.renderPlayback(countInOutput, 2, 16);
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
    assert(recorder.command("playback/stop", Json::object(), error));
    for (int attempt = 0; attempt < 200 && recorder.state()["status"].asString() != "stopped"; ++attempt)
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
    assert(recorder.state()["tracks"].at(0)["clips"].at(0)["length"].asInt64() == 30);

    // Encoding is per source file, including real mono and unclipped float data.
    for (const std::string format : {"pcm24", "float32"}) {
        assert(recorder.command("project/new", Json::object({{"name", format}}), error));
        const std::string trackId = recorder.state()["tracks"].at(0)["id"].asString();
        assert(recorder.command("track/update", Json::object({{"id", trackId}, {"mono", true}}), error));
        assert(recorder.command("project/settings", Json::object({{"recordingFormat", format}}), error));
        assert(recorder.command("record/start", Json::object(), error));
        std::fill(countInInput.begin(), countInInput.end(), 1.25f);
        assert(recorder.beginCapture(16, 0));
        recorder.captureSource(MultitrackRecorder::Source::Processed, countInSource, 2, 16); recorder.finishCapture();
        assert(recorder.command("record/stop", Json::object(), error));
        for (int attempt = 0; attempt < 200 && recorder.state()["status"].asString() != "stopped"; ++attempt)
            std::this_thread::sleep_for(std::chrono::milliseconds(10));
        state = recorder.state(); const auto clip = state["tracks"].at(0)["clips"].at(0);
        const auto source = root / format / "tracks" / trackId / "takes" / clip["file"].asString();
        pimfx::recorder_wave::Reader wave(source.string());
        assert(wave && wave.frames == 16 && wave.format.channels == 1);
        assert(wave.format.bits == (format == "pcm24" ? 24 : 32));
        float l = 0, r = 0; assert(wave.at(0, l, r));
        assert(std::abs(l - (format == "pcm24" ? 1.f : 1.25f)) < .0001f); wave.stream.close();

        assert(recorder.command("project/snapshot", Json::object({{"name", "Original"}}), error));
        const auto ids = Json::array({clip["id"]});
        assert(recorder.command("selection/reverse", Json::object({{"ids", ids}}), error));
        assert(recorder.command("project/open", Json::object({{"id", format}}), error));
        assert(recorder.state()["tracks"].at(0)["clips"].at(0)["reversed"].asBool());
        assert(recorder.command("undo", Json::object(), error));
        assert(!recorder.state()["tracks"].at(0)["clips"].at(0)["reversed"].asBool());
        assert(recorder.command("selection/ripple-delete", Json::object({{"start", 4}, {"end", 8}}), error));
        assert(recorder.state()["tracks"].at(0)["clips"].size() == 2);
        assert(recorder.state()["tracks"].at(0)["clips"].at(1)["offset"].asInt64() == 8);
        assert(recorder.command("project/restore", Json::object({{"name", "Original"}}), error));
        assert(recorder.state()["tracks"].at(0)["clips"].size() == 1);
        const auto unused = source.parent_path() / "unused.wav";
        std::filesystem::copy_file(source, unused);
        assert(recorder.command("project/scan", Json::object(), error));
        assert(recorder.state()["tools"]["unused"].size() == 1);
        assert(recorder.command("project/cleanup", Json::object({{"confirmed", true}}), error));
        assert(!std::filesystem::exists(unused)); assert(std::filesystem::exists(source));
    }

    // The calibration pulse is correlated against a simulated 48-frame loopback.
    assert(recorder.command("calibration/start", Json::object(), error));
    std::vector<float> history(256, 0.f), input(16), left(16), right(16);
    const float* calibrationSource[] = {input.data()}; float* calibrationOutput[] = {left.data(), right.data()};
    for (unsigned block = 0; block < 14; ++block) {
        for (unsigned f = 0; f < 16; ++f) input[f] = block * 16 + f >= 48 ? history[block * 16 + f - 48] : 0;
        recorder.observeSource(MultitrackRecorder::Source::Raw, calibrationSource, 1, 16);
        std::fill(left.begin(), left.end(), 0); std::fill(right.begin(), right.end(), 0);
        recorder.renderPlayback(calibrationOutput, 2, 16);
        for (unsigned f = 0; f < 16; ++f) history[block * 16 + f] = left[f];
    }
    for (int attempt = 0; attempt < 200 && recorder.state()["calibrating"].asBool(); ++attempt)
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
    assert(recorder.state()["calibration"]["valid"].asBool());
    assert(recorder.state()["settings"]["latencyFrames"].asInt64() == 48);
    assert(recorder.state()["calibrationMonitorHeld"].asBool());
    assert(recorder.command("calibration/release", Json::object(), error));

    // Paired tracks share timing edits, while a failed grouped edit rolls back all clips.
    assert(recorder.command("project/new", Json::object({{"name", "Paired"}}), error));
    assert(recorder.command("track/template", Json::object(), error));
    assert(recorder.command("record/start", Json::object(), error));
    assert(recorder.beginCapture(16, 0));
    recorder.captureSource(MultitrackRecorder::Source::Raw, countInSource, 1, 16);
    recorder.captureSource(MultitrackRecorder::Source::Processed, countInSource, 2, 16); recorder.finishCapture();
    assert(recorder.command("record/stop", Json::object(), error));
    for (int attempt = 0; attempt < 200 && recorder.state()["status"].asString() != "stopped"; ++attempt)
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
    state = recorder.state();
    const auto dry = state["tracks"].at(1)["clips"].at(0)["id"].asString(), wet = state["tracks"].at(2)["clips"].at(0)["id"].asString();
    assert(!state["tracks"].at(1)["clips"].at(0)["group"].asString().empty());
    assert(recorder.command("clip/trim", Json::object({{"id", wet}, {"trimStart", 4}}), error));
    assert(recorder.state()["tracks"].at(1)["clips"].at(0)["length"].asInt64() == 12);
    assert(recorder.command("clip/set", Json::object({{"id", wet}, {"locked", true}}), error));
    const auto priorRevision = recorder.state()["revision"].asInt64();
    assert(!recorder.command("clip/trim", Json::object({{"id", dry}, {"trimStart", 1}}), error));
    assert(recorder.state()["revision"].asInt64() == priorRevision);
    assert(recorder.state()["tracks"].at(1)["clips"].at(0)["length"].asInt64() == 12);
    assert(recorder.command("clip/set", Json::object({{"id", wet}, {"locked", false}}), error));
    assert(recorder.command("clip/split", Json::object({{"id", dry}, {"position", 10}}), error));
    state = recorder.state();
    assert(state["tracks"].at(1)["clips"].size() == 2 && state["tracks"].at(2)["clips"].size() == 2);
    assert(state["tracks"].at(1)["clips"].at(1)["group"].asString() == state["tracks"].at(2)["clips"].at(1)["group"].asString());
    assert(state["tracks"].at(1)["clips"].at(0)["group"].asString() != state["tracks"].at(1)["clips"].at(1)["group"].asString());

    // Post-roll includes exactly the requested tail even inside a callback.
    assert(recorder.command("project/new", Json::object({{"name", "PostRoll"}}), error));
    assert(recorder.command("project/settings", Json::object({{"postRollSeconds", .04}}), error));
    assert(recorder.command("record/start", Json::object(), error));
    assert(recorder.command("record/stop", Json::object(), error));
    assert(recorder.recording()); assert(recorder.beginCapture(16, 0));
    recorder.captureSource(MultitrackRecorder::Source::Processed, countInSource, 2, 16); recorder.finishCapture();
    for (int attempt = 0; attempt < 200 && recorder.state()["status"].asString() != "stopped"; ++attempt)
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
    assert(recorder.state()["tracks"].at(0)["clips"].at(0)["length"].asInt64() == 4);

    // Trimming at a chosen frame preserves both the absolute clip boundary
    // and the playhead, including after the audio callback acknowledges it.
    const auto trimHeadId = recorder.state()["tracks"].at(0)["clips"].at(0)["id"].asString();
    assert(recorder.command("playback/seek", Json::object({{"frame", 1}}), error));
    assert(recorder.command("clip/trim", Json::object({{"id", trimHeadId}, {"trimStart", 1}}), error));
    assert(recorder.state()["playbackFrame"].asInt64() == 1);
    assert(recorder.state()["tracks"].at(0)["clips"].at(0)["start"].asInt64() == 1);
    recorder.renderPlayback(countInOutput, 2, 0);
    assert(recorder.state()["playbackFrame"].asInt64() == 1);
    assert(recorder.command("undo", Json::object(), error));
    assert(recorder.command("playback/seek", Json::object({{"frame", 0}}), error));

    // Reversed trims/splits must preserve the audible source portion, rather
    // than applying forward-source offsets to backwards playback.
    const auto reverseId = recorder.state()["tracks"].at(0)["clips"].at(0)["id"].asString();
    assert(recorder.command("selection/reverse", Json::object({{"ids", Json::array({reverseId})}}), error));
    assert(recorder.command("clip/trim", Json::object({{"id", reverseId}, {"trimStart", 1}}), error));
    state = recorder.state();
    assert(state["tracks"].at(0)["clips"].at(0)["offset"].asInt64() == 0);
    assert(state["tracks"].at(0)["clips"].at(0)["length"].asInt64() == 3);
    assert(recorder.command("undo", Json::object(), error));
    assert(recorder.command("clip/split", Json::object({{"id", reverseId}, {"position", 1}}), error));
    state = recorder.state();
    assert(state["tracks"].at(0)["clips"].at(0)["offset"].asInt64() == 3);
    assert(state["tracks"].at(0)["clips"].at(0)["length"].asInt64() == 1);
    assert(state["tracks"].at(0)["clips"].at(1)["offset"].asInt64() == 0);
    assert(state["tracks"].at(0)["clips"].at(1)["length"].asInt64() == 3);
    assert(recorder.command("undo", Json::object(), error));
    assert(recorder.command("undo", Json::object(), error));

    assert(recorder.command("record/start", Json::object({{"mode", "replace"}, {"rangeStart", 1}, {"rangeEnd", 3}}), error));
    assert(recorder.beginCapture(16, 0));
    recorder.captureSource(MultitrackRecorder::Source::Processed, countInSource, 2, 16); recorder.finishCapture();
    for (int attempt = 0; attempt < 200 && recorder.state()["status"].asString() != "stopped"; ++attempt)
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
    state = recorder.state();
    assert(state["tracks"].at(0)["clips"].size() == 3);
    assert(state["tracks"].at(0)["clips"].at(0)["length"].asInt64() == 1);
    assert(state["tracks"].at(0)["clips"].at(1)["start"].asInt64() == 3);
    assert(state["tracks"].at(0)["clips"].at(2)["length"].asInt64() == 2);
    assert(recorder.command("undo", Json::object(), error));
    assert(recorder.state()["tracks"].at(0)["clips"].at(0)["length"].asInt64() == 4);

    // A locked earlier clip does not block an edit to later time, while an
    // overlapping locked neighbor must be protected from a crossfade.
    const auto originalId = recorder.state()["tracks"].at(0)["clips"].at(0)["id"].asString();
    assert(recorder.command("clip/duplicate", Json::object({{"id", originalId}, {"start", 10}}), error));
    const auto copyId = recorder.state()["tracks"].at(0)["clips"].at(1)["id"].asString();
    assert(recorder.command("clip/set", Json::object({{"id", originalId}, {"locked", true}}), error));
    assert(recorder.command("selection/ripple-delete", Json::object({{"start", 5}, {"end", 7}}), error));
    assert(recorder.state()["tracks"].at(0)["clips"].at(1)["start"].asInt64() == 8);
    assert(recorder.command("undo", Json::object(), error));
    assert(recorder.command("clip/set", Json::object({{"id", originalId}, {"locked", false}}), error));
    assert(recorder.command("clip/move", Json::object({{"id", copyId}, {"start", 1}}), error));
    assert(recorder.command("clip/set", Json::object({{"id", copyId}, {"locked", true}}), error));
    const auto crossfadeRevision = recorder.state()["revision"].asInt64();
    assert(!recorder.command("selection/crossfade", Json::object({{"ids", Json::array({originalId})}}), error));
    assert(recorder.state()["revision"].asInt64() == crossfadeRevision);
    assert(recorder.state()["tracks"].at(0)["clips"].at(0)["fadeOut"].asInt64() == 0);
    assert(recorder.command("clip/set", Json::object({{"id", copyId}, {"locked", false}}), error));
    assert(recorder.command("selection/move", Json::object({{"ids", Json::array({originalId, copyId})}, {"delta", -10}}), error));
    assert(recorder.state()["tracks"].at(0)["clips"].at(0)["start"].asInt64() == 0);
    assert(recorder.state()["tracks"].at(0)["clips"].at(1)["start"].asInt64() == 1);

    // First production slice: take choice, non-destructive comp, mix recall,
    // and section insertion/removal all survive the normal undo transaction.
    assert(recorder.command("project/open", Json::object({{"id", "Passes"}}), error));
    state = recorder.state();
    const auto takeTrackId = state["tracks"].at(0)["id"].asString();
    const auto firstTakeId = state["tracks"].at(0)["clips"].at(0)["id"].asString();
    assert(recorder.command("production/take-choose", Json::object({{"id", firstTakeId}}), error));
    assert(!recorder.state()["tracks"].at(0)["clips"].at(0)["muted"].asBool());
    assert(recorder.state()["tracks"].at(0)["clips"].at(2)["muted"].asBool());
    assert(recorder.command("production/take-comp", Json::object({{"id", firstTakeId}, {"start", 4}, {"end", 8}}), error));
    state = recorder.state();
    assert(state["tracks"].size() == 2 && state["tracks"].at(0)["muted"].asBool());
    assert(state["tracks"].at(1)["clips"].at(0)["start"].asInt64() == 4);
    assert(state["tracks"].at(1)["clips"].at(0)["offset"].asInt64() == 4);
    assert(state["tracks"].at(1)["clips"].at(0)["length"].asInt64() == 4);
    assert(state["tracks"].at(1)["clips"].at(0)["sourceTrack"].asString() == takeTrackId);
    assert(recorder.command("undo", Json::object(), error));
    assert(recorder.state()["tracks"].size() == 1);
    assert(recorder.command("redo", Json::object(), error));
    assert(recorder.command("production/take-choose", Json::object({{"id", firstTakeId}}), error));
    assert(!recorder.state()["tracks"].at(0)["muted"].asBool());
    assert(recorder.state()["tracks"].at(1)["muted"].asBool());
    const auto compRevision = recorder.state()["revision"].asInt64();
    assert(!recorder.command("production/take-comp", Json::object({{"id", firstTakeId}, {"start", 4}, {"end", 80}}), error));
    assert(recorder.state()["revision"].asInt64() == compRevision);
    assert(recorder.command("production/mix-save", Json::object({{"name", "Balance"}}), error));
    const auto mixId = recorder.state()["settings"]["mixSnapshots"].at(0)["id"].asString();
    assert(recorder.command("track/update", Json::object({{"id", takeTrackId}, {"level", .25}}), error));
    assert(recorder.command("production/mix-recall", Json::object({{"id", mixId}}), error));
    assert(recorder.state()["tracks"].at(0)["level"].asDouble() == 1);
    assert(recorder.command("project/settings", Json::object({{"markers", Json::array({Json::object({{"name", "Cue"}, {"frame", 5}})})}}), error));
    assert(recorder.command("production/section-save", Json::object({{"name", "Verse"}, {"start", 0}, {"end", 10}}), error));
    const auto sectionId = recorder.state()["settings"]["sections"].at(0)["id"].asString();
    assert(recorder.command("production/section-duplicate", Json::object({{"id", sectionId}}), error));
    state = recorder.state();
    assert(state["settings"]["sections"].size() == 2);
    assert(state["settings"]["sections"].at(0)["end"].asInt64() == 10);
    assert(state["settings"]["sections"].at(1)["start"].asInt64() == 10);
    assert(state["settings"]["markers"].size() == 2);
    assert(state["settings"]["markers"].at(0)["frame"].asInt64() == 15);
    assert(recorder.command("undo", Json::object(), error));
    assert(recorder.state()["tracks"].at(0)["clips"].size() == 3);
    assert(recorder.command("production/section-remove", Json::object({{"id", sectionId}}), error));
    assert(recorder.state()["settings"]["sections"].size() == 0);
    assert(recorder.command("undo", Json::object(), error));
    assert(recorder.command("project/open", Json::object({{"id", "Passes"}}), error));
    assert(recorder.state()["tracks"].size() == 2);
    assert(recorder.state()["settings"]["sections"].size() == 1);
    assert(recorder.state()["settings"]["mixSnapshots"].size() == 1);
    // Mixer graph validation, frozen-source retention and restoration.
    assert(recorder.command("production/bus-add", Json::object({{"name", "Guitars"}}), error));
    assert(recorder.command("production/bus-add", Json::object({{"name", "Room"}}), error));
    const auto busA = recorder.state()["settings"]["buses"].at(0)["id"].asString();
    const auto busB = recorder.state()["settings"]["buses"].at(1)["id"].asString();
    assert(recorder.command("production/strip-update", Json::object({{"id", busA}, {"output", busB}}), error));
    const auto mixerRevision = recorder.state()["revision"].asInt64();
    assert(!recorder.command("production/strip-update", Json::object({{"id", busB}, {"output", busA}}), error));
    assert(recorder.state()["revision"].asInt64() == mixerRevision);
    assert(recorder.command("production/strip-update", Json::object({{"id", takeTrackId}, {"output", busA},
        {"inserts", Json::array({Json::object({{"type", "drive"}, {"drive", 0}})})},
        {"sends", Json::array({Json::object({{"bus", busB}, {"level", .25}, {"preFader", true}})})}}), error));
    assert(recorder.command("project/settings", Json::object({{"exportFormat", "float32"}}), error));
    std::string routedMixPath, routedMixName, busStemPath, busStemName;
    assert(recorder.exportFile("mix", "", routedMixPath, routedMixName, error));
    assert(recorder.exportFile("bus", busB, busStemPath, busStemName, error));
    pimfx::recorder_wave::Reader routedMix(routedMixPath), busStem(busStemPath);
    float mixL = 0, mixR = 0, busL = 0, busR = 0;
    assert(routedMix && busStem && routedMix.at(10, mixL, mixR) && busStem.at(10, busL, busR));
    assert(std::abs(mixL - busL) < .00001f && std::abs(mixR - busR) < .00001f);
    assert(std::abs(mixL) > .01f); routedMix.stream.close(); busStem.stream.close();
    assert(recorder.command("production/freeze", Json::object({{"id", takeTrackId}, {"tail", 0}}), error));
    state = recorder.state(); assert(state["tracks"].size() == 3);
    const auto frozenId = state["tracks"].at(0)["options"]["freezeTarget"].asString();
    assert(!frozenId.empty() && state["tracks"].at(0)["muted"].asBool());
    assert(state["tracks"].at(0)["clips"].at(0)["locked"].asBool());
    assert(!recorder.command("clip/trim", Json::object({{"id", firstTakeId}, {"trimStart", 1}}), error));
    assert(recorder.command("project/open", Json::object({{"id", "Passes"}}), error));
    assert(recorder.command("production/unfreeze", Json::object({{"id", frozenId}}), error));
    assert(recorder.state()["tracks"].size() == 2);
    assert(!recorder.state()["tracks"].at(0)["clips"].at(0)["locked"].asBool());
    assert(recorder.command("production/mix-recall", Json::object({{"id", mixId}}), error));
    assert(recorder.command("production/take-audition", Json::object({{"id", firstTakeId}}), error));
    assert(recorder.state()["tracks"].at(0)["solo"].asBool());
    assert(recorder.command("production/take-audition-end", Json::object(), error));
    assert(!recorder.state()["tracks"].at(0)["solo"].asBool());
    assert(recorder.command("production/section-move", Json::object({{"id", sectionId}, {"position", 20}}), error));
    assert(recorder.state()["settings"]["sections"].at(0)["start"].asInt64() == 10);
    assert(recorder.command("undo", Json::object(), error));
    assert(recorder.state()["settings"]["sections"].at(0)["start"].asInt64() == 0);

    // Delay state crosses block boundaries; the digital peak limiter sets an
    // actual ceiling rather than merely changing a meter or stored parameter.
    pimfx::RecorderMixState dsp;
    auto delay = Json::array({Json::object({{"type", "delay"}, {"time", 10}, {"feedback", 0}, {"mix", 1}})});
    std::vector<float> dl(16, 0), dr(16, 0); dl[0] = 1;
    dsp.process("delay", delay, 1000, 8, dl.data(), dr.data());
    assert(std::all_of(dl.begin(), dl.begin() + 8, [](float x) { return x == 0; }));
    std::fill(dl.begin(), dl.end(), 0); dsp.process("delay", delay, 1000, 16, dl.data(), dr.data());
    assert(dl[2] == 1);
    dl[0] = 2; dr[0] = -2;
    dsp.process("ceiling", Json::array({Json::object({{"type", "limiter"}, {"threshold", -6}})}), 1000, 1, dl.data(), dr.data());
    assert(std::abs(dl[0] - std::pow(10.f, -6.f / 20)) < .0001f);

    std::string productionManifest;
    assert(pimfx::readFile((root / "Passes" / "project.json").string(), productionManifest));
    const auto savedProductionRevision = recorder.state()["revision"].asInt64();
    std::filesystem::create_directory(root / "Passes" / "project.json.tmp");
    assert(!recorder.command("production/mix-save", Json::object({{"name", "Must roll back"}}), error));
    assert(recorder.state()["settings"]["mixSnapshots"].size() == 1);
    assert(recorder.state()["revision"].asInt64() == savedProductionRevision);
    std::string retainedProductionManifest;
    assert(pimfx::readFile((root / "Passes" / "project.json").string(), retainedProductionManifest));
    assert(retainedProductionManifest == productionManifest);

    assert(recorder.command("project/new", Json::object({{"name", "RawProduction"}}), error));
    const auto emptyProcessedId = recorder.state()["tracks"].at(0)["id"].asString();
    assert(recorder.command("track/update", Json::object({{"id", emptyProcessedId}, {"armed", false}}), error));
    assert(recorder.command("track/add", Json::object({{"source", "raw"}, {"name", "DI"}, {"armed", true}}), error));
    const auto rawTrackId = recorder.state()["tracks"].at(1)["id"].asString();
    assert(recorder.command("record/start", Json::object(), error));
    assert(recorder.beginCapture(16, 0)); recorder.captureSource(MultitrackRecorder::Source::Raw, countInSource, 1, 16); recorder.finishCapture();
    assert(recorder.command("record/stop", Json::object(), error));
    for (int attempt = 0; attempt < 200 && recorder.state()["status"].asString() != "stopped"; ++attempt) std::this_thread::sleep_for(std::chrono::milliseconds(10));
    state = recorder.state(); recorder.beginOfflineRender();
    assert(recorder.reampTrack(Json::object({{"id", rawTrackId}, {"projectId", "RawProduction"}, {"revision", state["revision"]}, {"tail", 0}}),
        [](float* l, float* r, unsigned frames, int64_t) { for (unsigned f = 0; f < frames; ++f) { l[f] *= .5f; r[f] *= .5f; } }, "Test processor", error));
    state = recorder.state(); assert(state["tracks"].size() == 3 && state["tracks"].at(2)["muted"].asBool());
    const auto renderedFile = root / "RawProduction" / "tracks" / state["tracks"].at(2)["id"].asString() / "takes" / state["tracks"].at(2)["clips"].at(0)["file"].asString();
    pimfx::recorder_wave::Reader renderedAudio(renderedFile.string()); float renderedL = 0, renderedR = 0;
    assert(renderedAudio && renderedAudio.frames == 16 && renderedAudio.at(0, renderedL, renderedR));
    assert(std::abs(renderedL - .5f) < .0001f); renderedAudio.stream.close();
    for (int punch = 0; punch < 2; ++punch) {
        assert(recorder.command("record/start", Json::object({{"mode", "replace"}, {"keepTakes", true}, {"rangeStart", 4}, {"rangeEnd", 8}}), error));
        assert(recorder.beginCapture(16, 0)); recorder.captureSource(MultitrackRecorder::Source::Raw, countInSource, 1, 16); recorder.finishCapture();
        for (int attempt = 0; attempt < 200 && recorder.state()["status"].asString() != "stopped"; ++attempt) std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
    state = recorder.state(); size_t retainedTakes = 0; unsigned newestLane = 0;
    for (const auto& c : state["tracks"].at(1)["clips"].items()) if (!c["takeGroup"].asString().empty()) { ++retainedTakes; newestLane = std::max(newestLane, static_cast<unsigned>(c["takeLane"].asInt())); }
    assert(retainedTakes == 3 && newestLane == 2);
    assert(recorder.command("project/open", Json::object({{"id", "RawProduction"}}), error));
    assert(recorder.state()["tracks"].at(1)["clips"].size() == 5);

    // Selection boundaries are absolute sample frames. Delete keeps a gap;
    // alternate futures, preferred redo and named checkpoints survive reopening.
    assert(recorder.command("project/new", Json::object({{"name", "HistoryTree"}}), error));
    const auto currentHistoryLabel = [&]() {
        const auto snapshot = recorder.state();
        for (const auto& node : snapshot["history"]["nodes"].items()) if (node["id"].asString() == snapshot["history"]["head"].asString()) return node["label"].asString();
        return std::string{};
    };
    const auto historyRoot = recorder.state()["history"]["head"].asString();
    assert(recorder.command("record/start", Json::object(), error));
    assert(recorder.beginCapture(16, 0)); recorder.captureSource(MultitrackRecorder::Source::Processed, countInSource, 2, 16); recorder.finishCapture();
    assert(recorder.command("record/stop", Json::object(), error));
    for (int attempt = 0; attempt < 200 && recorder.state()["status"].asString() != "stopped"; ++attempt) std::this_thread::sleep_for(std::chrono::milliseconds(10));
    state = recorder.state();
    const auto rangeClip = state["tracks"].at(0)["clips"].at(0);
    const auto rangeIds = Json::array({rangeClip["id"]});
    const auto recordedHead = state["history"]["head"].asString();
    assert(recorder.command("playback/seek", Json::object({{"frame", 4}}), error));
    assert(recorder.command("selection/delete-range", Json::object({{"ids", rangeIds}, {"start", 4}, {"end", 8}}), error));
    state = recorder.state();
    assert(state["playbackFrame"].asInt64() == 4);
    assert(state["tracks"].at(0)["clips"].size() == 2);
    assert(state["tracks"].at(0)["clips"].at(0)["length"].asInt64() == 4);
    assert(state["tracks"].at(0)["clips"].at(1)["start"].asInt64() == 8);
    assert(state["tracks"].at(0)["clips"].at(1)["offset"].asInt64() == 8);
    assert(currentHistoryLabel() == "Delete 0:00.040–0:00.080");
    const auto branchA = state["history"]["head"].asString();
    assert(recorder.command("undo", Json::object(), error));
    assert(recorder.command("selection/reverse", Json::object({{"ids", rangeIds}}), error));
    const auto branchB = recorder.state()["history"]["head"].asString();
    assert(recorder.command("history/checkpoint", Json::object({{"name", "Reversed idea"}}), error));
    assert(recorder.state()["history"]["nodes"].size() == 4);
    assert(recorder.command("history/checkout", Json::object({{"id", branchA}}), error));
    assert(recorder.state()["tracks"].at(0)["clips"].size() == 2);
    assert(recorder.command("undo", Json::object(), error));
    assert(recorder.command("redo", Json::object(), error));
    assert(recorder.state()["history"]["head"].asString() == branchA);
    assert(recorder.command("project/open", Json::object({{"id", "HistoryTree"}}), error));
    assert(recorder.state()["history"]["nodes"].size() == 4);
    bool retainedCheckpoint = false;
    state = recorder.state();
    for (const auto& node : state["history"]["nodes"].items()) if (node["id"].asString() == branchB) retainedCheckpoint = node["checkpoint"].asString() == "Reversed idea";
    assert(retainedCheckpoint);
    assert(recorder.command("history/checkout", Json::object({{"id", branchB}}), error));
    assert(recorder.state()["tracks"].at(0)["clips"].at(0)["reversed"].asBool());
    assert(recorder.command("selection/delete-range", Json::object({{"ids", rangeIds}, {"start", 4}, {"end", 8}, {"clipboardCut", true}}), error));
    assert(currentHistoryLabel() == "Cut 0:00.040–0:00.080");
    state = recorder.state();
    assert(state["tracks"].at(0)["clips"].at(0)["offset"].asInt64() == 12);
    assert(state["tracks"].at(0)["clips"].at(1)["offset"].asInt64() == 0);
    assert(recorder.command("undo", Json::object(), error));
    assert(!recorder.command("history/prune", Json::object({{"id", recordedHead}, {"confirmed", true}}), error));
    Json clipboardSlice = rangeClip; clipboardSlice.set("start", 4); clipboardSlice.set("offset", 4); clipboardSlice.set("length", 4);
    assert(recorder.command("selection/paste", Json::object({{"project", "HistoryTree"}, {"sourceStart", 0}, {"position", 32},
        {"items", Json::array({Json::object({{"track", recorder.state()["tracks"].at(0)["id"]}, {"clip", clipboardSlice}})})}}), error));
    assert(recorder.state()["tracks"].at(0)["clips"].at(1)["start"].asInt64() == 36); // Preserve leading selection silence.
    assert(recorder.command("undo", Json::object(), error));
    const auto beforeFailedHistory = recorder.state();
    std::filesystem::create_directory(root / "HistoryTree" / "project.json.tmp");
    assert(!recorder.command("history/checkout", Json::object({{"id", branchA}}), error));
    assert(recorder.state()["history"]["head"].asString() == branchB);
    assert(recorder.state()["revision"].asInt64() == beforeFailedHistory["revision"].asInt64());
    assert(recorder.state()["tracks"].at(0)["clips"].at(0)["reversed"].asBool());
    std::filesystem::remove(root / "HistoryTree" / "project.json.tmp");
    assert(recorder.command("history/prune", Json::object({{"id", branchA}, {"confirmed", true}}), error));
    assert(recorder.command("history/checkout", Json::object({{"id", historyRoot}}), error));
    assert(recorder.command("track/update", Json::object({{"id", recorder.state()["tracks"].at(0)["id"]}, {"name", "Alternate empty idea"}}), error));
    assert(recorder.command("project/scan", Json::object(), error));
    assert(recorder.state()["tools"]["unused"].size() == 0); // Audio still belongs to the other branch.
    assert(recorder.command("history/prune", Json::object({{"id", recordedHead}, {"confirmed", true}}), error));
    assert(recorder.command("project/scan", Json::object(), error));
    assert(recorder.state()["tools"]["unused"].size() == 1);
    assert(recorder.command("history/reset", Json::object({{"confirmed", true}}), error));
    assert(recorder.state()["history"]["nodes"].size() == 1);
    assert(!recorder.state()["canUndo"].asBool());
    // Legacy stack migration retains both backward and forward states.
    std::string legacyText;
    assert(pimfx::readFile((root / "HistoryTree" / "project.json").string(), legacyText));
    Json legacy = Json::parse(legacyText); legacy.set("version", 4); legacy.set("history", Json());
    const auto legacyTrackId = recorder.state()["tracks"].at(0)["id"].asString();
    auto legacyEdit = [&](const std::string& trackName, const std::string& label) {
        return Json::object({{"label", label}, {"settings", recorder.state()["settings"]},
            {"tracks", Json::array({Json::object({{"id", legacyTrackId}, {"name", trackName}, {"source", "processed"}, {"clips", Json::array()}})})}});
    };
    legacy.set("undo", Json::array({legacyEdit("Old name", "Rename track")}));
    legacy.set("redo", Json::array({legacyEdit("Future name", "Rename again")}));
    assert(pimfx::writeFileAtomic((root / "HistoryTree" / "project.json").string(), legacy.dump(2), true));
    assert(recorder.command("project/open", Json::object({{"id", "HistoryTree"}}), error));
    assert(recorder.state()["history"]["nodes"].size() == 3);
    assert(recorder.command("undo", Json::object(), error));
    assert(recorder.state()["tracks"].at(0)["name"].asString() == "Old name");
    assert(recorder.command("redo", Json::object(), error));
    assert(recorder.state()["tracks"].at(0)["name"].asString() == "Alternate empty idea");
    assert(recorder.command("redo", Json::object(), error));
    assert(recorder.state()["tracks"].at(0)["name"].asString() == "Future name");
    assert(recorder.command("project/settings", Json::object({{"loopEnabled", true}, {"loopStart", 6900}, {"loopEnd", 10500}}), error));
    assert(currentHistoryLabel() == "Loop 1:09–1:45");
    assert(recorder.command("project/open", Json::object({{"id", "HistoryTree"}}), error));
    assert(currentHistoryLabel() == "Loop 1:09–1:45");


    // Import converts sample rate without changing duration or float headroom,
    // collects a private copy, and rolls the edit back if the manifest cannot save.
    const auto importSource = root / "import-source.wav";
    pimfx::recorder_wave::Format importFormat; importFormat.rate = 200; importFormat.channels = 1; importFormat.bits = 32; importFormat.floating = true;
    { std::ofstream file(importSource, std::ios::binary); pimfx::recorder_wave::header(file, importFormat, 32);
      for (int i = 0; i < 32; ++i) pimfx::recorder_wave::frame(file, .25f, .25f, importFormat); }
    const auto beforeImportTracks = recorder.state()["tracks"].size();
    assert(!recorder.importWave(importSource.string(), "Wrong rate loop", error));
    assert(recorder.state()["tracks"].size() == beforeImportTracks);
    assert(recorder.importWave(importSource.string(), "Converted audio", error, Json::object({{"resample", true}, {"placement", "start"}, {"position", 30}, {"projectId", "HistoryTree"}})));
    state = recorder.state();
    const auto importedTrack = state["tracks"].at(beforeImportTracks);
    assert(importedTrack["clips"].at(0)["start"].asInt64() == 30);
    assert(importedTrack["clips"].at(0)["length"].asInt64() == 16);
    const auto collected = root / "HistoryTree" / "tracks" / importedTrack["id"].asString() / "takes" / importedTrack["clips"].at(0)["file"].asString();
    { pimfx::recorder_wave::Reader audio(collected.string()); float l = 0, r = 0;
      assert(audio && audio.format.rate == 100 && audio.format.floating && audio.at(8, l, r)); assert(std::abs(l - .25f) < .0001f); }
    assert(recorder.command("undo", Json::object(), error));
    assert(recorder.state()["tracks"].size() == beforeImportTracks);
    assert(std::filesystem::exists(collected)); // Retained by the alternate future.
    assert(!recorder.importWave(importSource.string(), "No timestamp", error, Json::object({{"resample", true}, {"placement", "timestamp"}})));
    const auto importRollbackRevision = recorder.state()["revision"].asInt64();
    std::filesystem::create_directory(root / "HistoryTree" / "project.json.tmp");
    assert(!recorder.importWave(importSource.string(), "Failed save", error, Json::object({{"resample", true}})));
    assert(recorder.state()["tracks"].size() == beforeImportTracks);
    assert(recorder.state()["revision"].asInt64() == importRollbackRevision);
    std::filesystem::remove(root / "HistoryTree" / "project.json.tmp");

    Json envelopeLane = Json::object({{"strip", "master"}, {"target", "level"}, {"mode", "read"}, {"points", Json::array({
        Json::object({{"frame", 0}, {"value", 0}, {"curve", "linear"}}), Json::object({{"frame", 100}, {"value", 1}})})}});
    auto envelope = Json::array({envelopeLane});
    assert(std::abs(pimfx::recorder_automation::value(envelope, "master", "level", 50, 1) - .5) < .00001);
    assert(pimfx::recorder_automation::value(envelope, "master", "level", 200, 0) == 1);
    envelopeLane.set("bypass", true);
    assert(pimfx::recorder_automation::value(Json::array({envelopeLane}), "master", "level", 50, .8) == .8);
    assert(recorder.command("production/automation-set", Json::object({{"lanes", envelope}}), error));
    assert(recorder.state()["settings"]["automation"].size() == 1);
    assert(!recorder.state(false)["settings"].has("automation")); // Fast status packets stay small.
    const auto automationRevision = recorder.state()["revision"].asInt64();
    envelopeLane.set("points", Json::array({Json::object({{"frame", 0}, {"value", 99}})}));
    assert(!recorder.command("production/automation-set", Json::object({{"lanes", Json::array({envelopeLane})}}), error));
    assert(recorder.state()["revision"].asInt64() == automationRevision);
    assert(recorder.command("project/open", Json::object({{"id", "HistoryTree"}}), error));
    assert(recorder.state()["settings"]["automation"].size() == 1);
    assert(recorder.command("undo", Json::object(), error));
    assert(recorder.state()["settings"]["automation"].size() == 0);

    assert(recorder.importWave(importSource.string(), "Cleanup fixture", error, Json::object({{"resample", true}})));
    state = recorder.state(); const auto cleanupTrack = state["tracks"].at(state["tracks"].size() - 1)["id"].asString();
    const auto cleanupClip = state["tracks"].at(state["tracks"].size() - 1)["clips"].at(0)["id"].asString();
    const auto beforeAnalysisRevision = state["revision"].asInt64();
    assert(recorder.command("production/analyze", Json::object({{"id", cleanupClip}, {"minimumMs", 50}}), error));
    assert(recorder.state()["revision"].asInt64() == beforeAnalysisRevision);
    assert(std::abs(recorder.state()["tools"]["analysis"]["dcLeft"].asDouble() - .25) < .0001);
    assert(recorder.command("production/dc-remove", Json::object({{"id", cleanupClip}}), error));
    state = recorder.state(); const auto cleaned = state["tracks"].at(state["tracks"].size() - 1)["clips"].at(0);
    { pimfx::recorder_wave::Reader audio((root / "HistoryTree" / "tracks" / cleanupTrack / "takes" / cleaned["file"].asString()).string()); float l = 1, r = 1;
      assert(audio && audio.format.floating && audio.at(0, l, r)); assert(std::abs(l) < .00001f && std::abs(r) < .00001f); }
    assert(recorder.command("selection/duplicate", Json::object({{"ids", Json::array({cleanupClip})}, {"delta", 30}}), error));
    state = recorder.state(); const auto laterClip = state["tracks"].at(state["tracks"].size() - 1)["clips"].at(1)["id"].asString();
    assert(recorder.command("selection/group", Json::object({{"ids", Json::array({cleanupClip, laterClip})}}), error));
    assert(recorder.command("production/analyze", Json::object({{"id", cleanupClip}, {"minimumMs", 50}}), error));
    assert(recorder.state()["tools"]["analysis"]["silence"].size() == 1);
    assert(recorder.command("production/strip-silence", Json::object({{"id", cleanupClip}}), error));
    state = recorder.state(); assert(state["tracks"].at(state["tracks"].size() - 1)["clips"].size() == 1);
    assert(state["tracks"].at(state["tracks"].size() - 1)["clips"].at(0)["id"].asString() == laterClip); // Grouped audio outside the analysis interval is untouched.
    assert(recorder.command("undo", Json::object(), error));
    assert(recorder.state()["tracks"].at(state["tracks"].size() - 1)["clips"].size() == 2);

    // Preview/discard does not change the project or consume Undo. Apply commits
    // the whole grouped result once and preserves a failed save for retry.
    state = recorder.state(); const auto beforePreviewRevision = state["revision"].asInt64();
    assert(recorder.command("production/process-preview", Json::object({{"id", cleanupClip}, {"operation", "dc"}}), error));
    assert(recorder.state()["revision"].asInt64() == beforePreviewRevision);
    assert(recorder.state()["audioPreview"]["clips"].size() == 2);
    assert(recorder.command("project/scan", Json::object(), error));
    assert(recorder.state()["audioPreview"]["clips"].size() == 2);
    assert(recorder.command("production/process-discard", Json::object(), error));
    assert(recorder.state()["audioPreview"]["clips"].size() == 0);
    assert(recorder.state()["revision"].asInt64() == beforePreviewRevision);
    assert(recorder.command("production/process-preview", Json::object({{"id", cleanupClip}, {"operation", "dc"}}), error));
    std::filesystem::create_directory(root / "HistoryTree" / "project.json.tmp");
    assert(!recorder.command("production/process-apply", Json::object(), error));
    assert(recorder.state()["revision"].asInt64() == beforePreviewRevision);
    assert(recorder.state()["audioPreview"]["clips"].size() == 2);
    std::filesystem::remove(root / "HistoryTree" / "project.json.tmp");
    assert(recorder.command("production/process-apply", Json::object(), error));
    assert(recorder.state()["audioPreview"]["clips"].size() == 0);
    assert(recorder.command("undo", Json::object(), error));
    assert(recorder.state()["tracks"].at(state["tracks"].size() - 1)["clips"].size() == 2);

    // Range/SRC export has exact requested duration plus silent padding; dry
    // stems share the full-song end. A batch package is one aligned TAR download.
    assert(recorder.exportFile("dry", cleanupTrack, path, name, error, Json::object({{"start", 0}, {"end", 10}, {"rate", 200}, {"padding", .1}, {"format", "float32"}})));
    { pimfx::recorder_wave::Reader audio(path); float l = 1, r = 1; assert(audio && audio.frames == 40 && audio.format.rate == 200); assert(audio.at(39, l, r)); assert(std::abs(l) < .00001f); }
    assert(recorder.exportFile("summary", "", path, name, error));
    std::string summaryText; assert(pimfx::readFile(path, summaryText)); assert(Json::parse(summaryText)["format"].asString() == "pimfx-project-summary");
    assert(recorder.exportFile("batch-dry", "", path, name, error, Json::object({{"format", "pcm24"}, {"dither", true}})));
    { std::ifstream package(path, std::ios::binary); char header[512]{}; assert(package.read(header, sizeof(header))); assert(std::string(header + 257, 5) == "ustar"); }
    assert(recorder.exportFile("archive", "", path, name, error));
    { std::ifstream package(path, std::ios::binary); char header[512]{}; assert(package.read(header, sizeof(header))); assert(std::string(header) == "project.json"); assert(std::string(header + 257, 5) == "ustar"); }

    {
        const auto lane = Json::object({{"points", Json::array({Json::object({{"frame", 0}, {"value", 0}}), Json::object({{"frame", 100}, {"value", 1}})})}});
        pimfx::recorder_automation::Curve anchored(&lane, 499, 0, 1.5, 500, 100);
        assert(anchored.value(499, .7) == .7);
        assert(anchored.value(500, .7) == 0);
        assert(std::abs(anchored.value(550, .7) - .5) < 1e-9);
        assert(anchored.value(600, .7) == .7);
    }

    // Drag/drop is one transaction for all selected/grouped clips. Track
    // spacing and media ownership survive crossed source/destination rows.
    {
        const auto folder = root / "drag-drop-check";
        MultitrackRecorder moving(folder.string()); moving.prepare(100, 16); moving.start();
        assert(moving.command("project/new", Json::object({{"name", "Drag"}}), error));
        const auto source = root / "drag-source.wav"; pimfx::recorder_wave::Format format; format.rate = 100;
        { std::ofstream wave(source, std::ios::binary); pimfx::recorder_wave::header(wave, format, 100); for (int frame = 0; frame < 100; ++frame) pimfx::recorder_wave::frame(wave, .2f, .2f, format); }
        assert(moving.importWave(source.string(), "Dry", error)); assert(moving.importWave(source.string(), "Wet", error));
        assert(moving.command("track/add", Json::object({{"source", "processed"}, {"name", "Empty A"}}), error));
        assert(moving.command("track/add", Json::object({{"source", "processed"}, {"name", "Empty B"}}), error));
        const auto offsetClip = moving.state()["tracks"].at(2)["clips"].at(0)["id"].asString();
        assert(moving.command("clip/set", Json::object({{"id", offsetClip}, {"start", 30}}), error));
        const auto original = moving.state();
        const auto a = original["tracks"].at(1)["clips"].at(0), b = original["tracks"].at(2)["clips"].at(0);
        const auto aId = a["id"].asString(), bId = b["id"].asString();
        const auto track0 = original["tracks"].at(0)["id"].asString(), track3 = original["tracks"].at(3)["id"].asString(), track4 = original["tracks"].at(4)["id"].asString();
        const auto frozenDestination = original["tracks"].at(2)["id"].asString();
        assert(moving.command("production/freeze", Json::object({{"id", frozenDestination}, {"tail", 0}}), error));
        const auto beforeFrozenDrop = moving.state();
        assert(!moving.command("selection/move", Json::object({{"ids", Json::array({aId})}, {"anchor", aId}, {"track", frozenDestination}, {"delta", 0}}), error));
        assert(moving.state()["tracks"].dump() == beforeFrozenDrop["tracks"].dump());
        assert(moving.command("undo", Json::object(), error));

        assert(moving.command("selection/move", Json::object({{"ids", Json::array({aId})}, {"anchor", aId}, {"track", track3}, {"delta", 0}}), error));
        assert(moving.state()["tracks"].at(3)["clips"].at(0)["start"].asInt64() == 0);
        assert(moving.state()["tracks"].at(2)["clips"].at(0)["start"].asInt64() == 30);
        assert(moving.command("undo", Json::object(), error));
        const auto beforePlainMove = moving.state();
        assert(moving.command("selection/move", Json::object({{"ids", Json::array({aId, bId})}, {"anchor", aId}, {"track", track0}, {"delta", 10}}), error));
        auto after = moving.state();
        assert(after["tracks"].at(0)["clips"].at(0)["id"].asString() == aId);
        assert(after["tracks"].at(1)["clips"].at(0)["id"].asString() == bId); // Destination was another selected source row.
        assert(after["tracks"].at(0)["clips"].at(0)["sourceTrack"].asString() == a["sourceTrack"].asString());
        assert(after["tracks"].at(1)["clips"].at(0)["sourceTrack"].asString() == b["sourceTrack"].asString());
        assert(after["revision"].asInt64() == beforePlainMove["revision"].asInt64() + 1);
        assert(moving.command("undo", Json::object(), error)); assert(moving.state()["tracks"].dump() == original["tracks"].dump());
        assert(moving.command("selection/group", Json::object({{"ids", Json::array({aId, bId})}}), error));
        const auto beforeGroupMove = moving.state();
        assert(moving.command("selection/move", Json::object({{"ids", Json::array({aId})}, {"anchor", aId}, {"track", track3}, {"delta", 20}, {"revision", beforeGroupMove["revision"]}, {"projectId", "Drag"}}), error));
        after = moving.state();
        assert(after["tracks"].at(1)["clips"].size() == 0 && after["tracks"].at(2)["clips"].size() == 0);
        assert(after["tracks"].at(3)["clips"].at(0)["id"].asString() == aId && after["tracks"].at(4)["clips"].at(0)["id"].asString() == bId);
        assert(after["tracks"].at(3)["clips"].at(0)["start"].asInt64() == 20 && after["tracks"].at(4)["clips"].at(0)["start"].asInt64() == 50);
        assert(after["tracks"].at(3)["clips"].at(0)["file"].asString() == a["file"].asString());
        std::string exportPath, exportName;
        assert(moving.exportFile("dry", track3, exportPath, exportName, error, Json::object({{"format", "float32"}})));
        { pimfx::recorder_wave::Reader audio(exportPath); float l = 0, r = 0; assert(audio && audio.frames == 150 && audio.at(20, l, r)); assert(std::abs(l - .2f) < .001f); }
        const auto unchanged = moving.state();
        assert(!moving.command("selection/move", Json::object({{"ids", Json::array({aId})}, {"anchor", aId}, {"track", track4}, {"delta", 0}}), error));
        assert(!moving.command("selection/move", Json::object({{"ids", Json::array({aId})}, {"anchor", aId}, {"track", track3}, {"delta", -21}}), error));
        assert(!moving.command("selection/move", Json::object({{"ids", Json::array({aId})}, {"anchor", aId}, {"track", track3}, {"delta", 1}, {"revision", beforeGroupMove["revision"]}}), error));
        assert(moving.state()["tracks"].dump() == unchanged["tracks"].dump()); assert(moving.state()["revision"].asInt64() == unchanged["revision"].asInt64());
        std::filesystem::create_directory(folder / "Drag" / "project.json.tmp");
        assert(!moving.command("selection/move", Json::object({{"ids", Json::array({aId})}, {"anchor", aId}, {"track", track0}, {"delta", 0}}), error));
        std::filesystem::remove(folder / "Drag" / "project.json.tmp");
        assert(moving.state()["tracks"].dump() == unchanged["tracks"].dump()); assert(moving.state()["revision"].asInt64() == unchanged["revision"].asInt64());
        assert(moving.command("clip/set", Json::object({{"id", bId}, {"locked", true}, {"grouped", false}}), error));
        const auto locked = moving.state();
        assert(!moving.command("selection/move", Json::object({{"ids", Json::array({aId})}, {"anchor", aId}, {"track", track0}, {"delta", 0}}), error));
        assert(moving.state()["tracks"].dump() == locked["tracks"].dump());
        assert(moving.command("undo", Json::object(), error)); // Unlock the partner.
        assert(moving.command("undo", Json::object(), error)); // Undo the entire grouped move once.
        assert(moving.state()["tracks"].dump() == beforeGroupMove["tracks"].dump());
        assert(moving.command("redo", Json::object(), error));
        assert(moving.state()["tracks"].at(3)["clips"].at(0)["id"].asString() == aId);
        moving.stop();
        MultitrackRecorder reopened(folder.string()); reopened.prepare(100, 16); reopened.start();
        assert(reopened.command("project/open", Json::object({{"id", "Drag"}}), error));
        assert(reopened.state()["tracks"].at(4)["clips"].at(0)["id"].asString() == bId);
        assert(reopened.command("undo", Json::object(), error));
        assert(reopened.state()["tracks"].dump() == beforeGroupMove["tracks"].dump()); reopened.stop();
    }

    // Copies preserve media/history, templates are empty and instantiation works
    // without an already-open project. Missing media must never publish a copy.
    {
        const auto folder = root / "project-copy-check";
        MultitrackRecorder projects(folder.string()); projects.prepare(100, 16); projects.start();
        assert(projects.command("project/new", Json::object({{"name", "Source"}}), error));
        const auto sourceWave = root / "copy-source.wav"; pimfx::recorder_wave::Format format; format.rate = 100;
        { std::ofstream audio(sourceWave, std::ios::binary); pimfx::recorder_wave::header(audio, format, 100); for (int frame = 0; frame < 100; ++frame) pimfx::recorder_wave::frame(audio, .2f, .2f, format); }
        assert(projects.importWave(sourceWave.string(), "Copy guitar", error));
        const auto original = projects.state();
        assert(!projects.command("project/duplicate", Json::object({{"name", "Invalid"}, {"revision", 1e300}}), error));
        assert(!projects.command("track/add", Json::object({{"source", "processed"}, {"revision", 1e300}}), error));
        assert(projects.command("project/duplicate", Json::object({{"name", "Copy"}, {"open", true}}), error));
        assert(projects.state()["projectId"].asString() == "Copy");
        assert(projects.state()["tracks"].dump() == original["tracks"].dump());
        assert(projects.command("undo", Json::object(), error));
        assert(projects.state()["tracks"].size() + 1 == original["tracks"].size());
        assert(projects.command("redo", Json::object(), error));
        assert(projects.command("project/duplicate", Json::object({{"name", "Guitar Template"}, {"asTemplate", true}}), error));
        assert(projects.command("project/catalog", Json::object(), error));
        assert(projects.state()["projectCatalog"].size() == 3);
        projects.stop();
        MultitrackRecorder fresh(folder.string()); fresh.prepare(100, 16); fresh.start();
        assert(fresh.command("project/duplicate", Json::object({{"source", "Guitar Template"}, {"name", "From Template"}, {"open", true}}), error));
        assert(!fresh.state()["settings"]["isTemplate"].asBool());
        const auto templateState = fresh.state();
        for (const auto& track : templateState["tracks"].items()) assert(track["clips"].size() == 0);
        assert(fresh.command("project/open", Json::object({{"id", "Source"}}), error));
        const auto media = original["tracks"].at(1)["clips"].at(0);
        const auto originalMedia = folder / "Source" / "tracks" / media["sourceTrack"].asString() / "takes" / media["file"].asString();
        const auto retainedMedia = originalMedia.string() + ".missing";
        std::filesystem::rename(originalMedia, retainedMedia);
        assert(!fresh.command("project/duplicate", Json::object({{"name", "Broken Copy"}}), error));
        assert(!std::filesystem::exists(folder / "Broken Copy"));
        std::filesystem::rename(retainedMedia, originalMedia);
        const auto automatedTrack = original["tracks"].at(1)["id"].asString();
        assert(fresh.command("production/strip-update", Json::object({{"id", automatedTrack}, {"inserts", Json::array({Json::object({{"type", "drive"}}), Json::object({{"type", "eq"}})})}}), error));
        assert(fresh.command("production/automation-set", Json::object({{"lanes", Json::array({Json::object({{"strip", automatedTrack}, {"target", "fx:0:mix"}, {"points", Json::array({Json::object({{"frame", 0}, {"value", .5}})})}})})}}), error));
        auto effects = fresh.state()["tracks"].at(1)["options"]["inserts"];
        const auto effectId = effects.at(0)["id"].asString(); assert(!effectId.empty());
        assert(fresh.command("production/strip-update", Json::object({{"id", automatedTrack}, {"inserts", Json::array({effects.at(1), effects.at(0)})}}), error));
        assert(fresh.state()["settings"]["automation"].at(0)["target"].asString() == "fx:1:mix");
        assert(fresh.state()["settings"]["automation"].at(0)["effectId"].asString() == effectId);
        assert(fresh.command("production/strip-update", Json::object({{"id", automatedTrack}, {"inserts", Json::array({effects.at(1)})}}), error));
        assert(fresh.state()["settings"]["automation"].size() == 0);
        assert(fresh.command("undo", Json::object(), error));
        assert(fresh.state()["settings"]["automation"].at(0)["effectId"].asString() == effectId);
        // A full automation budget must reject a new gesture without leaving
        // the pass touching or changing its last accepted control value.
        const auto originalLanes = fresh.state()["settings"]["automation"];
        Json fullLanes = originalLanes;
        const std::vector<std::pair<std::string, std::string>> extraLanes{
            {"master", "level"}, {"master", "pan"}, {"master", "mute"},
            {automatedTrack, "level"}, {automatedTrack, "pan"}, {automatedTrack, "mute"},
            {automatedTrack, "fx:0:mix"}, {automatedTrack, "fx:1:drive"}};
        for (size_t i = 0; i < extraLanes.size(); ++i) {
            Json points = Json::array();
            for (int f = 0; f < (i + 1 == extraLanes.size() ? 1023 : 1024); ++f)
                points.push(Json::object({{"frame", f}, {"value", 0}}));
            fullLanes.push(Json::object({{"strip", extraLanes[i].first}, {"target", extraLanes[i].second}, {"points", points}}));
        }
        assert(fresh.command("production/automation-set", Json::object({{"lanes", fullLanes}}), error));
        assert(fresh.command("playback/seek", Json::object({{"frame", 50}}), error));
        assert(fresh.command("playback/play", Json::object(), error));
        const auto fullBefore = fresh.state();
        assert(fresh.command("automation/perform", Json::object({{"phase", "start"}, {"token", "full-pass"}, {"strip", automatedTrack}, {"target", "fx:1:mix"}, {"mode", "touch"}, {"value", .5}, {"projectId", "Source"}, {"revision", fullBefore["revision"]}}), error));
        assert(!fresh.command("automation/perform", Json::object({{"phase", "move"}, {"token", "full-pass"}, {"value", .25}}), error));
        assert(!fresh.state()["automationPass"]["touching"].asBool());
        assert(fresh.state()["automationPass"]["value"].asDouble() == .5);
        assert(fresh.state()["settings"].dump() == fullBefore["settings"].dump());
        assert(fresh.command("automation/perform", Json::object({{"phase", "cancel"}, {"token", "full-pass"}}), error));
        assert(fresh.command("playback/stop", Json::object(), error));
        assert(fresh.command("production/automation-set", Json::object({{"lanes", originalLanes}}), error));
        const auto holdLane = Json::object({{"strip", "master"}, {"target", "level"}, {"points", Json::array({
            Json::object({{"frame", 0}, {"value", .5}, {"curve", "hold"}}),
            Json::object({{"frame", 90}, {"value", 1}, {"curve", "hold"}})})}});
        assert(fresh.command("production/automation-set", Json::object({{"lanes", Json::array({holdLane})}}), error));
        assert(fresh.command("playback/seek", Json::object({{"frame", 50}}), error));
        assert(fresh.command("playback/play", Json::object(), error));
        assert(fresh.command("automation/perform", Json::object({{"phase", "start"}, {"token", "hold-pass"}, {"strip", "master"}, {"target", "level"}, {"mode", "touch"}, {"value", .5}, {"projectId", "Source"}, {"revision", fresh.state()["revision"]}}), error));
        assert(fresh.command("automation/perform", Json::object({{"phase", "move"}, {"token", "hold-pass"}, {"value", .25}}), error));
        assert(fresh.command("automation/perform", Json::object({{"phase", "release"}, {"token", "hold-pass"}}), error));
        const auto held = fresh.state()["settings"]["automation"];
        assert(pimfx::recorder_automation::value(held, "master", "level", 75, 0) == .5);
        assert(fresh.command("automation/perform", Json::object({{"phase", "cancel"}, {"token", "hold-pass"}}), error));
        assert(fresh.command("playback/stop", Json::object(), error));
        assert(fresh.command("production/automation-set", Json::object({{"lanes", originalLanes}}), error));
        assert(fresh.command("playback/play", Json::object(), error));
        const auto beforePass = fresh.state(); const auto passRevision = beforePass["revision"].asInt64();
        assert(fresh.command("automation/perform", Json::object({{"phase", "start"}, {"token", "pass-check"}, {"strip", automatedTrack}, {"target", "fx:1:mix"}, {"mode", "touch"}, {"value", .5}, {"projectId", "Source"}, {"revision", passRevision}}), error));
        assert(!fresh.command("track/add", Json::object({{"source", "processed"}}), error));
        assert(fresh.command("automation/perform", Json::object({{"phase", "move"}, {"token", "pass-check"}, {"value", .25}}), error));
        assert(fresh.state()["revision"].asInt64() == passRevision);
        std::filesystem::create_directory(folder / "Source" / "project.json.tmp");
        assert(!fresh.command("automation/perform", Json::object({{"phase", "finish"}, {"token", "pass-check"}}), error));
        assert(fresh.state()["revision"].asInt64() == passRevision);
        assert(!fresh.state()["automationPass"]["error"].asString().empty());
        std::filesystem::remove(folder / "Source" / "project.json.tmp");
        assert(fresh.command("automation/perform", Json::object({{"phase", "finish"}, {"token", "pass-check"}}), error));
        assert(fresh.state()["revision"].asInt64() == passRevision + 1);
        assert(fresh.command("undo", Json::object(), error));
        assert(fresh.state()["settings"].dump() == beforePass["settings"].dump());
        assert(fresh.command("playback/play", Json::object(), error));
        const auto beforeOverride = fresh.state();
        assert(fresh.command("automation/perform", Json::object({{"phase", "start"}, {"token", "override-check"}, {"strip", automatedTrack}, {"target", "fx:1:mix"}, {"mode", "override"}, {"value", .5}, {"projectId", "Source"}, {"revision", beforeOverride["revision"]}}), error));
        assert(fresh.command("automation/perform", Json::object({{"phase", "move"}, {"token", "override-check"}, {"value", .1}}), error));
        assert(fresh.command("automation/perform", Json::object({{"phase", "finish"}, {"token", "override-check"}}), error));
        assert(fresh.state()["revision"].asInt64() == beforeOverride["revision"].asInt64());
        assert(fresh.state()["settings"].dump() == beforeOverride["settings"].dump());
        fresh.stop();
    }

#ifdef PIMFX_HAVE_SOUNDTOUCH
    {
        MultitrackRecorder processing((root / "pitch-check").string()); processing.prepare(48000, 256); processing.start();
        assert(processing.command("project/new", Json::object({{"name", "Pitch"}}), error));
        const auto tonePath = root / "tone.wav"; pimfx::recorder_wave::Format tone; tone.rate = 48000; tone.bits = 32; tone.floating = true;
        { std::ofstream wave(tonePath, std::ios::binary); pimfx::recorder_wave::header(wave, tone, 48000);
          for (int i = 0; i < 48000; ++i) { const auto sample = float(.25 * std::sin(6.283185307179586 * 440 * i / 48000)); pimfx::recorder_wave::frame(wave, sample, sample, tone); } }
        assert(processing.importWave(tonePath.string(), "440 Hz", error));
        const auto toneClip = processing.state()["tracks"].at(1)["clips"].at(0)["id"].asString();
        for (const auto operation : {"pitch", "stretch"}) {
            assert(processing.command("production/process-preview", Json::object({{"id", toneClip}, {"operation", operation}, {"semitones", 12}, {"ratio", 2}}), error));
            assert(processing.exportFile("preview", toneClip, path, name, error));
            pimfx::recorder_wave::Reader result(path); assert(result && result.frames == (std::string(operation) == "pitch" ? 48000 : 96000));
            int crossings = 0; float previous = 0;
            for (int64_t f = 12000; f < 36000; ++f) { float l = 0, r = 0; assert(result.at(f, l, r)); if (f > 12000 && previous <= 0 && l > 0) ++crossings; previous = l; }
            const auto expected = std::string(operation) == "pitch" ? 440 : 220; // Half-second count: pitch doubles frequency, stretch preserves it.
            assert(std::abs(crossings - expected) < 12);
            assert(processing.command("production/process-discard", Json::object(), error));
        }
        assert(processing.command("production/process-preview", Json::object({{"id", toneClip}, {"operation", "warp"}, {"markers", Json::array({Json::object({{"source", 24000}, {"target", 30000}})})}}), error));
        assert(processing.state()["audioPreview"]["markers"].size() == 3);
        assert(processing.exportFile("preview", toneClip, path, name, error));
        { pimfx::recorder_wave::Reader warped(path); assert(warped && warped.frames == 48000); }
        assert(processing.command("production/process-discard", Json::object(), error));
        assert(!processing.command("production/process-preview", Json::object({{"id", toneClip}, {"operation", "warp"}, {"markers", Json::array({Json::object({{"source", 24000}, {"target", 1000}})})}}), error));
        assert(processing.state()["audioPreview"]["clips"].size() == 0);
        processing.stop();
    }
#endif

    recorder.stop();
    {
        // Fill capture without starting its disk worker, making an overflow
        // deterministic rather than depending on the host's storage speed.
        MultitrackRecorder stalled((root / "warning-check").string());
        stalled.prepare(100, 16);
        assert(stalled.command("project/new", Json::object({{"name", "Overflow"}}), error));
        assert(stalled.command("record/start", Json::object(), error));
        for (int block = 0; block < 256; ++block) {
            if (stalled.beginCapture(16, block * 16)) stalled.finishCapture();
        }
        assert(stalled.command("record/stop", Json::object(), error));
        const auto fast = stalled.state(false), full = stalled.state(true);
        assert(full["droppedBlocks"].asInt64() > 0);
        assert(!full["warning"].asString().empty());
        assert(fast["warning"].asString() == full["warning"].asString());
        assert(stalled.state(false)["warning"].asString() == full["warning"].asString());
        // No source samples were supplied; stop finalizes the silent take
        // directly without starting recovery against its open capture files.
        stalled.stop();
        assert(stalled.state()["status"].asString() == "stopped");
        assert(stalled.state(false)["warning"].asString() == stalled.state(true)["warning"].asString());
        assert(stalled.command("project/new", Json::object({{"name", "Clean"}}), error));
        assert(stalled.state(false)["droppedBlocks"].asInt64() == 0);
        assert(stalled.state(false)["warning"].asString().empty());
        stalled.stop();
    }
    std::error_code ignored;
    std::filesystem::remove_all(root, ignored);
    return 0;
}
