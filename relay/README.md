# Voice notes → daily slip

A voice note from the Pebble Index 01 ring (or an iPhone Shortcut) goes to a small relay,
which saves it to the private `daily-slip` repo.

**Automatic check-offs.** If the note names a class (or a prep task like "graded") and
says it was done, and the words match items on that day's slip, the relay checks them off
right away: "Block 3 finished the notebook PPT and made the IED folder", "Construction got
through everything", "Graded the general safety test". A clear "push it back" /
"didn't get to the lesson" pushes that class's plan. Auto-checked items show highlighted
on the check-in page; uncheck anything that's wrong.

Anything else waits for you. On the check-in page you see a 🎙 badge; tap it to confirm
what each note should do:

- **Check off** items it mentions ("Block 3 finished the notebook PPT")
- **Push** a class back a day ("Aerospace didn't get to the work time")
- **Buy list** ("Need more 2x4s from Menards")
- **To-do on a future slip** ("Remind me to email the counselor Tuesday")
- **Journal** ("Note for next year, the miter saw demo ran long")

Notes you haven't reviewed print on the next slip.

## 1. GitHub key for the relay

GitHub → Settings → Developer settings → Fine-grained tokens → Generate new token

- Name: `voice relay`
- Expiration: 1 year
- Repository access: Only select repositories → `daily-slip`
- Permissions → Contents: **Read and write**

Copy the token.

## 2. Cloudflare relay (free)

1. Make a free account at dash.cloudflare.com.
2. Compute (Workers) → Workers & Pages → Create → Start with Hello World → name it
   `daily-slip-relay` → Deploy.
3. Edit code → delete everything → paste `relay/worker.js` from this repo → Deploy.
4. Settings → Variables and Secrets → Add three:
   - `REPO` (Text): `gray-finch/daily-slip`
   - `GITHUB_TOKEN` (Secret): the token from step 1
   - `RELAY_TOKEN` (Secret): a long random password you make up
5. Open the worker's URL (`https://daily-slip-relay.<you>.workers.dev`).
   It should say `Daily slip relay is running.`

## 3. iPhone Shortcut (test now)

New shortcut, named **Slip note**:

1. **Dictate Text** (Stop Listening: After Pause)
2. **Get Contents of URL**
   - URL: your worker URL
   - Method: POST
   - Headers: `Authorization` = `Bearer <RELAY_TOKEN>`
   - Request Body: JSON, one field: `text` (Text) = *Dictated Text*
3. **Show Notification**: *Contents of URL*

Run it with "Hey Siri, slip note", the Action button or Back Tap.

## 4. Index 01 ring (when it arrives)

Pebble app → Index 01 → Webhook:

- URL: your worker URL
- Header: `Authorization` = `Bearer <RELAY_TOKEN>`
- Send: **Transcription** (if a note has no transcript, the relay keeps the recording
  and the page lets you play it)
- Trigger: one button combination (e.g. a double press), so only those notes go to the
  slip and your other ring notes stay out of it
