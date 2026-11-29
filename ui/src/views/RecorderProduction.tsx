import { useEffect, useState } from "react";
import { bool, num, obj, objects, str, type JsonObject } from "../json";
import { askText } from "../keyboard/ask";

type Props = {
    recorder: JsonObject; tracks: JsonObject[]; ids: string[]; onIds: (ids: string[]) => void;
    range: [number, number]; onRange: (range: [number, number]) => void;
    rate: number; position: number; disabled: boolean; command: (name: string, payload?: JsonObject) => Promise<void>;
};

export function RecorderProduction({ recorder, tracks, ids, onIds, range, onRange, rate, position, disabled, command }: Props) {
    const [sectionId, setSectionId] = useState("");
    const [mixId, setMixId] = useState("");
    const settings = obj(recorder.settings);
    const sections = objects(settings.sections), mixes = objects(settings.mixSnapshots);
    const section = sections.find((item) => str(item.id) === sectionId);
    const mix = mixes.find((item) => str(item.id) === mixId);
    const validRange = Number.isFinite(range[0]) && Number.isFinite(range[1]) && range[0] >= 0 && range[1] > range[0];
    const rangePayload = { start: Math.round(range[0] * rate), end: Math.round(range[1] * rate) };
    const owner = tracks.find((track) => objects(track.clips).some((clip) => str(clip.id) === ids[0]));
    const chosen = owner && objects(owner.clips).find((clip) => str(clip.id) === ids[0]);
    const takes = owner && chosen ? objects(owner.clips).filter((clip) => (str(chosen.takeGroup) ? clip.takeGroup === chosen.takeGroup : clip.file === chosen.file && clip.sourceTrack === chosen.sourceTrack)
        && num(clip.start) < num(chosen.start) + num(chosen.length) && num(clip.start) + num(clip.length) > num(chosen.start))
        .sort((a, b) => num(a.offset) - num(b.offset)) : [];
    const playing = str(recorder.playbackStatus) === "playing";
    const unavailable = disabled || !str(recorder.projectId);
    useEffect(() => { setSectionId(""); setMixId(""); }, [recorder.projectId]);
    const production = (name: string, payload: JsonObject = {}) => command("production/" + name, payload);
    const newSection = async () => {
        const name = await askText("Song section name", "Verse");
        if (name?.trim()) await production("section-save", { name: name.trim(), ...rangePayload });
    };
    return <>
        <details><summary>Takes &amp; comping</summary>
            <p className="muted">Select a loop take in the timeline. Choose a whole take, or copy the selected time range into a separate comp track. Paired dry/wet parts stay together.</p>
            <ul className="recorder-take-list">{takes.map((take, index) => <li key={str(take.id)}>
                <button type="button" className="recorder-tool-command" disabled={unavailable} aria-pressed={ids[0] === str(take.id)}
                    onClick={() => onIds([str(take.id)])}>{index + 1}. {str(take.name)}{bool(take.muted) ? " · muted" : " · audible"}</button>
            </li>)}</ul>
            {!chosen && <p className="muted">Choose a recorded clip to see its overlapping takes.</p>}
            <div className="recorder-button-group">
                <button type="button" className="btn" disabled={unavailable || !chosen} onClick={() => void production("take-choose", { id: ids[0] })}>USE WHOLE TAKE</button>
                <button type="button" className="btn" disabled={unavailable || !chosen} onClick={() => void production("take-audition", { id: ids[0] })}>AUDITION TAKE</button>
                {Array.isArray(obj(settings.audition).tracks) && <button type="button" className="btn" disabled={unavailable} onClick={() => void production("take-audition-end")}>END AUDITION · RESTORE MIX</button>}
            </div>
            <p className="muted">Use the selection actions above the timeline for Comp Range and Punch Record. Punch uses armed tracks; comping uses the chosen take. Both share S–E.</p>
        </details>
        <details><summary>Song sections</summary>
            <select aria-label="Song section" value={section ? sectionId : ""} onChange={(event) => setSectionId(event.target.value)}>
                <option value="">Choose section</option>{sections.map((item) => <option key={str(item.id)} value={str(item.id)}>{str(item.name)} · {(num(item.start) / rate).toFixed(2)}–{(num(item.end) / rate).toFixed(2)}s</option>)}
            </select>
            <div className="recorder-button-group">
                <button type="button" className="btn" disabled={unavailable || !validRange} onClick={() => void newSection()}>NAME RANGE</button>
                <button type="button" className="btn" disabled={unavailable || !section} onClick={() => section && onRange([num(section.start) / rate, num(section.end) / rate])}>SELECT RANGE</button>
                <button type="button" className="btn" disabled={disabled || !section} onClick={() => section && void command("playback/seek", { frame: num(section.start) })}>GO TO</button>
                <button type="button" className="btn" disabled={unavailable || !section || !validRange}
                    onClick={() => section && void production("section-save", { id: sectionId, name: str(section.name), ...rangePayload })}>UPDATE RANGE</button>
                <button type="button" className="btn" disabled={unavailable || playing || !section}
                    onClick={() => void production("section-duplicate", { id: sectionId })}>DUPLICATE + INSERT</button>
                <button type="button" className="btn" disabled={unavailable || playing || !section}
                    onClick={() => void production("section-move", { id: sectionId, position: Math.round(position * rate) })}>MOVE TO PLAYHEAD</button>
                <button type="button" className="btn" disabled={unavailable || !section} onClick={() => void askText("Rename section", str(section?.name)).then((name) => name?.trim() && section ? production("section-save", { id: sectionId, name: name.trim(), start: num(section.start), end: num(section.end) }) : undefined)}>RENAME SECTION</button>
                <button type="button" className="btn" disabled={unavailable || playing || !section}
                    onClick={() => void production("section-remove", { id: sectionId })}>RIPPLE REMOVE AUDIO</button>
                <button type="button" className="btn" disabled={unavailable || !section}
                    onClick={() => void production("section-forget", { id: sectionId })}>REMOVE LABEL ONLY</button>
            </div>
            <p className="muted">Duplicate inserts room after the section. Ripple Remove deletes that time across all tracks and closes the gap. Both support Undo.</p>
        </details>
        <details><summary>Mix snapshots</summary>
            <select aria-label="Mix snapshot" value={mix ? mixId : ""} onChange={(event) => setMixId(event.target.value)}>
                <option value="">Choose mix</option>{mixes.map((mix) => <option key={str(mix.id)} value={str(mix.id)}>{str(mix.name)}</option>)}
            </select>
            <div className="recorder-button-group">
                <button type="button" className="btn" disabled={unavailable} onClick={() => void askText("Mix snapshot name", "Current mix").then((name) => name?.trim() ? production("mix-save", { name: name.trim() }) : undefined)}>SAVE MIX</button>
                <button type="button" className="btn" disabled={unavailable || !mix} onClick={() => void production("mix-recall", { id: mixId })}>RECALL MIX</button>
                <button type="button" className="btn" disabled={unavailable || !mix} onClick={() => void production("mix-delete", { id: mixId })}>REMOVE MIX</button>
            </div>
            <p className="muted">Stores track levels, pan, mute/solo, routing, sends, inserts, buses, and master processing. Recall leaves clips, timing, arming, and recording inputs unchanged. New tracks keep their mix; missing bus routes return to Master.</p>
        </details>
    </>;
}
