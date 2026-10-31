# Muon Desktop — executable learning graphs

Muon is a Windows desktop agent with a persistent graph of executable procedures. A task can retrieve a known procedure, bind new inputs, observe the current environment, ask a question, or use Meta to fill a missing step. Successful repairs create new graph versions. The old Skills/Teach workflow and idle learning are no longer active.

The Electron workspace, mascot, tray, local wake phrase and voice settings are retained. **Conversation** starts a task; **Tasks** shows its graph, history, current node and activity; **Memory** shows remembered facts and corrections.

## Run

Use Node 22.16 or newer, Python 3.12, Windows and an installed Chrome or Edge. From this directory:

```powershell
npm install
python -m pip install -r requirements.txt
npm start
```

Save the Meta API key in Settings. Electron encrypts the saved key for the current Windows user. An ignored local `.env` can supply `MODEL_API_KEY` during development. Do not put keys in task messages or API configuration JSON.

### Connect an existing browser

Muon does not close or restart Chrome or Edge. The first time, open **Settings → Browser** and select **Set up browser bridge**. In each browser profile you want to use, open `chrome://extensions` or `edge://extensions`, enable Developer mode, choose **Load unpacked**, and select the extension folder displayed in Muon. Open **Muon Browser Bridge** from the browser's extensions menu, enter a profile name, and select **Pair this profile**. Return to Muon, select a default paired profile, and save the settings. If an older saved browser profile needs mapping, choose the matching profile in settings.

After pairing, Muon can list tabs across connected profiles, reuse an unambiguous matching tab, or open a background tab in the default profile. It can inspect and act on the selected page and execute task-specific page scripts. Background clicks use synthetic page events so they do not move your pointer or change the active tab; sites requiring a trusted physical gesture may need your help. The browser may display a debugging banner while a tab is attached. Closing the banner or using Muon's Stop control cancels the task and disconnects access without closing the browser. Restricted browser pages and some sites cannot be controlled through the extension.

**Fresh** opens a separate isolated browser with no saved login. **Auto** can use it for public work when no profile is connected; a task requiring an existing profile should report setup or connection problems instead. The old Playwright extension and an explicitly configured local CDP endpoint remain advanced modes; neither is the default.

The local MiniLM encoder downloads on first use and is cached. There is no local conversational LLM yet. Missing encoder/network support falls back to indexed labels; a known executable path can run without new planning calls, but reasoning nodes and unknown tasks still need Meta.

## Use

Give Muon an explicit task with the relevant location or app. For example: “Inspect the PDF in this folder and rename it according to the announcement in the connected browser.” Muon asks for missing personal choices. Answer in the clarification box or by voice. No workflows are preloaded as learned procedures.

When a task needs your input, the desktop app shows the question. While the Muon window is focused, the floating mascot stays in its usual view. When another app is in front or Muon is hidden, the mascot shows the question; a draft entered in either place follows the question to the other. Switching away while a question is pending does not take focus from your other app. A new question arriving while Muon is already in the background requests keyboard focus, subject to Windows rules. Drafts are kept in memory until the question ends or is paused.

Select a single option to send it immediately, or enter a response and choose **Send answer**. **Other** appears when a choice permits a custom answer; lists and structured fields use **Send answer**. File and folder requests offer a chooser. When a question does not describe the fields of an object or list, enter a JSON object or array. Voice answers can use an unambiguous option label or letter; for multiple choices, use labels or letters separated by “and” or commas.

**Later** collapses the floating question without answering it; select the mascot's question indicator or **Answer pending question** in the tray to reopen it. When Muon is not focused, the mascot appears temporarily for a pending question even if it is turned off, and returns to its saved visibility setting when Muon regains focus or the question ends. Closing the main window leaves the prompt available; tray **Quit** exits Muon. After a restart, an interrupted task is paused; resume it in **Tasks** to restore its question.

Show or hide the floating mascot using **Settings → Desktop → Show mascot** or the tray menu. Hiding it does not pause listening or tasks.

Resize the floating mascot by dragging the small handle at its upper-left corner, or use **Settings → Desktop → Mascot size** for mouse, touch, or keyboard adjustment. The selected size is remembered; **Reset size** restores the original size, and **Mascot position → Reset** moves it back to the primary display. If a display is too small for the selected size, Muon fits the mascot to the available space while remembering your preference.

Only one task can be unfinished at a time. Use Tasks to pause, resume or cancel it. **Stop task** and `Ctrl+Alt+Shift+S` cancel work. An interrupted external write remains uncertain until its actual outcome has been inspected. Physical input pauses foreground visual or window-control work; background browser work does not take over the mouse or pause just because you use another tab. Microphone/wake listening is separate from task observation. Minimize/close keeps the tray and mascot available; tray **Quit** exits.

Documented service APIs can be configured in Settings with an ID, `baseUrl`, `documentationUrl`, allowed `methods`, and optional `tokenEnv`. Generic tools support browser controls, Windows accessibility, window placement, screenshots and strokes, files, PowerShell, typed generated JavaScript and approved npm dependencies. Generated scripts require a fixture test before real execution. Their temporary working directory is **not a security sandbox**.

## Validate

```powershell
npm run check
node tests/desktop-flow.cjs
node tests/mascot-resize-flow.cjs
node tests/mascot-visibility-flow.cjs
node tests/question-flow.cjs
node tests/brain-browser.cjs
node tests/brain-workflow.cjs
node tests/brain-native.cjs
node tests/brain-retrieval.cjs
python tests/wake-flow.py
```

The native and desktop probes open controlled windows. To test the resize handle with Windows pointer input, run `node tests/mascot-resize-flow.cjs --native`. To test the question prompt with Windows pointer and keyboard input and its file chooser, run `node tests/question-flow.cjs --native`. These briefly move the pointer over an isolated test mascot. The retrieval probe may download the pinned model. The following optional checks use the configured Meta API on synthetic data:

```powershell
node tests/brain-live.cjs
node tests/brain-native.cjs --live
```

The browser-extension test uses an isolated Chromium profile and local pages; it does not inspect the user's profiles or prove real-account behavior. The combined workflow checks cold graph expansion, reuse with changed inputs, a changed browser control, and reuse after repair against a local website and temporary PDFs. It uses a deterministic test planner. The live file check uses a real Meta-generated graph. Neither is evidence of a real Classroom account. Native drawing uses a controlled canvas; Paint was not found through Windows app discovery on this machine. Physical microphone quality, real Classroom and Paint/Canva/Filmora workflows remain unverified.

See [IMPLEMENTATION.md](IMPLEMENTATION.md) for the architecture, measured scope and remaining limits. Old template-engine probes are retained only under `tests/legacy`; their historical benchmarks do not measure this runtime.


### Text-to-speech providers

In Settings, add an OpenAI-compatible TTS provider with its API base URL, key, model ID, and voice ID. The API must implement `POST /audio/speech` and return WAV when asked for `response_format: wav`. Each saved entry appears under Voice alongside the installed Windows voices. Muon reads task questions, their available choices, results and user-facing errors aloud for typed and spoken requests. Use Test to play a sample on the selected speaker; Stop cancels speech. If the selected voice, key or speaker is unavailable, Muon reports the error rather than silently switching voices or speakers. Keys are encrypted using Windows-backed Electron safeStorage and are not included in normal settings.

`modal_service/tts_service.py` defines a Modal endpoint for `facebook/seamless-m4t-v2-large` and `ResembleAI/chatterbox`, each using voice ID `default`; the former uses English input and output. The service needs an A10G-capable Modal workspace with a payment method and a Modal Secret named `muon-tts-auth` containing a random `MUON_TTS_API_KEY`. Deploy with `python -m modal deploy modal_service/tts_service.py`; append `/v1` to the returned web URL when adding each model as a provider. The endpoint key is separate from Modal account credentials. Model weights are stored in the `muon-tts-model-cache` volume, and GPU and storage usage can incur charges. The SeamlessM4T checkpoint is CC BY-NC 4.0.
