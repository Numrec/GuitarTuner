# Chromatic Guitar Tuner

A mobile-first, installable tuner in plain HTML, CSS and JavaScript. No build step, no libraries, no server. Audio is analyzed on the phone and never recorded or uploaded.

## Features
- Chromatic pitch detection (YIN), A4 = 440 Hz
- Note, octave, frequency, cents offset and needle gauge (green within ±3¢)
- Noise gate and smoothing for steady readings
- Reference tones for standard and alternate tunings (Drop D, half step down, DADGAD, open G and more)
- Keeps the screen awake while tuning, where supported
- Works offline once loaded

## Files
```
index.html      page and PWA meta tags
style.css       dark, mobile-first layout
app.js          audio, pitch detection, wake lock, UI
manifest.json   install settings
sw.js           offline cache
icons/          home screen icons
.gitignore
```

## Deploy to GitHub Pages
1. Create a new **public** repository on GitHub, e.g. `guitar-tuner` (Pages on private repos needs a paid plan).
2. From this folder:
   ```bash
   git init
   git add .
   git commit -m "Add chromatic guitar tuner"
   git branch -M main
   git remote add origin https://github.com/YOUR-USERNAME/guitar-tuner.git
   git push -u origin main
   ```
3. On GitHub: **Settings → Pages → Build and deployment → Deploy from a branch**, choose `main` and `/ (root)`, then **Save**.
4. After a minute or two, open `https://YOUR-USERNAME.github.io/guitar-tuner/`.

If you upload through the website instead, keep the `icons` folder intact and make sure `index.html` is at the top level of the repository.

## Install on your phone
**iPhone / iPad:** open the address in **Safari**, tap **Share** → **Add to Home Screen** → **Add**.

**Android:** open the address in **Chrome**, tap **⋮** → **Add to Home screen** or **Install app**.

Open it once from the new icon while online, allow the microphone, and it will then work offline.

## Using it
Tap **Start Tuner**, pluck one string and let it ring. Turn the peg until the needle is centered and the display is green. Choose a tuning from the menu above the string buttons; your choice is remembered. To add your own, edit `TUNINGS` in `app.js`. Tap a string button to hear its pitch; tap again to stop. The mic is ignored while a tone plays.

## Updating the app
After editing any file, change `v1` to `v2` (and so on) in `sw.js`, then push. Without this, installed copies keep the old cached files. Close and reopen the app once or twice to get the update.

## Troubleshooting
| Problem | Try |
|---|---|
| Permission denied | Allow the microphone in browser or site settings, then reload. |
| No reading | Move the phone closer to the soundhole or amp. For very quiet mics, lower `GATE_OPEN` in `app.js`. |
| Jumpy in a noisy room | Raise `GATE_OPEN` in `app.js`. |
| No reference tone | Turn the volume up. On older iOS, also turn off silent mode. |
| Screen still sleeps | Wake Lock needs a recent OS (iOS 18.4+ for home screen apps) and may be refused in low power mode. |
| Mic fails locally | It needs HTTPS or `localhost`. Run `python3 -m http.server` and open `http://localhost:8000`. |
