# Third-party components and originality policy

This document explains what Pi-MFX depends on, how it depends on it, and the
rules contributors must follow. [../NOTICE.md](../NOTICE.md) is the short
credit list; this is the reasoning behind it. Verbatim license texts are in
[../licenses/](../licenses/).

## 1. Originality rules

Pi-MFX is MIT-licensed original work. These rules are not optional.

1. **Do not copy source from another project.** Not "adapted", not "with the
   variables renamed". This includes build files, systemd units, udev rules,
   ALSA configs, and JSON schemas.
2. **Reimplementing observable behaviour is fine.** Interoperable file formats,
  published protocols, and standard APIs (LV2, ALSA, MIDI, HTTP, WebSocket,
   TONE3000's REST API) may be implemented from their specifications.
3. **Write original UI.** Screens, theme, and interaction are implemented as
   TypeScript against the Pi-MFX API.
4. **Link, do not vendor.** Dependencies are consumed as system libraries or
  package-manager packages. If something genuinely must be vendored, it goes in
   `third_party/<name>/` with its unmodified license file and a NOTICE row.
5. **Ship no content you do not own.** No factory presets lifted from another
  product, no bundled NAM captures, no bundled impulse responses, no vendor
   device-tree overlays.
6. **Adding a dependency is a licensing decision.** New dependency means: a file
  in `licenses/`, a row in `NOTICE.md`, and a check that the license is
   compatible with MIT distribution.



## 2. What Pi-MFX links against



### LV2 (ISC)

The plugin ABI. Pi-MFX includes the LV2 headers at build time and implements the
host side itself: feature negotiation, URID mapping, `run()` scheduling, worker
threads, and state extension support.

### lilv / serd / sord / sratom / zix (ISC, David Robillard)

Plugin discovery, metadata queries, instantiation, and state save/restore. These
are the reference libraries for reading an LV2 world and there is no reason to
reimplement them. Linked dynamically from the distribution packages
(`liblilv-dev`).

### ALSA — libasound (LGPL-2.1-or-later)

The audio and MIDI path. Pi-MFX opens `hw:` devices directly, configures rate,
period size, and period count from user settings, and prefers mmap access.
Dynamically linked against the system library. Release packaging must retain
the applicable notices and meet the exact library version's license terms.

### libsndfile (LGPL-2.1-or-later), libsamplerate (BSD-2-Clause)

Backing-track decoding/metadata and conversion to the engine sample rate.
Both are optional build dependencies used together by the backing player.
Cabinet convolution belongs to the installed LV2 plugin, not an internal
Pi-MFX IR engine.

### OpenSSL Crypto

Required by the engine for remote-access password hashing, random credentials,
and constant-time comparison. OpenSSL 3.x uses Apache-2.0; older OpenSSL releases
use different terms. Record the version actually linked and retain its notices.
See [OpenSSL license notes](../licenses/OpenSSL.md) and the
[official licensing page](https://openssl-library.org/source/license/index.html).

### libcurl (curl license, MIT/X-derivative)

HTTPS for the TONE3000 integration and for update checks. Dynamically linked.
Using a maintained TLS client is the responsible choice; hand-rolling HTTPS is
not.

### React, Vite, TypeScript (MIT, MIT, Apache-2.0)

The browser UI. Standard tooling, consumed through npm, listed in
`ui/package.json`. `npm ls --json` inventories installed packages; it does not
by itself collect their license texts or establish distribution compliance.
Review the exact resolved dependency tree and retain the required notices at
release time.

### ESP-IDF / Arduino-ESP32 (Apache-2.0) and Control Surface (GPL-3.0)

The optional controller firmware toolchain. USB MIDI uses the Control Surface
library. Pi-MFX distributes firmware **source** only; the setup scripts' pinned
Arduino CLI toolchain downloads the ESP32 core and libraries and builds on the
Pi. Arduino IDE is an alternative for manual builds and initial upload.
The sketch also includes Adafruit NeoPixel for RGB LEDs. Its upstream
[COPYING](https://github.com/adafruit/Adafruit_NeoPixel/blob/master/COPYING)
contains the LGPL-3.0 text. Collect the exact installed firmware-library
notices before distributing compiled firmware; the current local license
folder does not contain a complete Control Surface/NeoPixel notice bundle.

## 3. Services, formats, and hardware named in Pi-MFX



### TONE3000

Pi-MFX talks to the published TONE3000 API at [https://www.tone3000.com/api](https://www.tone3000.com/api) so
a signed-in user can browse and download **their own** models and impulse
responses. The client is written from the API documentation. Pi-MFX does not
bundle, mirror, cache for redistribution, or re-host TONE3000 content, and it
does not reuse any other project's downloader. Users authenticate with their own
account; downloaded files are governed by the licence each capture author chose
and by TONE3000's API Terms of Service, Design Requirements, and Commercial
Terms. Credit and thanks to TONE3000 and to the capture authors.

### Neural Amp Modeler

`.nam` is a published capture format from Steven Atkinson's Neural Amp Modeler
project. Pi-MFX contains no NAM DSP code; it hosts whichever NAM LV2 plugin the
user installs and passes it a model path. Model files belong to whoever made
them.

### Audio HAT vendors

HiFiBerry, Audio Injector, IQaudIO and others are named in documentation so
users can identify their board and enable the correct overlay. Those are the
vendors' trademarks, used descriptively. Pi-MFX ships no vendor files and
implies no endorsement.

## 4. LV2 plugins are not part of Pi-MFX

Plugins are independent works, frequently GPL-licensed, that the user installs.
Pi-MFX loads them at runtime through the LV2 ABI, exactly as any LV2 host does.
It does not include, modify, statically link, or relicense them, and it ships no
plugin binaries. See [PLUGIN_LICENSES.md](PLUGIN_LICENSES.md).

## 5. Release checklist

Before tagging a release:

- [ ] `licenses/` covers every linked dependency, including new ones.
- [ ] `NOTICE.md` matches `licenses/`.
- [ ] Actual linked OpenSSL version and firmware library notices recorded.
- [ ] Resolved npm dependency inventory and required license texts reviewed.
- [ ] No unintended plugin binaries, NAM models, IR files, or third-party
  presets in the release artifact; any deliberate redistribution has a
  separate license/source review.
- [ ] No file in the tree originates from another project's repository.

This inventory was refreshed on 2026-10-14 from the build file, package
manifest, firmware includes, and linked upstream notice pages. Release
artifact/dependency auditing remains pending in [V1_READINESS.md](V1_READINESS.md).

## Pi-GTS alphaTab (MPL-2.0)

The independent extension needs a local parser for GP3 through GP8, including
GPX. Its unmodified, pinned npm browser distribution is the narrow vendoring
exception under rule 4 above: `extensions/pigts/third_party/alphatab/`. This lets
installed extensions import offline without an npm toolchain, CDN or web service.
The extension packager maps these explicit assets into its public web directory;
no alphaTab source is pasted into original Pi-MFX code. All Pi-GTS rules, MIDI
parser, graphics and interfaces are original. alphaTab's MPL applies to its
separate files and permits distribution alongside MIT files when the MPL notice
and corresponding source availability obligations are met. The package exposes
its notices and version-pinned public source link. Preserve those files and
links in every redistributed extension. Full notices are listed in NOTICE.md.
This is a dependency license record, not a claim that arbitrary imported music
is free to redistribute. No copyrighted lesson/song catalogue is bundled.
