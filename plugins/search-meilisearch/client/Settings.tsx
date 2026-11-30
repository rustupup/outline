import * as React from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { dateToRelative } from "@shared/utils/date";
import { errToString } from "@shared/utils/error";
import Button from "~/components/Button";
import Heading from "~/components/Heading";
import Notice from "~/components/Notice";
import Scene from "~/components/Scene";
import Text from "~/components/Text";
import { client } from "~/utils/ApiClient";
import Icon from "./Icon";

type RebuildState = "idle" | "waiting" | "running" | "completed" | "failed";

type Status = {
  /** Whether the active search provider supports a rebuild. */
  enabled: boolean;
  /** The current state of the rebuild. */
  state: RebuildState;
  /** When the current or last rebuild started. */
  startedAt?: string;
  /** When the current or last rebuild finished. */
  finishedAt?: string;
  /** The number of documents written, once finished. */
  documents?: number;
  /** The number of collections written, once finished. */
  collections?: number;
  /** Why the last rebuild failed, if it did. */
  error?: string;
};

/** How often the job status is refreshed while a rebuild is running. */
const PollIntervalMs = 3000;

function SearchIndexSettings() {
  const { t } = useTranslation();
  const [status, setStatus] = React.useState<Status>();
  const [isStarting, setIsStarting] = React.useState(false);

  const isRunning = status?.state === "running" || status?.state === "waiting";

  const loadStatus = React.useCallback(async () => {
    try {
      const next = await client.post<Status>("/searchIndex.status");
      setStatus(next);
    } catch (err) {
      toast.error(
        errToString(err) || t("Failed to load the search index status")
      );
    }
  }, [t]);

  React.useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  React.useEffect(() => {
    if (!isRunning) {
      return;
    }

    const timer = setInterval(() => {
      void loadStatus();
    }, PollIntervalMs);

    return () => clearInterval(timer);
  }, [isRunning, loadStatus]);

  const handleRebuild = React.useCallback(async () => {
    setIsStarting(true);
    try {
      const next = await client.post<Status>("/searchIndex.rebuild");
      setStatus(next);
      toast.success(t("Index rebuild started"));
    } catch (err) {
      toast.error(errToString(err) || t("Failed to start the index rebuild"));
    } finally {
      setIsStarting(false);
    }
  }, [t]);

  const renderStatus = () => {
    if (!status) {
      return null;
    }

    switch (status.state) {
      case "running":
      case "waiting":
        return t("Rebuilding the search index…");
      case "completed":
        return status.finishedAt
          ? t("Last rebuilt {{time}}", {
              time: dateToRelative(new Date(status.finishedAt), {
                addSuffix: true,
              }),
            })
          : t("Index rebuild completed");
      case "failed":
        return t("The last rebuild failed: {{reason}}", {
          reason: status.error ?? t("unknown error"),
        });
      default:
        return status.finishedAt
          ? t("Last rebuilt {{time}}", {
              time: dateToRelative(new Date(status.finishedAt), {
                addSuffix: true,
              }),
            })
          : t("The index has not been rebuilt on this instance yet.");
    }
  };

  return (
    <Scene title={t("Search index")} icon={<Icon />}>
      <Heading>{t("Search index")}</Heading>
      <Text as="p" type="secondary">
        {t(
          "Rebuild the full-text search index from the database. Run this once after installing or migrating the workspace, or whenever documents are missing from search results."
        )}
      </Text>

      {status && !status.enabled && (
        <Notice>
          {t(
            "The active search provider does not support rebuilding from this page. Set SEARCH_PROVIDER to meilisearch to enable it."
          )}
        </Notice>
      )}

      <Text as="p" type="secondary">
        {renderStatus()}
      </Text>

      {status?.state === "completed" && status.documents !== undefined && (
        <Text as="p" type="secondary">
          {t("Indexed {{documents}} documents and {{collections}} collections", {
            documents: status.documents,
            collections: status.collections ?? 0,
          })}
        </Text>
      )}

      <Button
        onClick={handleRebuild}
        disabled={isStarting || isRunning || status?.enabled === false}
      >
        {isRunning ? t("Rebuilding…") : t("Rebuild index")}
      </Button>
    </Scene>
  );
}

export default SearchIndexSettings;
