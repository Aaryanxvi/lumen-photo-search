# Lumen: feature list

Private AI photo search that runs entirely in your browser. You choose a folder and Lumen indexes it on your device. Nothing is uploaded and there is no account.

## Search
- **Plain-language search.** Describe what you remember ("dog at the beach", "whiteboard notes"). Only photos that match are shown, best first. Broad searches ("terminal", "group of people") keep every strong match, vague ones keep few, and when nothing matches Lumen says "No photos match your search" and shows no photo (searches in other scripts, such as Chinese or Hindi, still show their closest photos unless sharper search is on). "Show more" under the results adds the next 60 closest photos, for searches that match more than what is shown. Checked on screenshots, a real camera roll and 2,500 everyday photos labelled by others, not only on the photos it was tuned on.
- **Filters in the same sentence:**
  - dates: "beach photos from 2024", "receipts last month", "snow in December";
  - places: "sunsets in Lisbon";
  - people, in a Google Photos export: "mum at the wedding", "Alice and Bob in Lisbon" (see Library).
- **Text inside photos.** Words in screenshots, receipts, documents, slides full of formulas and photos of a screen are read on the device, word by word, so an invoice number or a command finds the photo. Whole words count, plurals included ("map" does not find "roadmap"; "portfolios" finds "portfolio"), and a few words may sit between yours ("first order logic" finds "first-order predicate logic"). When the words you typed are in your photos, those come first, next to photos that clearly show it.
- **Find similar.** Start from any photo and see the ones most like it.
- **Videos.** Lumen searches moments inside videos (MP4, MOV, M4V, WebM) and opens them at the matching moment.
- **The search box.** As you type, it shows how it read the sentence ("Searching for sunset · Lisbon × · 2025 ×"), and any part can be taken out with its ×. On focus it suggests recent searches, your places and what is in your photos; arrow keys and Enter choose. Search settings sit behind the sliders button, and whatever is switched on shows as a labelled chip in the box.
- **Search by photo.** Drop or paste a photo onto the search box, or pick one from its settings, to find photos like it. A place or date typed with it narrows the results.
- **Any language.** Search in 50+ languages (search settings). A query in a non-Latin script switches automatically. The language model (about 225 MB) downloads once, on first use.
- **Sharper search.** On computers with a graphics card, one switch in the search settings scans your photos again with a larger model (SigLIP2-Large, about 750 MB, downloaded once) in the background, at roughly half a second a photo on built-in graphics. Search switches to it when it is done: on screenshots it finds noticeably more of the right photos, and it reads other languages itself.
- **Search while indexing.** Big folders become searchable after the first photos, and indexing can be paused and resumed. Closing the tab loses nothing: every photo indexed so far is kept, and indexing carries on with the rest by itself when Lumen is opened again (or with one click on Continue indexing, if the browser asks for the folder again).
- **Year filter.** One click narrows the results to one year.
- **Best match first.** The top result gets the large tile when it is likely right (a clear match, or the photo contains the words); otherwise every result is the same size.

## Browse
- **Big photo grid.** An edge-to-edge mosaic where each tile follows the photo's shape. More photos load as you scroll.
- **Full-screen viewer.** Shows date, place, size and camera, with previous and next photo.
- **Back to the library.** Search results, albums, places and every other set of photos have a Library button above the heading that returns to all photos and clears the search.
- **Select mode.** Press the Select button (top right) and pick photos. Clicking a photo outside select mode opens it.
- **Keyboard shortcuts.** Press `?` in the app for the list:
  - `/` or `Ctrl K` to search;
  - `1` and `2` to switch views;
  - arrow keys to move between photos, `Enter` to open one;
  - `S` for select mode, `Ctrl A` to select all;
  - `F`, `A`, `S` and `D` in the viewer.

## Library
- **Multiple folders and drives.** Add your Pictures folder, external drives and old backups, and search them together. Remove a folder at any time; your files are never touched.
- **iPhone photos.** HEIC photos are read on the device.
- **Google Photos exports (Takeout).** Unzip the export and open its folder. Lumen reads the small .json file Google puts beside each photo: the date and place for photos that carry none of their own (screenshots, chat photos, edits), and the names of the people Google was told are in it. Those names are searchable, show as a chip in the search box, are suggested under People, and are listed in the viewer ("With Mum, Bob"). No face recognition is involved: Lumen only reads the names already in the export.
- **On this day.** Photos from today's date in past years, above the library.
- **Automatic sync.** Photos you add to a folder are indexed by themselves, and only the new ones. In the browser: when you come back to Lumen or open it again, and within seconds while it is open in Chrome or Edge. In the desktop app: whenever photos are added while it is open; with Lumen Pro, also with the window closed (Lumen stays in the tray). Removed files drop out the same way. One switch turns it off (search settings, or under the folder list); each folder then has a Check now button.
- **Drag a folder in.** Drop a folder onto Lumen to add it (Chrome, Edge and the desktop app).

## People
- **Face grouping.** Turn it on in Insights → People and Lumen groups your photos by the faces in them. It runs on your device, after indexing, in the background.
- **Names.** Name a person once. The name then works in search ("alice at the beach"), shows as a chip in the search box, is suggested under People, and is listed in the viewer. Giving two groups the same name puts them together.
- **Corrections.** Select photos in a person's view and choose Not this person: they leave, and stay out.
- **Private by design.** Off until you turn it on. Nobody has a name until you type one. Turning it off deletes every face and name. Faces are not written into the portable index file.

## Albums
- **Albums.** Named sets of photos, created from a selection or from the viewer. They are also kept in each folder's saved index, so they come back after the browser's data is cleared or on another computer, and Lumen asks the browser to keep its data permanently.
- **Smart albums.** Save any search as an album that fills itself as new photos are indexed.
- **Export as a real folder.** An album exports as a folder of the original files. Browsers without folder access get a zip.
- **Download a selection.** Saves the selected originals as a folder in the same way.

## Share
- **Story and post composer.**
  - Formats: Story (9:16), Post (4:5) and Square (1:1).
  - Layouts: single, collage, caption band and carousel.
  - Captions: filled in automatically from place and date, and editable.
  - Drag to reorder photos.
- **Share.** Hands the result to the device's own share sheet, where you choose Instagram, WhatsApp and so on. It can also be downloaded as full-resolution JPEGs.
- **Trip stories.** One click turns a detected trip into a story.
- **Your year in photos.** A recap of any year in up to nine cards: the year at a glance, your busiest month and day, places, your biggest trip, what you photographed most, the people in it, when you take photos. In 9:16 or 4:5; share them, download one, or save them all. In December and January a line above the library says it is ready.

## Insights
Calculated on the device:
- **Totals:** photos, years, places and trips.
- **Calendar heatmap** of photos per day over the past year, in the style of a GitHub contribution graph.
- **Weekday × hour heatmap** showing when you take photos.
- **Globe of places:** a 3D Earth to spin and zoom, with a dot for each place. Fly from place to place, or click a dot to see its photos. The imagery is bundled with the app, so no map service is used.
- **Places:**
  - named offline from bundled town data (GeoNames);
  - "Near …" for remote spots;
  - coordinates when nothing is close.
- **Trips:** detected automatically from dates and locations, and named by place and dates.
- **Collections:** photos grouped by content (beach, food, pets, documents, screenshots…).
- **Free up space:** the headline ("Free up 6.3 GB") adds up what you likely don't need, each file once:
  - duplicates: near-identical burst shots and copies are grouped, with one suggested to keep (copies are found even when their dates differ); compare each set side by side (size, date, camera, folder) and pick the one to keep;
  - screenshots: told by their file name, or by their look when no camera took them; never ones you put in an album;
  - large videos (50 MB and up) are listed too, but not counted in the headline and not pre-selected;
  - nothing is removed until you have looked through it and confirmed. The desktop app moves files to the Recycle Bin or Trash; a browser can only delete for good, and says so first; either can move them to a folder you choose instead (each file is copied first and only then removed).

## Privacy and data
- **Proof, not promises.** The header shows "0 photos sent". Click it to see every connection Lumen has made, and the production build blocks any connection that isn't on that list.
- **Sharing leaves out location.** Shared photos are sent without where they were taken (on by default).
- **Clear everything.** One button (in the folder list, and in the privacy panel) deletes the index, albums, recent searches, settings and downloaded models from the browser. Photos, and index files saved in folders, are not touched.
- **On-device processing:**
  - the AI model (SigLIP) runs in your browser on the graphics card when available, otherwise on the processor;
  - text reading (Tesseract), face grouping (YuNet and SFace) and place names also stay on the device.
- **Nothing uploaded, no account, no analytics.** The only downloads are the app, the search model (200–300 MB, once), the text reader's language data (a few MB, once) and, only if you use them, a language model for other languages (about 225 MB, once), the sharper search model (about 750 MB, once) and the face model (39 MB, once).
- **Photos read in place.** Files change only when you pick them in Free up space and confirm, or when you choose to save the index file into the folder.
- **Portable index.** Save the index into the photo folder as one hidden file (`.lumen-index`). The folder or drive is then searchable on any computer without indexing again.
- **Incremental updates.** Only new and changed files are indexed; removed files drop out (see Automatic sync).

## App
- **Install it.** Install Lumen as an app from Chrome or Edge, or download the desktop app for Windows, Mac and Linux. It works offline after the first setup.
- **AI assistants (desktop app, Lumen Pro).** One switch in the search settings starts a local MCP server, so an assistant such as Claude can search your photos (by description, date, place and person), look at the ones it finds and get an overview of the library. It can change nothing. The server listens on this computer only, behind a secret address, and refuses web pages. It is off until you turn it on, and the dialog gives the lines to paste into Claude Code or Claude Desktop. What an assistant reads goes to the company that runs it; Lumen itself still sends nothing.
- **Light and dark themes.** It follows the system setting, with a switch to override.
- **Smooth motion.** View cross-fades, photos easing in, and a shutter animation on the logo. All motion turns off when the system asks for reduced motion.
- **Phone and desktop.** The layout adapts, and the composer becomes a full-screen sheet on phones.

## Requirements
- **Best in Chrome or Edge on a computer.** They give folder access, real-folder export, moving duplicates and the portable index.
- **Other browsers.** You choose a folder each visit and albums export as a zip.
- **Phones** get a "Try it on your computer" card below the introduction, with a button that opens the phone's share sheet to send the link to yourself, and a Copy link button.
- **Supported formats:**
  - photos: JPEG, PNG, WebP, GIF, AVIF, BMP and iPhone HEIC;
  - videos: MP4, MOV, M4V and WebM, where the browser can play them.

## Not included (by design)
- **No backup or sync between devices.** Lumen is not a backup.
- **No phone app**, apart from installing the web app.
- **No photo editing.**

## Candidates for later
- **Privacy check before sharing:** blur faces or number plates (location is already left out).
- **Sensitive-photo sweep:** find passports, IDs and cards before handing over a drive.
