import * as React from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { errToString } from "@shared/utils/error";
import Button from "~/components/Button";
import Heading from "~/components/Heading";
import Notice from "~/components/Notice";
import Scene from "~/components/Scene";
import Text from "~/components/Text";
import Time from "~/components/Time";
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
      toast.error(errToString(err) || t("无法获取索引状态"));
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
      toast.success(t("已开始重建索引"));
    } catch (err) {
      toast.error(errToString(err) || t("无法启动索引重建"));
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
        return t("正在重建索引…");
      case "failed":
        return t("上次重建失败：{{reason}}", {
          reason: status.error ?? t("未知错误"),
        });
      default:
        if (!status.finishedAt) {
          return t("还没有在本实例上重建过索引。");
        }

        return (
          <>
            {t("上次重建：")}
            <Time dateTime={status.finishedAt} addSuffix />
          </>
        );
    }
  };

  return (
    <Scene title={t("重建索引")} icon={<Icon />}>
      <Heading>{t("重建索引")}</Heading>
      <Text as="p" type="secondary">
        {t(
          "把数据库中的文档与集合全量重建到搜索引擎索引。新装或迁移后执行一次即可，运行期间搜索不受影响。"
        )}
      </Text>

      {status && !status.enabled && (
        <Notice>
          {t(
            "当前搜索提供者不支持在此重建索引。请把 SEARCH_PROVIDER 设置为 meilisearch。"
          )}
        </Notice>
      )}

      <Text as="p" type="secondary">
        {renderStatus()}
      </Text>

      {status?.state === "completed" && status.documents !== undefined && (
        <Text as="p" type="secondary">
          {t("已索引 {{documents}} 篇文档、{{collections}} 个集合", {
            documents: status.documents,
            collections: status.collections ?? 0,
          })}
        </Text>
      )}

      <Button
        onClick={handleRebuild}
        disabled={isStarting || isRunning || status?.enabled === false}
      >
        {isRunning ? t("正在重建…") : t("重建索引")}
      </Button>
    </Scene>
  );
}

export default SearchIndexSettings;
