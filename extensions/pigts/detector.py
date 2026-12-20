"""Native detector boundary and portable validation; no audio-device ownership."""
import ctypes as ct
import importlib.util
import math
import os
from pathlib import Path
import statistics
import time

_spec = importlib.util.spec_from_file_location("pigts_chord_identification", Path(__file__).with_name("chords.py"))
_chords = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_chords)

DEFAULTS = {"reference": 440.0, "minimum": 55.0, "maximum": 1400.0, "gate": 0.0025,
            "confidence": 0.75, "onsetRatio": 2.6, "mode": "pitch", "timingOffsetMs": 0.0,
            "tuning": [40, 45, 50, 55, 59, 64], "expectedChord": []}


def configuration(patch, previous=None):
    if not isinstance(patch, dict):
        raise ValueError("detector settings must be an object")
    result = {**DEFAULTS, **(previous or {})}
    limits = {"reference": (420, 460), "minimum": (20, 200), "maximum": (400, 2000),
              "gate": (0.00001, 0.2), "confidence": (0.5, 0.99), "onsetRatio": (1.4, 8),
              "timingOffsetMs": (-250, 250)}
    for key, (lower, upper) in limits.items():
        if key in patch:
            number = patch[key]
            if isinstance(number, bool) or not isinstance(number, (float, int)) or not math.isfinite(number) or not lower <= number <= upper:
                raise ValueError(f"{key} must be between {lower} and {upper}")
            result[key] = float(number)
    if "mode" in patch:
        if patch["mode"] not in ("pitch", "onset", "chord", "training"):
            raise ValueError("choose pitch, onset, chord, or training mode")
        result["mode"] = patch["mode"]
    for key in ("tuning", "expectedChord"):
        if key not in patch:
            continue
        notes = patch[key]
        if not isinstance(notes, list) or len(notes) > 12 or (key == "tuning" and not notes) or any(type(note) is not int or not 0 <= note <= 127 for note in notes):
            raise ValueError("tuning/chord notes must be MIDI pitches, with at most 12 strings/notes")
        result[key] = list(notes)
    return result


class NativeConfig(ct.Structure):
    _fields_ = [(key, ct.c_double) for key in ("reference", "minimum", "maximum", "gate", "confidence", "onsetRatio")] + [("pitchEnabled", ct.c_int32), ("chordEnabled", ct.c_int32), ("timbreEnabled",ct.c_int32)]


class Reading(ct.Structure):
    _fields_ = [("frame", ct.c_uint64), ("onsetFrame", ct.c_uint64), ("onsetSerial", ct.c_uint32), ("noteSerial", ct.c_uint32)]
    _fields_ += [(key, ct.c_int32) for key in ("valid", "midi", "noteActive", "clipped")]
    _fields_ += [(key, ct.c_double) for key in ("frequency", "midiFloat", "cents", "confidence", "rms", "peak", "windowMs", "analysisMs")]
    _fields_ += [("chroma", ct.c_double * 12), ("chordFrame", ct.c_uint64),
                 ("chordWindowMs", ct.c_double), ("noteEnergy", ct.c_double * 84)]
    _fields_ += [("timbreFrame",ct.c_uint64),("harmonics",ct.c_double*8)]


class Detector:
    def __init__(self, library=None, required=True):
        self.config = configuration({})
        self.chord_tracker = _chords.Tracker()
        self.chord_threshold = .12
        self.timbre_enabled = False
        self.timbre_frame=0
        self.timbre_midi=None
        self.reading = Reading()
        self.error = ""
        self.library, self.context = None, None
        self.last_onset, self.last_note, self.was_active = 0, 0, False
        self.serial = 0
        self.analysis_times = []
        self.pipeline_times = []
        self.latest = {"valid": False, "noteActive": False, "events": []}
        try:
            self.library = ct.CDLL(str(library or os.environ.get("PIGTS_NATIVE_LIBRARY") or Path(__file__).parent / "native" / "libpigts_detector.so"))
            self.library.gts_abi.restype = ct.c_int
            if self.library.gts_abi() != 4:
                raise ValueError("Pi-GTS detector needs ABI 4; update the extension and its native detector together")
            self.library.gts_create.restype = ct.c_void_p
            self.library.gts_destroy.argtypes = [ct.c_void_p]
            self.library.gts_reset.argtypes = [ct.c_void_p]
            self.library.gts_configure.argtypes = [ct.c_void_p, ct.POINTER(NativeConfig)]
            self.library.gts_process.argtypes = [ct.c_void_p, ct.POINTER(ct.c_float), ct.c_uint32, ct.c_uint32, ct.c_uint64, ct.POINTER(Reading)]
            for name in ("gts_destroy", "gts_reset", "gts_configure", "gts_process"):
                getattr(self.library, name).restype = None
            self.context = self.library.gts_create()
            if not self.context:
                raise MemoryError("could not allocate detector")
            self.configure({})
        except (OSError, ValueError, MemoryError) as exception:
            self.error = str(exception)
            self.library = None
            if required:
                raise ValueError("native Pi-GTS detector unavailable: " + self.error) from exception

    def close(self):
        if self.context and self.library:
            self.library.gts_destroy(self.context)
            self.context = None

    def reset(self):
        self.chord_tracker.reset()
        if self.context:
            self.library.gts_reset(self.context)
        self.was_active = False
        self.latest = {"valid": False, "noteActive": False, "events": []}

    def configure(self, patch):
        self.chord_tracker.reset()
        self.config = configuration(patch, self.config)
        if self.context:
            values = [self.config[key] for key in ("reference", "minimum", "maximum", "gate", "confidence", "onsetRatio")]
            config = NativeConfig(*values, int(self.config["mode"] in ("pitch", "chord", "training")), int(self.config["mode"] in ("chord", "training")),int(self.timbre_enabled))
            self.library.gts_configure(self.context, ct.byref(config))
        self.was_active = False
        self.latest = {"valid": False, "noteActive": False, "events": []}
        return self.config

    def set_timbre(self,enabled):
        enabled=bool(enabled)
        if enabled!=self.timbre_enabled:
            self.timbre_enabled=enabled
            self.configure({})

    def process(self, samples, rate, frame, timeline, bpm, playing, callback_ns=0):
        if not self.context:
            return self.latest
        values = (ct.c_float * len(samples))(*samples)
        self.library.gts_process(self.context, values, len(samples), rate, frame, ct.byref(self.reading))
        reading = self.reading
        events = []
        def event(kind, at, **extra):
            self.serial += 1
            corrected = at - self.config["timingOffsetMs"] * rate / 1000
            timeline_at = timeline + corrected - frame
            beat_frames = rate * 60 / bpm if bpm > 0 else rate
            offset = ((timeline_at + beat_frames / 2) % beat_frames - beat_frames / 2) * 1000 / rate if playing else None
            events.append({"id": self.serial, "kind": kind, "frame": int(at),
                           "correctedFrame": round(corrected, 3), "timeSeconds": at / rate,
                           "timingErrorMs": round(offset, 3) if offset is not None else None, **extra})
        if reading.onsetSerial != self.last_onset:
            event("attack", reading.onsetFrame, midi=reading.midi if reading.noteActive else None)
            self.last_onset = reading.onsetSerial
        if reading.noteSerial != self.last_note and reading.noteActive and reading.valid:
            event("note", max(0, reading.frame - int(reading.windowMs * rate / 2000)), midi=reading.midi, timestampEstimated=True)
            self.last_note = reading.noteSerial
        active = bool(reading.noteActive and reading.valid)
        if self.was_active and not active:
            event("release", reading.frame)
        self.was_active = active
        positions = []
        if active:
            positions = [{"string": len(self.config["tuning"]) - i, "fret": reading.midi - root}
                         for i, root in enumerate(self.config["tuning"]) if 0 <= reading.midi - root <= 24]
        expected = sorted({note % 12 for note in self.config["expectedChord"]})
        chroma = list(reading.chroma)
        coverage = sum(chroma[note] for note in expected) if expected else 0
        present = sum(chroma[note] >= 0.055 for note in expected)
        chord = {"experimental": True, "coverage": coverage, "present": present, "required": len(expected),
                 "match": bool(expected and reading.rms >= self.config["gate"] and present == len(expected) and coverage >= 0.60), "chroma": chroma}
        identity = self.chord_tracker.update(list(reading.noteEnergy), reading.chordFrame, reading.frame,
            rate, reading.chordWindowMs, self.config["reference"],
            self.config["mode"] in ("chord", "training") and reading.rms >= self.config["gate"], bool(reading.clipped),
            reading.onsetFrame if reading.onsetSerial else None, self.chord_threshold)
        chord["identification"] = identity
        chord["windowMs"] = reading.chordWindowMs
        chord["frame"] = int(reading.chordFrame)
        chord["verification"] = _chords.verify(identity, self.config["expectedChord"])
        chord["match"] = chord["verification"]["match"]
        self.analysis_times.append(reading.analysisMs)
        self.analysis_times = self.analysis_times[-256:]
        if callback_ns:
            age = (time.monotonic_ns() - callback_ns) / 1e6
            if 0 <= age < 2000:
                self.pipeline_times.append(age)
                self.pipeline_times = self.pipeline_times[-256:]
        midi = int(round(reading.midiFloat)) if reading.valid else 0
        if reading.timbreFrame!=self.timbre_frame:
            self.timbre_frame=reading.timbreFrame
            self.timbre_midi=midi if reading.valid and reading.timbreFrame else None
        self.latest = {"valid": bool(reading.valid), "noteActive": active, "midi": midi,
                       "note": ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")[midi % 12] + str(midi // 12 - 1) if reading.valid else "—",
                       "frequency": reading.frequency, "midiFloat": reading.midiFloat, "cents": reading.cents,
                       "confidence": reading.confidence, "rms": reading.rms, "peak": reading.peak,
                       "clipped": bool(reading.clipped), "frame": int(reading.frame), "sampleRate": rate, "bpm": bpm,
                       "windowMs": reading.windowMs, "analysisMs": reading.analysisMs,
                       "positions": positions, "positionInferred": True, "chord": chord,
                       "timbre":{"frame":int(reading.timbreFrame),"midi":self.timbre_midi,"harmonics":list(reading.harmonics)},
                       "onsetCount": int(reading.onsetSerial), "events": events}
        return self.latest

    def diagnostics(self):
        def summary(values):
            ordered = sorted(values)
            return {"median": statistics.median(values), "p95": ordered[int((len(ordered) - 1) * 0.95)]} if values else None
        return {"nativeAvailable": bool(self.context), "error": self.error,
                "analysisMs": summary(self.analysis_times), "callbackToAnalysisMs": summary(self.pipeline_times),
                "windowMs": self.latest.get("windowMs", 0), "monitoringBuffersAdded": 0,
                "timbreEnabled":self.timbre_enabled,"chordWindowMs":self.latest.get("chord",{}).get("windowMs",0),
                "latencyNote": "Callback timestamp estimate to analysis; excludes browser display and physical I/O calibration."}
