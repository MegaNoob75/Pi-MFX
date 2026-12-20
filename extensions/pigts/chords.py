"""Original conservative guitar chord identification; no models or third-party DSP.

Names describe sounding pitch classes, never verified physical string voicings.
Evidence scores are internal quality measures, not calibrated probabilities.
"""
import math

FIRST_MIDI = 12
NOTE_COUNT = 84
NAMES = ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")
QUALITIES = {
    "": (0, 4, 7), "m": (0, 3, 7), "5": (0, 7),
    "dim": (0, 3, 6), "aug": (0, 4, 8), "sus2": (0, 2, 7), "sus4": (0, 5, 7),
    "7": (0, 4, 7, 10), "maj7": (0, 4, 7, 11), "m7": (0, 3, 7, 10),
    "m7b5": (0, 3, 6, 10), "dim7": (0, 3, 6, 9),
    "add9": (0, 2, 4, 7), "9": (0, 2, 4, 7, 10), "maj9": (0, 2, 4, 7, 11),
    "6": (0, 4, 7, 9), "m6": (0, 3, 7, 9), "mMaj7": (0, 3, 7, 11),
}


def identify(energies, reference=440.0, window_ms=256.0, threshold=.12):
    """Identify independently of any expected answer, retaining genuine ambiguity.

    Suppress integer-harmonic shadows of lower spectral peaks. This intentionally
    cannot prove octave doublings: a harmonic and a separately plucked note can
    occupy the same frequency. Reject unresolved low-register peaks and clutter.
    """
    result = {"status": "unclear", "stable": False, "tonesStable": False, "resolved": False, "name": None, "alternatives": [], "pitchClasses": [],
              "notes": [], "evidence": 0.0, "positionInferred": True,
              "reason": "Play a clean chord and let it ring"}
    if (not isinstance(energies, (list, tuple)) or len(energies) != NOTE_COUNT
            or any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or v < 0 for v in energies)
            or not math.isfinite(reference) or not 420 <= reference <= 460
            or not math.isfinite(window_ms) or window_ms <= 0):
        return result
    peak = max(energies)
    if peak <= 1e-9:
        return result
    peaks = []
    unresolved = False
    for index, value in enumerate(energies):
        if value < peak * max(.04,min(.12,threshold)):
            continue
        midi = FIRST_MIDI + index
        frequency = reference * 2 ** ((midi-69)/12)
        # A short window cannot distinguish chromatic bass fundamentals safely.
        if frequency * (2 ** (1/12)-1) < 1000/window_ms:
            unresolved = True
            continue
        shadow = False
        for lower, _ in peaks:
            ratio = 2 ** ((midi-lower)/12)
            harmonic = round(ratio)
            if 2 <= harmonic <= 12 and abs(1200*math.log2(ratio/harmonic)) < 32:
                shadow = True
                break
        if not shadow:
            neighbours = [energies[j] for j in (index-1, index+1) if 0 <= j < NOTE_COUNT]
            if neighbours and value < max(neighbours) * .70:
                # Test this only after harmonic rejection: neighbouring overtones
                # may have unequal strengths without indicating another note.
                unresolved = True
                continue
            peaks.append((midi, value/peak))
    strengths = {}
    for midi, value in peaks:
        strengths[midi % 12] = max(strengths.get(midi % 12, 0), value)
    pcs = set(strengths)
    result.update(pitchClasses=sorted(pcs), notes=[m for m, _ in peaks])
    if unresolved:
        result["reason"] = "Pitches overlap or bass resolution is insufficient; pick the notes individually"
        return result
    if not 2 <= len(pcs) <= 7:
        result["reason"] = "Not enough separate chord tones" if len(pcs) < 2 else "Too many competing pitches; mute unused strings"
        return result
    result["resolved"] = True
    candidates = []
    for root in sorted(pcs):
        for quality, intervals in QUALITIES.items():
            if {(root+n) % 12 for n in intervals} == pcs:
                candidates.append({"name": NAMES[root]+quality, "root": root, "quality": quality})
    result["alternatives"] = candidates
    if not candidates:
        result["reason"] = "Notes heard, but no supported chord is confirmed"
        return result
    result["evidence"] = round(min(strengths.values()), 3)
    if len(candidates) != 1:
        result.update(status="ambiguous", reason="These notes have multiple valid chord names")
        return result
    result.update(status="candidate", name=candidates[0]["name"], root=candidates[0]["root"],
                  quality=candidates[0]["quality"], reason="Let the chord settle")
    return result


def verify(identity, expected):
    """Compare measured tones with a chart target; a unique chord name is irrelevant.

    Never infer missing tones from the target. Unsupported and equivalent names
    can pass only when all target pitch classes actually have stable evidence.
    """
    target = sorted({note % 12 for note in expected})
    heard = identity.get("pitchClasses", [])
    usable = (identity.get("resolved") is True and isinstance(heard, list)
              and all(type(pc) is int and 0 <= pc < 12 for pc in heard))
    stable = usable and identity.get("tonesStable") is True
    missing = sorted(set(target)-set(heard)) if usable else target
    extra = sorted(set(heard)-set(target)) if usable else []
    match = bool(len(target) >= 2 and stable and not missing and not extra)
    return {"status": "match" if match else "different" if stable else "listening",
            "match": match, "expected": target, "heard": heard if usable else [],
            "missing": missing, "extra": extra,
            "reason": "Target chord tones matched" if match else
                      "Some target tones are missing or other tones are sounding" if stable else
                      identity.get("reason", "Strum the target and let it ring")}


class Tracker:
    """Require three distinct, recent native spectral updates, not repeated packets."""
    def __init__(self):
        self.reset()

    def reset(self):
        self.frame = None
        self.key = None
        self.confirmations = 0
        self.tones_key = None
        self.tones_confirmations = 0
        self.latest = identify([0.0]*NOTE_COUNT)

    def update(self, energies, spectral_frame, current_frame, rate, window_ms, reference, audible, clipped=False, onset_frame=None, threshold=.12):
        # Re-strumming must not restart a whole-window timer. Spectral changes
        # still lose stability immediately; exercises separately require a fresh
        # complete window after entering the target and its first attack.
        if (not audible or clipped or rate <= 0 or spectral_frame <= 0
                or current_frame < spectral_frame or current_frame-spectral_frame > rate*.35):
            self.reset()
            if clipped:
                self.latest["reason"] = "Input clipped; lower interface gain"
            return self.latest
        if self.frame == spectral_frame:
            return self.latest
        if self.frame is not None and (spectral_frame < self.frame or spectral_frame-self.frame > rate*.35):
            self.reset()
        self.frame = spectral_frame
        result = identify(energies, reference, window_ms, threshold)
        tones_key = tuple(result["pitchClasses"])
        if result["resolved"]:
            self.tones_confirmations = self.tones_confirmations+1 if tones_key == self.tones_key else 1
            self.tones_key = tones_key
            result["tonesStable"] = self.tones_confirmations >= 3
        else:
            self.tones_key = None
            self.tones_confirmations = 0
        key = (tuple(result["pitchClasses"]), tuple(c["name"] for c in result["alternatives"]))
        if result["status"] in ("candidate", "ambiguous"):
            self.confirmations = self.confirmations+1 if key == self.key else 1
            self.key = key
            result["stable"] = self.confirmations >= 3
            if result["stable"] and result["status"] == "candidate":
                result.update(status="identified", reason="Stable chord-tone evidence; string positions remain inferred")
        else:
            self.key = None
            self.confirmations = 0
            result["stable"] = False
        self.latest = result
        return result
