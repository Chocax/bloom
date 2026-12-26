<div align="center">

<img
  src="https://github.com/user-attachments/assets/962887ec-636b-4e0f-90eb-0862c0feefca"
  width="76"
/>

# Bloom

<br/>

<img width="1920" height="1080" alt="Bloom Hero" src="https://github.com/user-attachments/assets/22041f25-a69e-457d-80d9-7dfbfbed2d29" />

</div>

https://github.com/user-attachments/assets/fa7f949b-d9c3-4a92-b00d-e1132c0f3ff1

<p align="center">
  <a href="https://github.com/little-systems/bloom/releases/latest"><strong>Download for Windows</strong></a>
  &nbsp;·&nbsp;
  <a href="https://bloom.sehaz.space">Website</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/little-systems/bloom/releases">Release notes</a>
</p>

---

Bloom makes your Windows desktop feel alive.

Every transition is a physics simulation. Every element responds to touch. Every pixel is in motion.

It's two ideas working as one: **the Island** — a notch at the top of your screen for music, quick controls, calendar, system stats and live activity — and **the Dock** — a taskbar that actually replaces your Windows taskbar instead of hiding inside it.

---

## The Island

<img width="860" alt="Hovering over the Island, opening Command Center, then moving through System, Connected Devices and Calendar" src="docs/screenshots/island.gif" />

A small living notch at the top of your screen. Resting, it's just your clock. Hover and it opens up with the little things you check all day. Click and it blooms into the view you left off on; scroll or swipe to drift between them. Width, height, corners and position all move on their own springs, so nothing snaps or cuts.

- **Command Center** — Wi-Fi and Bluetooth (with their networks and devices a click deeper), dock and notch modes, sound output and input switching, and a power menu for lock, sleep, restart and shut down sit alongside quick buttons for Do Not Disturb, energy saver, night light, dark mode, mic mute, keep awake, system tray, notifications and Settings. Volume and brightness sliders are right there too — click the speaker or sun to tuck them down, click again to bring them back. Press and hold a tile to rearrange the Command Center on the spot, or build your own layout in Settings.
- **Calendar & Timer** — Your month at a glance with a flip-clock focus timer beside it. Pick a preset, hit start, and let the notch keep time while you work.
- **System** — A quiet, live look at CPU, memory, storage, network and graphics, only while it's open. Turn it on in **Settings → Notch → Panels → System**.
- **Connected Devices** — Battery and audio details for the things you're wearing or plugged into, and illustrated little hellos when a Bluetooth device, USB drive, webcam or audio gadget connects — even if the notch was hiding.
- **Live activities & AI agents** — Music, a running timer, your shelf and your coding agents settle in as bubbles beside the notch. Connect Claude Code, Codex or OpenCode and Bloom shows when they're working, when they need you and when they're done.

### Music

<img width="860" alt="Sierra Leone by Frank Ocean playing in the Island: a compact notch with visualizer and album art expands into the full music player" src="docs/screenshots/music.gif" />

The Island becomes your now-playing bar. Album art, track info, play/pause, skip, seek and volume sit right in the notch, with a visualizer that moves with the song. Click the album art to open the full player, or leave it folded as a little visualizer and album art beside the clock. Classic and compact layouts, ambient glow and compact glow are all yours to tune.

### The Shelf

<img width="860" alt="Dropping files and a text snippet onto the Island opens the Shelf, then collapses it to a bubble with the item count" src="docs/screenshots/shelf.gif" />

Drop files or selected text onto the notch to keep them close. Images, PDFs, Office documents and other files show real previews, text snippets copy with a click, and anything can be dragged back out. There's room for ten things at a time; they last for the session unless you ask Bloom to remember them.

### Volume & brightness HUDs

Volume and brightness show up as slim cards at the screen edge instead of the same old Windows boxes. Hover the edge to invite them in, drag to adjust, and open the volume card to balance each app on its own. Pick which edge each one uses in **Settings → Overlays**.

---

## The Dock

<img width="1090" alt="The Bloom Dock on a wallpaper of framed paintings, showing a window preview card for a Notepad window" src="docs/screenshots/dock.jpg" />

A taskbar with a pulse. Bloom moves into the taskbar's place on your desktop, so your apps sit right at the bottom edge where they belong — and the real taskbar comes back the moment you leave. Hover an icon for a peek at its windows, drag to rearrange, right-click for the usual menu.

- **Feels like home** — Start, pinned and running apps, window previews on hover, right-click menus, middle-click for a new window, and Win+1…9 for your pinned row. A fresh install already knows the apps pinned to your taskbar.
- **Room to rearrange** — Drag apps to reorder, pull one in from Start, drop a file on its icon to open it there, or hold a file over a running app to bring its window forward. Fixed, Smart and Peek let the Dock settle in how you like; Adaptive stretches it like a proper taskbar while a window is maximized.
- **Dock extras** — Keep drives, folders and the Recycle Bin tucked beside your apps, on whichever side feels right.
- **Hidden tray icons** — The icons that usually hide in the corner get a cozy popover of their own, native menus included.
- **Web apps feel at home** — PWAs and browser apps get their own icon and identity instead of disappearing into the browser.
- **A dock that's yours** — Icon-only minimalism, a divider when you want one, Task View if you use it, custom icons, and a Start button you can dress up or replace with your own art.

---

## Make It Yours

<img width="1100" alt="Bloom Settings opened to the About tab, showing the Bloom logo, wordmark and version over a gallery wallpaper" src="docs/screenshots/settings.jpg" />

- **Make it feel like yours** — Dark, Light, a custom color or Adaptive Accent, with opacity, saturation, edge shine and rounded screen corners.
- **Shape your screens** — Choose which views the notch holds, arrange the widgets beside the clock (weather, battery, CPU, RAM, disk, network), build your own Command Center layout, place the HUDs and pick a size that feels right.
- **A first run that helps** — Setup walks you through the Island, Dock, overlays and preferences with a live preview of your desktop. Replay the tour anytime from **Settings → General**.
- **Tinker if you want to** — Every option lives in a plain `settings.json`; edits apply live, and Settings can export or import your setup. Keys are documented in [SETTINGS.md](SETTINGS.md).
- **In your language** — English, Русский, Français, Español, Italiano, Português (Brasil) and Português (Portugal), with English filling in the gaps. Help add more in [TRANSLATING.md](TRANSLATING.md).

---

## Under the hood

A Rust backend that speaks directly to Windows.

Global hooks catch keys before Windows sees them. WASAPI listens to system audio in real time. COM looks after your media sessions. Native Windows APIs manage Wi-Fi, Bluetooth, USB, battery, audio devices and performance counters — all driven by one spring-timed compositor.

The whole thing sleeps when you don't need it. The visualizer rests when the music stops. The System panel only samples while it's open. The cursor monitor hides when the dock is gone. Thumbnails refresh on focus.

It's fast because it has to be.

Native **x64** and **ARM64** builds are available, and built-in updates pick the right one for your PC.

---

## 🛡️ Microsoft Defender

Some users may see a Microsoft Defender warning when installing Bloom.

The executable was submitted directly to Microsoft for analysis. Microsoft reviewed the file and confirmed that it **does not meet their criteria for malware or potentially unwanted applications**, and **the detection has been removed**.

<p align="center">
  <img width="800" alt="Microsoft Security Intelligence" src="https://github.com/user-attachments/assets/67ddddde-9c68-4338-a0f2-c5645e416514" />
</p>

<details>
<summary>Still seeing the detection?</summary>

Your system may still have the previous Defender signature cached. Microsoft recommends updating your Defender security intelligence.

Open **Command Prompt as Administrator** and run:

```cmd
cd "C:\Program Files\Windows Defender"
MpCmdRun.exe -removedefinitions -dynamicsignatures
MpCmdRun.exe -SignatureUpdate
```

</details>

## Get it running

**Download** the latest build from [Releases](https://github.com/little-systems/bloom/releases/latest). Pick `x64` for most PCs, or `arm64` for Windows on ARM (Snapdragon and other ARM64 PCs).

This repository is the Windows home. Bloom also has native builds for [macOS](https://bloom-for-mac.vercel.app) and [Linux](https://bloom-for-linux.vercel.app).

Or build from source:

```bash
git clone https://github.com/little-systems/bloom.git
cd bloom
bun install
bun run tauri dev
```

You'll need [Rust](https://rustup.rs/) and [Bun](https://bun.sh/). That's it. On Windows on ARM, also install the Visual Studio C++ ARM64 build tools and the Clang component, and put Clang on `PATH` (the `ring` crate needs it).

---

## Contributing

Bloom is open source.

Found a bug? Open an issue.
Have an idea? Open a feature request first — we'll agree on the approach before you write code. See [CONTRIBUTING.md](CONTRIBUTING.md).
Want to just say it's cool? A star goes a long way.

## Translations

Help bring Bloom to your language — no coding needed. See [the translation guide](TRANSLATING.md). Partial translations are welcome; untranslated messages use English.

## Keep it blooming

Bloom runs on spring physics. I run on coffee.

[Buy me a coffee ↗](https://buymeacoffee.com/sehaz)

Licensed under [GPLv3](LICENSE).

---

<div align="center">

**Your desktop is waiting.**

</div>
