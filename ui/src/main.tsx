import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { RecorderMixerWindow } from "./views/RecorderMixerWindow";
import { blockNativeBrowserChrome } from "./blockNativeChrome";
import { isKioskDisplay } from "./keyboard/mode";
import "./index.css";
import "./views/Recorder.css";

if (isKioskDisplay()) {
    document.documentElement.setAttribute("data-mfx-kiosk", "true");
}

blockNativeBrowserChrome();

ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
    {new URLSearchParams(window.location.search).get("recorderWindow") === "mix" ? <RecorderMixerWindow /> : <App />}
    </React.StrictMode>
);
