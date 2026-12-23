// 标题引擎测试共用的合成时间线；不访问 daemon 或真实状态。
export function makeTimeline(turns) {
  const entries = [];
  for (const turn of turns) {
    entries.push({ type: "user_message", text: turn.question, turnId: turn.id });
    if (turn.answer !== null) entries.push({ type: "assistant_message", text: turn.answer, turnId: turn.id });
  }
  const rows = entries.map((item, index) => ({
    provider: "codex",
    item,
    turnId: item.turnId,
    timestamp: "2026-11-24T00:00:00.000Z",
    seqStart: index + 1,
    seqEnd: index + 1,
    sourceSeqRanges: [],
    collapsed: [],
  }));
  return {
    refetch: async (options = {}) => {
      const limit = options.limit ?? 50;
      const start = options.cursor?.seq ?? 0;
      const end = Math.min(rows.length, start + limit);
      return {
        direction: "after",
        projection: "projected",
        hasOlder: start > 0,
        hasNewer: end < rows.length,
        startCursor: { epoch: "e1", seq: start + 1 },
        endCursor: { epoch: "e1", seq: end },
        entries: rows.slice(start, end),
        reset: false,
        staleCursor: false,
        gap: false,
        error: null,
      };
    },
  };
}
