import { Op } from "sequelize";
import { errToString } from "@shared/utils/error";
import Collection from "@server/models/Collection";
import Document from "@server/models/Document";
import Logger from "@server/logging/Logger";
import { CollectionMapper } from "./CollectionMapper";
import { createMeilisearchClient } from "./client";
import { DocumentMapper } from "./DocumentMapper";
import { MeilisearchIndexManager } from "./MeilisearchIndexManager";
import {
  stableCollectionIndexName,
  stableDocumentIndexName,
  versionedCollectionIndexName,
  versionedDocumentIndexName,
} from "./settings";

/**
 * Options that control how the search indexes are rebuilt.
 */
export interface RebuildIndexOptions {
  /** Restrict the rebuild to a single team, useful for testing. */
  teamId?: string;
  /** The number of records loaded from the database per batch. */
  batchSize?: number;
  /** Count and map records without writing to Meilisearch. */
  dryRun?: boolean;
  /** Build and verify the indexes without swapping them into the stable names. */
  noSwap?: boolean;
}

/**
 * The outcome of a completed rebuild.
 */
export interface RebuildIndexResult {
  /** The number of documents written to the versioned index. */
  documents: number;
  /** The number of collections written to the versioned index. */
  collections: number;
  /** The timestamp that identifies the versioned indexes. */
  timestamp: string;
  /** Whether the versioned indexes were swapped into the stable names. */
  swapped: boolean;
}

/** The number of records loaded per batch when no value is given. */
const DEFAULT_BATCH_SIZE = 1000;

/**
 * Rebuilds the Meilisearch indexes from PostgreSQL.
 *
 * Records are written into versioned indexes, verified against the database
 * counts, and then atomically swapped into the stable index names so that
 * searches keep working while the rebuild runs. Shared by the admin settings
 * action and the command line script.
 */
export class RebuildIndexService {
  private readonly manager: MeilisearchIndexManager;

  /**
   * @param manager an index manager to use, defaults to one backed by the
   * configured Meilisearch client.
   */
  public constructor(manager?: MeilisearchIndexManager) {
    this.manager =
      manager ?? new MeilisearchIndexManager(createMeilisearchClient());
  }

  /**
   * Rebuild the document and collection indexes.
   *
   * @param options the rebuild options.
   * @returns the number of records written and whether the indexes were swapped.
   */
  public async rebuild(
    options: RebuildIndexOptions = {}
  ): Promise<RebuildIndexResult> {
    const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    const documentMapper = new DocumentMapper();
    const collectionMapper = new CollectionMapper();
    const timestamp = new Date()
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\..+/, "Z");
    const backfillStartedAt = new Date();
    const teamWhere = options.teamId ? { teamId: options.teamId } : {};

    Logger.info(
      "plugins",
      `Rebuilding Meilisearch indexes, versioned timestamp: ${timestamp}`
    );

    // Create versioned indexes and apply their settings before backfilling.
    if (!options.dryRun) {
      await this.manager.createVersionedDocumentIndex(timestamp);
      await this.manager.createVersionedCollectionIndex(timestamp);
    }

    // Scan documents in id-ascending batches using id > lastId.
    let lastDocumentId: string | null = null;
    let documents = 0;

    for (;;) {
      const batch: Document[] = await Document.unscoped().findAll({
        where: {
          // Skip the id > lastId condition on the first batch so we don't
          // compare a UUID column against a placeholder string.
          ...(lastDocumentId ? { id: { [Op.gt]: lastDocumentId } } : {}),
          deletedAt: { [Op.is]: null },
          ...teamWhere,
        },
        order: [["id", "ASC"]],
        limit: batchSize,
      });

      if (batch.length === 0) {
        break;
      }

      if (!options.dryRun) {
        const records = await Promise.all(
          batch.map((document: Document) => documentMapper.toRecord(document))
        );
        await this.manager.batchUpsertDocuments(timestamp, records);
      }

      documents += batch.length;
      lastDocumentId = batch[batch.length - 1].id;
    }

    // Scan collections in id-ascending batches using id > lastId.
    let lastCollectionId: string | null = null;
    let collections = 0;

    for (;;) {
      const batch: Collection[] = await Collection.unscoped().findAll({
        where: {
          ...(lastCollectionId ? { id: { [Op.gt]: lastCollectionId } } : {}),
          deletedAt: { [Op.is]: null },
          ...teamWhere,
        },
        order: [["id", "ASC"]],
        limit: batchSize,
      });

      if (batch.length === 0) {
        break;
      }

      if (!options.dryRun) {
        const records = await Promise.all(
          batch.map((collection) => collectionMapper.toRecord(collection))
        );
        await this.manager.batchUpsertCollections(timestamp, records);
      }

      collections += batch.length;
      lastCollectionId = batch[batch.length - 1].id;
    }

    Logger.info(
      "plugins",
      `Scanned ${documents} documents and ${collections} collections`
    );

    if (options.dryRun) {
      return { documents, collections, timestamp, swapped: false };
    }

    // Catch up on records that changed while the backfill was running.
    const catchUpDocuments = await Document.unscoped().findAll({
      where: { updatedAt: { [Op.gte]: backfillStartedAt }, ...teamWhere },
    });
    const liveCatchUpDocuments = catchUpDocuments.filter(
      (document) => !document.deletedAt
    );

    if (liveCatchUpDocuments.length > 0) {
      const records = await Promise.all(
        liveCatchUpDocuments.map((document) => documentMapper.toRecord(document))
      );
      await this.manager.batchUpsertDocuments(timestamp, records);
    }

    await this.manager.batchDeleteDocuments(
      timestamp,
      catchUpDocuments
        .filter((document) => Boolean(document.deletedAt))
        .map((document) => document.id)
    );

    const catchUpCollections = await Collection.unscoped().findAll({
      where: { updatedAt: { [Op.gte]: backfillStartedAt }, ...teamWhere },
    });
    const liveCatchUpCollections = catchUpCollections.filter(
      (collection) => !collection.deletedAt
    );

    if (liveCatchUpCollections.length > 0) {
      const records = await Promise.all(
        liveCatchUpCollections.map((collection) =>
          collectionMapper.toRecord(collection)
        )
      );
      await this.manager.batchUpsertCollections(timestamp, records);
    }

    await this.manager.batchDeleteCollections(
      timestamp,
      catchUpCollections
        .filter((collection) => Boolean(collection.deletedAt))
        .map((collection) => collection.id)
    );

    // Verify the versioned indexes before activating them.
    const countWhere = { deletedAt: { [Op.is]: null }, ...teamWhere };
    const [expectedDocuments, expectedCollections] = await Promise.all([
      Document.unscoped().count({ where: countWhere }),
      Collection.unscoped().count({ where: countWhere }),
    ]);
    await this.manager.verifyDocumentCount(timestamp, expectedDocuments);
    await this.manager.verifyCollectionCount(timestamp, expectedCollections);

    if (options.noSwap) {
      Logger.info(
        "plugins",
        "Indexes built and verified but not activated (noSwap)"
      );
      return { documents, collections, timestamp, swapped: false };
    }

    await this.manager.swapDocumentIndex(timestamp);
    await this.manager.swapCollectionIndex(timestamp);

    Logger.info(
      "plugins",
      `Swapped search indexes, stable: ${stableDocumentIndexName()} / ${stableCollectionIndexName()}, previous: ${versionedDocumentIndexName(timestamp)} / ${versionedCollectionIndexName(timestamp)}`
    );

    await this.deleteSupersededIndexes();

    return { documents, collections, timestamp, swapped: true };
  }

  /**
   * Delete the versioned indexes left behind by this and earlier rebuilds.
   *
   * After a swap the freshly built index lives under the stable name, so every
   * versioned index holds superseded data and can be removed. Failures are
   * logged rather than thrown so a completed rebuild is not reported as failed.
   */
  private async deleteSupersededIndexes(): Promise<void> {
    const prefixes = [
      `${stableDocumentIndexName()}_v1_`,
      `${stableCollectionIndexName()}_v1_`,
    ];

    let uids: string[];
    try {
      uids = await this.manager.listIndexUids();
    } catch (err) {
      Logger.warn(
        "plugins",
        `Could not list Meilisearch indexes: ${errToString(err)}`
      );
      return;
    }

    const superseded = uids.filter((uid) =>
      prefixes.some((prefix) => uid.startsWith(prefix))
    );

    for (const uid of superseded) {
      try {
        await this.manager.deleteIndex(uid);
        Logger.info("plugins", `Deleted superseded search index ${uid}`);
      } catch (err) {
        Logger.warn(
          "plugins",
          `Could not delete superseded search index ${uid}: ${errToString(err)}`
        );
      }
    }
  }
}
