/* Independent UI: communicates only through the versioned host bridge. */
"use strict";
const $ = (id) => document.getElementById(id);
const pending = new Map();
let sequence = 0, state = null, polling = false, stopped = false, wave = [];
let onScreenKeyboard = false, keyboardPending = false;
let editingSelect = null;
let issued = 0, applied = 0, mutations = 0;
let detectorConfig = {}, currentChecks = {}, lastDetection = 0, streamBoot = "", streamSequence = 0, lastEventId = 0;
let hostSettings = {}, hostInfo = null, pitchTrace = [], attackUntil = 0, lastResultId = "";
const standalone = window.parent === window;
const origin = window.location.origin;
function request(command, payload = {}) {
    if (standalone) return fetch("/service", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({command,payload})})
        .then(async response => { const value = await response.json(); if (!response.ok) throw Error(value.error || "Service unavailable"); return value; });
    return new Promise((resolve, reject) => {
        const id = ++sequence;
        const timeout = setTimeout(() => { pending.delete(id); reject(Error("Connection timed out. Reconnect to Pi-GTS.")); }, command === "keyboard" ? 300000 : command.startsWith("repertoire/") || command.startsWith("backup/") ? 30000 : 5000);
        pending.set(id, {resolve,reject,timeout});
        window.parent.postMessage({type:"pigts:request",protocol:1,id,command,payload}, origin);
    });
}
window.addEventListener("message", event => {
    if (event.source !== window.parent || event.origin !== origin) return;
    const message = event.data;
    if (message?.type === "pigts:result") {
        const entry = pending.get(message.id);
        if (!entry) return;
        clearTimeout(entry.timeout); pending.delete(message.id);
        if (message.error) entry.reject(Error(message.error)); else entry.resolve(message.result);
    } else if (message?.type === "pigts:detection") {
        const event = message.event;
        if(event.bootId !== streamBoot) { streamBoot=event.bootId; streamSequence=0; pitchTrace=[]; lastEventId=0; }
        if(event.sequence <= streamSequence) return;
        streamSequence=event.sequence; lastDetection=performance.now();
        renderDetection(event.detection,event.checks,event.events,event.simulated);
        window.dispatchEvent(new CustomEvent("pigts:practice",{detail:{practice:event.practice,bootId:event.bootId,sequence:event.sequence}}));
        window.dispatchEvent(new CustomEvent("pigts:setup",{detail:{setup:event.setup,notice:event.setupNotice,version:event.setupVersion,bootId:event.bootId}}));
    } else if (message?.type === "pigts:nav") {
        const action = message.message.select ? "activate" : message.message.delta < 0 ? "prev" : "next";
        const controls = [...document.querySelectorAll("button,input,select,summary,[data-gts-note]")].filter(element => !element.disabled && element.getClientRects().length);
        if (action === "activate") {
            if (document.activeElement?.tagName === "SELECT") {
                if(editingSelect) { editingSelect.removeAttribute("data-editing"); editingSelect=null; }
                else { editingSelect=document.activeElement; editingSelect.setAttribute("data-editing","1"); }
            } else if(typeof document.activeElement?.click === "function") document.activeElement.click();
            else document.activeElement?.dispatchEvent(new MouseEvent("click",{bubbles:true}));
            return;
        }
        const direction = ["prev","up","left"].includes(action) ? -1 : 1;
        if(editingSelect && document.activeElement === editingSelect) {
            editingSelect.selectedIndex = (editingSelect.selectedIndex + direction + editingSelect.options.length) % editingSelect.options.length;
            editingSelect.dispatchEvent(new Event("change",{bubbles:true})); return;
        }
        const current = controls.indexOf(document.activeElement);
        const start = current < 0 ? (direction > 0 ? -1 : controls.length) : current;
        const next = controls[(start + direction + controls.length) % controls.length];
        next?.focus(); next?.scrollIntoView({block:"nearest"});
    } else if (message?.type === "pigts:host") {
        // Read-only host observations; the engine remains the timing authority.
        document.documentElement.dataset.hostConnected = String(message.connected === true);
        onScreenKeyboard = message.onScreenKeyboard === true;
        hostSettings = message.tuning || {};
        $("name").readOnly = onScreenKeyboard;
        for(const input of document.querySelectorAll('input[type="number"]')) input.readOnly=onScreenKeyboard;
    }
});
function render(value) {
    state = value;
    const audio = value.audio;
    detectorConfig=value.detectorConfig || {};
    if(!$("detector-settings").contains(document.activeElement)) fillSettings(detectorConfig);
    if(performance.now()-lastDetection > 500 || standalone) renderDetection(value.detection || {},value.checks || {},value.events || [],audio.source === "simulated");
    const diagnostics=value.diagnostics || {};
    $("native-status").textContent=diagnostics.nativeAvailable ? "Native detector ready" : "Native detector unavailable";
    const compute=diagnostics.analysisMs, pipeline=diagnostics.callbackToAnalysisMs;
    $("latency-status").textContent=diagnostics.nativeAvailable ? `Window ${(diagnostics.windowMs || 0).toFixed(1)} ms · analysis p95 ${compute ? compute.p95.toFixed(2) : "—"} ms · callback-to-analysis p95 ${pipeline ? pipeline.p95.toFixed(1) : "—"} ms. Browser/physical I/O latency is not included.` : diagnostics.error || "Build the detector on the Pi to enable calibration and checks.";
    $("recent-checks").textContent=(value.recentChecks || []).slice().reverse().map(check => `${check.kind}: ${check.duration}s · ${check.completed ? "completed" : check.reason} · ${check.attacks} attacks`).join("\n") || "No saved live-input checks yet";
    wave = audio.wave || [];
    $("connection").textContent = audio.source === "simulated" ? "SIMULATED INPUT" : "SERVICE CONNECTED";
    $("source").textContent = audio.source;
    $("simulate").checked = audio.source === "simulated";
    $("level").style.width = Math.min(100, audio.peak * 100) + "%";
    $("rate").textContent = audio.sampleRate ? `${(audio.sampleRate/1000).toFixed(1)} kHz · ${audio.bpm.toFixed(0)} BPM` : "Waiting for engine audio";
    $("blocks").textContent = `${audio.blocks} blocks`;
    $("health").textContent = audio.source === "simulated" ? "Simulator active" : audio.receiving ? "Guitar connection active" : "Service ready · waiting for audio";
    $("diagnostics").textContent = `${audio.discontinuities} stream gaps · ${value.packs.length} content pack(s) · no added monitoring buffers`;
    $("packs").textContent = value.packs.map(pack => `${pack.name} (${pack.exercises} exercises)`).join(" · ") || "No content packs installed";
    const profiles = $("profiles");
    const signature = JSON.stringify(value.profiles.map(profile => [profile.id,profile.name]));
    if (profiles.dataset.signature !== signature) {
        profiles.replaceChildren();
        if (!value.profiles.length) profiles.add(new Option("Create your first player", ""));
        for (const profile of value.profiles) profiles.add(new Option(profile.name,profile.id));
        profiles.dataset.signature = signature;
    }
    profiles.value = value.activeProfile;
    const active = value.profiles.find(profile => profile.id === value.activeProfile);
    $("hand").disabled = $("goal").disabled = !active;
    if (active) { $("hand").value = active.settings.handedness; $("goal").value = active.settings.goal; }
    window.dispatchEvent(new CustomEvent("pigts:state",{detail:value}));
}
async function perform(command, payload) {
    const id = ++issued, mutation = command !== "state";
    if(mutation) mutations++;
    try {
        const value = await request(command,payload);
        if(id >= applied && (mutation || !mutations)) { applied=id; render(value); $("message").textContent = ""; }
        return true;
    } catch(error) {
        if(id >= applied) { $("message").textContent = error.message; if(command === "state") $("connection").textContent = "CONNECTION LOST"; }
        return false;
    } finally { if(mutation) mutations--; }
}
$("create").addEventListener("submit", async event => {
    event.preventDefault(); const button = event.currentTarget.querySelector("button"); button.disabled = true;
    try { if(await perform("profile/create",{name:$("name").value})) $("name").value = ""; } finally { button.disabled = false; }
});
$("profiles").addEventListener("change", () => perform("profile/select",{id:$("profiles").value}));
$("name").addEventListener("click", async () => {
    if (!onScreenKeyboard || keyboardPending || standalone) return;
    keyboardPending = true;
    try { const result = await request("keyboard",{label:"Pi-GTS player name",value:$("name").value}); if(result.value !== null) $("name").value = result.value.slice(0,64); }
    catch(error) { $("message").textContent = error.message; }
    finally { keyboardPending = false; }
});
for (const id of ["hand","goal"]) $(id).addEventListener("change", () => perform("profile/update",{id:state.activeProfile, settings:{handedness:$("hand").value,goal:$("goal").value}}));
$("simulate").addEventListener("change", () => perform("simulate",{enabled:$("simulate").checked}));
$("retry").addEventListener("click", () => perform("state"));
$("import-pack").addEventListener("click", () => $("pack-file").click());
$("pack-file").addEventListener("change", async event => {
    const file=event.target.files?.[0]; event.target.value=""; if(!file) return;
    try { if(file.size > 512*1024) throw Error("Choose an exercise pack smaller than 512 KiB."); await perform("pack/install",{pack:JSON.parse(await file.text())}); }
    catch(error) { $("message").textContent=error.message; }
});
const canvas = $("wave"), context = canvas.getContext("2d");
function draw() {
    if (stopped) return;
    if (!canvas.getClientRects().length) { requestAnimationFrame(draw); return; }
    const width = Math.max(1, Math.round(canvas.clientWidth * Math.min(devicePixelRatio || 1,2)));
    const height = Math.max(1, Math.round(canvas.clientHeight * Math.min(devicePixelRatio || 1,2)));
    if(canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    context.clearRect(0,0,width,height); context.strokeStyle="#293a4c"; context.lineWidth=1;
    context.beginPath(); context.moveTo(0,height/2); context.lineTo(width,height/2); context.stroke();
    if(wave.length) { context.strokeStyle="#66e5c3"; context.lineWidth=2; context.beginPath();
        wave.forEach((sample,index) => { const x=index/Math.max(1,wave.length-1)*width, y=height/2-Math.max(-1,Math.min(1,sample))*height*.45; if(index) context.lineTo(x,y); else context.moveTo(x,y); }); context.stroke(); }
    requestAnimationFrame(draw);
}
async function poll() {
    if(!polling && !mutations && !document.hidden) { polling=true; try { await perform("state"); } finally { polling=false; } }
}
const interval = setInterval(poll,standalone ? 40 : 1000);
window.addEventListener("pagehide",() => { stopped=true; if(referenceAudio) referenceAudio.close(); clearInterval(interval); for(const entry of pending.values()) { clearTimeout(entry.timeout); entry.reject(Error("Pi-GTS closed")); } pending.clear(); });
draw(); poll();
if(!standalone) request("host/info").then(value => { hostInfo=value; }).catch(() => {});

function fillSettings(config) {
    for(const [id,key] of [["reference","reference"],["minimum","minimum"],["gate","gate"],["confidence-setting","confidence"],["onset-ratio","onsetRatio"],["timing-offset","timingOffsetMs"]]) {
        if(config[key] !== undefined) $(id).value=config[key];
    }
    $("detector-mode").value=config.mode || "pitch";
    $("expected-chord").value=(config.expectedChord || []).join(",");
}
function renderDetection(detection, checks, events, simulated) {
    currentChecks=checks || {};
    const valid=detection.valid === true;
    $("detected-note").textContent=valid ? detection.note : "—";
    $("frequency").textContent=valid ? `${detection.frequency.toFixed(2)} Hz · ${detection.cents >= 0 ? "+" : ""}${detection.cents.toFixed(1)}¢` : "Waiting for a clear note";
    $("confidence").textContent=`Confidence ${Math.round((detection.confidence || 0)*100)}%${simulated ? " · SIMULATED" : ""}`;
    const active=currentChecks.active;
    const base=active ? active.targetMidi + (active.kind === "bend" ? active.targetCents/100 : 0) : Number($("check-note").value);
    const deviation=valid ? (detection.midiFloat-base)*100 : 0;
    $("pitch-pointer").style.left=`${50+Math.max(-50,Math.min(50,deviation/4))}%`;
    $("pitch-pointer").style.opacity=valid ? "1" : ".2";
    pitchTrace.push({at:performance.now(),cents:deviation,valid}); pitchTrace=pitchTrace.filter(point => performance.now()-point.at < 4000).slice(-300);
    const fresh=(events || []).filter(event => event.id > lastEventId);
    if(fresh.length) lastEventId=Math.max(...fresh.map(event => event.id));
    if(fresh.some(event => event.kind === "attack")) attackUntil=performance.now()+130;
    $("position-hint").textContent=valid ? "Possible positions: " + (detection.positions || []).map(position => `S${position.string}/F${position.fret}`).join(" · ") : "Positions are inferred from tuning; physical string is not verified";
    $("detection-status").textContent=detection.clipped ? "INPUT CLIPPING · reduce interface gain" : `Window ${(detection.windowMs || 0).toFixed(1)} ms · ${detection.onsetCount || 0} attacks`;
    const chord=detection.chord;
    $("chord-result").textContent=detectorConfig.mode === "chord" && chord ? `Experimental expected chord: ${chord.match ? "pitch-class match" : "not confirmed"} · ${chord.present}/${chord.required} pitch classes · ${Math.round(chord.coverage*100)}% spectral coverage. Harmonics can cause false matches; voicing/string cleanliness is not verified.` : "Pitch tracking follows bends, slides and vibrato; finger choice and picking direction are not verified.";
    $("check-progress").value=active ? Math.min(1,active.elapsed/active.duration) : currentChecks.result?.completed ? 1 : 0;
    $("check-status").textContent=active ? `${active.kind} · ${active.elapsed.toFixed(1)} / ${active.duration}s · ${active.attacks} attacks${active.simulated ? " · SIMULATED" : ""}` : "Ready";
    $("check-start").disabled=!!active;
    const result=currentChecks.result;
    if(result) {
        $("check-result").textContent=`${result.completed ? "Check complete" : result.reason} · ${result.attacks} attacks · ${result.releases} releases · target ${result.inTargetPercent}%` + (result.pitchSpreadCents !== null ? ` · pitch spread ${result.pitchSpreadCents}¢` : "") + (result.timingBiasMs !== null ? ` · timing bias ${result.timingBiasMs} ms, spread ${result.timingSpreadMs ?? "—"} ms` : "") + (result.simulated ? " · preview only, not saved" : "");
        if(["openStrings","sustain","stop","match","bend"].includes(result.kind)) $("check-result").textContent+=` · confident pitch coverage ${result.confidentInputPercent}%`;
        if(result.kind === "openStrings") $("check-result").textContent+=` · ${result.matchedOpenPitches}/${result.openPitchTargets} open pitches matched`;
        if(result.kind === "dynamics") $("check-result").textContent+=` · active level range ${result.levelRangeDb ?? "—"} dB`;
        if(result.kind === "repeated") $("check-result").textContent+=` · ${result.attacksPerMinute} attacks/min`;
        if(result.kind === "stop") $("check-result").textContent+=` · ${result.silencePercent}% silence`;
        if(result.clippedPercent > 0) $("check-result").textContent+=` · clipping ${result.clippedPercent}%`;
        if(result.id !== lastResultId) { lastResultId=result.id; if(result.completed) $("check-status").textContent="Check complete"; }
    }
    $("timing-apply").disabled=!(result?.kind === "timing" && result.completed && !result.simulated && result.suggestedOffsetMs !== null && Math.abs(result.suggestedOffsetMs) <= 250);
    const noise=currentChecks.noiseResult;
    $("noise-start").disabled=!!currentChecks.noiseRunning;
    $("noise-apply").disabled=!(noise?.ok);
    $("noise-status").textContent=currentChecks.noiseRunning ? "Measuring two seconds of muted input…" : noise ? `${noise.message}${noise.suggestedGate ? ` · suggested threshold ${noise.suggestedGate.toFixed(5)}` : ""}` : "Mute strings and measure the noise floor. Saved settings never change output gain.";
    window.dispatchEvent(new CustomEvent("pigts:live",{detail:{detection,checks,events,simulated}}));
}
const instructions={openStrings:"Play each open-string pitch individually. Positions are inferred, not physically verified.",sustain:"Hold the target note steadily for the check. Watch pitch spread and time in target.",repeated:"Pick the same note repeatedly, letting each attack ring clearly. Each attack is counted separately.",stop:"Play the target note, stop it cleanly, and leave silence. Repeat to check attack and release tracking.",dynamics:"Play softly, then medium, then loudly. Keep interface gain fixed and avoid clipping.",match:"Hear the target note, then match its pitch. Reference playback is local to this browser.",bend:"Start on the target MIDI note, bend by the requested cents, and hold the target. The trace shows intonation.",timing:"Start the Pi-MFX click and play one attack per beat. At least eight attacks are needed for a timing suggestion."};
$("check-kind").addEventListener("change",() => { $("check-instructions").textContent=instructions[$("check-kind").value]; });
$("detector-settings").addEventListener("submit",event => {
    event.preventDefault();
    const patch={mode:$("detector-mode").value,reference:Number($("reference").value),minimum:Number($("minimum").value),gate:Number($("gate").value),confidence:Number($("confidence-setting").value),onsetRatio:Number($("onset-ratio").value),timingOffsetMs:Number($("timing-offset").value),expectedChord:$("expected-chord").value ? $("expected-chord").value.split(",").map(Number) : []};
    perform("detection/config",patch);
});
$("noise-start").addEventListener("click",() => perform("calibration/start"));
$("noise-cancel").addEventListener("click",() => perform("calibration/cancel"));
$("noise-apply").addEventListener("click",() => perform("detection/config",{gate:currentChecks.noiseResult.suggestedGate}));
$("timing-apply").addEventListener("click",() => perform("detection/config",{timingOffsetMs:currentChecks.result.suggestedOffsetMs}));
$("check-start").addEventListener("click",() => perform("check/start",{kind:$("check-kind").value,targetMidi:Number($("check-note").value),targetCents:Number($("check-cents").value),duration:Number($("check-duration").value)}));
$("check-stop").addEventListener("click",() => perform("check/stop"));
async function hostClick(enabled) {
    if(standalone) { $("message").textContent="The Pi-MFX click is available when launched from Pi-MFX."; return; }
    try { await request("host/click",{enabled,bpm:Number($("click-bpm").value)}); $("message").textContent=enabled ? "Pi-MFX click started. This changes the shared transport tempo." : "Pi-MFX click disabled."; }
    catch(error) { $("message").textContent=error.message; }
}
$("click-start").addEventListener("click",() => hostClick(true));
$("click-stop").addEventListener("click",() => hostClick(false));
function noteMidi(note) {
    const match=/^([A-G])([#b]?)(-?\d+)$/.exec(note);
    if(!match) throw Error("Invalid tuning note");
    return (Number(match[3])+1)*12+({C:0,D:2,E:4,F:5,G:7,A:9,B:11})[match[1]]+(match[2] === "#" ? 1 : match[2] === "b" ? -1 : 0);
}
async function readHostTuning() {
    if(standalone) throw Error("Open Pi-GTS from Pi-MFX to use its tuner setting, or choose Standard tuning here.");
    hostInfo=hostInfo || await request("host/info");
    const instrument=hostInfo.tunings.find(item => item.id === (hostSettings.instrument || "guitar6"));
    const preset=[...(instrument?.presets || []),...(hostSettings.customTunings || []).filter(item => item.instrument === instrument?.id)].find(item => item.id === (hostSettings.tuning || "standard"));
    if(!preset) throw Error("Choose your tuning here, or select one in Pi-MFX's tuner first.");
    const capo=instrument.family === "guitar" ? Number(hostSettings.capo || 0) : 0;
    const tuning=preset.courses.flat().map(note => noteMidi(note)+capo);
    const reference=Number(hostSettings.referencePitch || 440);
    const minimum=Math.max(20,Math.min(200,reference*2**((Math.min(...tuning)-69)/12)*0.9));
    return {tuning,reference,minimum,label:`${instrument.label} · ${preset.label}${capo ? ` · capo ${capo}` : ""}`,
        courses:preset.courses.map(course => course.map(noteMidi)),capo,instrumentLabel:instrument.label,tuningLabel:preset.label};
}
$("use-host-tuning").addEventListener("click",async () => {
    try { const {label,...patch}=await readHostTuning(); await perform("detection/config",patch); }
    catch(error) { $("message").textContent=error.message; }
});
$("sim-update").addEventListener("click",() => perform("simulate",{enabled:true,midi:Number($("check-note").value),bpm:Number($("click-bpm").value),pattern:$("sim-pattern").value}));
let referenceAudio=null;
$("reference-play").addEventListener("click",async () => {
    try {
        referenceAudio=referenceAudio || new (window.AudioContext || window.webkitAudioContext)();
        await referenceAudio.resume();
        const oscillator=referenceAudio.createOscillator(),gain=referenceAudio.createGain(),now=referenceAudio.currentTime;
        oscillator.frequency.value=(detectorConfig.reference || 440)*2**((Number($("check-note").value)-69)/12);
        gain.gain.setValueAtTime(0,now); gain.gain.linearRampToValueAtTime(0.08,now+0.02); gain.gain.setValueAtTime(0.08,now+0.65); gain.gain.linearRampToValueAtTime(0,now+0.8);
        oscillator.connect(gain); gain.connect(referenceAudio.destination); oscillator.start(now); oscillator.stop(now+0.81);
        oscillator.onended=() => { oscillator.disconnect(); gain.disconnect(); };
    } catch(error) { $("message").textContent=error.message; }
});
document.addEventListener("click",async event => {
    const input=event.target;
    if(!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) || input.disabled || input.id==="rhythm-bpm" || !input.matches('input[type="number"],#coach-recording,#coach-note'))return;
    if(!onScreenKeyboard || keyboardPending || standalone)return;
    keyboardPending=true;
    try{const value=await request("keyboard",{label:input.closest("label")?.textContent||"Value",value:input.value,...(input.type==="number"?{layout:"numeric"}:{})});if(value.value!==null){input.value=String(value.value).slice(0,input.maxLength>0?input.maxLength:100);input.dispatchEvent(new Event("change",{bubbles:true}));}}
    catch(error){$("message").textContent=error.message;}finally{keyboardPending=false;}
});

const pitchCanvas=$("pitch-history"),pitchContext=pitchCanvas.getContext("2d");
function drawPitch() {
    if(stopped) return;
    if(!pitchCanvas.getClientRects().length) { requestAnimationFrame(drawPitch); return; }
    const width=Math.max(1,pitchCanvas.clientWidth*Math.min(devicePixelRatio || 1,2)),height=Math.max(1,pitchCanvas.clientHeight*Math.min(devicePixelRatio || 1,2));
    if(pitchCanvas.width !== Math.round(width) || pitchCanvas.height !== Math.round(height)) { pitchCanvas.width=Math.round(width); pitchCanvas.height=Math.round(height); }
    pitchContext.clearRect(0,0,width,height); pitchContext.strokeStyle="#293a4c"; pitchContext.beginPath(); pitchContext.moveTo(0,height/2); pitchContext.lineTo(width,height/2); pitchContext.stroke();
    pitchContext.strokeStyle="#66e5c3"; pitchContext.lineWidth=2; pitchContext.beginPath(); let connected=false;
    for(const point of pitchTrace) { if(!point.valid) { connected=false; continue; } const x=width*(1-(performance.now()-point.at)/4000),y=height/2-Math.max(-200,Math.min(200,point.cents))*height/450; if(connected) pitchContext.lineTo(x,y); else pitchContext.moveTo(x,y); connected=true; } pitchContext.stroke();
    $("attack-indicator").classList.toggle("hit",performance.now()<attackUntil);
    requestAnimationFrame(drawPitch);
}
drawPitch();

window.pigtsSetupBridge={
    getState:() => state,
    onScreenKeyboard:() => onScreenKeyboard,
    standalone,
    readHostTuning,
    noteMidi,
    async getTunings() {
        if(standalone) return [];
        hostInfo=hostInfo || await request("host/info");
        return hostInfo.tunings || [];
    },
    async call(command,payload={}) {
        const result=await request(command,payload);
        if(result && Array.isArray(result.profiles)) render(result);
        return result;
    },
    hearTarget(note) { $("check-note").value=note; $("reference-play").click(); }
};
