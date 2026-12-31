# Live Subtitles

A free Chrome extension that listens to the video in your tab, writes live subtitles over it, and translates them to Bulgarian or another language.

- Works on YouTube and most other sites, in fullscreen, and in players embedded from another site.
- Speech is recognised on your own computer. The sound is never uploaded, and there is no account or time limit.
- Translation also runs on your computer, with the offline translator that Firefox uses.

## Install

You need Google Chrome 138 or newer or Chromium on Windows, Mac or Linux, including a Raspberry Pi. Phones do not work, because Chrome there has no extensions.

1. Download `live-subtitles.zip` from [this link](https://github.com/alexoff-dev/live-subtitles/raw/main/download/live-subtitles.zip).
2. Unzip it into a folder you will keep. Chrome reads the extension from there every time.
3. Open `chrome://extensions` and turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the `live-subtitles` folder that has `manifest.json` in it.
5. Click the puzzle icon in the toolbar and pin **Live Subtitles**.

To update, replace the files in that folder with the new ones and press the reload arrow on `chrome://extensions`.

## Use

1. Open a video and play it.
2. Click the green Live Subtitles button, or press Alt+Shift+S, then **Start subtitles**.
3. The first start downloads the speech model (about 110 MB) and the translation (about 25 MB for English to Bulgarian). Later starts take seconds.

Drag the subtitles up or down to move them. Click the button again to stop.

**Tips**

- Turn on **Match subtitles to the speech** to show each subtitle at the moment it is spoken. See below.
- **Computer** is chosen for you: PC or Mac, or Raspberry Pi. The Raspberry Pi setup is lighter and starts sooner. Keep **Accuracy** on Faster there.
- Turn on **Keep previous phrase** to see the last two phrases at once.
- Choose the video language instead of "Detect automatically" when you know it. It is faster and more reliable.
- **Better** accuracy uses a larger model (about 250 MB, or 590 MB with a graphics card). Use it on a computer with a good graphics card.
- For video languages other than English, a larger speech model (77 MB, or 206 MB with a graphics card) and another translation file download by themselves. Until it is ready, the subtitles stay in the original language.

## Match subtitles to the speech

Normally a subtitle comes a few seconds after the words. With this option, the extension reads the sound that the player has already loaded, prepares the subtitles about 12 seconds ahead, and shows them on time.

- Chrome asks for access to all websites, because the extension has to be in the page before the player starts, also when the player comes from another site. Reload the video page once after you turn it on.
- The video waits a few seconds at the start and after a skip, while the first subtitles are prepared. Press play if you do not want to wait.
- It works with players that stream in small pieces and keep the sound separate from the picture. On other players, and with protected sound, subtitles come the normal way.

## Speed

Time from the end of a phrase to its subtitle, measured with **Faster** accuracy in Chrome on a 4-core cloud machine with no graphics card:

| Video language | Typical delay |
| --- | --- |
| English | 0.2 to 1.5 seconds |
| French | 1.5 to 2.5 seconds |

The first subtitle appears about 3 to 5 seconds after you press Start, once the models are downloaded. If a computer falls behind, the extension switches to a quicker model by itself. For English, an early version of the line also appears while the person is still talking. Translating a line to Bulgarian adds less than 0.2 seconds, except for the first line. Speed on a graphics card and on a Raspberry Pi has not been measured yet.

## Limits

- Expect mistakes, mostly with loud music, several people talking at once, and names.
- Some paid services protect their sound, so there may be nothing to hear.
- Mute the computer, not the player: a muted player gives the extension silence.
- Croatian speech can be written down but not translated.
- If the tab moves to another site, press Start again.

## Build it yourself

```sh
npm install
npm run build   # makes the dist folder, which you can load in Chrome
npm test
```

`test/run.sh <video.webm> [seconds] [settings JSON]` runs the extension in a real Chrome on Linux. Put the video in `test/`.

Speech models, downloaded from Hugging Face on first use: [Moonshine base](https://huggingface.co/onnx-community/moonshine-base-ONNX) for English, [Whisper](https://huggingface.co/onnx-community/whisper-base) for other languages and for detecting the language, and [Silero VAD](https://huggingface.co/onnx-community/silero-vad) to find speech. Translation uses Mozilla's [Firefox translation models](https://github.com/mozilla/translations) and the [Bergamot translator](https://github.com/browsermt/bergamot-translator) (MPL-2.0). The speech models run with [Transformers.js](https://github.com/huggingface/transformers.js) and [ONNX Runtime](https://github.com/microsoft/onnxruntime).
