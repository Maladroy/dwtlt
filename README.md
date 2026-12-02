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

## Replay and cosmetics

- Finished matches are hidden from the public list. **Chơi Lại** returns each player to the same room lobby, which is listed again if public. The original host has 12 seconds from the first return to keep hosting; otherwise a connected player in the lobby takes over. Only connected players who have returned count toward starting the next match.
- Refreshing the same tab during a match restores the player's seat within the disconnect grace period. Finished matches and lobbies are not automatically restored.
- **Kho đồ** shows only cosmetics owned by the signed-in Discord player. Each item explains how it was unlocked and can be equipped or removed. Classic Ink and Grab work with empty slots and are not inventory items. Old saves that equipped the default-only bottle or gloves resolve to empty slots without changing their skill effects.
- Answer matching tries NFC spelling first, then ignores Vietnamese tone marks, then falls back to unaccented spelling before trying older formatting and typo rules. If a tier finds multiple distinct answers, only the submitting player sees the choices, without rarity scores. The game clock keeps running while they choose.
- Add cosmetic definitions in the [item catalog](src/config/cosmetics.ts). Give each item a stable ID, slot, preview, and short unlock hint. `skillStyle` selects an existing skill preset. `mannequin` can independently select a material finish for the slot or a model from the [model registry](src/scene/cosmetics/mannequinModels.ts), attached to a named rig anchor. Head-top and face attachments take priority over the victory crown.
- Bespoke effects or pose adjustments can register a `custom` mount in the [mannequin renderer](src/scene/cosmetics/mannequinCosmetics.ts). Its optional frame update runs after the normal rig pose, and its disposer removes its resources when the item is switched, removed, or censored. No inventory or scene-animation changes are needed to add another material or accessory to the current slots.
- The [server unlock rules](server/achievements.ts) reference item IDs, not item definitions. A login counts on successful Discord OAuth, not session restore. An `answer_match` rule uses a question ID and optionally a canonical answer ID (accepted aliases count). Keep the item hint in sync when a rule changes.
- With PostgreSQL configured, progression, ownership, and equipment survive restarts. Answer progress is coalesced once per active three-second window per worker. Without PostgreSQL, progression and inventory are in memory only.
