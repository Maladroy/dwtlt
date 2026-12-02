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

## Replay and achievements

- After a match, **Chơi Lại** returns each player to the same room lobby. The original host has 12 seconds from the first return to keep hosting; otherwise a connected player in the lobby takes over. Only connected players who have returned count toward starting the next match.
- New accounts start with no items. Existing items are retained. Discord players can view achievement progress and equip earned rewards in **Kho đồ**. A login counts when Discord OAuth succeeds, not when a saved session is restored. Streaks use the game's in-match streak; rarity uses the effective tier of the accepted answer.
- To change the rules, edit the server catalog in `server/achievements.ts` and redeploy. Set a stable `id`, `goal`, `rewardItemId`, and condition. An `answer_match` rule uses the question bank's `questionId` and optionally a canonical `answerId` (accepted aliases also count). Use a new ID for a new achievement; previously earned rewards aren't revoked.
- With PostgreSQL configured, achievement progress and rewards survive restarts. Answer progress is coalesced once per active three-second window per worker, with no background polling while idle. Without PostgreSQL, progress and inventory are in memory only.
