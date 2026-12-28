import { useEffect, useRef } from "react";
import { useComposer, type PluginComposerItemProps } from "@getpaseo/plugin/client";
import { guardMarker } from "../shared/settings";

type GuardContext = "draft" | "new-workspace";

function newMarker(context: GuardContext): string {
  const crypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  const id = typeof crypto?.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${context}:${id}`;
}

function isMarkerFor(context: GuardContext, value: unknown): boolean {
  if (typeof value !== "string") return false;
  return new RegExp("^" + context + ":[a-z0-9-]{8,64}$").test(value);
}

export function RoleGuardComposerMarker(_props: PluginComposerItemProps) {
  const { context, agent, setMetadata } = useComposer();
  const current = agent.metadata?.[guardMarker];
  const attempted = useRef<GuardContext | null>(null);
  useEffect(() => {
    // 0.22.4 不暴露草稿 ID。标记写回后停止写入，切到空草稿才再次生成。
    if (context === "agent" || isMarkerFor(context, current)) {
      attempted.current = null;
      return;
    }
    if (attempted.current === context) return;
    attempted.current = context;
    try {
      void setMetadata({ [guardMarker]: newMarker(context) }).catch(() => {});
    } catch {
      // 草稿锁定时宿主可以拒绝写入，不能阻断输入或触发重试循环。
    }
  }, [context, current, setMetadata]);
  return null;
}
