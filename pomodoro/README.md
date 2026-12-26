# Focus timer · Akong'a Labs issue 1

Open **index.html** in desktop Chrome. It contains the entire timer. No account, installation, external assets or network requests are needed. Enter 1–999 whole minutes. Click Start or press Space. Pause retains the remaining time. Editing a paused duration starts a fresh session. Completion restores the chosen duration without automatically starting a new session.

[Demo with audio](demo.mp4) · [Browser test output](results.png)

## Background behavior

Starting or resuming schedules a two-pulse beep on the Web Audio clock during the user gesture. The countdown uses a wall-clock deadline. A delayed repaint cannot subtract extra time. Pausing cancels the scheduled source. When the clocks drift apart the timer requeues a future alarm, leaving an alarm already playing alone.

Chrome can throttle background callbacks. A hidden tab may display a stale second until the next repaint. Muting a tab, blocking sound at the site or OS, suspending the audio device, discarding a tab or sleeping the computer can prevent or delay the beep. Keep the tab open and unmuted. If necessary, allow Sound in Chrome site settings and resume. The page cannot detect every downstream mute. The title and live status still signal completion. If desktop notifications are already allowed and the tab is hidden, it also requests a silent visual notification. No permission prompts or microphone access.

## Reproduce

From this directory, with desktop Chrome, Node 24 and Bun installed, run:

```sh
cd tests
bun install --frozen-lockfile
bun run build
bun test
bun run dev
```

The optional build checks the inline script and copies the page to tests/dist. The dev server listens only on 127.0.0.1:4173. Tests require a desktop session. They launch temporary Chrome profiles, without touching your normal profile.

- UI checks cover bounds, invalid input, keyboard access, narrow layout, pause/edit, reset, and Chrome default, blocked and allowed sound/notification preferences. They advance the wall clock for fast finish checks. A separate simulated AudioContext failure checks the warning and recovery.
- The background test uses one real minute, the shortest valid input. It pauses and resumes, switches to another tab, verifies the page is hidden with about 30 seconds remaining, and measures the alarm signal before speaker output. It checks that the cancelled alarm never fires and the timer resets. The browser output is muted during automation. This measures generated sound, not physical speaker volume.
- To check audible output manually, set one minute, press Start, switch tabs at 00:30 and listen for two pulses while staying in the other tab. Check the finished status and 01:00 on return. Repeat with Sound blocked and then allowed.
