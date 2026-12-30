# Automata

## Download and run (Windows x64)

Get the files from the [Automata 1.6.5 release](https://github.com/robsiefken/automata/releases/tag/v1.6.5). Open **Assets** and pick one of these two files. Do not use the "Source code" files; they do not contain the built app.

- **Portable exe:** download `Automata-1.6.5-win-x64-portable.exe` and double-click it to run Automata. Windows may show a SmartScreen warning because the file is not code-signed: click **More info** → **Run anyway**.
- **Zip folder:** download `Automata-1.6.5-win-x64.zip`. Extract all files to a folder (for example `E:\Automata`), then double-click `Automata.exe` in that folder. Do not run it from inside the zip.

Automata keeps its data in an `AutomataData` folder beside the exe.

---

A small, portable AI assistant for Windows. It runs from a folder on a USB SSD drive without installing anything. Copy the folder to another Windows computer and it still works.

Built for Rob, Director of IT at the Swedish Institute.

- No installer. No admin rights.
- **Google Gemini is the main AI provider.** OpenAI is still available as an option in Settings.
- Voice: dictate with your microphone, talk to the assistant, transcribe audio files, and listen to answers (read aloud).
- Guides: record your screen while you do a task and get a step-by-step guide with screenshots. Edit the steps, hear them read aloud with voice narration, and export as HTML, Markdown, PDF or Word.
- Passwords: a local encrypted vault. Save passwords, copy them, and lock the vault with a master password. Nothing goes to the internet.
- Tools in Ask: a local calculator with steps, Google Search for current facts with source links, file search on this computer, and Word, Excel and PowerPoint files (read, create and edit).
- All settings, API keys and working data live in `AutomataData` beside the app. Nothing is written to `%APPDATA%`.
- No telemetry, no analytics. The app talks only to the AI provider you choose.

---

## Where the portable build is

After `npm run dist:win`, the build is in the `dist` folder:

| File | What it is | How to use it |
| --- | --- | --- |
| `dist/Automata-1.6.5-win-x64-portable.exe` | One portable file. Best for a USB SSD. | Copy it to the USB SSD and double-click it. |
| `dist/Automata-1.6.5-win-x64.zip` | The app as a folder. | Unzip it into a folder on the USB SSD (for example `E:\Automata`) and double-click `Automata.exe` inside. |

Both are for 64-bit Windows (x64).

---

## How to copy it to the USB SSD

**Option A: the single portable file (simplest)**

1. Make a folder on the USB SSD, for example `E:\Automata`.
2. Copy `Automata-1.6.5-win-x64-portable.exe` into that folder. If you used an older version before, you can replace the old exe. Keep your `AutomataData` folder: your settings and guides come with it.
3. Double-click the exe. On the first start, Windows may show a SmartScreen warning because the file is not code-signed. Click **More info** → **Run anyway**.
4. The app creates `E:\Automata\AutomataData` beside the exe. That folder holds your settings, recordings, guides and output files. Keep it on the USB SSD.

**Option B: the folder zip (starts faster, no temp files)**

1. Unzip `Automata-1.6.5-win-x64.zip` into `E:\Automata`.
2. Double-click `Automata.exe`.
3. The app creates `E:\Automata\AutomataData` beside the exe.

**Moving to another computer:** copy the whole folder, including `AutomataData`, to the new computer (or just plug in the same USB SSD). Your settings and API keys come with it. Both computers need internet access to reach the AI provider.

**USB drive letter:** Windows can give the SSD a different drive letter on another computer. Use the portable exe/folder from wherever it is mounted. If you set a custom output folder in Settings, check that the path still exists.

---

## Where to enter the API key

1. Start Automata.
2. Click **Settings** in the left sidebar.
3. **Google Gemini** is already chosen in **Provider in use**. Paste your Gemini API key into **Google Gemini API key**.
   - You can also change the chat model, image model and voice model there. The defaults are set for you.
   - To use OpenAI instead, choose **OpenAI** and paste your OpenAI key there.
4. Click **Test connection**. You should see a green message: "Connected to Google Gemini. The API key works."
5. Click **Save settings**.

The key is saved only in `AutomataData\settings.json` beside the app. It is never logged and is sent only to the provider you chose. You can see where it is stored at the bottom of the Settings page.

If Google answers that the project needs billing (for example "The Gemini API free tier is not available for this project"), the app shows that message from Google. It does not mean the key is wrong. Set up billing in Google AI Studio, or use another key.

Default folders:

- Data and settings: `<app folder>\AutomataData`
- Output files (images, new files): `<app folder>\AutomataData\Output` unless you pick another folder in Settings.
- Recordings: `<app folder>\AutomataData\Recordings`
- Guides: `<app folder>\AutomataData\Guides` (one folder per guide)
- Passwords: `<app folder>\AutomataData\Passwords\vault.json` (one encrypted vault file)
- File index: `<app folder>\AutomataData\index\files-index.json`

---

## What each section does

### Ask
A chat box. Type a question or ask for a summary. Click **Attach files...** to attach Word files (`.docx`), PDFs (`.pdf`), text (`.txt`), Markdown (`.md`), emails (`.eml`) or images (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`). Press **Ctrl+Enter** or click **Send**. **Clear chat** starts again. The chat is kept in memory only, so it is cleared when you close the app.

**Tools in Ask.** Rob asks in plain words and the assistant picks the right tool (Google Gemini function calling):

- **Math**: "what is 18% of 4200" uses the local calculator. The answer shows the steps, not only the result.
- **Internet search**: questions that need current facts ("what is the current price of the iPhone") use Gemini's built-in Google Search. The source links are shown under the answer and open in the browser. Turn search on or off in **Settings → Tools** (on by default). If search is not available for the model or key, the app says so plainly and answers from the model only.
- **Files**: "find the file with last month's budget" searches the folders picked in the **Files** section. If no folder is picked or the index is empty, the answer says so.
- **Office files**: "make a spreadsheet of these totals" creates a new `.xlsx` (or `.docx` / `.pptx`) in the output folder. The assistant can also read a Word, Excel or PowerPoint file from a path.

Each tool that runs is shown in the chat with a short result line (for example `🔧 Calculator — 18% of 4200 = 756`). **Tools never write to an existing file.** New files get a new name in the output folder, so nothing is overwritten. Editing an existing file happens in the **Office** section, and always asks before the original is replaced. Tools and web search in Ask use Google Gemini. With OpenAI selected, Ask gives a plain answer and says so.

Voice in Ask:

- **🎤 Dictate**: press to start, speak, then press **Stop** in the red recording bar. The clip goes to the AI provider for transcription. The text lands in the message box, so you can check it before you send.
- **🗣 Talk to assistant**: press to start, speak, then press **Stop**. The text is sent as your question straight away and the answer shows in the chat.
- **Audio file...**: choose an `mp3`, `wav`, `m4a` or `webm` file. Its text lands in the message box.
- **Cancel** in the recording bar throws the clip away. Nothing is sent.
- **Read aloud** (top right): when it is on, answers are spoken with the Windows voice. **⏹ Stop speaking** stops the voice. A new question also stops the voice.
- While recording, a red bar shows "Dictating..." or "Talking to the assistant..." with a timer, **Stop** and **Cancel**.

### Documents
1. Click **Open file...** and pick a `.docx`, `.pdf`, `.txt`, `.md` or `.eml` file. The text of the file is shown in **Document text**.
2. Choose what to do:
   - **Summarize**: a short overview and the main points.
   - **Ask question**: type a question in *Instruction or question* first.
   - **Rewrite / edit**: type an instruction first (for example "Make it shorter and more formal").
   - **Write email reply**: makes a reply draft from the opened email (or from the open document).
3. The answer appears in the **Result** box. You can edit it there.
4. Pick a format (`.docx`, `.txt`, `.md` or `.eml`) and click **Save as new file...**. The suggested name and folder are next to the original file, and you can choose another path.
5. The original file is never replaced without asking. If you pick the original file's name, the app asks you to confirm first.

Voice in Documents:

- **🎤 Dictate** and **Audio file...** fill the *Instruction or question* box with your words. Check the text, then choose a button.
- **Read aloud** (top right) speaks the answer. **⏹ Stop speaking** stops it. A new answer stops the old one first.

PDF notes: PDF files are read only. If a PDF has no text layer (for example a scan), the app says so clearly and there is nothing to summarize or ask about.

### Images
Two modes:

- **Create image**: describe the image you want and click **Create image**.
- **Edit image**: click **Open image...**, pick an image, write an instruction (for example "Make the background white") and click **Apply edit**.

Each result is saved as a new file in the output folder and shown in the app. The original image is never changed. Use **Save a copy...** to save it somewhere else.

### Guides
Record a short task on screen and get a step-by-step guide with screenshots, in the style of Scribe.

**1. Record**

1. Click **Guides** in the sidebar, then **● New recording**.
2. Pick a whole **screen** or one **window** from the list (each has a preview). Press **Refresh list** if a window is missing.
3. Click **● Start recording**. A red bar at the top shows the timer, the number of frames kept, **Stop** and **Cancel**, and a note to keep the app running.
4. Do the task. You can change to another section while it records. The recording continues as long as Automata stays open. Do not lock the screen.
5. Click **Stop** in the red bar when you are done. **Cancel** throws the recording away.

How the recording works:

- Automata takes a picture of the chosen screen or window about every 1.5 seconds.
- It compares each picture with the last kept one. A picture is kept only when the screen changed enough. Small changes, like a blinking cursor, are ignored.
- Each kept frame is saved as a PNG file in the guide folder, together with the title of the active window at that moment. The window title helps the AI name the step.
- A plain video of the same session is saved as `video.webm`. Voice narration plays the matching part of it with each step. You can also open the guide and expand **Recording video** to play it on its own.
- **No global keyboard or mouse hooks.** Automata does not log keys, clicks or the mouse. It uses screen frames and window titles only. The active window title is read by a small Windows helper (`powershell.exe`); it reads the title of the foreground window only.
- When the frame limit is reached (Settings, default 60), the recording stops by itself and the guide is built from the frames kept so far.

**2. Build the guide**

After **Stop**, Automata sends the kept frames and window titles to the AI provider (Google Gemini by default, with vision) and asks for a guide title, a short intro and one step per meaningful frame. Each step gets a short title, a one or two sentence instruction in simple English, and the frame that belongs to it. The model is told to drop duplicate frames, merge tiny steps and never write a step without a frame. Frames that no step uses are removed from the guide folder.

If the AI fails (no internet, no key, billing problem, bad answer), the frames are kept. The page shows the error and a **Retry building steps** button. You can also come back later and press **Build steps with AI** in the guide.

**3. Edit the guide**

The editor shows the title, the intro and each step with its screenshot, a title box and an instruction box. You can:

- Edit the title, the intro, and each step's title and text. Changes save by themselves (and with **Save changes**).
- **↑ Move up** / **↓ Move down** to reorder steps. **Delete step** removes a step.
- **Add your own step**: write a title and instruction, choose your own screenshot (optional), and click **Add step**. The screenshot is copied into the guide folder.

**Voice narration**

Open a guide and use the **Voice narration** panel at the top of the guide page.

1. Press **▶ Start narration**. Automata reads the guide title, the intro and each step aloud with the Windows voice (the voice, speed and language come from Settings). Each step is read as: "Step 2 of 3. Choose a table. Click Table and pick 3 x 3 cells."
2. When the guide has a recording (`video.webm`), the matching part of the video plays at the same time, without sound. The start of each part comes from the capture time of the step's frame, measured from the start of the recording. A step with your own screenshot (not from the recording) shows that screenshot instead.
3. The panel shows the current step's video or screenshot, with a line like "Step 2 of 3: Choose a table". The step card for the current step gets a blue outline.
4. Press **⏹ Stop narration** to stop at any time. Narration also stops when you go back to the guide list or open another page. When it is done, the panel says "Narration finished".
5. If the video cannot be loaded, the steps are still read with their screenshots. If the Windows voice does not speak, the panel says so in plain words.

On/off for the video: **Play the recording video with the words** (shown when the guide has a recording, on by default).

**4. Guide list**

The Guides start page lists all guides, newest first. For each guide: **Open**, **Rename**, **Delete**, and choose a format then **Export**. A guide with no steps yet shows a **Draft** or **Needs steps** badge.

**5. Export**

| Format | Result |
| --- | --- |
| HTML | One self-contained `.html` file. The images are inside the file (base64), so it opens on any PC and can be pasted into a blog or wiki. |
| Markdown | A `.md` file plus an images folder with the same name and `-images` at the end, next to the `.md` file. |
| PDF | Printed to PDF through Electron (A4). |
| Word | A `.docx` file with the steps and their screenshots. |

The save dialog starts in your output folder. HTML, Markdown and Word need no extra software.

**Where guides are stored**

Every guide is one folder in `AutomataData\Guides`, for example `AutomataData\Guides\guide-20261228-103000-1a2b`:

```
guide-20261228-103000-1a2b\
  guide.json      title, intro, frames, steps
  images\
    frame-0001.png ...   kept frames and your own step screenshots
  video.webm      the screen recording of the same session
```

The folder is complete in itself, so guides move with the USB SSD to another computer.

### Files
Find files on this computer by name or by words inside them.

1. The first time, the search folders are your **Documents** folder. Press **Add folders...** to pick one or more folders (for example a project folder on the USB SSD). Remove a folder with **×**. Automata searches only the folders you pick, never the whole disk.
2. Press **Re-index** to build the index. The index stores file names, sizes, dates and types, and the text of `.txt`, `.md`, `.csv` and `.docx` files. Hidden folders, `node_modules`, Office lock files and files that look binary (for example a `.png`, or a `.txt` with zero bytes) are skipped for text search; binary files can still be found by name.
3. Type a word or a name and press **Search** (or Enter). Choose **Name and text**, **File name only** or **File text only**. Put words in quotes to search for an exact phrase, for example `"last month"`.
4. Each result shows the file name, type, size, date, full path and a short snippet of the matching text. **Open file** opens it in its app. **Show folder** opens the folder in File Explorer.
5. The index sits in `AutomataData\index\files-index.json` beside the app. When it is more than 7 days old it is marked **Index is old**; press **Re-index** to refresh it.

The **Ask** assistant uses the same index for "find the file..." questions. Plain errors: **No folder picked**, **Index empty**, and **Index is old** hints.

### Office
Open, read, create and edit Word (`.docx`), Excel (`.xlsx`) and PowerPoint (`.pptx`) files without Office installed.

**Open and read**

1. Click **Office** in the sidebar and **Open file...**.
2. The preview shows:
   - Word: paragraphs and headings (with their paragraph number, used by edits) and tables.
   - Excel: each sheet as a preview table, cell values, and the formulas in the workbook.
   - PowerPoint: the text of each slide and the speaker notes.

**Edit**

1. With a file open, type an instruction in **What should change?** For example: "add a totals row", "make the headings bold", "change the date to 1 June", "add a slide about the budget".
2. Click **Apply edit**. The AI gets a compact text view of the file and answers with a JSON edit plan. Automata applies the plan:
   - Word: replaces the text of chosen paragraphs and adds new paragraphs. Other formatting, images and headers are kept.
   - Excel: changes or adds cells and rows. Formulas stay formulas; other formulas keep working.
   - PowerPoint: changes slide text and adds new slides at the end.
3. The result is saved as a **new file** in the output folder by default, for example `Budget-edited.xlsx` (or `-edited-2` when that name exists). The preview then shows the edited file, with **Open file** and **Show folder** buttons.
4. To change the original instead, tick **Replace the original file**. Automata asks you to confirm first. If you say no, nothing is written.
5. If the AI plan does not match anything in the file, nothing is changed and the message says so.

**Create**

1. In **Create a new file**, pick Word, Excel or PowerPoint, give a file name (optional) and describe what the file should contain.
2. Click **Create file**. The AI writes the content, and the new file is saved in the output folder. The preview opens it so you can edit it further.

You can also create files from **Ask** ("make a spreadsheet of these totals").

**Never overwrite without a yes.** Ask tools only create new files with a new name. The Office section saves edits as new files by default and asks for a clear yes before replacing an original. The same rule is checked in the code (`src/main/tools/safety.js`), so the original cannot be written without the yes.

### Passwords
A local password vault. Entries are encrypted on this computer and saved beside the app. No password is sent to the AI provider or the internet.

**First time**

1. Click **Passwords** in the sidebar.
2. Write a **Master password** (at least 8 characters) and type it again. Press **Create vault**.
3. The vault opens. It holds no entries yet.

The master password is never saved. If you forget it, the saved passwords cannot be opened again. Keep a copy in a safe place.

**Add and use passwords**

1. Press **＋ New password**. Write a name, and optionally a web address, username or email, and notes.
2. Write the password, or press **Generate** to make a random 16-character password. Press **Show** to see it.
3. Press **Save password**.
4. In the list, press **Copy password** or **Copy username**. The value goes to the Windows clipboard. A copied password is removed from the clipboard after 30 seconds (if nothing else was copied in between).
5. Press **Edit** to change an entry, or **Delete** to remove it (the app asks first). Use the search box to find an entry by name, username or web address.

**Categories**

1. Unlock the vault and press **Manage categories**. Write a name in **New category name** and press **Add category**.
2. Use the **Category** list on a saved password to move it to a category. You can also pick a category in the password editor.
3. Use the category filter above the list to show all passwords, one category, or **Uncategorized**.
4. Press **Rename** or **Delete** in the categories panel to change a category. If you delete a category, its passwords become **Uncategorized**.

Password categories are separate from guide categories. A category you add here does not show in Screen guides, and a guide category does not show in Passwords.

**Lock**

- Press **🔒 Lock** to close the vault. The list is hidden and the master password is needed again.
- The vault also locks by itself after 5 minutes without use, and when you close the app.
- The unlocked vault is kept in memory only. The master password and the key are never written to disk.

**Change the master password**

1. Unlock the vault and press **Change master password...**.
2. Write the current master password, then the new master password twice (at least 8 characters). Press **Change master password**.
3. The vault file is encrypted again with the new master password. Your saved entries stay the same. Use the new master password the next time you unlock the vault.

Old backup files still need the master password they were made with. Make a new backup after the change.

**Back up and restore**

- Press **Back up vault...** and choose where to save the backup file. The suggested name is `Passwords-backup-<date>.json` in the output folder. The backup is a copy of the encrypted vault file. The vault can be locked when you make the backup.
- The backup is safe to keep on a USB drive or in a backup folder. Without the master password it cannot be opened.
- To move the vault to another computer, copy the backup file there. Start Automata, open **Passwords**, press **Restore from backup...**, and pick the file. The vault is locked after the restore. Unlock it with the master password for that backup.
- If a vault already exists, the app asks before it replaces the current vault file. The current saved passwords are lost unless you have another backup.
- A copy of `vault.json` made by hand also works as a backup.

**Where the vault is stored**

`AutomataData\Passwords\vault.json`. It is one file and moves with the USB SSD. The entries are encrypted with AES-256-GCM. The key comes from the master password with scrypt (N = 32768, r = 8, p = 1, random salt). The file holds no plain text.

Security limits: the vault protects the file at rest. Anyone who can use the unlocked app on the computer can copy passwords until it locks. Press **🔒 Lock** when you leave the computer. There is no sync between computers: copy the `Passwords` folder with `AutomataData` to move the vault.

### Settings
- **AI provider**: Google Gemini (default) or OpenAI. API keys, chat model, image model and voice model for each.
- **Test connection**: checks the key shown in the form.
- **Voice**:
  - **Microphone for dictation**: shown when the system lists several microphones. "Default microphone" uses the Windows default. Press **Refresh list** after you allow microphone access once to see microphone names.
  - **Language for speech**: English (default), Svenska, or Automatic (detect the language). Used as a hint for dictation and to pick a narration voice.
  - **Read answers aloud**: on or off. The **Read aloud** box in Ask and Documents changes the same setting.
  - **Narration voice**: a voice installed on the Windows computer. "Default voice for the language" picks one that fits the language.
  - **Narration speed**: 0.5× to 2×.
  - **Keep recordings after transcription**: off by default. When it is off, each recording is deleted after a successful transcription. When it is on, recordings stay in `AutomataData\Recordings`. **Open recordings folder** opens that folder.
- **Tools**:
  - **Let the assistant search the internet with Google Search**: on by default. When it is on, Ask can use Google Search for current facts and shows the source links. Turn it off to answer from the model only. Web search uses Google Gemini.
- **Screen guides**:
  - **Screenshot width**: 640, 960, 1280 (default) or 1920 px. Smaller is smaller files and exports.
  - **Max frames per guide**: 5 to 300, default 60. When the limit is reached, the recording stops and the guide is built from the frames kept so far.
- **Updates**:
  - **Check for updates**: asks GitHub for the newest release of `robsiefken/automata`.
  - **Install update**: shown when a newer Windows release exists. Automata downloads the portable exe from GitHub, checks its SHA-256 hash when GitHub supplies one, closes, replaces the app exe, and opens the new version. This works in the built Windows app only.
  - Data stays in `AutomataData`. Before a data migration, Automata copies the small data files (settings, password vault, guide categories and file index) to `AutomataData\backups`. Migrations run when the new version starts.
- **Output files**: default folder for output files.
- **Test connection** and **Save settings**.

---

## Where voice clips go

- A recording is saved as a file only in `AutomataData\Recordings` beside the app.
- After a successful transcription, the recording file is deleted. This is the default. Turn on **Keep recordings after transcription** in Settings to keep the files.
- If the transcription fails (no internet, no speech, wrong key), the recording is kept in `AutomataData\Recordings` and the app tells you the path, so you do not lose what you said.
- **Cancel** during recording discards the clip. No file is made.
- An **audio file** you choose is sent for transcription. It is not copied, changed or deleted.
- The clip is sent only to the AI provider you chose, for transcription. Nothing else receives it.
- Recordings stop by themselves at the 5 minute limit.

---

## Errors you may see

The app explains problems in plain words:

- **No microphone was found** – connect a microphone and try again, or pick another one in Settings.
- **Microphone permission was denied** – allow microphone access for Automata in Windows Settings > Privacy & security > Microphone.
- **The microphone is busy or cannot be opened** – close other apps that use the microphone.
- **The recording is too long** – the limit is 5 minutes. Record a shorter clip.
- **No speech was found in the clip** – try again and speak a little louder.
- **Transcription failed** – try again. If a recording was kept, the message shows the path.
- **No API key is set** – add the key in Settings.
- **The API key was rejected** – check the key in Settings.
- **... says the account cannot make this request** – billing or quota problem in the provider account. See the message from the provider.
- **Cannot reach ... Check the internet connection** – the computer is offline or the provider cannot be reached.
- **The file ... is too big** – documents are limited to 25 MB, images and audio files to 20 MB.
- **The file type ... is not supported** – use a listed file type.
- **The model ... was not found** – check the model name in Settings.
- **The request took too long** – try again.

Guides:

- **Screen capture is not allowed, or the screen or window was not found** – check Windows screen capture permissions and try again, or pick another screen or window.
- **Screen capture failed** – try again, or choose another screen or window.
- **Too many frames** – the guide has more frames than the limit in Settings. Raise **Max frames per guide** or record a shorter guide. The frames are kept.
- **The AI could not build the steps** – the frames are kept. Press **Retry building steps** when the problem is fixed (for example the internet connection or the API key).
- **Add at least one step before you export** – every export needs at least one step.
- **A recording is already running** – stop or cancel it in the red bar first.

Tools, Files and Office:

- **The file ... is open in Office or locked** – close it in Word, Excel or PowerPoint and try again. (A copy can still be saved as a new file.)
- **The file is damaged or is not a real .docx / .xlsx / .pptx file** – open it in Office and save it again, or pick another file.
- **The file ... is too big** – Office files are limited to 50 MB.
- **The formula ... is not valid / has two operators in a row / is missing a closing parenthesis** – the AI wrote a formula with a mistake. Nothing is written; try the instruction again.
- **... is not a valid number** – the AI wrote a broken number (for example `12,34,5`). Nothing is written; try again.
- **No folder is picked** – open Files and press **Add folders...**.
- **The file index is empty** – open Files and press **Re-index**.
- **Write a word or a name to search for first** – the search box was empty.
- **Automata will not replace an existing file without your yes** – save as a new file, or confirm the replacement.
- **The AI did not suggest any change** – the instruction did not match the file content. Write the instruction in another way.
- **Web search is not available for this model or API key** – the answer comes from the model only. Turn search off in Settings to skip the extra step.

Passwords:

- **The master password is not correct** – check the spelling. If you are sure it is right, the vault file may be damaged.
- **The password vault file is damaged** – restore `vault.json` from a backup, or delete it to start a new vault.
- **The password vault is locked** – enter the master password again. The vault locks after 5 minutes without use.
- **Use at least 8 characters for the master password** – write a longer master password.
- **Write a name for the password entry first** / **Write or generate a password first** – fill in the missing field.
- **The current master password is not correct** – write the current master password again. The new master password is not saved.
- **Use at least 8 characters for the new master password** – write a longer new master password.
- **The new master password must be different from the current one** – write another new master password.
- **Could not save the backup** – check that the folder exists and the disk has free space.
- **That file is not a password vault backup** – pick a file saved with **Back up vault...**, or a copy of `vault.json`. Nothing was changed.

---

## Supported files

| Type | Read | Write |
| --- | --- | --- |
| Word `.docx` | Yes (text) | Yes (text with headings and bullets) |
| PDF `.pdf` | Yes (text layer only) | No |
| Text `.txt`, Markdown `.md` | Yes | Yes |
| Email `.eml` | Yes (headers and body) | Yes (reply draft as a new `.eml`) |
| Images `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif` | Yes | Yes (saved results are new files) |
| Audio `.mp3`, `.wav`, `.m4a`, `.webm` | Yes (transcription) | Recordings (`.webm`) in the data folder |
| Guides (`.html`, `.md` + images, `.pdf`, `.docx`) | - | Yes (from the Guides section) |
| Excel `.xlsx` | Yes (sheets, cell values, formulas) | Yes (new files and edits, formulas kept) |
| PowerPoint `.pptx` | Yes (slide text, speaker notes) | Yes (new files, text edits, new slides) |
| Word `.docx` (Office section) | Yes (paragraphs, headings, tables) | Yes (new files, text edits) |

Limits: 25 MB for a document, 20 MB for an image or audio file. Very long documents are shortened before they are sent to the AI provider.

---

## How the app is built

- Electron. Main process in `src/main`, UI in `src/renderer` (plain HTML, CSS and JavaScript, no framework), bridge in `src/preload`.
- One AI module: `src/main/providers`. Every provider has the same interface:

  ```js
  const provider = createProvider(settings, deps); // deps.fetchImpl is for tests
  await provider.chat({ system, messages });        // messages: [{ role, text, images? }] -> { text }
  await provider.generateImage({ prompt });         // -> { data, mimeType }  (base64)
  await provider.editImage({ prompt, image });      // image: { data, mimeType } -> { data, mimeType }
  await provider.transcribe({ data, mimeType, language }); // -> { text }
  await provider.planGuide({ frames, language });   // frames: [{ index, windowTitle, imageData, mimeType }] -> { title, intro, steps: [{ frame, title, instruction }] }
  await provider.chatWithTools({ system, messages, tools, executeTool, search }); // -> { text, sources, toolRuns, searchUsed, searchUnavailable }
  await provider.planOfficeEdit({ kind, fileName, previewText, instruction });    // -> edit plan for docx / xlsx / pptx
  await provider.testConnection({ model });         // -> { ok, message }
  ```

- Providers call the documented REST APIs directly with `fetch`. No AI SDKs.
  - Google Gemini (default): Interactions API (`/v1beta/interactions` with `store: false`) for chat, images and transcription; Models (`/v1beta/models`). Default chat model `gemini-3.8-flash`, image model `gemini-nano-banana-2.1`, transcription model `gemini-transcribe-1`. Recordings are sent as inline base64 audio with a language hint (`en-US` or `sv-SE`).
  - OpenAI (optional): Chat Completions (`/v1/chat/completions`), Images (`/v1/images/generations`, `/v1/images/edits`), Audio transcriptions (`/v1/audio/transcriptions`), Models (`/v1/models`). Default chat model `gpt-6.2-sol`, image model `gpt-image-2.6-flare`, transcription model `gpt-transcribe`.
  - Model names change over time. Update the default in the provider file, or change the model in Settings.
- Voice: the microphone is recorded in the UI with the built-in recorder and sent to the main process for transcription (`src/main/voice.js`). Read aloud and guide narration use the speech voices installed on Windows (browser speech synthesis in `src/renderer/speech.js`). No extra software is needed.
- File handling: `docx` (write), `mammoth` (read `.docx`), `pdfjs-dist` (read PDF text), `mailparser` (read `.eml`). `.eml` reply drafts are written by a small built-in builder.
- Tools (v1.3.0):
  - `src/main/tools/index.js`: the four Ask tools (`calculate`, `search_files`, `read_office_file`, `create_office_file`) as Gemini function declarations, plus the runner that executes them and turns problems into plain lines.
  - `src/main/tools/calc.js`: local calculator. A small recursive-descent parser for math: + - * / ^, parentheses, percentages ("18% of 4200"), `sqrt`, `root`, `round`, `ceil`, `floor`, `abs`, `min`, `max`, `pow`, `ln`, `log`, constants `pi` and `e`. No `eval`, no `Function`: code from the user is never run. Every step is recorded so the answer can show it.
  - `src/main/tools/safety.js`: the never-overwrite rule (`chooseEditTarget`, `assertWriteAllowed`).
  - Ask sends the conversation to Gemini with `tools: [function declarations..., {type: 'google_search'}]` in the Interactions API (`store: false`). A `function_call` step is executed on this computer and sent back as a `function_result` linked by `call_id`, with the model steps kept in `input` (stateless mode). Web sources are read from the inline `url_citation` annotations on the model output. If the model or key refuses Google Search or function tools, the request is tried again without them, and the app says plainly that the answer comes from the model only.
  - `src/main/indexer.js`: local file index. Walks only the chosen folders (default Documents), skips hidden folders, `node_modules`, Office lock files and symlinks, stores names, sizes, dates, types and the text of `.txt`, `.md`, `.csv` and `.docx` (max 20,000 characters per file) in `AutomataData/index/files-index.json`. Text files that contain zero bytes are treated as binary and skipped for content search. Search is by name, by content, or both; an index older than 7 days is marked old.
  - `src/main/office/`: `docxOffice.js` (read paragraphs, headings and tables; edit text by touching only `word/document.xml`; add paragraphs), `xlsxOffice.js` (ExcelJS: read sheets, values and formulas; edit cells and add rows; new workbooks), `pptxOffice.js` (JSZip: read slide text and notes; change slide text; add slides by adding the slide part, relationship, content-type override and slide id; new decks with PptxGenJS), `prompt.js` (shared edit/draft prompts and JSON plan parser), `index.js` (preview, edit, create, lock check, 50 MB limit).
  - New libraries: `exceljs` (`.xlsx`), `jszip` (`.docx` and `.pptx` ZIP parts), `pptxgenjs` (new `.pptx` files).
  - The UI is `src/renderer/sections/files.js` and `src/renderer/sections/office.js`.
- Guides: `src/main/guides.js` (guide store: recording, frames, video, build, edit, export), `src/main/guideModel.js` (frame change detection and step edit/delete/reorder helpers, pure functions), `src/main/providers/guide.js` (shared prompt and answer parser), `src/main/windowTitle.js` (active window title helper), `src/main/export.js` (HTML, Markdown, Word, PDF). The UI is `src/renderer/sections/guides.js`.
  - Frame change detection compares a 96×54 grey-level signature of each picture with the last kept one. A cell counts as changed when its grey level differs by more than 12. A frame is kept when at least 0.4 % of the cells changed. This ignores a blinking cursor and small noise.
  - Screen capture uses Electron desktop capture for the screen or window the user picked and `MediaRecorder` for the `.webm` video. Screen frames and window titles only. No global keyboard or mouse hooks.
  - PDF export prints a temporary self-contained HTML copy of the guide with a hidden Electron window (`printToPDF`).
  - Voice narration (v1.4.0): `src/renderer/narration.js` is a pure planner. It builds the read order (title and intro, then each step), the words for the voice, and for each step the part of `video.webm` to play: the step's frame capture time minus the recording start (`guide.createdAt`), ending where the next recorded step starts (the last part runs for the length of its words). A manual step gets no video part and shows its screenshot. `src/renderer/speech.js` takes an `onEnd(finished)` callback for each spoken text, so the guide page can wait for the voice and move to the next step, and it stops cleanly when the user presses Stop. The video is played muted and paused at the end of each part; the page CSP allows `data:` media for the recording saved beside the guide.
- Passwords (v1.5.0): `src/main/passwords.js` (vault store, scrypt key derivation, AES-256-GCM seal/open, password generator, idle lock, backup, restore and master password change), IPC handlers `passwords:*` in `src/main/ipc.js` (clipboard copy clears after 30 s if unchanged; backup and restore dialogs), bridge in `src/preload/preload.js`, UI in `src/renderer/sections/passwords.js`. The vault is `AutomataData/Passwords/vault.json`; the master password and the derived key are never written to disk. The lock state and key live in the main process memory only. Backup copies the encrypted file to the path Rob picks. Restore checks the backup format first, then replaces the vault file and locks the vault.
- Portable paths: `src/main/paths.js`. The data folder is found from `PORTABLE_EXECUTABLE_DIR` (portable exe) or the exe folder, and all Chromium data is pointed into `AutomataData\app-data`.
- The window may use the microphone and desktop screen capture (never the camera), only on the app's own page, and the page itself has no network access. All AI calls run in the main process.

### Add a new section

1. Create `src/renderer/sections/<name>.js` and export a section:

   ```js
   export const mySection = {
     id: 'my-section',
     title: 'My section',
     icon: '★',
     mount(root) { /* fill root; optionally return a cleanup function */ },
   };
   ```

2. Import it in `src/renderer/app.js` and add it to the `sections` list. The sidebar is built from that list.
3. If it needs main-process work, add handlers in `src/main/ipc.js` and expose them in `src/preload/preload.js`. The UI has no direct Node or network access.
4. For AI features, add a method to the provider interface in `src/main/providers/` rather than calling the network from the UI.
5. For voice input, reuse `createRecorder` from `src/renderer/voice.js`.

---

## Develop, test, build

```bash
npm install
npm start            # run the app from source
npm test             # run the tests (files, providers, transcription, voice rules, portable settings, guides, guide voice narration, calculator, search prompt and sources, file index, Word/Excel/PowerPoint read and edit, never-overwrite rule, password vault and generator)
npm run dist:win     # build the Windows x64 portable exe and folder zip into dist/
```

When you run `npm start`, the data folder is `AutomataData` in the project folder.

The Windows build can be made on Linux or Windows. It downloads the Electron runtime for Windows.

### Browser test (preview)

The browser test opens the preview in headless Chromium. It checks the Guides category dropdown, filter and add, rename and delete flows.

Install Playwright and its Chromium browser once:

```bash
npm install
npx playwright install chromium
```

Then run the browser test:

```bash
npm run test:browser
```

The test starts the preview server by itself. Close other preview servers only if the test reports a port problem.

### Testing on Windows (guides and voice narration)

Run these steps on a Windows PC with `dist\Automata-1.6.5-win-x64-portable.exe` or the unpacked `.zip`.

**Before you start**

1. Open **Settings → Voice**. Pick **Language for speech** (English or Svenska), and keep **Narration voice** on **Default voice for the language** or pick an installed voice. Read the line below the list: it says **Installed voices: N**, or **No narration voices were found on this computer**. Press **Refresh list** if the list is empty. Press **Save settings**.
2. Open **Settings → Tools** and press **Test connection**. The guide build needs a working AI key. The voice does not.

**Record a guide**

1. Click **Guides**, then **● New recording**. Pick a screen or window. Press **Refresh list** if a window is missing.
2. Click **● Start recording**. Check that the red bar shows the timer, **N frames kept**, **Stop** and **Cancel**. The title changes to **● Recording guide – Automata**.
3. Do a short task with clear screen changes, and wait about 1.5 s between changes. Keep the app open and do not lock the screen. **Frames kept** goes up only when the screen changes. That is correct.
4. Click **Stop**. The page says **Building the guide from N frames...**, then the editor opens with **Guide ready. Check the text, then export it.** If the build fails, the frames are kept and **Retry building steps** is shown.
5. Check the guide folder in `AutomataData\Guides\<guide-id>\`: `guide.json`, the `images` folder and `video.webm` (larger than 0 bytes) are there, and no `video.webm.part` file is left.

**Test voice narration**

1. In the guide editor, the **Voice narration** panel is at the top. The box **Play the recording video with the words** is shown and ticked when the guide has a recording.
2. Press **▶ Start narration**. Check these:
   - The button changes to **▶ Narrating...**, and the status says **Reading the guide with the Windows voice...**
   - You hear the title and intro first, then **Step 1 of N. <title>. <instruction>.**, and so on.
   - The caption shows the current step, and its step card gets a blue outline.
   - The matching part of the video plays without sound. A step with your own screenshot shows that screenshot instead.
   - At the end the panel says **Narration finished. Press "Start narration" to hear it again.**
3. Press **⏹ Stop narration** during the intro or a step. The voice and video stop at once, and the status says **Narration stopped.**
4. Untick **Play the recording video with the words** and start again. The steps are read with their screenshots and no video plays.
5. Start narration, then click **Back to guides**. The voice and video stop.
6. Add a step with **Add your own step**. Start narration. That step is read and shows its screenshot, not video.
7. Expand **Recording video** and press play. The plain video plays from the start, with no sound (the recording has no audio).

**If the voice does not play**

- The panel says **The Windows voice did not read the guide. Check the narration voice in Settings, then try again.** Do these:
  1. In **Settings → Voice**, set **Language for speech** to the language of the guide.
  2. Set **Narration voice** to **Default voice for the language**, or to a voice whose language matches (`en-US` for English, `sv-SE` for Svenska).
  3. If the list shows **Saved voice (not installed now)**, that voice is not on this PC. Pick another voice and press **Save settings**.
  4. If it says **No narration voices were found on this computer**, add a voice in Windows: **Settings → Time & language → Speech → Add voices**. Restart Automata, then press **Refresh list**.
  5. Check the Windows volume, the output device and mute. Check that another app does not hold the audio.
- No sound and no error: wait for the current step to end. If the text is very short, lower **Narration speed**. If the Start button goes back at once, read the error line in the panel.
- The voice stops when you change page or press **Back to guides**. This is correct. Press **▶ Start narration** again.
- The voice reads in the wrong language: set **Language for speech** and pick a matching **Narration voice**, then press **Save settings**.

**If the video does not play**

- The box **Play the recording video with the words** is missing: the guide has no video. Check `video.webm` in the guide folder. If it is missing or 0 bytes, the video part of the recording failed. The frames and narration still work. Record again and keep the app open until the editor opens.
- A `video.webm.part` file is left: the recording did not finish saving. Keep the app open after **Stop** until the editor opens, then make a new recording.
- The box is ticked, but screenshots show and no video plays: the video could not load or play, and the app falls back to screenshots without a message. Check that `video.webm` exists and is not empty. Expand **Recording video** and press play. If that also fails, the file is damaged or the codec is not supported. Make a new recording.
- The video plays the wrong part, or it is out of step with the voice: each part starts at the capture time of the step's frame, measured from the recording start. A slow disk at the start can cause a small offset. Moving or deleting steps changes the read order, but each part stays with its screenshot. For the last step, the end is estimated from the length of the words.
- A step shows a screenshot when you expect video: own screenshots and steps with no screenshot never play video. Only steps that use a kept frame from the recording have a video part.
- The recording video has no sound. This is correct. Screen recording saves the picture only.

**If the recording does not start**

- **Screen capture is not allowed, or the screen or window was not found...**: check the Windows screen capture permission for Automata. Pick a whole screen instead of a window.
- **Screen capture failed. The screen or window did not send a picture...**: pick another screen or window.
- The list is empty or the Start button stays off: press **Refresh list** and pick a whole screen.
- A red error text shows in the recording bar: a frame could not be saved (for example a full disk or a locked file). Free space on the USB drive, or stop and start again.
- The recording stops by itself: you reached **Max frames per guide** (default 60, in **Settings → Screen guides**). This is correct. The guide is built from the frames kept so far.

### Testing on Windows (passwords)

Run these steps on a Windows PC with `dist\Automata-1.6.5-win-x64-portable.exe` or the unpacked `.zip`.

**Create a vault**

1. Click **Passwords** in the sidebar.
2. Write a master password of 8 or more characters in **Master password**, and type it again. Press **Create vault**.
3. The page says **Your password vault is ready.** and shows **Saved passwords** with no entries.
4. Check the folder `AutomataData\Passwords\`: `vault.json` is there. Open it in Notepad. It must hold no names, usernames or passwords in plain text.

**Add and copy an entry**

1. Press **＋ New password**. Write a name, a username and a password (or press **Generate**), then **Save password**. The page says **Saved "<name>".**
2. Press **Show** and check the password. Press **Hide**. The password is hidden again.
3. Press **Copy password**. The page says **Password copied to the clipboard. It is cleared after 30 seconds.** Paste (Ctrl+V) into a text file: the password is there. Wait 30 seconds, then paste again: the clipboard is empty (if you copied nothing else).
4. Press **Copy username**. Paste into a text file: the username is there.
5. Press **Edit**, change the name and **Save password**. The list shows the new name. Press **Delete** on a test entry and confirm: the entry is removed.

**Lock and unlock**

1. Press **🔒 Lock**. The page says **The vault is locked.** and shows **Unlock the vault**. The entries are hidden.
2. Write a wrong master password and press **Unlock**. The page says **The master password is not correct. Try again.**
3. Write the right master password and press **Unlock**. Your entries are back.

**Change the master password**

1. Unlock the vault, press **Change master password...**, write the current master password and the new one twice, and press **Change master password**. The page says **Master password changed. Use the new master password the next time you unlock the vault.**
2. Press **🔒 Lock**. Unlock with the old master password: **The master password is not correct. Try again.** Unlock with the new master password: your entries are there.
3. Open **Change master password...** again, write a wrong current master password, and press **Change master password**. The page says **The current master password is not correct.** The vault stays open and the master password does not change.

**Auto-lock after 5 minutes**

1. Unlock the vault and leave the page open. Do not press any button in Passwords for 5 minutes.
2. After about 5 minutes the page says **The vault locked after 5 minutes of no activity. Enter the master password to open it.** The entries are hidden.
3. If you press a button before the page changes, the message says **The password vault is locked. Enter the master password to open it.** Press **Unlock** again.
4. Close the app and open it again. The vault starts locked.

**Back up and restore**

1. With a vault, press **Back up vault...** and save the file. The page says **Backup saved: <path>**.
2. Press **Restore from backup...**, pick that backup, and press **Restore backup** in the question. The vault is locked. Unlock it with the master password: your entries are there.
3. Press **Restore from backup...** and pick a file that is not a backup (for example a text file). Press **Restore backup** in the question. The page says **That file is not a password vault backup...**. The vault and its entries stay as they were.

**If the master password is rejected**

- Check the keyboard language, Caps Lock and the spelling. The password is case-sensitive.
- The master password is not saved anywhere. If you forgot it, the entries cannot be opened again. You can delete `vault.json` to make a new vault, but the old entries are lost.
- If you are sure the password is right, the file may be damaged. See the next list.

**If the vault file is damaged**

- The page says **The password vault file is damaged. Restore a copy of vault.json from a backup, or delete it to start a new vault.**
- Check for a `vault.json.tmp` file in `AutomataData\Passwords\`. A `.tmp` file means the last save did not finish. Copy your backup of `vault.json` back, or delete `vault.json` to start a new empty vault.
- A vault copied from another computer works when you copy the whole `AutomataData` folder, including `Passwords\vault.json`.
- To keep a backup, copy `vault.json` to another folder. Keep the master password safe: without it, the backup cannot be opened.
