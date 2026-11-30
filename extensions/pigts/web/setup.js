/* Optional beginner-facing setup. The service owns temporary calibration state. */
(() => {
    "use strict";
    const bridge=window.pigtsSetupBridge;
    const el=id => document.getElementById(id);
    let snapshot=bridge.getState(), session=null, sessionId="", open=false, busy=false;
    let clickOn=false, clickStopping=false, stopFailed=false, timingArmed=false, previousStage="", notice="";
    let presets=new Map(), profilesSignature="", choosingPlayer=false;
    const actionIds=["setup-quiet","setup-next","setup-retry","setup-example","setup-time","setup-time-ready","setup-skip-time","setup-remeasure"];
    const stageInfo={
        welcome:[0,"Welcome — we'll do this together","Plug your guitar into the input you normally use for Pi-MFX. Choose your player and tuning below. We'll listen to your guitar without changing your sound."],
        ready:[1,"First, make the strings quiet","Rest your picking hand across all the strings so they stop ringing. Stay quiet while we listen for two seconds. This helps Pi-GTS ignore background noise."],
        noise:[1,"Keep the strings quiet","Keep your hand resting on the strings. We're measuring the quiet input automatically."],
        "noise-result":[1,"Quiet input checked","Next, we'll check that your guitar is easy to hear above the background."],
        levels:[2,"Play as you normally would","Play a few notes or strum a few chords at your usual volume for four seconds. You don't need to play anything specific."],
        "levels-result":[2,"Playing volume checked","Pi-GTS listens to a separate copy of your guitar signal. Your tone, effects and output volume stay the same."],
        pitch:[3,"Pluck one open string","Pluck your lowest-pitched string — usually the thickest one — without pressing any fret. Keep the other strings quiet and let the note ring."],
        "pitch-result":[3,"Your note check","We'll check the expected open-string pitch. This doesn't physically identify which string you played."],
        timing:[4,"Play one note with each click","Pick a comfortable note once with each click. Keep going until the bar finishes. We need at least eight clear attacks; don't worry about a perfect performance."],
        "timing-result":[4,"Optional timing check finished","Timing also reflects how early or late you play. You can repeat this check or keep your current timing setting."],
        review:[5,"You're ready to save","Review the connection checks below. Nothing is saved until you choose Save my guitar setup. You can cancel to keep your previous settings."]
    };
    const show=(id,visible) => { el(id).hidden=!visible; };
    const text=(id,value) => { if(el(id).textContent !== value) el(id).textContent=value; };
    async function run(work) {
        if(busy) return;
        busy=true; el("setup-error").textContent=""; render();
        try { await work(); }
        catch(error) { el("setup-error").textContent=error.message; }
        finally { busy=false; render(); }
    }
    let clickStopTask=null, clickError="";
    async function stopClick(forced=false) {
        if(clickStopTask) return clickStopTask;
        if(!clickOn || stopFailed && !forced) return;
        clickStopping=true;
        clickStopTask=(async () => {
            try { await bridge.call("host/setup-click",{enabled:false}); clickOn=false; timingArmed=false; stopFailed=false; clickError=""; }
            catch(error) { stopFailed=true; clickError="Couldn't restore the previous click setting. Use Cancel to retry, or turn the click off in Pi-MFX. " + error.message; el("setup-error").textContent=clickError; }
            finally { clickStopping=false; clickStopTask=null; render(); }
        })();
        return clickStopTask;
    }
    async function action(name) {
        return bridge.call("setup/action",{id:sessionId,action:name});
    }
    function updateProfiles() {
        const profiles=snapshot?.profiles || [];
        const signature=JSON.stringify(profiles.map(profile => [profile.id,profile.name]));
        if(signature !== profilesSignature) {
            const select=el("setup-player"); select.replaceChildren(new Option("Create a new player below",""));
            for(const profile of profiles) select.add(new Option(profile.name,profile.id));
            profilesSignature=signature;
        }
        if(!choosingPlayer) el("setup-player").value=snapshot?.activeProfile || "";
        el("setup-name").readOnly=bridge.onScreenKeyboard();
    }
    function render() {
        if(!snapshot) return;
        updateProfiles();
        show("setup-panel",open);
        document.body.classList.toggle("setup-active",open);
        show("setup-offer",!open);
        const completed=snapshot.profiles?.find(profile => profile.id === snapshot.activeProfile)?.settings?.setup?.completed;
        el("setup-offer-title").textContent=completed ? "Your guitar setup is saved" : snapshot.setupOffer ? "Let's get your guitar ready" : "Guided setup is here whenever you need it";
        el("setup-offer-copy").textContent=completed ? "Run it again if you change guitar, tuning or input. Advanced settings are available below." : "An optional walkthrough checks the connection and chooses sensible detection settings. No technical knowledge needed.";
        el("setup-open").textContent=session ? "Continue guided setup" : completed ? "Run setup again" : "Start guided setup";
        show("setup-dismiss",!!snapshot.setupOffer && !session);
        el("setup-notice").textContent=clickError || notice || snapshot.setupNotice || "";
        if(!open) return;
        let stage=session?.stage || "welcome";
        let [index,title,directions]=stageInfo[stage] || stageInfo.welcome;
        if(stage === "pitch") directions+=` We're listening for ${session.targetName}.`;
        if(stage === "pitch-result" && session.outcome === "good") {
            index=4; title="Your guitar is coming through clearly";
            directions=timingArmed ? "Listen to the Pi-MFX click for a few beats. When you're comfortable with it, choose I'm ready and play one note per click." : "Would you like to check timing too? This optional step briefly starts a slow click through Pi-MFX, then restores your previous click settings. You can skip it and save now.";
        }
        if(stage === "timing-result" && timingArmed) {
            title="Listen to the click, then join in";
            directions="Listen for a few beats. When you're ready, choose I'm ready and pick one comfortable note with each click.";
        }
        text("setup-title",title);
        text("setup-directions",directions);
        [...el("setup-steps").children].forEach((item,i) => { if(i === index) item.setAttribute("aria-current","step"); else item.removeAttribute("aria-current"); });
        show("setup-welcome",stage === "welcome");
        show("setup-review",stage === "review");
        show("setup-string-picture",stage === "pitch" || stage === "pitch-result" && session.outcome !== "good");
        for(const id of actionIds) show(id,false);
        const listening=["noise","levels","pitch","timing"].includes(stage);
        show("setup-progress",listening);
        el("setup-progress").value=stage === "timing" ? Math.min(1,(snapshot.checks?.active?.elapsed || 0)/12) : Math.min(1,(session?.elapsed || 0)/(stage === "noise" ? 2 : stage === "levels" ? 4 : 8));
        text("setup-status",session?.message || "");
        if(stage === "welcome") {
            const available=snapshot.diagnostics?.nativeAvailable && !bridge.standalone;
            const simulated=snapshot.audio?.source === "simulated";
            el("setup-status").textContent=!available ? "This preview can't listen to your guitar yet. Run the current Pi-GTS package on your Pi to complete setup." : simulated ? "You're using simulated input. Switch to your real guitar before setup." : "You can stop at any point. Changes stay temporary until the final Save step.";
            show("setup-live",!!available && simulated);
            el("setup-begin").disabled=busy || !available || simulated;
        } else if(stage === "ready") show("setup-quiet",true);
        else if(["noise-result","levels-result"].includes(stage)) {
            show("setup-retry",true); show("setup-next",session.outcome === "good");
            el("setup-next").textContent=stage === "noise-result" ? "Next — check my playing volume" : "Next — check one open string";
            show("setup-remeasure",stage === "levels-result" && session.outcome !== "good");
        } else if(stage === "pitch-result") {
            if(session.outcome === "good") {
                show("setup-time",!timingArmed); show("setup-time-ready",timingArmed); show("setup-skip-time",true);
            } else { show("setup-retry",true); show("setup-example",true); show("setup-remeasure",true); }
        } else if(stage === "pitch") show("setup-example",true);
        else if(stage === "timing-result") {
            if(timingArmed) { show("setup-time-ready",true); show("setup-skip-time",true); }
            else {
                show("setup-retry",true); show("setup-next",true);
                el("setup-next").textContent="Review and save";
                if(clickOn && !clickStopping && !stopFailed) void stopClick();
            }
        } else if(stage === "timing") show("setup-skip-time",true);
        else if(stage === "review") {
            const list=el("setup-summary"); list.replaceChildren();
            for(const line of [`Tuning: ${session.label}`,"Background noise checked","Your normal playing comes through clearly",`Open-string note ${session.targetName} detected`,session.timingAvailable ? "Optional timing sample available" : "Your current timing setting will be kept"])
                { const item=document.createElement("li"); item.textContent=line; list.append(item); }
            show("setup-timing-choice",session.timingAvailable);
            show("setup-timing-help",session.timingAvailable);
        }
        for(const button of el("setup-panel").querySelectorAll("button")) if(button.id !== "setup-begin") button.disabled=busy || clickStopping;
        if(stage !== previousStage && !busy) {
            previousStage=stage;
            requestAnimationFrame(() => { const primary=[...el("setup-panel").querySelectorAll("button,input,select")].find(item => !item.disabled && item.id !== "setup-cancel" && item.getClientRects().length); (primary || el("setup-panel")).focus({preventScroll:true}); });
        }
    }
    function acceptState(value) {
        snapshot=value;
        acceptSetup(value.setup,value.setupNotice,value.setupVersion,value.bootId);
        render();
    }
    let lastSetupSignature="", setupVersion=-1, setupBoot="";
    function acceptSetup(value,message,version=0,bootId="") {
        if(bootId !== setupBoot) { setupBoot=bootId; setupVersion=-1; lastSetupSignature=""; }
        if(version < setupVersion) return;
        setupVersion=version;
        const previous=sessionId;
        const signature=value ? JSON.stringify([value.id,value.stage,value.outcome,Math.floor(value.elapsed*10),value.message,value.timingAvailable]) : "";
        const changed=signature !== lastSetupSignature || !!message && message !== notice;
        lastSetupSignature=signature;
        session=value || null;
        if(message) notice=message;
        if(session && open && sessionId && session.id !== sessionId) {
            open=false; sessionId=""; previousStage="";
            notice="Another setup was started. Choose Continue guided setup if you'd like to use it here.";
            void stopClick();
        } else if(session && open) sessionId=session.id;
        if(!session && previous) {
            sessionId=""; open=false; previousStage="";
            void stopClick();
        }
        if(changed || previous && !session) render();
    }
    el("setup-open").addEventListener("click",() => {
        open=true; sessionId=session?.id || ""; previousStage=""; notice="";
        el("setup-error").textContent=""; el("setup-apply-timing").checked=false;
        render(); el("setup-panel").scrollIntoView({block:"start"});
    });
    el("setup-dismiss").addEventListener("click",() => run(() => bridge.call("setup/dismiss")));
    el("setup-cancel").addEventListener("click",() => run(async () => {
        if(sessionId) await bridge.call("setup/cancel",{id:sessionId});
        await stopClick(true); open=false; sessionId=""; previousStage="";
    }));
    el("setup-player").addEventListener("change",() => { choosingPlayer=true; });
    el("setup-name").addEventListener("input",() => { if(el("setup-name").value.trim()) { el("setup-player").value=""; choosingPlayer=true; } });
    el("setup-name").addEventListener("click",() => run(async () => {
        if(!bridge.onScreenKeyboard()) return;
        const result=await bridge.call("keyboard",{label:"Your player name",value:el("setup-name").value});
        if(result.value !== null) { el("setup-name").value=result.value.slice(0,64); if(result.value.trim()) { el("setup-player").value=""; choosingPlayer=true; } }
    }));
    el("setup-live").addEventListener("click",() => run(() => bridge.call("simulate",{enabled:false})));
    el("setup-begin").addEventListener("click",() => run(async () => {
        const player=el("setup-player").value,name=el("setup-name").value.trim();
        if(player) { if(player !== snapshot.activeProfile) await bridge.call("profile/select",{id:player}); }
        else { if(!name) throw Error("Enter your player name so we can keep your setup for next time."); await bridge.call("profile/create",{name}); }
        choosingPlayer=false;
        let tuning;
        if(el("setup-tuning").value === "host") tuning=await bridge.readHostTuning();
        else if(el("setup-tuning").value === "standard") tuning={tuning:[40,45,50,55,59,64],reference:440,minimum:55,label:"Standard 6-string · E A D G B E"};
        else tuning=presets.get(el("setup-tuning").value);
        if(!tuning) throw Error("Choose your guitar tuning first.");
        if(el("setup-tuning").value !== "host") {
            const reference=snapshot.detectorConfig?.reference || 440;
            tuning={...tuning,reference,minimum:Math.max(20,Math.min(200,reference*2**((Math.min(...tuning.tuning)-69)/12)*.9))};
        }
        await bridge.call("setup/start",tuning);
    }));
    el("setup-quiet").addEventListener("click",() => run(() => action("noise")));
    el("setup-remeasure").addEventListener("click",() => run(() => action("noise")));
    el("setup-next").addEventListener("click",() => run(async () => {
        if(session.stage === "noise-result") await action("levels");
        else if(session.stage === "levels-result") await action("pitch");
        else { await stopClick(true); await action("review"); }
    }));
    async function armTiming() {
        if(bridge.standalone) throw Error("The optional click check is available when Pi-GTS is opened from Pi-MFX. You can skip it here.");
        await bridge.call("host/setup-click",{enabled:true}); clickOn=true; timingArmed=true; stopFailed=false;
    }
    el("setup-time").addEventListener("click",() => run(armTiming));
    el("setup-time-ready").addEventListener("click",() => run(async () => { await action("timing"); timingArmed=false; }));
    el("setup-skip-time").addEventListener("click",() => run(async () => { await action("review"); await stopClick(true); }));
    el("setup-retry").addEventListener("click",() => run(async () => {
        if(session.stage === "noise-result") await action("noise");
        else if(session.stage === "levels-result") await action("levels");
        else if(session.stage === "pitch-result") await action("pitch");
        else if(session.stage === "timing-result") await armTiming();
    }));
    el("setup-example").addEventListener("click",() => bridge.hearTarget(session.targetMidi));
    el("setup-save").addEventListener("click",() => run(async () => {
        await stopClick(true);
        if(clickOn) throw Error("Restore the previous click setting before saving. Try Cancel or switch the click off in Pi-MFX.");
        await bridge.call("setup/finish",{id:sessionId,applyTiming:el("setup-apply-timing").checked});
        open=false; sessionId="";
    }));
    window.addEventListener("pigts:state",event => acceptState(event.detail));
    window.addEventListener("pigts:setup",event => acceptSetup(event.detail.setup,event.detail.notice,event.detail.version,event.detail.bootId));
    window.addEventListener("pigts:live",event => { if(snapshot) snapshot.checks=event.detail.checks; });
    window.addEventListener("pagehide",() => { if(sessionId) bridge.call("setup/cancel",{id:sessionId}).catch(() => {}); });
    bridge.getTunings().then(instruments => {
        if(bridge.standalone) el("setup-tuning").value="standard";
        for(const instrument of instruments) for(const preset of instrument.presets || []) {
            const key=`${instrument.id}:${preset.id}`,tuning=preset.courses.flat().map(bridge.noteMidi);
            presets.set(key,{tuning,reference:440,minimum:Math.max(20,Math.min(200,440*2**((Math.min(...tuning)-69)/12)*.9)),label:`${instrument.label} · ${preset.label}`});
            el("setup-tuning").add(new Option(`${instrument.label} · ${preset.label}`,key));
        }
    }).catch(() => { el("setup-tuning").value="standard"; });
    if(snapshot) acceptState(snapshot);
})();
