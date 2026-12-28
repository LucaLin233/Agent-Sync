import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listAgentIdsViaCli, listProjectIdsViaCli, listWorkspaceIdsViaCli, renameAgentViaCli } from "../../server/titles/cli.ts";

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


test("CLI baseline reads a multi-chunk JSON payload above 1 MiB", async () => {
  const payload = [
    { workspaceId: "wks_start" },
    ...Array.from({ length: 60_000 }, (_, i) => ({ workspaceId: `wks_${String(i).padStart(5, "0")}` })),
  ];
  const text = JSON.stringify(payload);
  assert.ok(text.length > 1024 * 1024, "fixture must exceed one pipe buffer");
  assert.throws(() => JSON.parse(text.slice(0, 16_384)), "the old 16 KiB cut would leave invalid JSON");
  const root = await fs.mkdtemp(join(tmpdir(), "paseo-tools-cli-"));
  const previous = { HOME: process.env.HOME, PASEO_HOME: process.env.PASEO_HOME };
  process.env.HOME = root;
  process.env.PASEO_HOME = join(root, "paseo-home");
  await fs.mkdir(process.env.PASEO_HOME, { recursive: true, mode: 0o700 });
  const bin = join(root, "fake-paseo");
  const script = join(root, "emit.mjs");
  const payloadFile = join(root, "payload.json");
  await fs.writeFile(payloadFile, text);
  await fs.writeFile(script, [
    `import { readFileSync } from 'node:fs';`,
    `const bytes = readFileSync(${JSON.stringify(payloadFile)});`,
    "(async () => {",
    "  for (let i = 0; i < bytes.length; i += 65536) {",
    "    process.stdout.write(bytes.subarray(i, i + 65536));",
    "    await new Promise((resolve) => setImmediate(resolve));",
    "  }",
    "})();",
  ].join("\n"));
  await fs.writeFile(bin, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)}\n`, { mode: 0o755 });
  try {
    const ids = await listWorkspaceIdsViaCli({ paseoBin: bin });
    assert.deepEqual(ids, payload.map((entry) => entry.workspaceId));
  } finally {
    for (const key of ["HOME", "PASEO_HOME"]) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("CLI preserves multi-byte UTF-8 when chunks split characters", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "paseo-tools-cli-"));
  const previous = { HOME: process.env.HOME, PASEO_HOME: process.env.PASEO_HOME };
  process.env.HOME = root;
  process.env.PASEO_HOME = join(root, "paseo-home");
  await fs.mkdir(process.env.PASEO_HOME, { recursive: true, mode: 0o700 });
  const bin = join(root, "fake-paseo");
  const script = join(root, "emit.mjs");
  await fs.writeFile(script, [
    "const bytes = Buffer.from(JSON.stringify([{workspaceId:'wks_一号'},{workspaceId:'wks_二号'}]));",
    "for (let i = 0; i < bytes.length; i += 3) process.stdout.write(bytes.subarray(i, i + 3));",
  ].join("\n"));
  await fs.writeFile(bin, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)}\n`, { mode: 0o755 });
  try {
    assert.deepEqual(await listWorkspaceIdsViaCli({ paseoBin: bin }), ["wks_一号", "wks_二号"]);
  } finally {
    for (const key of ["HOME", "PASEO_HOME"]) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("CLI responses over the byte cap fail as too_large without partial data", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "paseo-tools-cli-"));
  const previous = { HOME: process.env.HOME, PASEO_HOME: process.env.PASEO_HOME };
  process.env.HOME = root;
  process.env.PASEO_HOME = join(root, "paseo-home");
  await fs.mkdir(process.env.PASEO_HOME, { recursive: true, mode: 0o700 });
  const bin = join(root, "fake-paseo");
  const script = join(root, "emit.mjs");
  await fs.writeFile(script, [
    "const pad = Buffer.alloc(8 * 1024 * 1024 + 64, 0x20);",
    "process.stdout.write('[' + JSON.stringify({workspaceId: 'wks_' + 'x'.repeat(16)}) + ' ');",
    "process.stdout.write(pad);",
    "process.stdout.write(']');",
  ].join("\n"));
  await fs.writeFile(bin, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)}\n`, { mode: 0o755 });
  try {
    const settings = { paseoBin: bin };
    assert.equal(await listWorkspaceIdsViaCli(settings), null);
    const result = await renameAgentViaCli(settings, "a1", "新标题");
    assert.equal(result.ok, false);
    assert.equal(result.failure, "too_large");
  } finally {
    for (const key of ["HOME", "PASEO_HOME"]) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("CLI JSON errors and object errors keep their failure semantics", async () => {
  const bad = await withCli("{not json");
  try {
    assert.equal(await listWorkspaceIdsViaCli(bad.settings), null);
  } finally {
    await bad.cleanup();
  }
  const rejected = await withCli('{"error":"daemon rejected request"}');
  try {
    assert.equal(await listWorkspaceIdsViaCli(rejected.settings), null);
  } finally {
    await rejected.cleanup();
  }
  const empty = await withCli("");
  try {
    assert.equal(await listWorkspaceIdsViaCli(empty.settings), null);
  } finally {
    await empty.cleanup();
  }
});
