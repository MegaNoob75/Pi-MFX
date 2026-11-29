#include "recorder/MultitrackRecorder.h"
#include "core/Paths.h"
#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <filesystem>
#include <memory>

namespace pimfx {
namespace fs = std::filesystem;
bool MultitrackRecorder::duplicateProject(const Json& payload, std::string& error) {
    std::unique_lock<std::mutex> lock(stateMutex_);
    if (recording() || finalizing_.load() || rendering_.load() || exporting_.load()) { error = "finish recorder jobs before copying a project"; return false; }
    if ((payload.has("projectId") && payload["projectId"].asString() != projectId_) || (payload.has("revision") && (!payload["revision"].isNumber() || payload["revision"].asDouble(-1) != double(revision_)))) { error = "the project changed; retry copying"; return false; }
    const auto requested = payload["name"].asString(); const auto id = sanitizeFileName(requested);
    if (id.empty() || id == "." || id == ".." || id.size() > 128) { error = "choose a project name of at most 128 bytes"; return false; }
    const auto root = fs::weakly_canonical(root_), destination = root / id;
    if (fs::exists(destination)) { error = "a project already has that name"; return false; }
    const auto sourceId = payload["source"].asString(projectId_);
    if (sourceId.empty() || sourceId != sanitizeFileName(sourceId) || sourceId == "." || sourceId == "..") { error = "invalid source project"; return false; }
    const auto source = fs::weakly_canonical(root / sourceId); if (source.parent_path() != root) { error = "source must be inside the recordings library"; return false; }
    if (fs::exists(source / "recovery.json") || fs::exists(source / "recovered.json")) { error = "resolve recording recovery before copying"; return false; }
    if (sourceId == projectId_ && !saveProjectUnlocked()) { error = lastError_; return false; }
    std::string contents, parseError; if (!readFile((source / "project.json").string(), contents)) { error = "source project not found"; return false; }
    Json manifest = Json::parse(contents, &parseError);
    if (!parseError.empty() || manifest["format"].asString() != "pimfx-recording-project" || manifest["version"].asInt(1) > 6) { error = "invalid source project"; return false; }
    if (!manifest["sampleRate"].isNumber() || !std::isfinite(manifest["sampleRate"].asDouble()) || manifest["sampleRate"].asDouble() < 1 || manifest["sampleRate"].asDouble() > 1000000) { error = "invalid source sample rate"; return false; }
    const bool asTemplate = payload["asTemplate"].asBool(), fromTemplate = manifest["settings"]["isTemplate"].asBool();
    if (sourceId != projectId_ && !fromTemplate) { error = "open this project before duplicating it"; return false; }
    std::vector<Track> original; if (!parseTracks(manifest["tracks"], original, error)) return false;
    manifest.set("id", id); manifest.set("name", requested.substr(0, 128)); manifest.set("version", 6);
    Json settings = manifest["settings"]; settings.set("isTemplate", asTemplate);
    const bool emptyTemplate = asTemplate || fromTemplate;
    if (emptyTemplate) {
        std::vector<Track> tracks;
        for (auto track : original) {
            if (!track.options["freezeSource"].asString().empty() || !track.options["compSource"].asString().empty()) continue;
            if (!track.options["freezeTarget"].asString().empty()) {
                for (const auto& render : original) if (render.id == track.options["freezeTarget"].asString()) { track.level = render.level; track.pan = render.pan; track.solo = render.solo; track.options.set("output", render.options["output"]); track.options.set("sends", render.options["sends"]); }
                track.muted = track.options["freezeState"]["muted"].asBool(); track.solo = track.solo || track.options["freezeState"]["solo"].asBool(); track.armed = track.options["freezeState"]["armed"].asBool(); }
            if (!track.options["compTrack"].asString().empty()) { track.muted = false; track.solo = false; }
            track.clips.clear(); track.options.set("freezeTarget", ""); track.options.set("freezeState", Json::object()); track.options.set("compTrack", ""); track.options.set("loopEnabled", false); tracks.push_back(track);
        }
        for (const auto& key : {"automation", "sections", "markers", "dropouts", "mixSnapshots"}) settings.set(key, Json::array());
        settings.set("audition", Json::object()); settings.set("punchStart", 0); settings.set("punchEnd", 0); settings.set("controlTrack", "");
        const auto previousRate = manifest["sampleRate"].asDouble();
        for (const auto& key : {"loopStart", "loopEnd"}) if (settings.has(key) && (!settings[key].isNumber() || !std::isfinite(settings[key].asDouble()) || settings[key].asDouble() < 0 || settings[key].asDouble() > previousRate * 86400)) { error = "invalid template loop position"; return false; }
        if (previousRate > 0 && previousRate != sampleRate_.load()) { const double ratio = double(sampleRate_.load()) / previousRate;
            settings.set("loopStart", int64_t(std::llround(settings["loopStart"].asDouble() * ratio))); settings.set("loopEnd", int64_t(std::llround(settings["loopEnd"].asDouble() * ratio))); settings.set("latencyFrames", 0);
        }
        manifest.set("sampleRate", sampleRate_.load()); manifest.set("tracks", serializeTracks(tracks)); manifest.set("settings", settings);
        const auto node = uniqueId("history");
        manifest.set("history", Json::object({{"head", node}, {"nodes", Json::array({Json::object({{"id", node}, {"parent", ""}, {"preferred", ""}, {"checkpoint", ""}, {"label", asTemplate ? "Template created" : "Created from template"}, {"created", int64_t(std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count())}, {"tracks", manifest["tracks"]}, {"settings", settings}})})}}));
        manifest.set("undo", Json::array()); manifest.set("redo", Json::array());
    } else {
        manifest.set("settings", settings);
    }
    std::vector<std::pair<fs::path, fs::path>> files; uint64_t total = 0;
    std::unordered_map<std::string, int64_t> required;
    const auto retain = [&](const Json& rows) {
        std::vector<Track> parsed; if (!parseTracks(rows, parsed, error)) return false;
        for (const auto& track : parsed) for (const auto& clip : track.clips) {
            const auto location = fs::weakly_canonical(source / "tracks" / (clip.sourceTrack.empty() ? track.id : clip.sourceTrack) / "takes" / clip.file);
            const auto relative = location.lexically_relative(source);
            if (relative.empty() || *relative.begin() == "..") { error = "required media is outside the source project"; return false; }
            required[location.string()] = std::max(required[location.string()], clip.offset + clip.length);
        }
        return true;
    };
    if (!emptyTemplate) {
        if (!retain(manifest["tracks"])) return false;
        for (const auto& node : manifest["history"]["nodes"].items()) if (!retain(node["tracks"])) return false;
        for (const auto& key : {"undo", "redo"}) for (const auto& state : manifest[key].items()) if (!retain(state["tracks"])) return false;
        std::error_code ec;
        for (fs::recursive_directory_iterator it(source, ec), last; it != last && !ec; it.increment(ec)) {
            const auto relative = it->path().lexically_relative(source), first = *relative.begin();
            if (first == "exports" || first.string().rfind(".", 0) == 0) { if (it->is_directory(ec)) it.disable_recursion_pending(); continue; }
            if (it->is_symlink(ec)) { error = "project copies do not follow symbolic links"; return false; }
            if (!it->is_regular_file(ec)) continue;
            if ((first == "tracks" && it->path().extension() == ".wav") || (first == "snapshots" && it->path().extension() == ".json")) { files.emplace_back(it->path(), relative); total += it->file_size(ec);
                if (first == "snapshots") {
                    std::string text, failure; if (!readFile(it->path().string(), text)) { error = "cannot read version snapshot"; return false; }
                    const auto snapshot = Json::parse(text, &failure);
                    if (!failure.empty() || !retain(snapshot["tracks"])) { if (error.empty()) error = "invalid version snapshot"; return false; }
                } }
        }
        if (ec) { error = "cannot inspect all source media"; return false; }
        for (const auto& item : required) { recorder_wave::Reader reader(item.first);
            if (!reader || reader.format.rate != manifest["sampleRate"].asInt() || reader.frames < item.second) { error = "repair missing or incomplete media before copying the project"; return false; }
        }
    }
    const auto staging = root / (".clone-" + uniqueId("project")); std::error_code ec;
    if (!fs::create_directory(staging, ec) || ec) { error = "cannot create project copy"; return false; }
    bool published = false;
    [[maybe_unused]] const auto cleanup = std::shared_ptr<void>(nullptr, [&](void*) { if (!published && staging.parent_path() == root && staging.filename().string().rfind(".clone-", 0) == 0) { std::error_code ignored; fs::remove_all(staging, ignored); } });
    immediateStop_.store(false); rendering_.store(true); renderProgress_.store(0);
    [[maybe_unused]] const auto activity = std::shared_ptr<void>(nullptr, [this](void*) { rendering_.store(false); });
    lock.unlock(); uint64_t copied = 0; std::array<char, 65536> buffer{};
    for (const auto& file : files) {
        if (!makeDirectories((staging / file.second).parent_path().string())) { error = "cannot create copied media directory"; return false; }
        std::ifstream input(file.first, std::ios::binary); std::ofstream output(staging / file.second, std::ios::binary);
        if (!input || !output) { error = "cannot open copied media"; return false; }
        while (input) {
            if (immediateStop_.load()) { error = "project copy cancelled"; return false; }
            input.read(buffer.data(), buffer.size()); output.write(buffer.data(), input.gcount()); copied += uint64_t(input.gcount()); renderProgress_.store(unsigned(1000.0 * copied / std::max<uint64_t>(1, total)));
            if (!output) { error = "project copy failed; check free space"; return false; }
        }
        output.flush(); if (!input.eof() || !output) { error = "source media could not be copied completely"; return false; }
    }
    if (!makeDirectories((staging / "tracks").string()) || !makeDirectories((staging / "exports" / "stems").string()) || !writeFileAtomic((staging / "project.json").string(), manifest.dump(2), false)) { error = "cannot save project copy"; return false; }
    fs::rename(staging, destination, ec); if (ec) { error = "cannot publish copied project"; return false; } published = true;
    lock.lock(); refreshProjectsUnlocked(); lock.unlock();
    if (payload["open"].asBool()) return openProject(id, error);
    return projectCatalog(error);
}

bool MultitrackRecorder::projectCatalog(std::string& error) {
    if (recording() || finalizing_.load()) { error = "finish recording before refreshing projects"; return false; }
    Json catalog = Json::array(); std::error_code ec;
    for (fs::directory_iterator it(root_, ec), last; it != last && !ec; it.increment(ec)) {
        if (it->is_symlink(ec) || !it->is_directory(ec) || it->path().filename().string().rfind(".", 0) == 0) continue;
        std::string contents, parseError; if (!readFile((it->path() / "project.json").string(), contents)) continue;
        const auto json = Json::parse(contents, &parseError); if (!parseError.empty() || json["format"].asString() != "pimfx-recording-project") continue;
        uint64_t bytes = 0; std::error_code scanError;
        for (fs::recursive_directory_iterator file(it->path(), scanError), end; file != end && !scanError; file.increment(scanError)) if (!file->is_symlink(scanError) && file->is_regular_file(scanError)) bytes += file->file_size(scanError);
        const bool usageComplete = !scanError; std::error_code timeError;
        const auto modified = fs::last_write_time(it->path() / "project.json", timeError);
        const auto milliseconds = timeError ? int64_t{0} : std::chrono::duration_cast<std::chrono::milliseconds>((std::chrono::system_clock::now() + (modified - fs::file_time_type::clock::now())).time_since_epoch()).count();
        catalog.push(Json::object({{"id", it->path().filename().string()}, {"name", json["name"]}, {"template", json["settings"]["isTemplate"].asBool()}, {"sampleRate", json["sampleRate"]}, {"bytes", int64_t(bytes)}, {"usageComplete", usageComplete}, {"modified", milliseconds}}));
    }
    if (ec) { error = "cannot list recording projects"; return false; }
    std::lock_guard<std::mutex> lock(stateMutex_); projectCatalog_ = catalog; refreshProjectsUnlocked(); return true;
}
} // namespace pimfx
