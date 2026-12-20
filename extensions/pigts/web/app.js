/* Independent UI: communicates only through the versioned host bridge. */
"use strict";
const $ = (id) => document.getElementById(id);
const pending = new Map();
let sequence = 0, state = null, polling = false, stopped = false, wave = [];
let onScreenKeyboard = false, keyboardPending = false;
let editingSelect = null;
let issued = 0, applied = 0, mutations = 0;
let detectorConfig = {}, currentChecks = {}, lastDetection = 0, streamBoot = "", streamSequence = 0, lastEventId = 0;
let hostSettings = {}, hostInfo = null, pitchTrace = [], attackUntil = 0, lastResultId = "", appearanceSignature="";
const standalone = window.parent === window;
const origin = window.location.origin;
const requestQueue=[];
let requestsInFlight=0;
function request(command,payload={}) {
    // The host keyboard waits for a person; keep service controls responsive.
    if(command==="keyboard")return stopped?Promise.reject(Error("Pi-GTS is closed.")):sendRequest(command,payload);
    const cleanup=["practice/stop","backup/cancel","repertoire/import/cancel"].includes(command);
    if(state&&command!=="state"&&command!=="keyboard"&&!command.startsWith("host/")&&!command.startsWith("profile/")&&!cleanup)payload={...payload,expectedProfile:state.activeProfile,expectedGuitar:state.activeGuitar};
    return new Promise((resolve,reject)=>{
        if(stopped){reject(Error("Pi-GTS is closed."));return;}
        if(requestQueue.length>=64){reject(Error("Pi-GTS is busy. Wait for the current operation to finish."));return;}
        requestQueue.push({command,payload,resolve,reject});drainRequests();
    });
}
function drainRequests(){
    while(!stopped&&requestsInFlight<1&&requestQueue.length){
        const job=requestQueue.shift();requestsInFlight++;
        sendRequest(job.command,job.payload).then(job.resolve,job.reject).finally(()=>{requestsInFlight--;drainRequests();});
    }
}
function sendRequest(command, payload = {}) {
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
        window.dispatchEvent(new CustomEvent("pigts:instrument",{detail:event.instrumentCalibration||null}));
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
    if(state?.bootId===value.bootId&&Number(value.snapshotSequence||0)<Number(state.snapshotSequence||0))return false;
    state = value;
    renderAppearance();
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
    if(value.inputCheckSaveError)$("message").textContent=value.inputCheckSaveError;
    window.dispatchEvent(new CustomEvent("pigts:state",{detail:value}));
    return true;
}
async function perform(command, payload) {
    const id = ++issued, mutation = command !== "state";
    if(mutation) mutations++;
    try {
        const value = await request(command,payload);
        if(id >= applied && (mutation || !mutations)) { applied=id; if(render(value)!==false)$("message").textContent=value.inputCheckSaveError||value.practiceSaveError||""; }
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
window.addEventListener("pagehide",() => { stopped=true; if(referenceAudio) referenceAudio.close(); clearInterval(interval); for(const entry of pending.values()) { clearTimeout(entry.timeout); entry.reject(Error("Pi-GTS closed")); } pending.clear(); for(const job of requestQueue.splice(0))job.reject(Error("Pi-GTS closed")); });
draw(); poll();
if(!standalone) request("host/info").then(value => { hostInfo=value;renderAppearance(); }).catch(() => {$("gts-theme-status").textContent="Theme catalog unavailable. Reopen Pi-GTS after updating Pi-MFX.";});


const noteColourFields=[["gts-root-colour","rootNoteColor","root","#ffffff"],["gts-scale-colour","scaleNoteColor","scale","#70bfff"],["gts-other-colour","otherNoteColor","other","#263544"],["gts-target-colour","targetNoteColor","target","#ffdf38"],["gts-detected-colour","detectedNoteColor","detected","#ff62ce"]];
function noteInk(hex){const values=hex.slice(1).match(/../g).map(v=>parseInt(v,16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4),l=values[0]*.2126+values[1]*.7152+values[2]*.0722;return (l+.05)/.05>=1.05/(l+.05)?"#000000":"#ffffff";}
function previewNoteColours(){
    for(const[id,key,role,fallback]of noteColourFields){const colour=/^#[a-f0-9]{6}$/i.test($(id).value)?$(id).value:fallback;document.documentElement.style.setProperty("--gts-note-"+role,colour);const chip=document.querySelector(`[data-note-role="${role}"]`);chip.style.backgroundColor=["target","detected"].includes(role)?"#142633":colour;chip.style.color=["target","detected"].includes(role)?"#ffffff":noteInk(colour);chip.style.borderColor=colour;}
    $("gts-fret-preview").style.fontSize=($("gts-fret-size").value||18)+"px";window.dispatchEvent(new CustomEvent("pigts:appearance"));
}
function renderAppearance(){
    const themes=hostInfo?.themes||[],id=state?.appearance?.theme||"",signature=JSON.stringify([themes,state?.appearance]);
    if(signature===appearanceSignature)return;appearanceSignature=signature;
    const select=$("gts-theme"),theme=themes.find(t=>t.id===id);
    select.replaceChildren(new Option("Pi-GTS original",""),...themes.map(t=>new Option(t.id,t.id)));
    if(id&&!theme)select.add(new Option(`${id} · unavailable`,id));select.value=id;
    select.disabled=standalone||!themes.length;
    $("gts-theme-status").textContent=standalone?"Pi-MFX themes are available when opened from the Pi-MFX menu.":id&&!theme?"This theme is unavailable. Original colours are shown; choose another theme or restore it in Pi-MFX.":"";
    const root=document.documentElement,prefs=state?.appearance||{};
    $("gts-opacity").value=prefs.overlayOpacity||32;$("gts-opacity-value").value=`${prefs.overlayOpacity||32}%`;
    for(const[id,key,role,fallback]of noteColourFields)$(id).value=prefs[key]||fallback;$("gts-fret-size").value=prefs.fretNumberSize||18;previewNoteColours();
    $("gts-preview-instrument").value=prefs.previewInstrument||"acoustic";$("gts-preview-volume").value=prefs.previewVolume??65;$("gts-preview-volume-value").value=`${prefs.previewVolume??65}%`;$("gts-preview-sustain").value=prefs.previewSustainMs||1800;
    $("gts-note-size").value=prefs.noteSize||16;$("gts-density").value=prefs.density||"guided";
    $("gts-contrast").checked=!!prefs.contrast;$("gts-colourblind").checked=!!prefs.colourBlind;$("gts-motion").checked=!!prefs.reducedMotion;$("gts-focus-start").checked=prefs.focusOnStart!==false;
    root.style.setProperty("--gts-overlay-opacity",String((prefs.overlayOpacity||32)/100));
    root.dataset.gtsContrast=String(!!prefs.contrast);root.dataset.gtsReduced=String(!!prefs.reducedMotion);root.dataset.gtsDensity=prefs.density||"guided";
    window.dispatchEvent(new CustomEvent("pigts:appearance",{detail:prefs}));
    if(!theme){delete root.dataset.gtsThemed;root.style.removeProperty("color-scheme");return;}
    const c=theme.colors||{};
    for(const[key,value]of Object.entries({background:c.background,panel:c.panel,panelAlt:c.panelAlt,text:c.text,muted:c.muted,border:c.border,accent:c.selected,buttonBg:c.selectedSurface,onAccent:c.selectedText,navigation:c.navigation,navText:c.navigationText})){
        if(typeof value==="string"&&CSS.supports("color",value))root.style.setProperty("--gts-"+key,value);
    }
    const bg=typeof c.background==="string"?c.background.match(/^#([a-f0-9]{6})$/i):null;
    root.style.colorScheme=bg&&[0,2,4].map(i=>parseInt(bg[1].slice(i,i+2),16)).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0)>150?"light":"dark";
    root.dataset.gtsThemed="true";
}
$("gts-theme").addEventListener("change",async()=>{
    const select=$("gts-theme");select.disabled=true;
    try{await window.pigtsSetupBridge.call("appearance/settings",{theme:select.value});}
    catch(error){appearanceSignature="";renderAppearance();$("gts-theme-status").textContent=error.message;}
    finally{select.disabled=standalone||!hostInfo?.themes?.length;}
});

for(const[id,key]of [["gts-opacity","overlayOpacity"],["gts-note-size","noteSize"],["gts-density","density"],["gts-contrast","contrast"],["gts-colourblind","colourBlind"],["gts-motion","reducedMotion"],["gts-focus-start","focusOnStart"],["gts-fret-size","fretNumberSize"],["gts-preview-instrument","previewInstrument"],["gts-preview-volume","previewVolume"],["gts-preview-sustain","previewSustainMs"],...noteColourFields.map(([id,key])=>[id,key])]){
    $(id).addEventListener("change",async()=>{const el=$(id);el.disabled=true;try{await window.pigtsSetupBridge.call("appearance/settings",{[key]:el.type==="checkbox"?el.checked:el.type==="range"||key==="noteSize"||key==="fretNumberSize"||key==="previewSustainMs"?Number(el.value):el.value});}catch(e){appearanceSignature="";renderAppearance();$("gts-theme-status").textContent=e.message;}finally{el.disabled=false;}});
}
for(const[id]of noteColourFields)$(id).addEventListener("input",previewNoteColours);
$("gts-reset-note-colours").addEventListener("click",async()=>{const b=$("gts-reset-note-colours");b.disabled=true;try{await window.pigtsSetupBridge.call("appearance/settings",{...Object.fromEntries(noteColourFields.map(([,key,,fallback])=>[key,fallback])),fretNumberSize:18});}catch(e){$("gts-theme-status").textContent=e.message;}finally{b.disabled=false;}});
$("gts-preview-volume").addEventListener("input",()=>{$("gts-preview-volume-value").value=$("gts-preview-volume").value+"%";});
$("gts-preview-play").addEventListener("click",async()=>{try{referenceAudio=referenceAudio||new(window.AudioContext||window.webkitAudioContext)();await referenceAudio.resume();window.pigtsGuitarVoice.play(referenceAudio,64,referenceAudio.currentTime+.02,undefined,{...(state?.appearance||{}),previewInstrument:$("gts-preview-instrument").value,previewVolume:Number($("gts-preview-volume").value),previewSustainMs:Number($("gts-preview-sustain").value)},state?.detectorConfig?.reference||440);}catch(e){$("gts-theme-status").textContent=e.message;}});
$("gts-opacity").addEventListener("input",()=>{const value=Number($("gts-opacity").value);$("gts-opacity-value").value=`${value}%`;document.documentElement.style.setProperty("--gts-overlay-opacity",String(value/100));window.dispatchEvent(new CustomEvent("pigts:appearance"));});

function fillSettings(config) {
    for(const [id,key] of [["reference","reference"],["minimum","minimum"],["gate","gate"],["confidence-setting","confidence"],["onset-ratio","onsetRatio"],["timing-offset","timingOffsetMs"]]) {
        if(config[key] !== undefined) $(id).value=config[key];
    }
    $("detector-mode").value=config.mode || "pitch";
    $("expected-chord").value=(config.expectedChord || []).join(",");
}
window.pigtsChordText=identity=>{
    const tones=(identity?.pitchClasses||[]).map(pc=>["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"][pc]).join(" · ");
    if(identity?.status==="identified")return `Heard ${identity.name} · ${tones} · string positions are suggested`;
    if(identity?.status==="ambiguous"&&identity?.stable)return `Possible chords: ${identity.alternatives.map(c=>c.name).join(" / ")} · these notes have multiple valid names`;
    if(identity?.status==="candidate"||identity?.status==="ambiguous")return "Listening for a stable chord · let it ring";
    return `${tones?"Possible tones: "+tones+" · ":""}Chord unclear · ${identity?.reason||"strum cleanly and let it ring"}`;
};
window.pigtsChordCheckText=check=>{
    const names=["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"];
    if(check?.status==="match")return "TARGET MATCHES · hold briefly";
    if(check?.status==="different")return "NOT MATCHED YET · "+[
        check.missing?.length?"need "+check.missing.map(pc=>names[pc]).join(" / "):"",
        check.extra?.length?"other tones "+check.extra.map(pc=>names[pc]).join(" / "):""
    ].filter(Boolean).join(" · ");
    return "LISTENING FOR TARGET · strum the displayed chord and let it ring";
};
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
    $("chord-result").textContent=["chord","training"].includes(detectorConfig.mode) ? "Experimental · "+window.pigtsChordText(chord?.identification) : "Pitch tracking follows bends, slides and vibrato; finger choice and picking direction are not verified.";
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
        window.pigtsGuitarVoice.play(referenceAudio,Number($("check-note").value),referenceAudio.currentTime+.02,.7,state?.appearance||{},detectorConfig.reference||440);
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
        if(result && Array.isArray(result.profiles)&&render(result)===false)return {...state,...(result.route?{route:result.route}:{})};
        return result;
    },
    hearTarget(note) { $("check-note").value=note; $("reference-play").click(); }
};
