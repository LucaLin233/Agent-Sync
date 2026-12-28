import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listAgentIdsViaCli, listProjectIdsViaCli, listWorkspaceIdsViaCli } from "../../server/titles/cli.ts";

async function withCli(payload, code = 0) {
  const root = await fs.mkdtemp(join(tmpdir(), "paseo-tools-cli-"));
  const previous = { HOME: process.env.HOME, PASEO_HOME: process.env.PASEO_HOME };
  process.env.HOME = root;
  process.env.PASEO_HOME = join(root, "paseo-home");
  await fs.mkdir(process.env.PASEO_HOME, { recursive: true, mode: 0o700 });
  const bin = join(root, "fake-paseo");
  await fs.writeFile(bin, `#!/bin/sh\nprintf '%s\\n' ${JSON.stringify(payload)}\nexit ${code}\n`, { mode: 0o755 });
  return {
    settings: { paseoBin: bin },
    cleanup: async () => {
      for (const key of ["HOME", "PASEO_HOME"]) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
      await fs.rm(root, { recursive: true, force: true });
    },
  };
}

test("CLI workspace baseline accepts 0.23.0 workspaceId and legacy id", async () => {
  const modern = await withCli('[{"workspaceId":"wks_modern"},{"workspaceId":"wks_two"}]');
  try {
    assert.deepEqual(await listWorkspaceIdsViaCli(modern.settings), ["wks_modern", "wks_two"]);
  } finally {
    await modern.cleanup();
  }

  const legacy = await withCli('[{"id":"wks_legacy"}]');
  try {
    assert.deepEqual(await listWorkspaceIdsViaCli(legacy.settings), ["wks_legacy"]);
  } finally {
    await legacy.cleanup();
  }

  const preferred = await withCli('[{"workspaceId":"wks_modern","id":"wks_legacy"}]');
  try {
    assert.deepEqual(await listWorkspaceIdsViaCli(preferred.settings), ["wks_modern"]);
  } finally {
    await preferred.cleanup();
  }
});

test("CLI workspace baseline keeps null/empty/error semantics", async () => {
  const empty = await withCli("[]");
  try {
    assert.deepEqual(await listWorkspaceIdsViaCli(empty.settings), []);
  } finally {
    await empty.cleanup();
  }

  const malformed = await withCli('[{"workspaceId":""}]');
  try {
    assert.equal(await listWorkspaceIdsViaCli(malformed.settings), null);
  } finally {
    await malformed.cleanup();
  }

  const failed = await withCli("[]", 1);
  try {
    assert.equal(await listWorkspaceIdsViaCli(failed.settings), null);
  } finally {
    await failed.cleanup();
  }
});

test("CLI project and agent lists keep their own id semantics", async () => {
  const projects = await withCli('[{"projectId":"prj_one"}]');
  try {
    assert.deepEqual(await listProjectIdsViaCli(projects.settings), ["prj_one"]);
  } finally {
    await projects.cleanup();
  }

  const projectLegacyOnly = await withCli('[{"id":"prj_wrong"}]');
  try {
    assert.equal(await listProjectIdsViaCli(projectLegacyOnly.settings), null);
  } finally {
    await projectLegacyOnly.cleanup();
  }

  const agents = await withCli('[{"id":"agent_one"}]');
  try {
    assert.deepEqual(await listAgentIdsViaCli(agents.settings), ["agent_one"]);
  } finally {
    await agents.cleanup();
  }

  const agentWorkspaceOnly = await withCli('[{"workspaceId":"wks_wrong"}]');
  try {
    assert.equal(await listAgentIdsViaCli(agentWorkspaceOnly.settings), null);
  } finally {
    await agentWorkspaceOnly.cleanup();
  }
});
