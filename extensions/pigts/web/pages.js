/* Page shell: one visible route, one copy of each controller, stable sessions. */
(() => {
    "use strict";
    const $=id=>document.getElementById(id), root=$("lab"), bridge=window.pigtsSetupBridge;
    const routes={lessons:["Interactive Lessons","Learn by answering, playing and listening"],learn:["Learning Paths","A clear next step, at your pace"],home:["Start","Choose your next session"],lab:["Fretboard Lab","Patterns, tuning and the neck"],practice:["Practice","Build your note skills"],
        harmony:["Harmony & Technique","Chords, voicings and technique pathways"],arcade:["Arcade","Play with your guitar"],
        progress:["Progress","Your practice and game records"],settings:["Settings & Setup","Players, connection and guided setup"],
        rhythm:["Rhythm & Groove","Timing, space and accompaniment"],repertoire:["Repertoire & Imports","Your music, one passage at a time"],
        listening:["Ear Training","Hear it, then find it on your guitar"],improvisation:["Improvisation","Chords, tones and musical phrases"],coach:["Practice Coach","A focused workout for today"],data:["Backup & Data","Export and restore local practice records"]};
    const groups=[["TRAIN",["lessons","learn","lab","practice","harmony","rhythm","listening","improvisation"]],["PLAY & REVIEW",["arcade","progress","repertoire","coach"]],["SYSTEM",["settings","data"]]];
    const pageNodes={},buttons={},savedScroll=new Map();
    let current="",snapshot=bridge.getState(),streamBoot="",streamSequence=0;
    const nav=document.createElement("nav"); nav.className="gts-navigation"; nav.setAttribute("aria-label","Pi-GTS pages");
    const homeButton=document.createElement("button");homeButton.type="button";homeButton.className="gts-home-button";homeButton.textContent="← Start";homeButton.addEventListener("click",()=>go("home"));nav.append(homeButton);buttons.home=homeButton;
    const switchLabel=document.createElement("label"),switcher=document.createElement("select");switchLabel.className="gts-page-switch";switchLabel.append("Go to ",switcher);switcher.setAttribute("aria-label","Choose a Pi-GTS page");for(const[id,[label]]of Object.entries(routes))switcher.add(new Option(label,id));switcher.addEventListener("change",()=>go(switcher.value));nav.append(switchLabel);
    root.before(nav);
    const heading=document.createElement("div"); heading.className="gts-page-heading";
    const title=document.createElement("h2"),subtitle=document.createElement("p"); title.tabIndex=-1; heading.append(title,subtitle); root.before(heading);
    const banner=document.createElement("div"); banner.className="gts-session-banner"; banner.hidden=true;
    const status=document.createElement("span"),resume=document.createElement("button"),stop=document.createElement("button");
    resume.type=stop.type="button"; resume.textContent="Return to session"; stop.textContent="Finish session"; stop.className="secondary";
    banner.append(status,resume,stop); root.before(banner);
    for(const [id,[label]] of Object.entries(routes)) { const node=document.createElement("section"); node.id="page-"+id; node.className="gts-page"; node.hidden=true; node.setAttribute("aria-label",label); root.append(node); pageNodes[id]=node; }
    for(const [label,ids] of groups) {
        const group=document.createElement("div"),name=document.createElement("span"); group.className="gts-nav-group"; group.hidden=true; name.textContent=label; group.append(name);
        for(const id of ids) {
            const button=document.createElement("button"); button.type="button"; button.textContent=routes[id][0]; button.dataset.route=id;

            button.id=id==="lab" ? "tab-board" : "tab-"+id;
            button.addEventListener("click",()=>go(id)); buttons[id]=button; group.append(button);
        }
        nav.append(group);
    }
    document.querySelector(".lab-tabs").remove();
    pageNodes.lab.append(document.querySelector(".lab-hero"),$("lab-config"));
    pageNodes.practice.append($("practice-panel")); $("practice-panel").hidden=false;
    const practiceBoard=document.createElement("div"); pageNodes.practice.append(practiceBoard);
    pageNodes.arcade.append($("arcade-panel")); $("arcade-panel").hidden=false;
    const helper=document.createElement("details"),helperTitle=document.createElement("summary"),arcadeBoard=document.createElement("div");
    helper.className="gts-board-helper"; helperTitle.textContent="Fretboard helper"; helper.append(helperTitle,arcadeBoard); pageNodes.arcade.append(helper);
    pageNodes.progress.append($("progress-panel"),document.querySelector(".arcade-records")); $("progress-panel").hidden=false;
    const progressTabs=document.createElement("div"); progressTabs.className="gts-progress-tabs"; progressTabs.setAttribute("aria-label","Progress categories"); pageNodes.progress.prepend(progressTabs);
    const progressViews={},progressButtons={}; let progressView="practice";
    function selectProgress(id) { if(!progressViews[id]) return; progressView=id; for(const key of Object.keys(progressViews)) { progressViews[key].hidden=key!==id; progressButtons[key].setAttribute("aria-pressed",String(key===id)); } window.dispatchEvent(new CustomEvent("pigts:progress",{detail:{category:id}})); }
    function registerProgress(id,node,label) { progressViews[id]=node; const button=document.createElement("button"); button.type="button"; button.className="secondary"; button.textContent=label; button.addEventListener("click",()=>selectProgress(id)); progressButtons[id]=button; if(["harmony","rhythm","repertoire","listening"].includes(id)&&progressButtons.arcade)progressTabs.insertBefore(button,progressButtons.arcade);else progressTabs.append(button);pageNodes.progress.append(node);selectProgress(progressView); }
    registerProgress("practice",$("progress-panel"),"Practice");
    const arcadeRecords=document.querySelector(".arcade-records"); arcadeRecords.open=true; registerProgress("arcade",arcadeRecords,"Arcade");
    pageNodes.settings.append($("setup-offer"),$("setup-panel"),$("gts-appearance"),$("connection-tools")); $("connection-tools").open=true;
    const home=pageNodes.home,hero=document.createElement("div"),welcome=document.createElement("p"),homeTitle=document.createElement("h2"),intro=document.createElement("p"),setupLink=document.createElement("button");
    hero.className="gts-home-hero";welcome.id="home-player";welcome.className="eyebrow";homeTitle.tabIndex=-1;homeTitle.textContent="What would you like to play?";intro.textContent="Build a skill, learn a song, or turn practice into a game. Choose an area to get started.";setupLink.type="button";setupLink.className="secondary";setupLink.textContent="Guitar connection & guided setup";setupLink.addEventListener("click",()=>go("settings"));hero.append(welcome,homeTitle,intro,setupLink);home.append(hero);
    const cards={lessons:["LESSONS","Interactive lessons","34 playable lesson modules, grouped by difficulty.","M3 4h7l2 3 2-3h7v16h-7l-2 2-2-2H3z M12 7v15"],learn:["START","Learning paths","Guided lessons, favourites, trouble spots and next steps.","M4 4h6l2 3 2-3h6v16h-6l-2 2-2-2H4z M12 7v15"],practice:["01","Practice","Note drills, scales, intervals and finger coordination.","M5 17V5h9v10 M5 17c-4-2-4 4 0 2 M14 15c-4-2-4 4 0 2 M5 8h9"],
        harmony:["02","Harmony & technique","Chord changes, voicings, picking and articulation.","M4 6h16 M4 11h16 M4 16h16 M7 3v18 M12 3v18 M17 3v18 M7 11h5 M12 16h5"],
        rhythm:["03","Rhythm & groove","Timing, strumming, syncopation and silent-click challenges.","M2 12h4l3-7 5 14 3-7h5"],
        lab:["04","Fretboard Lab","Explore the neck, tunings, scales and connected patterns.","M3 5h18v14H3z M3 10h18 M3 14h18 M9 5v14 M15 5v14"],
        repertoire:["05","Repertoire & imports","Import MIDI or Guitar Pro and work on a passage.","M3 6h7l2 3h9v11H3z M15 12v5 M15 17h-3"],
        listening:["06","Ear training","Hear a pitch or phrase, then find it on your guitar.","M3 9v6 M7 5v14 M11 8v8 M15 3v18 M19 7v10 M23 10v4"],
        improvisation:["07","Improvisation","Follow chord tones, develop motifs and leave musical space.","M3 19l6-6 5 2 7-11 M3 5h5 M16 20h5"],
        arcade:["PLAY","Arcade","21 guitar-controlled games. Build streaks and earn medals.","M7 7h10l4 12h-4l-3-4h-4l-3 4H3z M6 11h5 M8 9v5 M16 10h1 M18 13h1"],
        coach:["PLAN","Practice coach","Choose a style and get a focused workout with due reviews.","M5 3h14v18H5z M8 8h2 M12 8h4 M8 13h2 M12 13h4 M8 18h8"],
        progress:["REVIEW","Progress","See your practice history, game records and self-assessments.","M4 21V12h4v9 M10 21V7h4v14 M16 21V3h4v18"],
        settings:["SETUP","Settings & setup","Choose a player and check your guitar connection.","M12 3v4 M12 17v4 M3 12h4 M17 12h4 M5 5l3 3 M16 16l3 3 M5 19l3-3 M16 8l3-3 M8 8h8v8H8z"],
        data:["SAVE","Backup & data","Download your records or restore a private practice backup.","M4 14v7h16v-7 M12 3v12 M7 10l5 5 5-5"]};
    for(const[label,ids]of [["TRAIN & EXPLORE",["lessons","learn","practice","harmony","rhythm","lab","repertoire","listening","improvisation"]],["PLAY & GROW",["arcade","coach","progress"]],["YOUR SYSTEM",["settings","data"]]]){
        const section=document.createElement("section"),h=document.createElement("h3"),grid=document.createElement("div");h.textContent=label;h.className="gts-home-group-title";grid.className="gts-home-grid";
        for(const id of ids){const[kicker,label,copy,path]=cards[id],button=document.createElement("button"),icon=document.createElementNS("http://www.w3.org/2000/svg","svg"),shape=document.createElementNS(icon.namespaceURI,"path"),content=document.createElement("span"),small=document.createElement("small"),strong=document.createElement("strong"),description=document.createElement("span");button.type="button";button.className="gts-home-card";button.dataset.route=id;icon.setAttribute("viewBox","0 0 24 24");icon.setAttribute("aria-hidden","true");shape.setAttribute("d",path);icon.append(shape);small.textContent=kicker;strong.textContent=label;description.textContent=copy;content.append(small,strong,description);button.append(icon,content);button.addEventListener("click",()=>go(id));grid.append(button);}
        section.append(h,grid);home.append(section);
    }
    const homeNotice=document.createElement("p");homeNotice.id="home-notice";homeNotice.className="gts-home-notice";homeNotice.setAttribute("role","status");home.prepend(homeNotice);
    const beginner=document.createElement("details");beginner.className="gts-beginner";beginner.innerHTML='<summary>New to guitar? Start here</summary><ol><li><strong>Connect:</strong> Settings & setup walks you through plugging in and checking your guitar.</li><li><strong>Explore:</strong> Fretboard Lab shows where notes live. A scale is a set of notes; a position is a small area where you can play them.</li><li><strong>Try:</strong> Practice in Wait mode gives you time to find each note. Add timed practice when you are ready.</li><li><strong>Play:</strong> Arcade uses the same tuning and scale. Progress keeps your practice and game records.</li></ol>';
    const learn=document.createElement("button");learn.type="button";learn.textContent="Show me C major pentatonic";learn.addEventListener("click",()=>{if(snapshot?.practice?.active||snapshot?.setup)return;go("lab");void window.pigtsLabBridge?.learnPentatonic();});beginner.append(learn);hero.after(beginner);
    for(const id of ["practice","arcade"]) {
        const row=document.createElement("div"),copy=document.createElement("span"),button=document.createElement("button"); row.className="gts-context"; copy.textContent="Tuning, key, scale and neck range are shared with Fretboard Lab."; button.type="button"; button.className="secondary"; button.textContent="Edit training pattern"; button.addEventListener("click",()=>go("lab")); row.append(copy,button); pageNodes[id].prepend(row);
    }
    const recordsLink=document.createElement("button"); recordsLink.type="button"; recordsLink.className="secondary"; recordsLink.textContent="View arcade records"; recordsLink.addEventListener("click",()=>{go("progress");selectProgress("arcade");}); $("arcade-panel").append(recordsLink);
    function routeSession() { const s=snapshot?.practice; return s?.kind==="arcade" ? "arcade" : s?.kind==="harmony" ? "harmony" : s?.kind==="listening" ? (["motif","space","restricted","chordTones","guideTones","application"].includes(s.listening?.family)?"improvisation":"listening") : s?.kind==="repertoire" ? "repertoire" : s?.kind==="rhythm" ? "rhythm" : "practice"; }
    function updateBanner() { const s=snapshot?.practice; banner.hidden=!s?.active; status.textContent=s?.active ? `${s.title} · ${s.rhythm?.hideCursor?"silent bars":`${s.correct} correct`}${s.simulated ? " · simulated" : ""}` : "";for(const[id,button]of Object.entries(buttons))button.disabled=!!snapshot?.setup&&id!=="settings";switcher.disabled=!!snapshot?.setup;const player=snapshot?.profiles?.find(p=>p.id===snapshot.activeProfile);welcome.textContent=player?`WELCOME, ${player.name}`:"WELCOME TO Pi-GTS";homeNotice.textContent=snapshot?.practiceSaveError||snapshot?.inputCheckSaveError||(!player?"Start with Settings & setup to create your player and save your progress.":snapshot?.setupOffer?"New guitar or input? The optional guided setup will help you get ready.":snapshot?.simulated||snapshot?.audio?.source==="simulated"?"Simulated input is active. Preview sessions do not save player progress.":"");homeNotice.hidden=!homeNotice.textContent;setupLink.disabled=!!s?.active;learn.disabled=!!s?.active||!!snapshot?.setup; }
    function render(id,focus=false) {
        if(!routes[id]) id="home";
        if(snapshot?.setup&&id!=="settings"){id="settings";history.replaceState(null,"","#settings");}
        if(current===id) return;
        const previous=current;
        if(previous) savedScroll.set(previous,window.scrollY);
        current=id;document.documentElement.dataset.gtsPage=id;
        nav.hidden=id==="home";heading.hidden=id==="home";switcher.value=id;
        for(const [key,node] of Object.entries(pageNodes)) { node.hidden=key!==id; buttons[key].setAttribute("aria-current",key===id ? "page" : "false"); buttons[key].setAttribute("aria-pressed",String(key===id)); }
        const board=$("board-panel"); board.hidden=false;
        (id==="practice" ? practiceBoard : id==="arcade" ? arcadeBoard : pageNodes.lab).append(board);
        title.textContent=routes[id][0]; subtitle.textContent=routes[id][1]; document.title=`${routes[id][0]} · Pi-GTS`;
        window.scrollTo({top:savedScroll.get(id) || 0,behavior:"instant"}); if(focus) (id==="home"?homeTitle:title).focus({preventScroll:true});
        window.dispatchEvent(new CustomEvent("pigts:page",{detail:{page:id,previous}}));
    }
    function go(id) { id=id==="board" ? "lab" : id; if(!routes[id]) id="home"; if(snapshot?.setup)id="settings";if(location.hash!=="#"+id) location.hash=id; render(id,true); }
    window.addEventListener("hashchange",()=>render(location.hash.slice(1),true));
    resume.addEventListener("click",()=>go(routeSession()));
    stop.addEventListener("click",async()=>{ const s=snapshot?.practice; if(!s?.active) return; stop.disabled=true; try { await bridge.call("practice/stop",{id:s.id}); } catch(error) { status.textContent=error.message; } finally { stop.disabled=false; } });
    window.addEventListener("pigts:state",event=>{ snapshot=event.detail; updateBanner(); if(snapshot.setup) go("settings"); });
    window.addEventListener("pigts:practice",event=>{ const value=event.detail; if(streamBoot!==value.bootId) { streamBoot=value.bootId; streamSequence=0; } if(value.sequence<=streamSequence) return; streamSequence=value.sequence; snapshot={...snapshot,practice:value.practice}; updateBanner(); });
    $("setup-open").addEventListener("click",()=>go("settings"));
    window.pigtsPages={go,current:()=>current,page:id=>pageNodes[id],registerProgress,showProgress:id=>{go("progress");selectProgress(id);}};
    updateBanner();render(location.hash.slice(1) || "home");
})();
