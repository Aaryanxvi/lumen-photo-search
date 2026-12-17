<div align="center">

<a href="https://aaryanxvi.github.io/lumen-photo-search/"><img src=".github/readme/hero.svg" width="100%" alt="Lumen. Find any photo by describing it. Private AI photo search for the folders you already have. Runs on your device; nothing is uploaded."></a>

<br>

<a href="https://aaryanxvi.github.io/lumen-photo-search/"><img src=".github/readme/open.webp" height="54" alt="Open Lumen"></a>

<sub>Free and open source &nbsp;·&nbsp; No account &nbsp;·&nbsp; Nothing to install &nbsp;·&nbsp; Chrome or Edge on a computer</sub>

</div>

<br>

Lumen is private AI photo search that runs entirely in your browser. Open a folder, describe the photo you need, and find it. Nothing is uploaded, there is no account and there is no server.

<p align="center">
<img src=".github/readme/demo.webp" width="100%" alt="Lumen itself: a search typed into its search box and answered by its results page, then the Places globe in Insights flying to San Francisco and naming it.">
</p>

## What it does

<p align="center">
<img src=".github/readme/f-describe.webp" width="49%" alt="Describe it in your own words. Type what you remember; the closest matches come first. Example: my dog passed out on the couch, 4 results.">
<img src=".github/readme/f-dates.webp" width="49%" alt="Dates and places in the sentence. Example: sunsets from 2015, 3 results, with the year picked out of the sentence.">
<img src=".github/readme/f-text.webp" width="49%" alt="Text inside photos. Signs, receipts and screenshots are read on your device. Example: the generation records sign, 1 result.">
<img src=".github/readme/f-language.webp" width="49%" alt="In your language. Search in 50+ languages. Example in Spanish: fuegos artificiales, 5 results.">
<img src=".github/readme/f-photo.webp" width="49%" alt="Search by photo. Pick one of yours, or paste one from the web, and find the ones like it. Example: a pasted photo of a red car, 4 results.">
<img src=".github/readme/f-sorted.webp" width="49%" alt="Sorted without being asked. Collections, places on a globe, trips and duplicates, in Insights. Example collections: Cities, Beach, Sunsets, Pets, Flowers.">
</p>

- **Search in plain language**, with dates, places and people in the same sentence: "sunsets in Lisbon", "receipts last month", "mum at the wedding".
- **Text inside photos.** Words in screenshots, receipts and documents are read on your device, so an invoice number finds the photo.
- **Videos, similar photos, search by photo**, albums and smart albums, a globe of places, trips.
- **People.** Turn it on and Lumen groups your photos by the faces in them, on your device. Name a person once, then search by name.
- **Free up space.** Duplicates, burst shots and screenshots you likely don't need, added up and ready to review; large videos listed beside them.
- **Your year in photos.** A recap of any year as a short animated story with music; share its cards, or save it as a video.
- **Automatic sync.** Photos you add to a folder are indexed by themselves while Lumen is open. With Lumen Pro, the desktop app also does it in the background, with its window closed.
- **Lumen Pro** (desktop app, paid): quick search on a key from any program, a local MCP server so Claude and other assistants can search your photos, and background sync with the window closed.
- **Google Photos exports.** Open an unzipped Google Takeout folder and Lumen reads the dates, places and people's names Google saved beside each photo.
- **Portable and offline.** Save the index into the folder to search it on any computer. Install it from Chrome or Edge to use it offline.

The full list is in [FEATURES.md](FEATURES.md).

## Privacy

<p align="center">
<img src=".github/readme/privacy.webp" width="100%" alt="0 photos sent. Your folder goes to your browser, where the search model runs on your device. Nothing goes on to the internet; the header lists every connection.">
</p>

Indexing and search run in your browser, with the SigLIP model (through Transformers.js) and Tesseract. The only downloads are the app, the search model (200 to 300 MB, once), the text reader's language data and, only if you switch them on, optional models (other languages, sharper search, faces). Search by photo can open Google Images in a new tab: an image you copy there and paste into Lumen is read on your device, and Lumen itself contacts no other host. The header shows "0 photos sent": click it for every connection Lumen has made. The production build carries a Content Security Policy, so the browser itself blocks any connection that is not on that list.

## How good is the search

Measured with `scripts/eval-search.mjs` on labelled searches (ranking / precision of what is shown / recall):

| Photos | Result |
|---|---|
| A real camera roll | 95 / 93 / 86 |
| 2,500 everyday photos (COCO), 80 object searches | 75 / 85 / 56 |
| 1,145 screenshots, searches never used for tuning | 75 / 67 / 77 |

Screenshots are the hard case: about one shown result in three is wrong there. A change to the search is kept only if the held-out searches and every control set hold up.

## Browsers

Best in Chrome or Edge on a computer: they allow folder access, automatic sync, export to a real folder, clearing out duplicates and the portable index. Other browsers open a folder each visit. Lumen does not run on phones.

## Run it yourself

Needs Node 24.

```sh
npm install
npm run dev      # http://localhost:5173
npm test         # unit tests
npm run build    # the static site, in dist/
```

`dist/` is a static site and can be hosted anywhere. `node scripts/pages-preview.mjs` serves it the way GitHub Pages does (under a repository path, without custom headers). `npm run e2e` runs the end-to-end checks in an installed Microsoft Edge; it needs the dev server and the sample photos (`node scripts/sample-photos.mjs`).

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). To report a security problem, see [SECURITY.md](SECURITY.md).

## Licence

Copyright © 2026 Aaryanxvi. Made by [Aaryanxvi](https://github.com/Aaryanxvi).

Lumen is open source under the [Apache License 2.0](LICENSE): use it, change it and share it, as long as the licence and the [NOTICE](NOTICE) file stay with it and changed files say so.

Lumen builds on other people's work. Their licences and credits are in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

The photos in the pictures on this page are public-domain photos (CC0 or Public Domain Mark) from Flickr; the searches shown are what Lumen returned for them.
