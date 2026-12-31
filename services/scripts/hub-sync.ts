/**
 * Force-refresh the relativity-hub cache (normally done at API boot).
 *
 *   npm run hub:sync
 *
 * Probes index.json; when it moved (or the cache is missing), pulls the hub
 * tarball, re-flattens data/hub-cache/<sourceId>/, rebuilds mirrors, reseeds
 * plugin rows. Cache-first: a failed fetch keeps the previous library and
 * exits non-zero. HUB_SYNC=0 / offline just reports the current state.
 */
import { syncHub, readHubState } from "../harness/hub.js";
import { harnessStore } from "../db/harness-store.js";

(async () => {
  const before = readHubState(harnessStore);
  console.log(`[hub] state before: generatedAt=${before.generatedAt ?? "none"} skills=${before.skills}`);
  const changed = await syncHub(harnessStore);
  const after = readHubState(harnessStore);
  if (after.error) {
    console.error(`[hub] sync failed — serving previous cache: ${after.error}`);
    process.exit(1);
  }
  console.log(
    changed
      ? `[hub] refreshed: ${after.skills} skills, syncedAt=${after.syncedAt}`
      : `[hub] up to date (generatedAt=${after.generatedAt}) — nothing to do`,
  );
})().catch((e) => {
  console.error(`[hub] ${e?.message || e}`);
  process.exit(1);
});
