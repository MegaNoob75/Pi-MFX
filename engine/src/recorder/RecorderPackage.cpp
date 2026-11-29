#include "recorder/MultitrackRecorder.h"
#include "core/Paths.h"
#include <algorithm>
#include <array>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <memory>

namespace pimfx {
namespace fs = std::filesystem;
namespace {
struct PackageEntry { std::string name, path, data; uint64_t size = 0; bool memory = false; };
bool tarHeader(std::ostream& out, const std::string& path, uint64_t size) {
    std::array<char, 512> header{}; std::string name = path, prefix;
    if (name.size() > 100) { const auto slash = name.find_last_of('/'); if (slash == std::string::npos) return false; prefix = name.substr(0, slash); name = name.substr(slash + 1); }
    if (name.empty() || name.size() > 100 || prefix.size() > 155 || size > 077777777777ull) return false;
    std::memcpy(header.data(), name.data(), name.size()); std::memcpy(header.data() + 345, prefix.data(), prefix.size());
    std::snprintf(header.data() + 100, 8, "%07o", 0644); std::snprintf(header.data() + 108, 8, "%07o", 0); std::snprintf(header.data() + 116, 8, "%07o", 0);
    std::snprintf(header.data() + 124, 12, "%011llo", static_cast<unsigned long long>(size)); std::snprintf(header.data() + 136, 12, "%011o", 0);
    std::memset(header.data() + 148, ' ', 8); header[156] = '0'; std::memcpy(header.data() + 257, "ustar", 5); std::memcpy(header.data() + 263, "00", 2);
    unsigned sum = 0; for (const unsigned char byte : header) sum += byte;
    std::snprintf(header.data() + 148, 7, "%06o", sum); header[155] = ' '; out.write(header.data(), header.size()); return bool(out);
}
}
bool MultitrackRecorder::exportPackage(const std::string& kind, std::string& path, std::string& name, std::string& error, const Json& options) {
    bool expected = false; if (!exporting_.compare_exchange_strong(expected, true)) { error = "another recorder export is in progress"; return false; }
    [[maybe_unused]] const auto activity = std::shared_ptr<void>(nullptr, [this](void*) { exporting_.store(false); exportBatchTotal_.store(0); });
    exportCancelled_.store(false); immediateStop_.store(false); exportProgress_.store(0); exportBatchIndex_.store(0); exportBatchTotal_.store(0);
    std::unique_lock<std::mutex> transaction(commandMutex_); std::unique_lock<std::mutex> lock(stateMutex_);
    if (automationPassActive_.load() || recording() || finalizing_.load() || rendering_.load() || projectId_.empty()) { error = "stop recording and finish media work before packaging a project"; return false; }
    if ((options.has("projectId") && options["projectId"].asString() != projectId_) || (options.has("revision") && (!options["revision"].isNumber() || options["revision"].asDouble(-1) != double(revision_)))) { error = "the project changed before export; retry"; return false; }
    const auto project = projectId_, title = projectName_; const auto revision = revision_;
    const auto base = fs::weakly_canonical(fs::path(root_) / project);
    if (base.parent_path() != fs::weakly_canonical(fs::path(root_))) { error = "invalid project location"; return false; }
    if (fs::exists(base / "recovery.json") || fs::exists(base / "recovered.json")) { error = "resolve pending recovery before packaging this project"; return false; }
    Json summaryTracks = Json::array(); int64_t end = 0;
    for (const auto& t : tracks_) { int64_t length = 0; for (const auto& c : t.clips) length = std::max(length, c.start + c.length); end = std::max(end, length);
        summaryTracks.push(Json::object({{"id", t.id}, {"name", t.name}, {"source", sourceName(t.source)}, {"clips", int64_t(t.clips.size())}, {"endFrame", length}, {"muted", t.muted}, {"solo", t.solo}, {"level", t.level}, {"pan", t.pan}, {"routing", t.options}}));
    }
    const auto summary = Json::object({{"format", "pimfx-project-summary"}, {"project", project}, {"name", title}, {"sampleRate", projectSampleRate_}, {"bpm", projectSettings_["bpm"]}, {"beatsPerBar", projectSettings_["beatsPerBar"]}, {"beatUnit", projectSettings_["beatUnit"]}, {"tuning", projectSettings_["tuning"]}, {"notes", projectSettings_["notes"]}, {"tracks", summaryTracks}}).dump(2);
    std::vector<PackageEntry> entries; std::vector<std::string> leased;
    const auto leasePath = [&](const std::string& source) { const auto canonical = fs::weakly_canonical(source).string(); ++exportLeases_[canonical]; leased.push_back(canonical); };
    leasePath((base / "project.json").string());
    [[maybe_unused]] const auto leases = std::shared_ptr<void>(nullptr, [this, &leased, &lock](void*) { std::unique_lock<std::mutex> guard(stateMutex_, std::defer_lock); if (!lock.owns_lock()) guard.lock(); for (const auto& source : leased) { const auto it = exportLeases_.find(source); if (it != exportLeases_.end() && --it->second == 0) exportLeases_.erase(it); } });
    const auto destination = base / "exports"; if (!makeDirectories(destination.string())) { error = "cannot create export directory"; lock.unlock(); return false; }
    path = (destination / (uniqueId("package") + (kind == "summary" ? ".json" : ".tar"))).string();
    name = sanitizeFileName(title) + (kind == "summary" ? "-summary.json" : kind == "archive" ? "-project.tar" : kind == "batch-dry" ? "-dry-stems.tar" : "-stems.tar");
    std::vector<Track> snapshot = tracks_;
    if (kind == "archive") {
        const auto manifest = Json::object({{"format", "pimfx-recording-project"}, {"version", 6}, {"id", project}, {"name", title}, {"sampleRate", projectSampleRate_}, {"tracks", serializeTracks(tracks_)}, {"settings", projectSettings_}, {"history", serializeHistoryUnlocked()}}).dump(2);
        entries.push_back({"project.json", "", manifest, manifest.size(), true});
        std::unordered_map<std::string, int64_t> required;
        const auto retain = [&](const std::vector<Track>& source) { for (const auto& track : source) for (const auto& clip : track.clips) {
            const auto absolute = fs::weakly_canonical(clipPath(track, clip)); const auto relative = absolute.lexically_relative(base);
            if (relative.empty() || *relative.begin() == "..") { error = "required media is outside this project"; return false; }
            required[absolute.string()] = std::max(required[absolute.string()], clip.offset + clip.length);
        } return true; };
        if (!retain(tracks_)) { lock.unlock(); return false; }
        for (const auto& node : history_) if (node.state && !retain(node.state->tracks)) { lock.unlock(); return false; }
        std::error_code ec;
        for (fs::recursive_directory_iterator it(base, ec), last; it != last && !ec; it.increment(ec)) {
            const auto relative = it->path().lexically_relative(base), first = *relative.begin();
            if (first == "exports" || first.string().rfind(".", 0) == 0) { if (it->is_directory(ec)) it.disable_recursion_pending(); continue; }
            if (it->is_symlink(ec)) { error = "project packages do not follow symbolic links"; lock.unlock(); return false; }
            if (!it->is_regular_file(ec)) continue;
            const auto extension = it->path().extension();
            if ((first != "tracks" || extension != ".wav") && (first != "snapshots" || extension != ".json")) continue;
            const auto size = it->file_size(ec); if (ec) break;
            const auto source = it->path().string();
            if (extension == ".json") {
                std::string text, parseError; if (!readFile(source, text)) { error = "cannot read snapshot metadata"; lock.unlock(); return false; }
                const auto json = Json::parse(text, &parseError); std::vector<Track> snapshotTracks;
                if (!parseError.empty() || !parseTracks(json["tracks"], snapshotTracks, error) || !retain(snapshotTracks)) { if (error.empty()) error = "invalid snapshot metadata"; lock.unlock(); return false; }
                entries.push_back({relative.generic_string(), "", text, text.size(), true});
            } else { leasePath(source); entries.push_back({relative.generic_string(), source, "", size, false}); }
        }
        if (ec) { error = "cannot inspect all project media"; lock.unlock(); return false; }
        for (const auto& item : required) { recorder_wave::Reader reader(item.first);
            if (!reader || reader.format.rate != projectSampleRate_ || reader.frames < item.second) { error = "repair missing or incomplete media before archiving the project"; lock.unlock(); return false; }
        }
    }
    lock.unlock(); transaction.unlock();
    bool retained = false;
    [[maybe_unused]] const auto cleanup = std::shared_ptr<void>(nullptr, [&](void*) { if (!retained) removeFile(path); if (kind == "batch" || kind == "batch-dry") for (const auto& entry : entries) if (!entry.memory) removeFile(entry.path); });
    if (kind == "summary") {
        if (!writeFileAtomic(path, summary, false)) { error = "cannot write project summary"; return false; } retained = true; exportProgress_.store(1000); return true;
    }
    if (kind == "batch" || kind == "batch-dry") {
        exportBatchTotal_.store(unsigned(std::count_if(snapshot.begin(), snapshot.end(), [](const Track& track) { return !track.clips.empty(); }))); Json config = options;
        config.set("_batch", true); config.set("projectId", project); config.set("revision", int64_t(revision)); if (!config.has("end")) config.set("end", end);
        unsigned index = 0;
        for (const auto& track : snapshot) {
            if (track.clips.empty()) continue;
            if (immediateStop_.load() || exportCancelled_.load()) { error = "stem export cancelled"; return false; }
            exportBatchIndex_.store(++index); std::string stemPath, stemName;
            if (!writeExport(kind == "batch-dry" ? "dry" : "stem", track.id, stemPath, stemName, error, config)) return false;
            std::error_code ec; const auto bytes = fs::file_size(stemPath, ec); if (ec) { error = "cannot inspect exported stem"; return false; }
            entries.push_back({std::to_string(index) + "-" + sanitizeFileName(track.name).substr(0, 80) + ".wav", stemPath, "", bytes, false});
        }
        if (entries.empty()) { error = "there are no tracks to export"; return false; }
    }
    entries.push_back({"project-summary.json", "", summary, summary.size(), true});
    uint64_t total = 0, complete = 0; for (const auto& entry : entries) total += entry.size;
    exportBatchTotal_.store(0); exportProgress_.store(0);
    std::ofstream out(path, std::ios::binary); if (!out) { error = "cannot create project package"; return false; }
    std::array<char, 65536> buffer{}; const std::array<char, 1024> zeros{};
    for (const auto& entry : entries) {
        if (!tarHeader(out, entry.name, entry.size)) { error = "package entry name/size exceeds portable TAR limits"; return false; }
        if (entry.memory) { out.write(entry.data.data(), static_cast<std::streamsize>(entry.data.size())); complete += entry.size; }
        else { std::ifstream input(entry.path, std::ios::binary); if (!input) { error = "project media is unavailable"; return false; }
            uint64_t remaining = entry.size;
            while (remaining) {
                if (immediateStop_.load() || exportCancelled_.load()) { error = "project package cancelled"; return false; }
                const auto count = size_t(std::min<uint64_t>(buffer.size(), remaining)); input.read(buffer.data(), std::streamsize(count));
                if (size_t(input.gcount()) != count) { error = "project media changed or could not be read"; return false; }
                out.write(buffer.data(), std::streamsize(count)); remaining -= count; complete += count;
                exportProgress_.store(unsigned(1000.0 * complete / std::max<uint64_t>(1, total)));
                if (!out) { error = "package write failed; check free space"; return false; }
            }
        }
        const auto padding = (512 - entry.size % 512) % 512; out.write(zeros.data(), std::streamsize(padding));
    }
    out.write(zeros.data(), zeros.size()); out.flush(); if (!out) { error = "cannot finish project package"; return false; }
    retained = true; exportProgress_.store(1000); return true;
}
} // namespace pimfx
