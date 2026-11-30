/* Guitar-controlled scenes. Canvas animation never awards points or advances a target. */
(() => {
    "use strict";
    const bridge=window.pigtsSetupBridge, lab=window.pigtsLabBridge, $=id=>document.getElementById(id);
    const canvas=$("arcade-canvas"), ctx=canvas.getContext("2d"), motion=matchMedia("(prefers-reduced-motion: reduce)");
    const names=["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"];
    const title=midi=>names[((midi%12)+12)%12]+(Math.floor(midi/12)-1);
    const glyphs={noteHunt:"✦",scaleRunner:"≋",intervalJump:"⌁",bendPilot:"◈",memoryTrail:"✧",chordSwitch:"⇄",chordBuilder:"▥",stringHopper:"⋈",vibratoWave:"∿",harmonyBridge:"⌘",arpeggioWeaver:"♧"};
    const subtitles={noteHunt:"CONSTELLATION QUEST",scaleRunner:"NEON HIGHWAY",intervalJump:"SKY ISLANDS",bendPilot:"PRECISION FLIGHT",memoryTrail:"ECHO FOREST",chordSwitch:"HARMONIC GATES",chordBuilder:"TONE TOWERS",stringHopper:"STRING SPRINGS",vibratoWave:"CENTRE & CONTROL",harmonyBridge:"VOICE CONNECTIONS",arpeggioWeaver:"THE STRING LOOM"};
    const harmonyGames=new Set(["chordSwitch","chordBuilder","stringHopper","vibratoWave","harmonyBridge","arpeggioWeaver"]);
    const rhythmGames=new Set(["rhythmDefender","ghostBeat","accentQuest","grooveBuilder"]);
    Object.assign(glyphs,{rhythmDefender:"▰",ghostBeat:"◌",accentQuest:"◆",grooveBuilder:"▤"});
    Object.assign(subtitles,{rhythmDefender:"GUARD THE GRID",ghostBeat:"TRUST YOUR PULSE",accentQuest:"DYNAMICS GATES",grooveBuilder:"BUILD THE BEAT"});
    const listeningGames=new Set(["echoQuest","intervalDetective","missingNoteDetective","chordToneJourney"]);
    Object.assign(glyphs,{echoQuest:"◉",intervalDetective:"⌕",missingNoteDetective:"?",chordToneJourney:"◇"});Object.assign(subtitles,{echoQuest:"HEAR · RETURN",intervalDetective:"SOUND SLEUTH",missingNoteDetective:"COMPLETE THE PHRASE",chordToneJourney:"HARMONIC VOYAGE"});
    const answers=document.createElement("div");answers.className="listening-choices";$("arcade-target").after(answers);let answerKey="";
    const repertoireGames=new Set(["riffHighway","passageChallenge"]);
    Object.assign(glyphs,{riffHighway:"≋",passageChallenge:"♬"});Object.assign(subtitles,{riffHighway:"YOUR MUSIC · LIVE",passageChallenge:"ONE PASSAGE · MANY GATES"});
    const groupOf=game=>listeningGames.has(game)?"listening":repertoireGames.has(game)?"repertoire":rhythmGames.has(game)?"rhythm":harmonyGames.has(game)?"harmony":"core";
    let snapshot=bridge.getState(), options=null, catalog=null, session=null, preview=null, records=null, profile="";
    let busy=false, stopped=false, boot="", sequence=0, generation=0, seed=Math.floor(Math.random()*2147483647);
    let feedback=-1, finished="", hintUntil=0, lastPaint=0, lastUpdate=0, particles=[], audio=null, voices=new Set(), heard="";
    let livePitch=null, disposed=false;
    let islandX=150,islandY=253,wave=[];
    const active=()=>!!session?.active;
    const text=(id,value)=>{ if($(id).textContent!==String(value)) $(id).textContent=String(value); };
    const message=value=>text("arcade-message",value || "");
    const reduced=()=>options?.motion==="reduced" || (options?.motion!=="full" && motion.matches);
    const current=()=>session && session.arcade.game===options?.game ? session : null;
    const fieldIds=["difficulty","bend","quality","motion","sound","verification","rhythmBpm","rhythmAccompaniment"];
    function controls() {
        const locked=!catalog || busy || !!snapshot?.practice?.active || active();
        for(const id of fieldIds) $("arcade-"+id).disabled=locked;
        for(const button of $("arcade-games").children) button.disabled=locked;
        $("arcade-start").disabled=locked || !preview || !lab.getConfig() || (rhythmGames.has(options?.game)&&!window.pigtsRhythmBridge);
        $("arcade-start").hidden=active(); $("arcade-stop").hidden=!active(); $("arcade-hint").hidden=!active();
        $("arcade-stop").disabled=busy; $("arcade-hint").disabled=busy; $("arcade-new").disabled=locked; $("arcade-again").disabled=locked;
        $("arcade-bend-label").hidden=options?.game!=="bendPilot";
        $("arcade-verification-label").hidden=options?.game!=="chordSwitch";
        $("arcade-core").disabled=$("arcade-harmony").disabled=$("arcade-rhythm").disabled=$("arcade-repertoire").disabled=$("arcade-listening").disabled=locked;
        $("arcade-rhythmBpm-label").hidden=$("arcade-rhythmAccompaniment-label").hidden=!rhythmGames.has(options?.game);
        text("arcade-start","Play "+(catalog?.games.find(item=>item.id===options?.game)?.name || "game"));
        text("arcade-hint",options?.game==="memoryTrail" ? "Replay the trail · assisted" : "Show a hint · assisted");
    }
    async function run(work) {
        if(busy) return;
        busy=true; window.dispatchEvent(new CustomEvent("pigts:arcade-busy",{detail:true})); controls(); message("");
        try { await work(); } catch(error) { message(error.message); }
        finally { busy=false; window.dispatchEvent(new CustomEvent("pigts:arcade-busy",{detail:false})); controls(); }
    }
    function fill() {
        if(!options) return;
        for(const id of fieldIds) { if(id==="sound") $("arcade-sound").checked=options.sound; else $("arcade-"+id).value=options[id]; }
        for(const button of $("arcade-games").children) { button.setAttribute("aria-pressed",String(button.dataset.game===options.game));button.hidden=groupOf(button.dataset.game)!==groupOf(options.game); }
        for(const group of ["core","harmony","rhythm","repertoire","listening"])$("arcade-"+group).setAttribute("aria-pressed",String(group===groupOf(options.game)));
        text("arcade-instructions",catalog.games.find(item=>item.id===options.game).instructions);
        $("arcade-stage").dataset.game=options.game;
        $("arcade-games").dataset.group=groupOf(options.game);
        controls(); updateHud();
    }
    async function refreshPreview() {
        if(active()) return;
        const request=++generation;
        try {
            const result=await bridge.call("arcade/preview",{seed});
            if(request!==generation) return;
            preview=result.plan;
            text("arcade-ready",`${preview.steps.length} targets · ${preview.rootName} ${preview.scaleName} · ${preview.settings.tuningLabel}${preview.rhythm?` · ${preview.rhythm.bpm} BPM · engine-scheduled count-in`:options.game==="scaleRunner" ? ` · ${preview.settings.bpm} BPM, four-beat count-in` : ""}`);
        } catch(error) { if(request===generation) { preview=null; text("arcade-ready",error.message); } }
        controls(); updateBest();
    }
    async function save(patch={}) {
        const result=await bridge.call("arcade/settings",{settings:{...options,...patch}});
        if(!active() && ("game" in patch || "difficulty" in patch || "bend" in patch)) {
            session=null; $("arcade-result").hidden=true;
        }
        options=result.settings; fill(); await refreshPreview();
    }
    async function prepareAudio() {
        if(!audio) audio=new (window.AudioContext || window.webkitAudioContext)();
        await audio.resume();
    }
    function silence() { for(const voice of voices) { try { voice.stop(); } catch { /* ended */ } } voices.clear(); }
    function playMemory(state) {
        const memory=state.arcade.memory;
        if(!memory?.preview || !options.sound || !audio || document.hidden) return;
        const key=`${state.id}:${memory.serial}`;
        if(heard===key) return;
        heard=key; silence();
        const elapsed=memory.elapsed || 0;
        memory.notes.forEach((midi,index)=>{
            const delay=index*.7-elapsed;
            if(delay<-.08) return;
            const at=audio.currentTime+Math.max(.02,delay),osc=audio.createOscillator(),gain=audio.createGain();
            osc.frequency.value=(snapshot?.detectorConfig?.reference || 440)*2**((midi-69)/12); osc.type="triangle";
            gain.gain.setValueAtTime(0,at); gain.gain.linearRampToValueAtTime(.055,at+.015); gain.gain.exponentialRampToValueAtTime(.0001,at+.45);
            osc.connect(gain); gain.connect(audio.destination); osc.start(at); osc.stop(at+.48); voices.add(osc);
            osc.onended=()=>{ voices.delete(osc); osc.disconnect(); gain.disconnect(); };
        });
    }
    async function start() {
        if(!options) return;
        silence();
        if(options.game==="memoryTrail" && options.sound) {
            try { await prepareAudio(); } catch { message("Audio preview unavailable. Follow the illuminated trail instead."); }
        }
        await lab.prepare(); await save();
        if(!preview) throw Error("Choose a playable tuning/key/range above first.");
        let started="";
        try {
            const result=await bridge.call("arcade/start",{seed});
            started=result.practice.id;
            take(result.practice); lab.openArcade(); $("arcade-stage").scrollIntoView({block:"start",behavior:reduced() ? "instant" : "smooth"});
            if(result.practice.rhythm)take((await window.pigtsRhythmBridge.prepare(result.practice)).practice);
            else if(options.game==="scaleRunner") await lab.clock(result.practice.bpm,true);
        } catch(error) {
            if(started) { try { const result=await bridge.call("practice/stop",{id:started}); take(result.practice); } catch { /* stale or disconnected */ } }
            await lab.restoreClock().catch(()=>{}); throw error;
        }
    }
    async function finish() {
        if(active()) { const result=await bridge.call("practice/stop",{id:session.id}); take(result.practice); }
        silence(); await lab.restoreClock();if(session?.rhythm)await window.pigtsRhythmBridge.stop(session.id);
    }
    function take(next) {
        if(next?.kind!=="arcade" || next.profile!==profile) return;
        if(next.id===session?.id && (next.revision<session.revision || (next.revision===session.revision && next.frame<session.frame))) {
            if(next.plan && !session.plan) session.plan=next.plan;
            return;
        }
        const changed=next.id!==session?.id;
        if(changed) { finished=""; feedback=-1; particles=[]; hintUntil=0; wave=[]; }
        session={...next,plan:next.plan || (!changed ? session?.plan : null)};
        if(changed && session.plan) { options=session.plan.arcade; fill(); }
        if(changed && next.active) lab.openArcade();
        lastUpdate=performance.now();
        if(next.arcade.game==="vibratoWave"&&Number.isFinite(next.harmony?.cents)&&wave.at(-1)?.frame!==next.frame){wave.push({frame:next.frame,cents:next.harmony.cents});wave=wave.slice(-180);}
        if(feedback!==next.feedbackId) {
            feedback=next.feedbackId;
            if(next.feedbackKind==="hit" && !next.rhythm?.hideCursor && !reduced() && options.quality!=="minimal") {
                const count=options.quality==="full" ? 24 : 10;
                for(let i=0;i<count;i++) particles.push({x:480,y:210,vx:Math.cos(i/count*Math.PI*2)*(45+i*3),vy:Math.sin(i/count*Math.PI*2)*(45+i*3),life:1});
                particles=particles.slice(-64);
            }
        }
        updateHud(); playMemory(next);
        if(!next.active && finished!==next.id) {
            finished=next.id; silence();
            void lab.restoreClock().catch(error=>message("Game ended, but click restoration needs attention: "+error.message));
            if(next.rhythm&&window.pigtsRhythmBridge)void window.pigtsRhythmBridge.stop(next.id).catch(error=>message(error.message));
            void refreshRecords().catch(error=>message(error.message));
            void bridge.call("state").catch(()=>{});
        }
        controls();
    }
    function updateHud() {
        const state=current(), info=state?.arcade;
        const key=state?.listening?.phase==="reply"?state.id+":"+(state.listening.choice||""):"";
        if(answerKey!==key){answerKey=key;answers.replaceChildren();if(key)for(const answer of state.listening.choices){const button=document.createElement("button");button.type="button";button.className="secondary";button.textContent=answer;button.onclick=()=>run(async()=>take((await bridge.call("listening/answer",{id:state.id,answer})).practice));answers.append(button);}}
        for(const b of answers.children)b.disabled=busy||!!state?.listening?.choice;

        if(state?.active&&state.rhythm?.hideCursor){text("arcade-target","Silent bars — trust your internal pulse");text("arcade-feedback","Moving cues and score updates return with the click.");return;}
        text("arcade-score",String(info?.score || 0).padStart(6,"0")); text("arcade-combo",`×${info?.combo || 0}`);
        $("arcade-preview").hidden=!state?.simulated;
        if(!state) {
            text("arcade-round","READY PLAYER ONE");
            text("arcade-target",catalog?.games.find(item=>item.id===options?.game)?.name || "Choose a world and play");
            text("arcade-feedback","Your guitar controls the game. Choose Play to start; screen taps never score.");
            $("arcade-progress").value=0; updateBest();
            return;
        }
        const memory=info.memory, hide=info.game==="memoryTrail" && !memory?.preview && performance.now()>hintUntil;
        text("arcade-round",`${options.difficulty.toUpperCase()} · ${memory ? `TRAIL ${memory.level}/3 · ` : ""}TARGET ${Math.min(state.steps,state.index+1)}/${state.steps}`);
        text("arcade-target",!state.active ? state.result?.completed ? "Run complete" : "Run ended" : memory?.preview ? "Watch and listen…" : state.countIn ? `Count in · ${state.countIn}` : hide ? "Your turn — play the trail from memory" : state.target?.prompt || "Keep going");
        text("arcade-feedback",state.active ? state.feedback : state.result?.reason || "Choose Play again for another run.");
        $("arcade-progress").value=state.active ? state.index/state.steps : state.result?.completed ? 1 : state.index/state.steps;
        $("arcade-result").hidden=state.active || !state.result;
        if(!state.active && state.result) {
            const result=state.result;
            $("arcade-result").dataset.medal=result.medal || "none";
            text("arcade-medal",result.medal ? "✦" : "◇");
            text("arcade-result-label",result.simulated ? "PREVIEW ONLY" : result.medal ? `${result.medal.toUpperCase()} MEDAL` : state.hints ? "ASSISTED RUN" : result.completed ? "RUN COMPLETE" : "INTERRUPTED RUN");
            text("arcade-result-title",`${result.score.toLocaleString()} points · best combo ×${result.bestCombo}`);
            text("arcade-result-copy",`${result.correct} correct · ${result.wrong} retries · ${result.missed} missed · ${result.ungraded} ungraded · ${state.hints} hints. ${result.simulated ? "Preview results are never saved." : result.eligible ? "Eligible for this challenge's personal best." : "Saved musical progress; no medal or personal best for this run."}`);
        }
        updateBest();
    }
    function updateBest() {
        const key=active() ? session.plan?.id : preview?.id;
        text("arcade-best",records?.bests?.[key]?.score?.toLocaleString() || "—");
    }
    async function refreshRecords() {
        const result=await bridge.call("arcade/progress");
        if(result.profile!==profile) return;
        records=result;
        const totals=records.totals || {}, grid=$("arcade-stats"); grid.replaceChildren();
        for(const [label,value] of [["runs",totals.sessions || 0],["points",totals.points || 0],["best combo",totals.bestCombo || 0],["gold medals",totals.medals?.gold || 0],["silver medals",totals.medals?.silver || 0],["bronze medals",totals.medals?.bronze || 0]]) {
            const tile=document.createElement("div"),strong=document.createElement("strong"),span=document.createElement("span"); tile.className="stat-tile"; strong.textContent=value; span.textContent=label; tile.append(strong,span); grid.append(tile);
        }
        text("arcade-stats-note",records.error || `Arcade: ${((totals.activeSeconds || 0)/60).toFixed(1)} active minutes, ${totals.correct || 0} correct targets, ${totals.ungraded || 0} ungraded. Game points stay separate from practice results. Personal bests compare the same rules, difficulty and musical settings. Latest 20 runs shown; 300 retained.`);
        const history=$("arcade-history"); history.replaceChildren();
        for(const result of (records.recent || []).slice().reverse()) {
            const row=document.createElement("div"),left=document.createElement("div"),name=document.createElement("strong"),small=document.createElement("small"),right=document.createElement("span"); row.className="history-row";
            name.textContent=result.title; small.textContent=`${new Date(result.created*1000).toLocaleString()} · ${result.difficulty} · ${result.settings.tuningLabel} · ${result.hints ? "assisted" : result.completed ? "complete" : "interrupted"}`;
            right.textContent=`${result.score} points · ${result.medal || "no medal"} · ${result.correct} correct · ${result.ungraded} neutral`; left.append(name,small); row.append(left,right); history.append(row);
        }
        if(!records.recent?.length) { const empty=document.createElement("p"); empty.textContent="Your first live arcade run will appear here."; history.append(empty); }
        updateBest();
    }
    // Fixed logical coordinates and bounded particles keep effects independent of scoring.
    function line(x1,y1,x2,y2,color,width=1) { ctx.strokeStyle=color; ctx.lineWidth=width; ctx.beginPath(); ctx.moveTo(x1,y1); ctx.lineTo(x2,y2); ctx.stroke(); }
    function circle(x,y,r,color,stroke=null) { ctx.beginPath(); ctx.arc(x,y,r,0,Math.PI*2); ctx.fillStyle=color; ctx.fill(); if(stroke) { ctx.strokeStyle=stroke; ctx.lineWidth=2; ctx.stroke(); } }
    function label(value,x,y,size=18,color="#e4f3ff",align="center") { ctx.fillStyle=color; ctx.font=`600 ${size}px system-ui,sans-serif`; ctx.textAlign=align; ctx.fillText(value,x,y); }
    function polygon(points,color) { ctx.fillStyle=color; ctx.beginPath(); points.forEach(([x,y],index)=>index ? ctx.lineTo(x,y) : ctx.moveTo(x,y)); ctx.closePath(); ctx.fill(); }
    function backdrop(time,game) {
        const colors={noteHunt:["#192047","#090f22"],scaleRunner:["#103941","#080e22"],intervalJump:["#303252","#111a35"],bendPilot:["#123449","#080f24"],memoryTrail:["#382048","#100f28"],chordSwitch:["#343958","#101529"],chordBuilder:["#3e3150","#15122b"],stringHopper:["#254a46","#102829"],vibratoWave:["#183755","#10152c"],harmonyBridge:["#3e3c37","#171e30"],arpeggioWeaver:["#254236","#101e29"],rhythmDefender:["#163e50","#0b142b"],ghostBeat:["#292d4c","#0b1026"],accentQuest:["#443848","#1b172c"],grooveBuilder:["#193f3c","#0e1e2b"]};
        const gradient=ctx.createLinearGradient(0,0,0,420); gradient.addColorStop(0,colors[game][0]); gradient.addColorStop(1,colors[game][1]); ctx.fillStyle=gradient; ctx.fillRect(0,0,960,420);
        const count=options.quality==="minimal" ? 18 : options.quality==="full" ? 70 : 38;
        for(let i=0;i<count;i++) { const x=(i*157.3+(reduced() ? 0 : time*3))%960,y=(i*83.7)%330; circle(x,y,i%5===0 ? 1.7 : .8,`rgba(184,215,255,${.15+(i%4)*.12})`); }
    }
    function noteHunt(state,time) {
        const pc=(state?.target?.midi ?? preview?.steps[0]?.midi ?? 0)%12;
        for(let i=0;i<12;i++) {
            const angle=i/12*Math.PI*2-Math.PI/2,x=480+Math.cos(angle)*250,y=211+Math.sin(angle)*153;
            const next=(i+1)/12*Math.PI*2-Math.PI/2; line(x,y,480+Math.cos(next)*250,211+Math.sin(next)*153,"#627ba130");
            const selected=i===pc; circle(x,y,selected ? 29 : 20,selected ? "#a9dfff" : "#162d4a",selected ? "#e2faff" : "#5275a1");
            label(names[i],x,y+6,selected ? 19 : 14,selected ? "#103344" : "#a7c2e0");
            if(selected) circle(x,y,37+(reduced() ? 0 : Math.sin(time*3)*3),"#0000","#a8dcff44");
        }
        label("FIND",480,188,13,"#9fb8da"); label(names[pc],480,245,55,"#d7f3ff"); label("ANY OCTAVE",480,278,10,"#99b6d3");
    }
    function scaleRunner(state,time) {
        circle(480,100,52,"#5c9cbd22"); line(0,167,960,167,"#54c9c45c",2);
        for(let i=0;i<=6;i++) line(480+(i-3)*35,167,480+(i-3)*220,420,"#4196925a");
        const phase=reduced() ? .3 : (time*.55)%1;
        for(let i=0;i<9;i++) { const t=(i+phase)/9,y=167+t*t*253; line(480-660*t,y,480+660*t,y,"#4ad7bd44"); }
        line(110,350,850,350,"#9ffff0",3); label("PLAY LINE",825,379,10,"#8df2de");
        const steps=state?.plan?.steps || preview?.steps || [],index=state?.index || 0;
        for(let i=4;i>=0;i--) {
            const step=steps[index+i]; if(!step) continue;
            const lane=((step.midi%7)-3),distance=i/5,x=480+lane*(72-distance*40),y=330-distance*165;
            polygon([[x-28,y],[x,y-13],[x+28,y],[x,y+13]],i===0 ? "#9bffe3" : "#296b79");
            label(step.note,x,y-23,i===0 ? 22 : 14,i===0 ? "#d4fff5" : "#8bbfc5");
        }
        if(state?.countIn) label(String(state.countIn),480,125,64,"#b4fff0");
    }
    function intervalJump(state,time) {
        circle(785,70,48,"#b8b4f326");
        polygon([[0,310],[130,210],[280,322],[410,232],[620,330],[770,190],[960,320],[960,420],[0,420]],"#182443");
        const hop=reduced() ? 0 : Math.sin(time*2)*5;
        for(let i=0;i<4;i++) { const x=150+i*215,y=290-(i%2)*75; polygon([[x-65,y],[x+65,y],[x+35,y+20],[x,y+68],[x-35,y+20]],"#36475c"); polygon([[x-65,y],[x,y-20],[x+65,y],[x,y+18]],"#90b5a4"); }
        ctx.setLineDash([6,9]); line(150,250,365,175,"#e9d2a466",2); line(365,175,580,250,"#e9d2a466",2); ctx.setLineDash([]);
        const slot=(state?.index || 0)%4,next=(slot+1)%4,goalX=150+slot*215,goalY=253-(slot%2)*75;
        islandX=reduced() ? goalX : islandX+(goalX-islandX)*.15; islandY=reduced() ? goalY : islandY+(goalY-islandY)*.15;
        circle(islandX,islandY+hop,17,"#ffdca8"); circle(150+next*215,253-(next%2)*75,31,"#ffd49416","#f3d59c");
        label(state?.target?.note || preview?.steps[0]?.note || "ROOT",150+next*215,260-(next%2)*75,20,"#ffe0b1");
        label("ROOT → INTERVAL → ROOT",480,90,16,"#dcc8e9");
    }
    function bendPilot(state,time) {
        const info=state?.arcade,base=info?.bendBase ?? preview?.steps[0]?.bendBase ?? 48,bend=options.bend;
        const observed=livePitch?.valid && livePitch.noteActive ? livePitch.midiFloat-base : 0;
        const y=330-Math.max(-.25,Math.min(bend+.35,observed))/(bend+.5)*245,targetY=330-bend/(bend+.5)*245;
        for(let i=0;i<8;i++) { const x=(i*155-(reduced() ? 0 : time*24)%155); polygon([[x,0],[x+70,50+i%3*18],[x+155,0]],"#31617855"); polygon([[x,420],[x+85,385-i%2*25],[x+155,420]],"#244c64"); }
        ctx.fillStyle="#76caff13"; ctx.fillRect(95,targetY-24,770,48); line(95,targetY,865,targetY,"#9bdeff77",2); line(95,330,865,330,"#54778f",1);
        label(`TARGET +${bend*100}¢`,810,targetY-34,13,"#a5e5ff"); label(`BASE ${title(base)}`,795,355,12,"#839fb9");
        const gateX=670; ctx.strokeStyle=info?.bendHold ? "#a2ffe0" : "#8bc9ff"; ctx.lineWidth=7; ctx.beginPath(); ctx.arc(gateX,targetY,47,-Math.PI*.8,Math.PI*.8); ctx.stroke();
        if(info?.bendHold) { ctx.strokeStyle="#b8ffdf"; ctx.lineWidth=10; ctx.beginPath(); ctx.arc(gateX,targetY,60,-Math.PI/2,-Math.PI/2+Math.PI*2*info.bendHold); ctx.stroke(); }
        polygon([[205,y-13],[246,y],[205,y+13],[215,y]],"#d0f2ff"); polygon([[205,y-8],[185-(reduced() ? 0 : Math.sin(time*20)*7),y],[205,y+8]],"#8cd8ff88");
        label(info?.bendStage==="bend" ? "BEND & HOLD" : "LOCK THE BASE",480,61,17,"#a3dfff");
        label(info?.bendCents==null ? "WAITING FOR CLEAR PITCH" : `${info.bendCents>0 ? "+" : ""}${Math.round(info.bendCents)}¢ FROM TARGET`,480,392,12,"#bad6ea");
    }
    function memoryTrail(state,time) {
        const memory=state?.arcade.memory,length=memory?.length || 5,offset=memory?.offset ?? -1;
        for(let i=0;i<7;i++) polygon([[i*160-55,400],[i*160+15,160+i%3*35],[i*160+85,400]],"#39284b77");
        const width=Math.min(680,length*105),start=480-width/2,step=width/Math.max(1,length-1);
        for(let i=0;i<length;i++) {
            const x=start+i*step,y=215+Math.sin(i*1.8)*55,nextY=215+Math.sin((i+1)*1.8)*55;
            if(i<length-1) line(x,y,x+step,nextY,"#a47fbd66",3);
            const lit=memory?.preview && i===offset,show=memory?.preview || performance.now()<hintUntil;
            circle(x,y,lit ? 30 : 22,lit ? "#f2c6ff" : !memory?.preview && i<(memory?.answered || 0) ? "#8772aa" : "#50365f",lit ? "#fff0ff" : "#9d74ad");
            label(show && memory?.notes[i]!=null ? title(memory.notes[i]) : String(i+1),x,y+6,15,lit ? "#42244a" : "#c9b3d9");
            if(lit && !reduced()) circle(x,y,39+Math.sin(time*4)*3,"#0000","#dbb2ff55");
        }
        label(memory?.preview ? "WATCH THE LIGHTS" : "FOLLOW YOUR MEMORY",480,85,18,"#e5c2f6");
        label(memory ? `${memory.length} NOTES · TRAIL ${memory.level}/3` : "A GROWING MELODY",480,355,12,"#ae94c4");
    }
    function chordDiagram(name,cells,x,y,width=300) {
        const count=(current()?.plan || preview)?.settings.courses.length || 6,positive=cells.filter(c=>c.fret>0),first=positive.length?Math.min(...positive.map(c=>c.fret)):1;
        ctx.fillStyle="#ffffff07";ctx.fillRect(x-25,y-45,width+50,230);label(name,x+width/2,y-19,15,"#f6dab1");
        for(let f=0;f<5;f++)line(x,y+f*34,x+width,y+f*34,"#a3b9ce55",f===0?3:1);
        for(let s=0;s<count;s++){const sx=x+s*width/Math.max(1,count-1),cell=cells.find(c=>c.string===s);line(sx,y,sx,y+136,"#b6cbd777",1.4);if(cell&&cell.fret>0){circle(sx,y+(cell.fret-first+.5)*34,12,"#e6c6ff");label(names[cell.midi%12],sx,y+(cell.fret-first+.5)*34+4,10,"#35273b");}else label(cell?"O":"×",sx,y-3,10,"#bbd5e5");}
        label(`FRET ${first}`,x+width/2,y+165,10,"#92acc6");
    }
    function chordSwitch(state,time) {
        const steps=state?.plan?.steps||preview?.steps||[],target=state?.target||steps[0],next=steps.slice((state?.index||0)+1).find(s=>s.chord!==target?.chord);
        chordDiagram(target?.chord||"CURRENT",target?.positions||[],95,105,285);chordDiagram(next?.chord||"NEXT GATE",next?.positions||target?.positions||[],580,105,285);
        label("⇄",480,205,48,"#d6eaff");label("BUILD THE VOICING · SWITCH CLEANLY",480,369,13,"#b8c6e2");
    }
    function chordBuilder(state,time) {
        const target=state?.target||preview?.steps[0],notes=target?.chordNotes||[48,52,55],currentMidi=target?.midi;
        for(let i=0;i<notes.length;i++){const y=340-i*48,x=320+i*12,lit=notes[i]===currentMidi;polygon([[x,y],[x+260,y],[x+280,y-17],[x+20,y-17]],lit?"#f1d2a2":"#76608d");ctx.fillStyle=lit?"#a77a58":"#423d60";ctx.fillRect(x,y,260,29);label(title(notes[i]),x+130,y+20,17,lit?"#fff0d3":"#b5a6cc");}
        label("TONE TOWER",480,58,19,"#e8ccf3");label("ONE CLEAR PITCH AT A TIME",480,396,12,"#a79bc6");
    }
    function stringHopper(state,time) {
        const target=state?.target||preview?.steps[0],count=(state?.plan||preview)?.settings.courses.length||6,selected=target?.position?.string??0;
        for(let s=0;s<count;s++){const y=95+(count-1-s)*230/Math.max(1,count-1);line(85,y,875,y,s===selected?"#a3ffe1":"#4e7e7b",s===selected?4:1.5);label(String(count-s),56,y+5,12,"#94c4bb");for(let f=1;f<8;f++)line(85+f*99,80,85+f*99,340,"#6aa19913");}
        const y=95+(count-1-selected)*230/Math.max(1,count-1),x=300+(reduced()?0:Math.sin(time*2)*8);circle(x,y,24,"#d5ffcc","#edffe5");label(target?.note||"PLAY",x,y+5,13,"#234535");label("HOP THE PITCH PATH · MUTE UNUSED STRINGS",480,389,12,"#a6d5bf");
    }
    function vibratoWave(state,time) {
        const width=state?.plan?.harmony?.vibratoWidth||preview?.harmony?.vibratoWidth||35,scale=105/(width*2);
        ctx.fillStyle="#83cdff12";ctx.fillRect(80,210-width*scale,800,width*scale*2);line(80,210,880,210,"#b7dbff77",2);line(80,210-width*scale,880,210-width*scale,"#83bded55");line(80,210+width*scale,880,210+width*scale,"#83bded55");
        const values=wave.length?wave:Array.from({length:100},(_,i)=>({cents:reduced()?0:Math.sin(i*.2)*width*.6}));
        for(let i=1;i<values.length;i++)line(80+(i-1)*800/values.length,210-Math.max(-150,Math.min(150,values[i-1].cents*scale)),80+i*800/values.length,210-Math.max(-150,Math.min(150,values[i].cents*scale)),"#b3eaff",2.5);
        label(`CENTRE THE PITCH · ±${width}¢`,480,64,18,"#c2dfff");label(`${state?.harmony?.cycles?.toFixed(1)||"0.0"} / 3 CONTROLLED CYCLES`,480,379,15,"#a5dfff");
    }
    function harmonyBridge(state,time) {
        const units=(state?.plan||preview)?.voicings?.slice(0,3)||[],all=units.flatMap(u=>u.cells.map(c=>c.midi)),lo=Math.min(...all,40),hi=Math.max(...all,76),y=m=>310-(m-lo)/Math.max(1,hi-lo)*170;
        for(let i=0;i<units.length;i++){const x=170+i*310;label(units[i].name,x,65,14,"#e8d4b0");for(const c of units[i].cells){circle(x,y(c.midi),15,"#ddca98");label(names[c.midi%12],x,y(c.midi)+4,11,"#3d3729");if(i<units.length-1){const next=units[i+1].cells.reduce((a,b)=>Math.abs(a.midi-c.midi)<Math.abs(b.midi-c.midi)?a:b);line(x+17,y(c.midi),x+293,y(next.midi),"#dbcbb059",2);}}}
        label("SMALL MOVEMENTS · CONNECTED HARMONY",480,382,13,"#cfc5ad");
    }
    function arpeggioWeaver(state,time) {
        const steps=state?.plan?.steps||preview?.steps||[],target=state?.target||steps[0],count=(state?.plan||preview)?.settings.courses.length||6;
        for(let s=0;s<count;s++){const y=90+s*245/Math.max(1,count-1),lit=s===target?.position?.string;line(75,y,885,y,lit?"#bdf1c6":"#496e63",lit?3:1);for(let i=0;i<7;i++){const x=150+i*105;line(x,65,x+65,355,"#c5b99024");}circle(480,y,lit?20:8,lit?"#f4dfae":"#4c7969");if(lit)label(target.note,480,y+5,13,"#334b36");}
        label("P · i · m · a",480,42,20,"#d8edc6");label("WEAVE THE NOTES · KEEP THE HAND RELAXED",480,393,12,"#a4c9b7");
    }
    function rhythmRibbon(state,y=210){
        const plan=state?.plan||preview,q=Math.max(0,state?.rhythm?.quarter||0),steps=plan?.steps||[];
        line(150,y,910,y,"#6eabb877",2);
        for(const step of steps){const x=240+(step.quarter-q)*130;if(x<140||x>910)continue;const rest=step.kind==="rest";circle(x,y,rest?13:22,rest?"#1c3448":step.accent?"#ffce8c":"#a2efdf",rest?"#7897b3":null);label(rest?"—":step.marker||"D",x,y+6,16,rest?"#91aabd":"#1a4145");}
        line(240,y-75,240,y+76,"#efffff",3);
        if(state?.rhythm?.attackAgeMs!=null&&state.rhythm.attackAgeMs<100&&!state.rhythm.hideCursor)circle(240,y,34,"#0000","#cbffeb");
    }
    function rhythmDefender(state,time){
        for(let i=0;i<5;i++)line(100,90+i*60,900,90+i*60,"#4588971d");rhythmRibbon(state,205);
        ctx.strokeStyle="#aadff5";ctx.lineWidth=7;ctx.beginPath();ctx.arc(200,205,78,-Math.PI/2,Math.PI/2);ctx.stroke();
        label("GUARD THE GRID",480,60,21,"#b9e7f4");label("ATTACK THE GATES · KEEP THE RESTS QUIET",480,375,13,"#9fc8d9");
    }
    function ghostBeat(state,time){
        const silent=state?.rhythm?.hideCursor;circle(480,200,70,"#c3d4ed15","#c2d5ef44");
        circle(455,190,7,"#bdd6ec");circle(505,190,7,"#bdd6ec");label("◡",480,230,35,"#b9cced");
        if(silent){label("TRUST YOUR PULSE",480,65,23,"#b9ccec");label("THE CLICK WILL RETURN",480,360,13,"#8da6ce");return;}
        const q=Math.max(0,state?.rhythm?.quarter||0);
        for(let i=0;i<12;i++){const a=i/12*Math.PI*2-Math.PI/2;circle(480+Math.cos(a)*150,205+Math.sin(a)*130,i===Math.floor(q*3)%12?9:4,i===Math.floor(q*3)%12?"#e8f6ff":"#687eaa");}
        label("HEAR IT · THEN HOLD IT",480,53,19,"#cbdaf6");label("AUDIBLE BARS",480,377,12,"#a7bce0");
    }
    function accentQuest(state,time){
        const ratio=state?.rhythm?.peakRatio||0;
        for(let i=0;i<3;i++){const x=250+i*230,y=210;circle(x,y,62,"#eed4ab0c",i===1?"#ffd294":"#9987ae");polygon([[x,y-35],[x+24,y],[x,y+35],[x-24,y]],i===1?"#f6cf8d":"#8c789c");label(i===1?"STRONG":"NORMAL",x,y+100,13,i===1?"#ffda9e":"#afa1c0");}
        ctx.fillStyle="#ffffff13";ctx.fillRect(200,355,560,10);ctx.fillStyle="#ffd28b";ctx.fillRect(200,355,560*Math.min(1,ratio/2),10);line(200+560*1.35/2,345,200+560*1.35/2,375,"#ffe7b5",2);
        label("CONTROL THE ACCENT",480,60,21,"#f8d5ab");label(state?.rhythm?.quarter<4?"FIRST: ESTABLISH YOUR NORMAL LEVEL":"GOLD GATES NEED A STRONGER ATTACK",480,395,12,"#cbb9d0");
    }
    function grooveBuilder(state,time){
        const lit=Math.floor((state?.correct||0)/2);
        for(let i=0;i<9;i++){const x=70+i*97,h=50+(i*43)%115;ctx.fillStyle=i<lit?"#428c82":"#234545";ctx.fillRect(x,180-h,68,h+110);for(let r=0;r<3;r++)for(let c=0;c<2;c++){ctx.fillStyle=i<lit?"#f2daa1":"#486760";ctx.fillRect(x+12+c*25,185-h+r*30,12,14);}}
        ctx.fillStyle="#102a2a";ctx.fillRect(0,280,960,140);rhythmRibbon(state,340);label("BUILD A LIVING GROOVE",480,45,20,"#b8e7d5");
    }
    function riffHighway(state,time){
        const plan=state?.plan||preview;if(!plan)return;const idx=state?.rhythm?.displayIndex??state?.index??0,q=state?.rhythm?.quarter??plan.steps[idx]?.quarter??0;
        for(let i=0;i<6;i++)line(80,90+i*47,930,90+i*47,"#8ed9d54d",1+i*.2);
        line(240,65,240,355,"#ffda99",4);
        for(const s of plan.steps.slice(Math.max(0,idx-2),idx+18)){const x=240+(s.quarter-q)*115;if(x<80||x>930)continue;for(const p of s.positions){const y=90+(plan.settings.courses.length-1-p.string)*235/Math.max(1,plan.settings.courses.length-1);circle(x,y,18,s.index===idx?"#ffda99":"#8fddc6");label(String(p.fret),x,y+5,17,"#153b38");}}
        label(plan.title,480,40,20,"#c5e9e2");label("ENGINE TIMING · YOUR GUITAR",480,388,13,"#99c6c5");
    }
    function passageChallenge(state,time){
        const plan=state?.plan||preview;if(!plan)return;const idx=state?.index||0;
        for(let i=0;i<8;i++){const x=90+i*112,h=50+((i+idx)*17)%80;ctx.fillStyle=i<3?"#457b75":"#264858";ctx.fillRect(x,300-h,90,h+30);if(i===3){circle(x+45,260-h,25,"#f5d49a");label(String(plan.steps[idx]?.position?.fret??"?"),x+45,266-h,18,"#193d3b");}}
        label("CONNECT THE PASSAGE",480,55,23,"#d3eae1");label(state?.target?.prompt||plan.title,480,120,18,"#a6d8d3");label(`${idx} / ${plan.steps.length} gates`,480,380,16,"#b8d8d5");
    }
    function echoQuest(state,time){
        const detail=state?.listening,plan=state?.plan||preview,n=plan?.listening?.model.length||3;
        for(let i=0;i<n;i++){const x=150+i*660/Math.max(1,n-1),heard=detail?.phase==="listen"&&Math.floor(detail.quarter)===i,done=(state?.index||0)>i;circle(x,205,34,done?"#a9e8ca":heard?"#b7bcff":"#43607b");label(detail?.reveal?String(plan.listening.model[i]):done?"✓":"?",x,213,23,"#112e39");}
        label(detail?.phase==="listen"?"HEAR THE PHRASE":"RETURN THE ECHO",480,65,24,"#c6dcf3");label("YOUR GUITAR IS THE ANSWER",480,365,14,"#9fc8ce");
    }
    function intervalDetective(state,time){
        circle(480,205,110,"#29445b","#8cafdc");label(state?.listening?.phase==="listen"?"LISTEN":"?",480,220,42,"#c8e8f3");
        label("NAME THE INTERVAL · FIND ITS PITCH",480,55,21,"#b6dce9");label(state?.listening?.choice?"IDENTIFIED · NOW PLAY IT":"Choose a label after listening",480,365,16,"#abcfdd");
    }
    function missingNoteDetective(state,time){echoQuest(state,time);label("THE SECOND PHRASE HAS A GAP",480,112,17,"#e1d0a9");}
    function chordToneJourney(state,time){
        const plan=state?.plan||preview,detail=state?.listening;if(!plan?.listening)return;const chords=plan.listening.progression;
        for(let i=0;i<4;i++){const x=150+i*220;circle(x,180,65,i===(detail?.chord||0)?"#529a8a":"#294658","#9abdbc");label(chords[i].name,x,187,20,"#e3f7e7");}
        const pcs=chords[detail?.chord||0].pcs;label(pcs.map(pc=>names[pc]).join("   ·   "),480,305,26,"#ffdc9e");label("LAND ON A CHORD TONE EACH BEAT",480,55,22,"#c6e5db");label("PITCHES ARE VERIFIED · EXPRESSION IS YOURS",480,375,13,"#a8cfcc");
    }
    function paint(now) {
        if(stopped) return;
        requestAnimationFrame(paint);
        if(!options || !ctx || document.hidden || $("arcade-panel").hidden || window.pigtsPages.current()!=="arcade") return;
        const fps=reduced() ? 20 : options.quality==="minimal" ? 30 : 60;
        if(now-lastPaint<1000/fps) return;
        const dt=Math.min(.06,(now-lastPaint)/1000); lastPaint=now;
        const state=current(),time=reduced() || state?.rhythm?.hideCursor ? 0 : now/1000;
        backdrop(time,options.game);
        ({noteHunt,scaleRunner,intervalJump,bendPilot,memoryTrail,chordSwitch,chordBuilder,stringHopper,vibratoWave,harmonyBridge,arpeggioWeaver,rhythmDefender,ghostBeat,accentQuest,grooveBuilder,riffHighway,passageChallenge,echoQuest,intervalDetective,missingNoteDetective,chordToneJourney})[options.game](state,time);
        if(state?.active && state.mode!=="timed" && !state.rhythm && !state.arcade.memory?.preview) {
            const remaining=Math.max(0,state.arcade.remaining-Math.min(.12,(now-lastUpdate)/1000));
            ctx.fillStyle="#ffffff10"; ctx.fillRect(90,408,780,4); ctx.fillStyle="#b6b4ff"; ctx.fillRect(90,408,780*remaining/state.arcade.limit,4);
        }
        if(!reduced() && options.quality!=="minimal") {
            for(const particle of particles) { particle.x+=particle.vx*dt; particle.y+=particle.vy*dt; particle.life-=dt*1.4; circle(particle.x,particle.y,2,`rgba(208,239,255,${Math.max(0,particle.life)})`); }
            particles=particles.filter(particle=>particle.life>0);
        }
        if(active() && options.game==="memoryTrail" && now>=hintUntil) updateHud();
    }
    for(const id of fieldIds) $("arcade-"+id).addEventListener("change",()=>run(()=>save({[id]:id==="sound" ? $("arcade-sound").checked : ["bend","rhythmBpm"].includes(id) ? Number($("arcade-"+id).value) : $("arcade-"+id).value})));
    $("arcade-start").addEventListener("click",()=>run(start)); $("arcade-again").addEventListener("click",()=>run(start)); $("arcade-stop").addEventListener("click",()=>run(finish));
    $("arcade-core").addEventListener("click",()=>run(()=>save({game:"noteHunt"})));$("arcade-harmony").addEventListener("click",()=>run(()=>save({game:"chordSwitch"})));
    $("arcade-listening").addEventListener("click",()=>run(()=>save({game:"echoQuest"})));
    $("arcade-repertoire").addEventListener("click",()=>run(()=>save({game:"riffHighway"})));
    $("arcade-rhythm").addEventListener("click",()=>run(()=>save({game:"rhythmDefender"})));
    $("arcade-new").addEventListener("click",()=>run(async()=>{ seed=Math.floor(Math.random()*2147483647); session=null; $("arcade-result").hidden=true; await refreshPreview(); }));
    $("arcade-hint").addEventListener("click",()=>run(async()=>{
        if(!active()) return;
        if(options.game==="memoryTrail" && options.sound) { try { await prepareAudio(); } catch { /* visual replay remains available */ } }
        const result=await bridge.call("arcade/hint",{id:session.id}); hintUntil=performance.now()+5000; take(result.practice);
        window.dispatchEvent(new CustomEvent("pigts:arcade-hint"));
        const position=session.target?.position,count=lab.getConfig()?.courses.length || 6;
        message(`${session.rhythm?"Follow the attack/rest chart. Count silently in the gaps; D/U/X describe suggested technique.":options.game==="memoryTrail" ? "Watch the replay." : position ? `Try string/course ${count-position.string}, fret ${position.fret} above the capo (suggested).` : "Follow the fretboard marker."} Assisted run: musical progress stays; medals and personal bests are disabled.`);
    }));
    $("arcade-refresh").addEventListener("click",()=>run(refreshRecords));
    $("tab-arcade").addEventListener("click",()=>{ if(!active()) void refreshPreview(); void refreshRecords().catch(error=>message(error.message)); });
    window.addEventListener("pigts:page",event=>{
        if(event.detail.previous==="arcade" && event.detail.page!=="arcade" && active()) void finish().catch(error=>message(error.message));
        if(event.detail.page==="progress" && catalog) void refreshRecords().catch(error=>message(error.message));
    });
    window.addEventListener("pigts:state",event=>{
        const wasActive=!!snapshot?.practice?.active;
        snapshot=event.detail;
        if(!catalog) return;
        if(boot && snapshot.bootId!==boot) {
            session=null; silence(); heard=""; finished=""; $("arcade-result").hidden=true; updateHud();
            void lab.restoreClock().catch(error=>message(error.message));
        }
        boot=snapshot.bootId;
        if(profile!==snapshot.activeProfile) {
            profile=snapshot.activeProfile; session=null; records=null; silence(); heard=""; finished="";
            options=snapshot.arcadeSettings || catalog.defaults; fill(); $("arcade-result").hidden=true;
            void refreshPreview(); void refreshRecords().catch(error=>message(error.message));
        }
        if(!busy && !active() && snapshot.arcadeSettings && JSON.stringify(snapshot.arcadeSettings)!==JSON.stringify(options)) { options=snapshot.arcadeSettings; fill(); void refreshPreview(); }
        take(snapshot.practice); controls();
        if(wasActive&&!snapshot.practice?.active&&window.pigtsPages.current()==="arcade")void refreshPreview();
        if(snapshot.practiceSaveError) message(snapshot.practiceSaveError);
    });
    window.addEventListener("pigts:practice",event=>{
        const value=event.detail;
        if(boot!==value.bootId) { boot=value.bootId; sequence=0; session=null; silence(); }
        if(sequence>=value.sequence) return; sequence=value.sequence;
        if(catalog) take(value.practice);
    });
    window.addEventListener("pigts:live",event=>{ livePitch=event.detail.detection; });
    document.addEventListener("visibilitychange",()=>{ if(document.hidden) { silence(); if(active()) void finish().catch(error=>message(error.message)); } });
    window.addEventListener("pagehide",()=>{ stopped=true; disposed=true; silence(); if(audio) void audio.close(); });
    async function init() {
        const result=await bridge.call("arcade/catalog");
        if(disposed) return;
        catalog=result.catalog; profile=snapshot?.activeProfile || ""; options=snapshot?.arcadeSettings || result.settings;
        for(const game of catalog.games) {
            const button=document.createElement("button"),symbol=document.createElement("strong"),name=document.createElement("span"),small=document.createElement("small");
            button.type="button"; button.className="arcade-game"; button.dataset.game=game.id; symbol.textContent=glyphs[game.id]; name.textContent=game.name; small.textContent=subtitles[game.id]; button.append(symbol,name,small);
            button.addEventListener("click",()=>run(async()=>{ session=null; $("arcade-result").hidden=true; await save({game:game.id}); updateHud(); })); $("arcade-games").append(button);
        }
        fill(); await refreshPreview(); await refreshRecords(); take(snapshot?.practice); requestAnimationFrame(paint);
    }
    controls();
    void init().catch(error=>message(error.message));
})();
