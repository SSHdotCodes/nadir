# Nadir

**Dark mode for every website, designed on your device by a small AI model.**

Nadir is a browser extension for Chrome, Edge, Brave, Arc, Aside and other Chromium browsers. When a site has no
dark mode, a 13.7M-parameter int8 model reads the page's colours, images, and local visual context and designs a dark
theme for that specific site, the way the site's own designers would: brand colours stay recognizable, surfaces keep
their hierarchy, text stays readable over both cards and bright hero scenes, and logos, icons and formulas stay visible.
Photos and videos are never recoloured.

Everything runs locally in the browser (`onnxruntime-web`, WASM). There are no accounts, no servers and no analytics.

## Demos

### Nadir v4.0.0 comparisons (Original Light | Dark Reader 4.9.135 | Nadir v3.0.0 | Nadir v4.0.0)

First visits in fresh Chromium MV3 profiles on strictly held-out sites, rendered simultaneously by
[`training/ext_render.py`](https://huggingface.co/ProCreations/nadir/blob/main/training/ext_render.py).

![fly.io: 4-way comparison](docs/demos/v4-fly.png)

**Fly.io.** The new 5-way `scrim` treatment applies a smooth dusk scrim to the bright sky hero illustration so the headline and subtext stay razor-legible instead of disappearing on pastel sky, while keeping the purple wordmark, coral button, and artwork intact.

![vanta.com: 4-way comparison](docs/demos/v4-vanta.png)

**Vanta.** Deep violet brand hero, crisp white Vanta wordmark, darkened floating chat widget (left white in v3), and recovered white customer logo strip at the bottom.

![bubble.io: 4-way comparison](docs/demos/v4-bubble.png)

**Bubble.** Preserves the `.bubble` header wordmark (lost in Dark Reader and v3), keeps the warm amber-to-plum gradient hero, and styles the cookie card cleanly.

![atera.com: 4-way comparison](docs/demos/v4-atera.png)

**Atera.** Recovers both the crisp white `ATERA` wordmark and the entire customer logo strip (`ENGIE`, `BOEING`, `LAMPS PLUS`, `Marriott`, `WTG ENERGY`) while leaving the full-color product dashboard untouched.

![usembassy.gov: 4-way comparison](docs/demos/v4-usembassy.png)

**U.S. Embassies.** Crisp white header title and dropdown, bright legible links, preserved U.S. flag and Department of State seal, and darkened side feedback tab.

### Side-by-side demos

Left: the page as published. Right: the same page with Nadir.

![geogebra: light page and Nadir dark mode side by side](docs/demos/geogebra.jpg)

**GeoGebra.** The purple brand color and the illustration keep their colors; surfaces and text go dark.

![python: light page and Nadir dark mode side by side](docs/demos/python.jpg)

**python.org.** The brand's blue and yellow stay, and the code sample keeps its syntax colors.

![mathworld: light page and Nadir dark mode side by side](docs/demos/mathworld.jpg)

**Wolfram MathWorld.** Formula images are recolored so they read on the dark page; the rendered sphere keeps its colors.

![hackernews: light page and Nadir dark mode side by side](docs/demos/hackernews.jpg)

**Hacker News.** The orange header stays; the beige page becomes a warm dark grey.

![addtoany: light page and Nadir dark mode side by side](docs/demos/addtoany.jpg)

**AddToAny.** The light sunburst texture behind the hero is removed, the dark wordmark turns light, and the share buttons keep their brand colors.

![pypi: light page and Nadir dark mode side by side](docs/demos/pypi.jpg)

**PyPI.** Badges, code blocks and the blue header keep their colors and hierarchy.

![wikipedia: light page and Nadir dark mode side by side](docs/demos/wikipedia.jpg)

**Wikipedia** has its own dark theme, so Nadir switches that on instead of designing one.

## What it does

1. **Already dark? Left alone.**
2. **Has its own dark mode? Nadir turns it on.** It switches on the site's own `prefers-color-scheme` rules or
   dark class/attribute toggles.
3. **No dark mode? The model designs one.**
   - **Palette model (`NadirNetV4`, 10.93M int8):** 10-layer relation-biased transformer redesigns every colour in its role — background, text, border, shadow, gradient and SVG paint — trained on **26,660** classic and modern SaaS/AI sites (`4,442` render-mined failure pages upweighted).
   - **Dual-stream element head (`ElemNetV4`, 2.73M int8, SigLIP-2 distilled):** Reads each `64×64` element thumbnail, `64×64` local page-context crop, and 52 visual/layout features to choose a 5-way treatment:
     - *keep*: photos, artwork, colourful logos.
     - *invert*: dark glyphs, formulas, line art, with hues preserved.
     - *adapt*: dark text in a logo turns light while brand colours stay and white sticker boxes are flood-fill removed.
     - *remove*: light textures behind content.
     - *scrim* **(new in v4):** tasteful dusk scrim on bright sky/pastel hero images and `<video>` backdrops directly under light text, preventing white-on-bright-hero legibility failures without dimming ordinary photos.
   - **Deterministic guards & multi-tab reliability (new in v4):**
     - Contrast, hue, elevation, and deferred glaring-white-block rescue (`rescueRenderedDOM`).
     - Serialized WASM session queues in `offscreen.js` prevent ONNX Runtime Web collisions when opening many tabs at once.
     - Background-tab `frames()` timer fallback ensures links opened in background tabs are already dark when you switch to them.

**Speed and size (v4.0.0).** Both graphs are 100% per-channel GPU GPTQ 8-bit quantized: **12.07 MB** for `NadirNetV4`
(`10.93M` params, `dE_vs_fp32 = 0.00021`) and **4.81 MB** for `ElemNetV4` (`2.73M` params, `99.97%` decision agreement
with fp32, `100.0%` 5-way agreement) — **16.88 MB** combined. In live Chromium WASM across held-out sites, median model
inference is **48 ms** on Modern SaaS (`68 ms` on Classic Web, faster than v2's `92 ms`). Revisits reuse the cached
palette (`MODEL_VERSION = 9`) instantaneously.

**Benchmarks (`376` strictly domain-disjoint held-out live sites: `224` Classic Web + `152` Modern SaaS/AI, simultaneous blind pairwise judging):**

| Benchmark | Matchup | Blind Judge | W – L – T | Win Rate (excl. ties) | Clear ≥2-pt W : L | Mean Score |
|---|---|---|---:|---:|---:|---:|
| **Classic Web (`224` sites)** | **v4.0.0 vs. Dark Reader 4.9.135** | **Claude Sonnet 5.5** | **145 – 63 – 17** | **69.7%** | **80 : 34** | **6.49 vs. 5.80** |
| **Classic Web (`224` sites)** | **v4.0.0 vs. Nadir 2.0.1** | **Claude Sonnet 5.5** | **103 – 63 – 58** | **62.0%** | **48 : 29** | **6.43 vs. 5.90** |
| **Classic Web (`224` sites)** | **v4.0.0 vs. Nadir v3.0.0** | **Claude Sonnet 5.5** | **77 – 64 – 83** | **54.6%** | **40 : 18** | **6.50 vs. 6.21** |
| **Classic Web (`224` sites)** | **v4.0.0 vs. Nadir v3.0.0** | **Qwen3.8-27B-FP8** *(held-out)* | **65 – 45 – 114** | **59.1%** | **39 : 25** | **7.79 vs. 7.48** |
| **Modern SaaS (`152` sites)** | **v4.0.0 vs. Dark Reader 4.9.135** | **Claude Sonnet 5.5** | **101 – 40 – 11** | **71.6%** | **77 : 27** | **6.83 vs. 5.69** |
| **Modern SaaS (`152` sites)** | **v4.0.0 vs. Dark Reader 4.9.135** | **Qwen3.8-27B-FP8** *(held-out)* | **101 – 28 – 23** | **78.3%** | **62 : 19** | **8.12 vs. 7.14** |
| **Modern SaaS (`152` sites)** | **v4.0.0 vs. Nadir v3.0.0** | **Qwen3.8-27B-FP8** *(held-out)* | **33 – 16 – 103** | **67.3%** | **23 : 6** | **8.14 vs. 7.74** |
| **Combined (`376` sites)** | **v4.0.0 vs. Dark Reader 4.9.135** | **Claude Sonnet 5.5** | **246 – 103 – 28** | **70.5%** | **157 : 61** | **6.63 vs. 5.76** |
| **Combined (`376` sites)** | **v4.0.0 vs. Nadir v3.0.0** | **Claude Sonnet 5.5** | **111 – 104 – 161** | **51.6%** | **57 : 33** | **6.56 vs. 6.36** |
| **Combined (`376` sites)** | **v4.0.0 vs. Nadir v3.0.0** | **Qwen3.8-27B-FP8** *(held-out)* | **98 – 61 – 217** | **61.6%** | **62 : 31** | **7.93 vs. 7.59** |

On **Claude Haiku 5.5** across all `376` held-out sites, Nadir v4.0.0 beats Dark Reader 4.9.135 **262–102–13** (`72.0%` excl. ties; **79.5%** on Modern SaaS, `116–30–6`), beats Nadir 2.0.1 **125–76–23** (`62.2%`), and beats Nadir v3.0.0 on Modern SaaS **55–49–48** (`52.9%`, `21 : 11` clear wins) and overall (`71 : 46` clear wins, mean `6.68 vs. 6.45`).

The model, its open weights, training scripts, and full per-site evaluation logs are on Hugging Face:
**[ProCreations/nadir](https://huggingface.co/ProCreations/nadir)**.

## Install

1. Download `nadir-extension.zip` from the [latest release](../../releases/latest) and unzip it. Or clone this
   repository and use the `extension/` folder.
2. Open `chrome://extensions` (`edge://extensions`, `brave://extensions`, …) and turn on **Developer mode**.
3. Click **Load unpacked** and choose the unzipped folder (the one containing `manifest.json`).

The toolbar badge shows what Nadir did on each site:
- `AI`: the model designed the dark mode.
- `ON`: the site's own dark mode is on.
- `OFF`: Nadir is turned off there.
- No badge: the site was already dark.

The popup can turn Nadir off for a site or everywhere.

Nadir works alongside content blockers such as uBlock Origin Lite. Removed ads simply aren't part of the
palette; ads that remain are treated as images and never recoloured.

## Privacy and permissions

- The page is analysed and the model runs inside your browser. Nothing about the pages you visit is sent anywhere.
- Nadir caches the palette it designed for each site in the extension's local storage, so revisits are instant.
  Nothing from an incognito window is stored, so the per-site switches in the popup are off there.
- `<all_urls>` host access lets Nadir:
  - restyle any site;
  - read cross-origin stylesheets and images that the page itself already loads, from the extension's own
    context, to measure them.
- `offscreen` hosts the model (`onnxruntime-web`) in a hidden extension page shared by all tabs.
- `scripting` registers a small main-world script the engine needs to see stylesheets the page builds in
  JavaScript.
- `tabs` lets Nadir take a screenshot of the active visible tab only when needed to measure inline SVG logos or
  large hero images with overlaid text while the page is still light; the screenshot never leaves the extension.
- `declarativeNetRequestWithHostAccess`: the extension's own requests for a page's images and stylesheets carry no
  Referer. When a host refuses one (some serve images only to their own pages), it is asked once more with the page's
  origin as the Referer, as the page's own request had, unless the page or the element sets a no-referrer policy.
  These rules apply only to requests the extension itself makes, never to the page's requests.
- `storage` and `unlimitedStorage` hold the per-site cache and your settings.

## How it works

| Piece | File |
|---|---|
| Page analysis: every colour in its role, structure relations, and every visible image, background, sprite, `ctx64` context crop, and pseudo-element icon (`FI=52`) | `extension/lib/extract.js` |
| Model inputs and outputs, 5-way element decoding (`scrim`), and design guards (contrast, hue guard, invisible-stays-invisible) | `extension/lib/nadir-infer.js` |
| Palette lookup for colours the model did not see, `scrim` CSS filter, flood-fill white-box matting, and chromatic dark-ink image adaptation | `extension/lib/nadir-map.js` |
| Patched [Dark Reader](https://github.com/darkreader/darkreader) 4.9.133 dynamic engine (MIT): stylesheets, inline styles, shadow DOM and dynamic content, asking Nadir for every colour and image | `extension/lib/darkreader-nadir.js` |
| Serialized offscreen WASM model runner (page graph + dual-stream element graph) | `extension/offscreen.js` |
| Content script, per-site cache (`MODEL_VERSION = 9`), deferred glare rescue, and background-tab handling | `extension/content.js` |
| Models: 8-bit GPTQ palette model (`12.07 MB`), 8-bit GPTQ element model (`4.81 MB`), and calibration metadata (`T = 1.101`) | `extension/model/` |

## Updating the model

The release ships the 8-bit GPTQ page model (`extension/model/nadir.onnx`, the same file as `onnx/nadir-int8.onnx` on
Hugging Face), the 8-bit GPTQ element graph (`extension/model/nadir-elem.onnx`, `onnx/nadir-elem-int8.onnx`) and its
calibration metadata (`nadir-meta.json`, `T = 1.101`).
- **Full-precision models:** `onnx/nadir-fp32.onnx` (`43.85 MB`) and `onnx/nadir-elem-fp32.onnx` (`10.94 MB`) are also on Hugging Face alongside unified PyTorch `model.safetensors`.
- **v4 compatibility note:** v4 models expect `52` image features, `64×64` element thumbnails, `64×64×3` local context patches (`e_ctx`), and output 5-way treatments (`keep`, `invert`, `adapt`, `remove`, `scrim`), so always update the runtime scripts alongside the ONNX files.

## License

- Nadir's code and models: Apache-2.0.
- The bundled Dark Reader engine: MIT (`extension/lib/DARKREADER-LICENSE`).
- `onnxruntime-web`: MIT.
