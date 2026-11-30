import "./bootstrap";
import env from "@server/env";
import { MeilisearchIndexManager } from "plugins/search-meilisearch/server/MeilisearchIndexManager";
import { RebuildIndexService } from "plugins/search-meilisearch/server/RebuildIndexService";

/**
 * Rebuild Meilisearch indexes from PostgreSQL into versioned indexes, verify
 * counts, and atomically swap into the stable names.
 *
 * Usage:
 *   node ./build/server/scripts/20260718000000-rebuild-meilisearch-index.js [--team-id <uuid> --no-swap] [--batch-size <n>] [--dry-run] [--no-swap] [--allow-provider-mismatch]
 */
export default async function main(exit = true): Promise<void> {
  const opts = MeilisearchIndexManager.parseRebuildArgs(process.argv.slice(2));

  if (!opts.allowProviderMismatch && env.SEARCH_PROVIDER !== "meilisearch") {
    console.error(
      `SEARCH_PROVIDER is "${env.SEARCH_PROVIDER}", not "meilisearch". Use --allow-provider-mismatch for shadow builds.`
    );
    if (exit) {
      process.exit(1);
    }
    return;
  }

  const result = await new RebuildIndexService().rebuild({
    teamId: opts.teamId,
    batchSize: opts.batchSize,
    dryRun: opts.dryRun,
    noSwap: opts.noSwap,
  });

  console.log(
    `Scanned ${result.documents} documents and ${result.collections} collections`
  );

  if (!opts.dryRun) {
    console.log(
      result.swapped
        ? "Swap complete. Old indexes retained for manual cleanup."
        : "--no-swap: indexes built and verified but not activated."
    );
  }

  if (exit) {
    process.exit(0);
  }
}

// Auto-run when invoked directly.
if (require.main === module) {
  void main(true);
}
