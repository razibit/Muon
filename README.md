# Muon Desktop

A Windows 11 prototype that learns a file-naming procedure from a demonstration, reuses it with new values, and checks the source page and the resulting file. It also supports a small set of natural-language browser actions and direct Windows accessibility controls. It is an early slice of the broader agent, not universal computer automation.

## Start

The project is already installed in this workspace. Run `npm start` from this folder to build and open Muon. Minimize or close the window to keep Muon in the system tray; use **Quit** in the tray menu to exit. Requirements for a fresh installation are Node 22, Python 3.12, PowerShell 7, Chrome, `npm install`, and `python -m pip install -r requirements.txt`.

Add the Meta API key in Settings; Windows encrypts the saved key for the current user. A local `.env` file can also supply `MODEL_API_KEY` and is ignored by Git. The browser profile and memory live in the Electron user-data directory. Do not share the `.env` file or the browser profile.

## Teach a Classroom-to-file procedure

1. In the panel, open the dedicated browser and sign into Google Classroom yourself.
2. Choose the folder containing the demonstration file and start watching.
3. Select the relevant instruction text on the visible page, then use **Capture selected instruction**.
4. Rename one file in the selected folder yourself. Click **Finish & learn**.
5. Review the candidate template and inputs. Select a different file, provide new values, and click **Run and verify** or say/type **run the skill**.
6. If the instruction page changes, review it and demonstrate a revision using the panel's update option. A revised skill is saved as a new version.

The agent refreshes the source page before reuse. It stops if the selected instruction disappears or the page's visible text changes. Unrelated page changes can also trigger this conservative stop. A rename uses a same-volume hard link followed by deletion of the original name, and is verified; filesystems without hard-link support cannot use this operation.

The folder index is limited to 5,000 files per selected folder. Search results are checked for current existence. A watcher refreshes the index when changes are observed.

## Browser, Windows, and voice

- Ask for a supported browser action in the text field or voice conversation. The agent plans against visible controls and uses semantic browser actions. It reports observable changes; review the page for the actual result. Websites are not accessed through their service APIs or hidden endpoints.
- **Control a Windows app** inspects accessible controls and can invoke a selected button. Some applications expose incomplete accessibility information.
- Choose **Click to talk** or **Hey Muon** in Settings. The wake phrase is recognized on-device; command audio is sent to Meta only after activation. Click **Talk to Muon** in the mascot or conversation composer to start or resume voice input. A pause or ending phrase submits it. Windows speaks responses, and microphone audio is suppressed while Muon thinks or speaks. Use **Pause listening** in the mascot or tray menu to mute the microphone. **Stop task** cancels current work and returns Muon to a state where you can start a new instruction. Set the microphone, speaker, voice, volume and pause length in Settings.
- For a fresh installation, run `powershell -ExecutionPolicy Bypass -File scripts/setup-wake-model.ps1` to download and verify the offline wake model. If wake detection fails, select **Click to talk**.
- **Stop** and `Ctrl+Alt+Shift+S` cancel queued work and model requests. Browser-to-file tasks pause after detected physical input; automatic takeover detection for native-button actions remains incomplete. A dispatched external action may already have occurred, so inspect the current state before retrying.

After a skill has been verified, the prototype can group a few browser interaction labels and ask at an idle pause what you were doing. It does not capture field values or passwords. These observations become tentative goals and user answers, not automatically trusted executable skills. Background calls are rate-limited and capped at an estimated $10/day by default; set `BACKGROUND_DAILY_LIMIT` locally to change it. Provider billing and credit balances are not verified by this estimate.

## Verification and current limits

`npm run check` builds the application and runs unit tests. `node tests/desktop-flow.cjs` (isolated profile), `python tests/wake-flow.py`, `node tests/fixture-flow.cjs`, `node tests/browser-plan.cjs`, `node tests/native-flow.cjs`, and `node tests/cancellation-flow.cjs` run integration probes that open controlled windows. The fixture tests are not evidence of a real Classroom account or a human demonstration. `benchmarks/fixture-results.json` records a small local comparison; it is not evidence of general reliability or performance.

Real Classroom login and teaching, a physical microphone conversation, broader native apps, automatic conversion of passive observations into executable procedures, general cross-application planning, visual fallback, and a wider benchmark remain unverified or unfinished. See `IMPLEMENTATION.md` for the current boundaries.




