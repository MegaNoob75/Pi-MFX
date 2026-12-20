cmake_minimum_required(VERSION 3.16)
project(pimfx VERSION 0.8.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

if(NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release CACHE STRING "" FORCE)
endif()

# The realtime path is compiled for speed, but never with -ffast-math: denormal
# and NaN behaviour has to stay predictable when a plugin misbehaves.
set(CMAKE_CXX_FLAGS_RELEASE "-O3 -fno-math-errno -fno-trapping-math")

option(PIMFX_NATIVE_ARCH "Tune for the build machine (leave OFF for portable builds)" OFF)

add_executable(pimfx)

target_include_directories(pimfx PRIVATE src)

target_sources(pimfx PRIVATE
    src/main.cpp
    src/Engine.cpp
    src/transport/MetronomeCues.cpp
    src/extensions/ExtensionHost.cpp
    src/BankPreload.cpp
    src/core/Log.cpp
    src/core/Json.cpp
    src/core/Crypto.cpp
    src/core/Paths.cpp
    src/audio/MockBackend.cpp
    src/audio/MasterOutputSafety.cpp
    src/audio/RtPriority.cpp
    src/host/UridMap.cpp
    src/host/Lv2Host.cpp
    src/model/Model.cpp
    src/model/Storage.cpp
    src/control/HttpServer.cpp
    src/control/AccessControl.cpp
    src/control/ApiRouter.cpp
    src/midi/Mapping.cpp
    src/midi/ControllerHardware.cpp
    src/midi/MidiInput.cpp
    src/transport/MusicalTransport.cpp
    src/backing/BackingTrackPlayer.cpp
    src/looper/StereoLooper.cpp
    src/recorder/MultitrackRecorder.cpp
    src/recorder/RecorderEditing.cpp
    src/recorder/RecorderProduction.cpp
    src/recorder/RecorderMixer.cpp
    src/recorder/RecorderRender.cpp
    src/recorder/RecorderTakes.cpp
    src/recorder/RecorderArrangement.cpp
    src/recorder/RecorderHistory.cpp
    src/recorder/RecorderAutomation.cpp
    src/recorder/RecorderAudioTools.cpp
    src/recorder/RecorderExport.cpp
    src/recorder/RecorderPackage.cpp
    src/recorder/RecorderProcessing.cpp
    src/recorder/RecorderProjects.cpp
    src/drums/DrumSequencer.cpp
    src/drums/DrumMachine.cpp
    src/library/Tone3000.cpp
    src/library/PluginStore.cpp
    src/community/CommunityPresetPackage.cpp
    src/community/CommunityCatalog.cpp
)

find_package(OpenSSL REQUIRED COMPONENTS Crypto)
target_link_libraries(pimfx PRIVATE OpenSSL::Crypto)

# ---------------------------------------------------------------------------
# ALSA: the realtime audio and MIDI path. Linux only; other platforms build
# against the mock backend so the API and UI can be developed off the Pi.
# ---------------------------------------------------------------------------
if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
    find_package(PkgConfig REQUIRED)
    pkg_check_modules(ALSA REQUIRED IMPORTED_TARGET alsa)
    target_sources(pimfx PRIVATE src/audio/AlsaBackend.cpp)
    target_link_libraries(pimfx PRIVATE PkgConfig::ALSA)
    target_compile_definitions(pimfx PRIVATE PIMFX_HAVE_ALSA=1)
else()
    message(STATUS "pimfx: no ALSA on ${CMAKE_SYSTEM_NAME}; building with the mock audio backend")
endif()

# ---------------------------------------------------------------------------
# lilv: LV2 discovery and state. Optional so the control plane can be built and
# tested on a machine with no LV2 installation.
# ---------------------------------------------------------------------------
find_package(PkgConfig QUIET)
if(PkgConfig_FOUND)
    pkg_check_modules(LILV IMPORTED_TARGET lilv-0)
    if(LILV_FOUND)
        target_link_libraries(pimfx PRIVATE PkgConfig::LILV)
        target_compile_definitions(pimfx PRIVATE PIMFX_HAVE_LILV=1)
    else()
        message(STATUS "pimfx: lilv-0 not found; plugin hosting disabled in this build")
    endif()

    pkg_check_modules(CURL IMPORTED_TARGET libcurl)
    if(CURL_FOUND)
        target_link_libraries(pimfx PRIVATE PkgConfig::CURL)
        target_compile_definitions(pimfx PRIVATE PIMFX_HAVE_CURL=1)
    else()
        message(STATUS "pimfx: libcurl not found; TONE3000 and PatchStorage downloads disabled in this build")
    endif()

    pkg_check_modules(SOUNDTOUCH IMPORTED_TARGET soundtouch>=2.3.0)
    if(SOUNDTOUCH_FOUND)
        target_link_libraries(pimfx PRIVATE PkgConfig::SOUNDTOUCH)
        target_compile_definitions(pimfx PRIVATE PIMFX_HAVE_SOUNDTOUCH=1)
    endif()

    pkg_check_modules(EBUR128 IMPORTED_TARGET libebur128)
    if(EBUR128_FOUND)
        target_link_libraries(pimfx PRIVATE PkgConfig::EBUR128)
        target_compile_definitions(pimfx PRIVATE PIMFX_HAVE_EBUR128=1)
    endif()

    pkg_check_modules(SNDFILE IMPORTED_TARGET sndfile)
    pkg_check_modules(SAMPLERATE IMPORTED_TARGET samplerate)
    if(SNDFILE_FOUND AND SAMPLERATE_FOUND)
        target_link_libraries(pimfx PRIVATE PkgConfig::SNDFILE)
        target_link_libraries(pimfx PRIVATE PkgConfig::SAMPLERATE)
        target_compile_definitions(pimfx PRIVATE PIMFX_HAVE_SNDFILE=1 PIMFX_HAVE_SAMPLERATE=1)
    else()
        message(STATUS "pimfx: libsndfile/libsamplerate not found; backing-track playback disabled")
    endif()
endif()

find_package(Threads REQUIRED)
target_link_libraries(pimfx PRIVATE Threads::Threads)

if(PIMFX_NATIVE_ARCH)
    target_compile_options(pimfx PRIVATE -mcpu=native)
endif()

if(WIN32)
    target_link_libraries(pimfx PRIVATE ws2_32)
endif()

set(PIMFX_GIT_SHA "$ENV{PIMFX_GIT_SHA}")
if(DEFINED PIMFX_BUILD_COMMIT AND NOT PIMFX_BUILD_COMMIT STREQUAL "")
    set(PIMFX_GIT_SHA "${PIMFX_BUILD_COMMIT}")
endif()
string(STRIP "${PIMFX_GIT_SHA}" PIMFX_GIT_SHA)
if(NOT PIMFX_GIT_SHA MATCHES "^[0-9a-fA-F]+(-local)?$")
    set(PIMFX_GIT_SHA "")
endif()
if(NOT PIMFX_GIT_SHA)
    execute_process(
        COMMAND git rev-parse --short HEAD
        WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/.."
        OUTPUT_VARIABLE PIMFX_GIT_SHA
        OUTPUT_STRIP_TRAILING_WHITESPACE
        ERROR_QUIET
    )
    execute_process(
        COMMAND git status --porcelain --untracked-files=normal
        WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/.."
        OUTPUT_VARIABLE PIMFX_GIT_CHANGES
        OUTPUT_STRIP_TRAILING_WHITESPACE
        ERROR_QUIET
    )
    if(PIMFX_GIT_SHA AND PIMFX_GIT_CHANGES)
        string(APPEND PIMFX_GIT_SHA "-local")
    endif()
endif()
if(NOT PIMFX_GIT_SHA)
    set(PIMFX_GIT_SHA "unknown")
endif()

target_compile_definitions(pimfx PRIVATE
    PIMFX_VERSION="${PROJECT_VERSION}"
    PIMFX_GIT_SHA="${PIMFX_GIT_SHA}"
)

install(TARGETS pimfx RUNTIME DESTINATION bin)

include(CTest)
if(BUILD_TESTING)
    add_executable(pimfx_bank_storage_test
        tests/BankStorageTest.cpp
        src/model/Storage.cpp
        src/model/Model.cpp
        src/core/Crypto.cpp
        src/core/Json.cpp
        src/core/Paths.cpp
        src/core/Log.cpp
    )
    target_include_directories(pimfx_bank_storage_test PRIVATE src)
    target_link_libraries(pimfx_bank_storage_test PRIVATE Threads::Threads)
    if(WIN32)
        target_link_libraries(pimfx_bank_storage_test PRIVATE ws2_32)
    endif()
    add_test(NAME bank_storage COMMAND pimfx_bank_storage_test)

    add_executable(pimfx_controller_hardware_test
        tests/ControllerHardwareTest.cpp
        src/midi/ControllerHardware.cpp
        src/midi/Mapping.cpp
        src/model/Model.cpp
        src/core/Crypto.cpp
        src/core/Json.cpp
    )
    target_include_directories(pimfx_controller_hardware_test PRIVATE src)
    target_link_libraries(pimfx_controller_hardware_test PRIVATE Threads::Threads)
    add_test(NAME controller_hardware COMMAND pimfx_controller_hardware_test)

    add_executable(pimfx_startup_guard_test
        tests/StartupGuardTest.cpp
        src/core/Paths.cpp
        src/core/Log.cpp
    )
    target_include_directories(pimfx_startup_guard_test PRIVATE src)
    add_test(NAME startup_guard COMMAND pimfx_startup_guard_test)

    add_executable(pimfx_access_control_test
        tests/AccessControlTest.cpp
        src/control/AccessControl.cpp
        src/control/HttpServer.cpp
        src/core/Crypto.cpp
        src/core/Json.cpp
        src/core/Paths.cpp
        src/core/Log.cpp
    )
    target_include_directories(pimfx_access_control_test PRIVATE src)
    target_compile_options(pimfx_access_control_test PRIVATE
        $<$<CXX_COMPILER_ID:MSVC>:/UNDEBUG>
        $<$<NOT:$<CXX_COMPILER_ID:MSVC>>:-UNDEBUG>
    )
    target_link_libraries(pimfx_access_control_test PRIVATE OpenSSL::Crypto Threads::Threads)
    if(WIN32)
        target_link_libraries(pimfx_access_control_test PRIVATE ws2_32)
    endif()
    add_test(NAME access_control COMMAND pimfx_access_control_test)

    add_executable(pimfx_poly_tuner_test tests/PolyTunerTest.cpp)
    target_include_directories(pimfx_poly_tuner_test PRIVATE src)
    add_test(NAME poly_tuner COMMAND pimfx_poly_tuner_test)

    add_executable(pimfx_bank_preload_memory_test tests/BankPreloadMemoryTest.cpp)
    target_include_directories(pimfx_bank_preload_memory_test PRIVATE src)
    target_compile_options(pimfx_bank_preload_memory_test PRIVATE
        $<$<CXX_COMPILER_ID:MSVC>:/UNDEBUG>
        $<$<NOT:$<CXX_COMPILER_ID:MSVC>>:-UNDEBUG>
    )
    add_test(NAME bank_preload_memory COMMAND pimfx_bank_preload_memory_test)

    add_executable(pimfx_bank_preload_targets_test tests/BankPreloadTargetsTest.cpp
        src/model/Model.cpp src/core/Json.cpp src/core/Crypto.cpp)
    target_include_directories(pimfx_bank_preload_targets_test PRIVATE src)
    target_link_libraries(pimfx_bank_preload_targets_test PRIVATE OpenSSL::Crypto)
    target_compile_options(pimfx_bank_preload_targets_test PRIVATE
        $<$<CXX_COMPILER_ID:MSVC>:/UNDEBUG>
        $<$<NOT:$<CXX_COMPILER_ID:MSVC>>:-UNDEBUG>
    )
    add_test(NAME bank_preload_targets COMMAND pimfx_bank_preload_targets_test)

    add_executable(pimfx_audio_safety_transition_test
        tests/AudioSafetyTransitionTest.cpp
        src/audio/MasterOutputSafety.cpp
    )
    target_include_directories(pimfx_audio_safety_transition_test PRIVATE src)
    target_compile_options(pimfx_audio_safety_transition_test PRIVATE
        $<$<CXX_COMPILER_ID:MSVC>:/UNDEBUG>
        $<$<NOT:$<CXX_COMPILER_ID:MSVC>>:-UNDEBUG>
    )
    add_test(NAME audio_safety_transition COMMAND pimfx_audio_safety_transition_test)

    add_executable(pimfx_community_package_test
        tests/CommunityPresetPackageTest.cpp
        src/community/CommunityPresetPackage.cpp
        src/model/Model.cpp
        src/model/Storage.cpp
        src/core/Paths.cpp
        src/core/Crypto.cpp
        src/core/Json.cpp
        src/core/Log.cpp
    )
    target_include_directories(pimfx_community_package_test PRIVATE src)
    target_compile_options(pimfx_community_package_test PRIVATE
        $<$<CXX_COMPILER_ID:MSVC>:/UNDEBUG>
        $<$<NOT:$<CXX_COMPILER_ID:MSVC>>:-UNDEBUG>
    )
    target_link_libraries(pimfx_community_package_test PRIVATE Threads::Threads)
    if(WIN32)
        target_link_libraries(pimfx_community_package_test PRIVATE ws2_32)
    endif()
    add_test(NAME community_preset_package COMMAND pimfx_community_package_test)
    add_executable(pimfx_transport_test
        tests/MusicalTransportTest.cpp
        src/transport/MusicalTransport.cpp
        src/transport/MetronomeCues.cpp
        src/core/Json.cpp
    )
    target_include_directories(pimfx_transport_test PRIVATE src)
    target_compile_options(pimfx_transport_test PRIVATE
        $<$<CXX_COMPILER_ID:MSVC>:/UNDEBUG>
        $<$<NOT:$<CXX_COMPILER_ID:MSVC>>:-UNDEBUG>
    )
    target_link_libraries(pimfx_transport_test PRIVATE Threads::Threads)
    add_test(NAME musical_transport COMMAND pimfx_transport_test)
    add_executable(pimfx_drum_sequencer_test
        tests/DrumSequencerTest.cpp
        src/drums/DrumSequencer.cpp
    )
    target_include_directories(pimfx_drum_sequencer_test PRIVATE src)
    target_compile_options(pimfx_drum_sequencer_test PRIVATE
        $<$<CXX_COMPILER_ID:MSVC>:/UNDEBUG>
        $<$<NOT:$<CXX_COMPILER_ID:MSVC>>:-UNDEBUG>
    )
    target_link_libraries(pimfx_drum_sequencer_test PRIVATE Threads::Threads)
    add_test(NAME drum_sequencer COMMAND pimfx_drum_sequencer_test)
    add_executable(pimfx_drum_machine_test
        tests/DrumMachineTest.cpp
        src/drums/DrumMachine.cpp
        src/drums/DrumSequencer.cpp
        src/core/Json.cpp
        src/core/Paths.cpp
        src/core/Log.cpp
    )
    target_include_directories(pimfx_drum_machine_test PRIVATE src)
    target_compile_options(pimfx_drum_machine_test PRIVATE
        $<$<CXX_COMPILER_ID:MSVC>:/UNDEBUG>
        $<$<NOT:$<CXX_COMPILER_ID:MSVC>>:-UNDEBUG>
    )
    target_link_libraries(pimfx_drum_machine_test PRIVATE Threads::Threads)
    add_test(NAME drum_machine COMMAND pimfx_drum_machine_test)
    add_executable(pimfx_stereo_looper_test
        tests/StereoLooperTest.cpp
        src/looper/StereoLooper.cpp
        src/core/Json.cpp
        src/core/Paths.cpp
        src/core/Log.cpp
    )
    target_include_directories(pimfx_stereo_looper_test PRIVATE src)
    target_compile_options(pimfx_stereo_looper_test PRIVATE
        $<$<CXX_COMPILER_ID:MSVC>:/UNDEBUG>
        $<$<NOT:$<CXX_COMPILER_ID:MSVC>>:-UNDEBUG>
    )
    target_link_libraries(pimfx_stereo_looper_test PRIVATE Threads::Threads)
    add_test(NAME stereo_looper COMMAND pimfx_stereo_looper_test)

    add_executable(pimfx_multitrack_recorder_test
        tests/MultitrackRecorderTest.cpp
        src/recorder/MultitrackRecorder.cpp
        src/recorder/RecorderEditing.cpp
        src/recorder/RecorderProduction.cpp
        src/recorder/RecorderMixer.cpp
        src/recorder/RecorderRender.cpp
        src/recorder/RecorderTakes.cpp
        src/recorder/RecorderArrangement.cpp
        src/recorder/RecorderHistory.cpp
        src/recorder/RecorderAutomation.cpp
        src/recorder/RecorderAudioTools.cpp
        src/recorder/RecorderExport.cpp
        src/recorder/RecorderPackage.cpp
        src/recorder/RecorderProcessing.cpp
        src/recorder/RecorderProjects.cpp
        src/core/Json.cpp
        src/core/Paths.cpp
        src/core/Log.cpp
    )
    target_include_directories(pimfx_multitrack_recorder_test PRIVATE src)
    if(SNDFILE_FOUND AND SAMPLERATE_FOUND)
        target_link_libraries(pimfx_multitrack_recorder_test PRIVATE PkgConfig::SNDFILE)
        target_compile_definitions(pimfx_multitrack_recorder_test PRIVATE PIMFX_HAVE_SNDFILE=1)
    endif()
    if(EBUR128_FOUND)
        target_link_libraries(pimfx_multitrack_recorder_test PRIVATE PkgConfig::EBUR128)
        target_compile_definitions(pimfx_multitrack_recorder_test PRIVATE PIMFX_HAVE_EBUR128=1)
    endif()
    if(SOUNDTOUCH_FOUND)
        target_link_libraries(pimfx_multitrack_recorder_test PRIVATE PkgConfig::SOUNDTOUCH)
        target_compile_definitions(pimfx_multitrack_recorder_test PRIVATE PIMFX_HAVE_SOUNDTOUCH=1)
    endif()

    target_compile_options(pimfx_multitrack_recorder_test PRIVATE
        $<$<CXX_COMPILER_ID:MSVC>:/UNDEBUG>
        $<$<NOT:$<CXX_COMPILER_ID:MSVC>>:-UNDEBUG>
    )
    target_link_libraries(pimfx_multitrack_recorder_test PRIVATE Threads::Threads)
    add_test(NAME multitrack_recorder COMMAND pimfx_multitrack_recorder_test)
    if(SNDFILE_FOUND AND SAMPLERATE_FOUND)
        add_executable(pimfx_backing_track_test
            tests/BackingTrackPlayerTest.cpp
            src/backing/BackingTrackPlayer.cpp
            src/core/Json.cpp
            src/core/Paths.cpp
            src/core/Log.cpp
        )
        target_include_directories(pimfx_backing_track_test PRIVATE src)
        target_compile_definitions(pimfx_backing_track_test PRIVATE PIMFX_HAVE_SNDFILE=1 PIMFX_HAVE_SAMPLERATE=1)
        target_compile_options(pimfx_backing_track_test PRIVATE
            $<$<CXX_COMPILER_ID:MSVC>:/UNDEBUG>
            $<$<NOT:$<CXX_COMPILER_ID:MSVC>>:-UNDEBUG>
        )
        target_link_libraries(pimfx_backing_track_test PRIVATE PkgConfig::SNDFILE PkgConfig::SAMPLERATE Threads::Threads)
        add_test(NAME backing_track_player COMMAND pimfx_backing_track_test)
    endif()
endif()
