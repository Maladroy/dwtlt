<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/c942f771-07ba-4e4f-8da6-580c0acd520d

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Set the `GEMINI_API_KEY` in [.env.local](.env.local) to your Gemini API key
3. Run the app:
   `npm run dev`

## Question packs

To add a pack, put a `.json` file in `server/data/question-packs/`. Each file contains a `pack` object with `id`, `label`, and `description`, plus a non-empty `questions` array. Copy an existing pack for the question and answer format. The game's content tests expect at least five answers per question with rarity scores from 1 to 3. Questions inherit the file's `pack.id`; don't repeat `pack` on each question. Pack and question IDs must be unique across all files. Keep existing IDs when editing content so references such as achievement rules still work.

Files load in filename order (the existing files use numeric prefixes to set the lobby order). Restart the local server to pick up additions, edits, and removals. New packs are enabled by default in new rooms and appear in the lobby without a code change. `npm run dev` loads the JSON directly. Run `npm run build:questions` to validate the packs and generate `server/data/questions.pb`. Docker builds this file automatically and ships it instead of the source JSON. The `/api/question-packs` catalog exposes only pack IDs, labels, and descriptions, not the answers.

## Replay and cosmetics

- Finished matches are hidden from the public list. **Chơi Lại** returns each player to the same room lobby, which is listed again if public. The original host has 12 seconds from the first return to keep hosting; otherwise a connected player in the lobby takes over. Only connected players who have returned count toward starting the next match.
- Refreshing the same tab during a match restores the player's seat within the disconnect grace period. Finished matches and lobbies are not automatically restored.
- **Kho đồ** shows only cosmetics owned by the signed-in Discord player. Each item explains how it was unlocked and can be equipped or removed. Classic Ink and Grab work with empty slots and are not inventory items. Old saves that equipped the default-only bottle or gloves resolve to empty slots without changing their skill effects.
- Answer matching tries NFC spelling first, then ignores Vietnamese tone marks, then falls back to unaccented spelling before trying older formatting and typo rules. If a tier finds multiple distinct answers, only the submitting player sees the choices, without rarity scores. The game clock keeps running while they choose.
- Add cosmetic definitions in the [item catalog](src/config/cosmetics.ts). Give each item a stable ID, slot, preview, and short unlock hint. `skillStyle` selects an existing skill preset. `mannequin` can independently select a material finish for the slot or a model from the [model registry](src/scene/cosmetics/mannequinModels.ts), attached to a named rig anchor. Head-top and face attachments take priority over the victory crown.
- Bespoke effects or pose adjustments can register a `custom` mount in the [mannequin renderer](src/scene/cosmetics/mannequinCosmetics.ts). Its optional frame update runs after the normal rig pose, and its disposer removes its resources when the item is switched, removed, or censored. No inventory or scene-animation changes are needed to add another material or accessory to the current slots.
- The [server unlock rules](server/achievements.ts) reference item IDs, not item definitions. A fresh Discord sign-in or a valid session restore counts once per Vietnam calendar day (UTC+7). `login_count` tracks distinct days; `login_streak` resets after a missed day. Already-unlocked rewards are kept, but older, unfinished login counts cannot be converted to days and start over on the next login. An `answer_match` rule uses a question ID and optionally a canonical answer ID (accepted aliases count). Keep the item hint in sync when a rule changes.
- With PostgreSQL configured, progression, ownership, and equipment survive restarts. Answer progress is coalesced once per active three-second window per worker. Without PostgreSQL, progression and inventory are in memory only.
- Run `npm run test:perf:achievements` to check retained heap and CPU cost under repeated login and answer bursts. Set `ACHIEVEMENT_TEST_DATABASE_URL` to a test PostgreSQL database to enable the PostgreSQL achievement tests.
