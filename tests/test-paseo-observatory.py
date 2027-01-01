"""Paseo 观测台窄入口：离线、合成夹具；opt-in case，不进 full。

覆盖：子进程环境不继承秘密、dry-run 零写、写后回读成功与失败、loopback 与
CLI 版本门禁、同状态幂等；inventory 全量清点、缺报告/超时定位与零写。
"""
import importlib.util
import json
import os
import pathlib
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

TOOLS = pathlib.Path(__file__).resolve().parents[1] / "tools"
TOOL = TOOLS / "paseo-observatory.py"
QUERY = TOOLS / "paseo-query.py"
spec = importlib.util.spec_from_file_location("paseo_observatory", TOOL)
M = importlib.util.module_from_spec(spec)
spec.loader.exec_module(M)
qspec = importlib.util.spec_from_file_location("paseo_query", QUERY)
Q = importlib.util.module_from_spec(qspec)
qspec.loader.exec_module(Q)

FAKE_SDK = r"""
const fs = require('node:fs');
const path = require('node:path');
const HERE = __dirname;
const readScenario = () => JSON.parse(fs.readFileSync(path.join(HERE, 'scenario.json'), 'utf8'));
const writeScenario = (s) => fs.writeFileSync(path.join(HERE, 'scenario.json'), JSON.stringify(s));
fs.writeFileSync(path.join(HERE, 'env-keys.json'), JSON.stringify(Object.keys(process.env).sort()));
fs.writeFileSync(path.join(HERE, 'argv.json'), JSON.stringify(process.argv));
exports.createHostClient = (target, config) => {
  fs.writeFileSync(path.join(HERE, 'target.json'), JSON.stringify({target, hasPassword: !!config.password}));
  return {
    async connect() {
      const s = readScenario();
      s.connections = (s.connections || 0) + 1;
      writeScenario(s);
      if (s.connectError) {
        const e = new Error('synthetic');
        e.name = 'DaemonAuthenticationError';
        e.reason = s.connectError;
        throw e;
      }
    },
    getLastServerInfoMessage() {
      const s = readScenario();
      return {status: 'server_info', serverId: s.serverId, version: s.daemonVersion === undefined ? '9.9.9' : s.daemonVersion,
              features: s.features === undefined ? {plugins: true} : s.features};
    },
    async fetchAgentTimeline(agentId, options) {
      const s = readScenario();
      s.timelineCalls = s.timelineCalls || [];
      s.timelineCalls.push({agentId, options});
      writeScenario(s);
      if (s.timelineThrow) { throw new Error('synthetic-timeline-error-marker'); }
      return s.timelineResponse;
    },
    async invokePluginRpc(plugin, method, input) {
      const s = readScenario();
      s.calls = s.calls || [];
      s.calls.push({plugin, method, input});
      const isWrite = method === 'observatory.insights.feedback'
        || method === 'observatory.insights.action-feedback';
      if (isWrite && s.writeOutcome === 'apply') {
        const isFinding = !!input.findingId;
        const key = isFinding ? 'findingFeedback' : 'feedback';
        const id = input.findingId || input.actionId;
        const method = isFinding ? 'observatory.insights.report'
                                 : 'observatory.insights.suggestions';
        const job = ((s.response || {})[method] || {}).job;
        if (!job) { throw new Error('fixture missing job'); }
        job[key] = job[key] || {};
        job[key][id] = {status: input.status, updatedAt: '2026-11-26T00:00:00Z'};
      }
      if (isWrite && s.writeJobId) {
        const method = input.findingId ? 'observatory.insights.report'
                                       : 'observatory.insights.suggestions';
        const job = ((s.response || {})[method] || {}).job;
        if (job) job.id = s.writeJobId;
      }
      writeScenario(s);
      if (s.delayMethod === method) await new Promise(resolve => setTimeout(resolve, 2500));
      if (s.changeServerAfter === method) {
        s.serverId = "other-daemon";
        writeScenario(s);
      }
      if (s.rpcErrors && s.rpcErrors[method]) { throw new Error('synthetic rpc failure'); }
      if (isWrite && s.writeOutcome === 'throw') { throw new Error('synthetic write failure'); }
      if (isWrite && s.writeOutcome === 'apply') {
        // 反馈接口按契约返回完整 job；readback 仍走 report/suggestions。
        const isFinding = !!input.findingId;
        const method = isFinding ? 'observatory.insights.report'
                                 : 'observatory.insights.suggestions';
        return JSON.parse(JSON.stringify(((s.response || {})[method] || {}).job));
      }
      if (isWrite) { return {}; }
      if (method === 'observatory.insights.report' && input && input.jobId) {
        const r = s.response[method] || {};
        if (r.reportsById) {
          return {job: Object.prototype.hasOwnProperty.call(r.reportsById, input.jobId)
            ? r.reportsById[input.jobId] : null};
        }
        return r;
      }
      if (method === 'observatory.insights.suggestions' && input && input.jobId) {
        const r = s.response[method] || {};
        const byId = Object.assign({}, r.jobsById || {});
        if (r.job && r.job.id === input.jobId) byId[input.jobId] = r.job;
        return {job: byId[input.jobId] || null, history: r.history || []};
      }
      return s.response[method];
    },
    async close() {},
  };
};
"""


def make_fake_cli(root, scenario, cli_version="9.1.0", sdk_version="9.1.0"):
    cli = pathlib.Path(root) / "cli"
    sdk = cli / "node_modules" / "@getpaseo" / "client" / "dist" / "node"
    sdk.mkdir(parents=True)
    (cli / "package.json").write_text(
        json.dumps({"name": "@getpaseo/cli", "version": cli_version}), encoding="utf-8")
    sdk_pkg = cli / "node_modules" / "@getpaseo" / "client"
    sdk_pkg.mkdir(parents=True, exist_ok=True)
    (sdk_pkg / "package.json").write_text(
        json.dumps({"name": "@getpaseo/client", "version": sdk_version}), encoding="utf-8")
    (sdk / "index.js").write_text(FAKE_SDK, encoding="utf-8")
    write_scenario(sdk, scenario)
    return str(cli), sdk


def write_scenario(sdk, scenario):
    (pathlib.Path(sdk) / "scenario.json").write_text(json.dumps(scenario), encoding="utf-8")


def base_scenario(**over):
    scenario = {
        "serverId": "srv-synthetic",
        "calls": [],
        "timelineResponse": {
            "agentId": "11111111-2222-3333-4444-555555555555",
            "direction": "tail",
            "projection": "projected",
            "window": {"minSeq": 0, "maxSeq": 9, "nextSeq": 10},
            "hasOlder": True,
            "hasNewer": False,
            "reset": False,
            "staleCursor": False,
            "gap": False,
            "error": None,
            "entries": [],
        },
        "response": {
            "observatory.insights.list": {"jobs": [
                {"id": "job-1", "agentId": "agent-1", "createdAt": "2026-11-26T00:00:00Z",
                 "findings": 6, "resolvedFindings": 0, "reportAvailable": True,
                 "summary": None, "health": "watch"}]},
            "observatory.insights.report": {"job": {
                "id": "job-1",
                "report": {"findings": [{"id": "f-1", "severity": "high"},
                                        {"id": "f-2", "severity": "low"},
                                        {"id": "f-3", "severity": "medium"},
                                        {"id": "f-4", "severity": "medium"},
                                        {"id": "f-5", "severity": "low"},
                                        {"id": "f-6", "severity": "low"}]},
                "findingFeedback": {"f-2": {"status": "false_positive"}}}},
            "observatory.insights.suggestions": {
                "job": {"id": "job-9", "status": "completed",
                        "report": {"actions": [{"id": "a-1"}]},
                        "feedback": {}},
                "history": [{"id": "job-9", "status": "completed", "actions": 1}]},
        },
    }
    scenario.update(over)
    return scenario


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="obs-test-")
        self.cli, self.sdk = make_fake_cli(self.tmp, base_scenario())
        self.env_backup = dict(os.environ)

    def tearDown(self):
        os.environ.clear()
        os.environ.update(self.env_backup)
        shutil.rmtree(self.tmp, ignore_errors=True)

    def run_tool(self, *argv):
        import io
        import contextlib
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            rc = M.main(["--paseo-cli", self.cli, "--target", "127.0.0.1:6767",
                         "--server-id", "srv-synthetic", *argv])
        return rc, out.getvalue()

    def scenario(self):
        return json.loads((pathlib.Path(self.sdk) / "scenario.json").read_text(encoding="utf-8"))

    def calls(self):
        return self.scenario().get("calls", [])


class ChildEnvTest(Base):
    def test_secret_not_inherited(self):
        os.environ["SECRET_MARKER"] = "do-not-leak"
        os.environ["GH_TOKEN"] = "synthetic-gh"
        os.environ["PASEO_PASSWORD"] = "synthetic-pw"
        rc, out = self.run_tool("report", "list")
        self.assertEqual(rc, M.RC_OK, out)
        keys = json.loads((pathlib.Path(self.sdk) / "env-keys.json").read_text(encoding="utf-8"))
        self.assertNotIn("SECRET_MARKER", keys)
        self.assertNotIn("GH_TOKEN", keys)
        self.assertIn("PATH", keys)
        self.assertIn("PASEO_PASSWORD", keys)
        self.assertTrue(set(keys) <= {"PATH", "PASEO_PASSWORD"}, keys)

    def test_password_never_in_argv(self):
        os.environ["PASEO_PASSWORD"] = "synthetic-pw-marker"
        rc, out = self.run_tool("report", "list")
        self.assertEqual(rc, M.RC_OK, out)
        argv = (pathlib.Path(self.sdk) / "argv.json").read_text(encoding="utf-8")
        self.assertNotIn("synthetic-pw-marker", argv)
        target = json.loads((pathlib.Path(self.sdk) / "target.json").read_text(encoding="utf-8"))
        self.assertTrue(target["hasPassword"])

    def test_password_passed_only_when_present(self):
        os.environ.pop("PASEO_PASSWORD", None)
        rc, out = self.run_tool("report", "list")
        self.assertEqual(rc, M.RC_OK, out)
        target = json.loads((pathlib.Path(self.sdk) / "target.json").read_text(encoding="utf-8"))
        self.assertFalse(target["hasPassword"])


class ReportListTest(Base):
    def test_summary_does_not_claim_open_total(self):
        # 真实形状：6 条发现、0 条 resolved、1 条 false_positive，实际开放 5。
        rc, out = self.run_tool("report", "list")
        self.assertEqual(rc, M.RC_OK, out)
        summary = json.loads(out)["jobs"][0]
        self.assertEqual(summary["findings"], 6)
        self.assertEqual(summary["resolved"], 0)
        self.assertTrue(summary["reportAvailable"])
        # resolvedFindings 只计 resolved；清单不推断开放数。
        self.assertNotIn("openFindings", summary)

        rc, out = self.run_tool("report", "show", "--job-id", "job-1")
        self.assertEqual(rc, M.RC_OK, out)
        details = json.loads(out)["findings"]
        self.assertEqual(len(details), summary["findings"])
        counts = {}
        for item in details:
            counts[item["status"]] = counts.get(item["status"], 0) + 1
        self.assertEqual(counts, {"open": 5, "false_positive": 1})
        self.assertEqual(counts.get("resolved", 0), summary["resolved"])

    def test_unavailable_list_is_explicit_and_not_a_successful_zero(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.list"] = {"available": False, "jobs": []}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("report", "list")
        # 既有调用者只看退出码判断 RPC 是否完成，故保留 rc=0，由 ok/code 表达不可用。
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["code"], "observatory_unavailable")
        self.assertIsNone(payload["count"])
        self.assertEqual(payload["jobs"], [])

    def test_missing_jobs_list_is_explicit_and_not_a_successful_zero(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.list"] = {"jobs": None}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("report", "list")
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["code"], "jobs_unavailable")
        self.assertIsNone(payload["count"])

    def test_valid_empty_list_stays_a_successful_zero(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.list"] = {"jobs": []}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("report", "list")
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["count"], 0)
        self.assertEqual(payload["jobs"], [])

    def test_job_id_outside_the_existing_bounds_is_projected_as_null(self):
        scenario = base_scenario()
        jobs = scenario["response"]["observatory.insights.list"]["jobs"]
        jobs.append({"id": 7, "findings": 1, "resolvedFindings": 0, "reportAvailable": True})
        jobs.append({"id": "j" * 129, "findings": 1, "resolvedFindings": 0, "reportAvailable": True})
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("report", "list")
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertEqual([job["jobId"] for job in payload["jobs"]], ["job-1", None, None])
        self.assertEqual(payload["count"], 3)

    def test_summary_without_counts_is_not_reported_as_zero(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.list"]["jobs"][0].pop("findings")
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("report", "list")
        self.assertEqual(rc, M.RC_OK, out)
        job = json.loads(out)["jobs"][0]
        self.assertIsNone(job["findings"])


class ReportShowTest(Base):
    def test_show_calls_report_directly(self):
        rc, out = self.run_tool("report", "show", "--job-id", "job-1")
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertEqual(payload["jobId"], "job-1")
        self.assertEqual([c["method"] for c in self.calls()], ["observatory.insights.report"])

    def test_show_missing_report_is_input_error_and_zero_write(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.report"] = {"job": None}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("report", "show", "--job-id", "job-1")
        self.assertEqual(rc, M.RC_INPUT, out)
        self.assertEqual(json.loads(out)["code"], "job_not_found")
        self.assertEqual([c["method"] for c in self.calls()], ["observatory.insights.report"])

    def test_show_unavailable_report_body_is_input_error(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.report"]["job"]["report"] = None
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("report", "show", "--job-id", "job-1")
        self.assertEqual(rc, M.RC_INPUT, out)
        self.assertEqual(json.loads(out)["code"], "report_unavailable")
        self.assertEqual([c["method"] for c in self.calls()], ["observatory.insights.report"])

    def test_show_valid_empty_report_still_succeeds(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.report"]["job"]["report"] = {"findings": []}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("report", "show", "--job-id", "job-1")
        self.assertEqual(rc, M.RC_OK, out)
        self.assertEqual(json.loads(out)["findings"], [])

    def test_show_job_id_mismatch_stops(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.report"]["job"]["id"] = "job-other"
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("report", "show", "--job-id", "job-1")
        self.assertEqual(rc, M.RC_VERIFY, out)
        self.assertEqual(json.loads(out)["code"], "job_id_mismatch")


class SuggestionReadTest(Base):
    def test_suggestion_list_projects_summary_without_body(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.suggestions"]["history"] = [
            {"id": "job-9", "status": "completed", "trigger": "manual",
             "createdAt": "2026-11-26T00:00:00Z", "updatedAt": "2026-11-26T01:00:00Z",
             "actions": 1, "openActions": 1, "headline": "raw-headline-marker",
             "themes": 2, "runnerLabel": "raw-runner-marker", "error": "raw-error-marker"},
            {"id": "job-10", "status": "failed", "trigger": "auto",
             "openActions": 0, "error": "raw-error-marker"},
            {"id": "j" * 129, "status": "completed", "actions": 1, "openActions": 1}]
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("suggestion", "list")
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["command"], "suggestion list")
        self.assertEqual(payload["count"], 3)
        self.assertEqual([row["jobId"] for row in payload["jobs"]], ["job-9", "job-10", None])
        self.assertEqual(payload["jobs"][0], {
            "jobId": "job-9", "status": "completed", "trigger": "manual",
            "createdAt": "2026-11-26T00:00:00Z", "updatedAt": "2026-11-26T01:00:00Z",
            "completedAt": None, "actions": 1, "openActions": 1})
        self.assertEqual(payload["jobs"][1]["status"], "failed")
        self.assertIsNone(payload["jobs"][1]["actions"])
        for marker in ("raw-headline-marker", "raw-runner-marker", "raw-error-marker"):
            self.assertNotIn(marker, out)
        self.assertEqual([c["method"] for c in self.calls()],
                         ["observatory.insights.suggestions"])

    def test_suggestion_list_valid_empty_history_is_a_successful_zero(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.suggestions"] = {"history": []}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("suggestion", "list")
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["count"], 0)
        self.assertEqual(payload["jobs"], [])

    def test_suggestion_list_missing_history_is_explicit_and_zero_write(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.suggestions"] = {"job": None}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("suggestion", "list")
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["code"], "history_unavailable")
        self.assertIsNone(payload["count"])
        self.assertEqual(payload["jobs"], [])
        self.assertEqual([c["method"] for c in self.calls()],
                         ["observatory.insights.suggestions"])
        self.assertTrue(all(M.METHODS[c["method"]] == "read" for c in self.calls()))

    def test_suggestion_show_default_projection_is_id_and_status_only(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.suggestions"]["job"] = {
            "id": "job-9", "status": "completed",
            "report": {"actions": [{
                "id": "a-1", "title": "raw-title-marker", "why": "raw-why-marker",
                "scope": "workflow", "impact": "high", "effort": "small",
                "steps": ["raw-step-marker"], "evidence": ["R1#f1"],
                "instruction": "raw-instruction-marker", "task": "raw-task-marker",
                "raw": "raw-field-marker"}]},
            "feedback": {}, "error": "raw-error-marker"}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("suggestion", "show", "--job-id", "job-9")
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertEqual(payload["command"], "suggestion show")
        self.assertEqual(payload["actions"], [{"actionId": "a-1", "status": "open"}])
        for marker in ("raw-title-marker", "raw-why-marker", "raw-step-marker",
                       "raw-instruction-marker", "raw-task-marker",
                       "raw-field-marker", "raw-error-marker"):
            self.assertNotIn(marker, out)
        self.assertEqual([c["method"] for c in self.calls()],
                         ["observatory.insights.suggestions"])
        self.assertTrue(all(M.METHODS[c["method"]] == "read" for c in self.calls()))

    def test_suggestion_show_details_are_bounded_and_public(self):
        scenario = base_scenario()
        long_text = "x" * 500
        scenario["response"]["observatory.insights.suggestions"]["job"] = {
            "id": "job-9", "status": "completed",
            "report": {"actions": [{
                "id": "a-1", "title": "safe-title",
                "why": long_text, "scope": "workflow", "impact": "high",
                "effort": "small",
                "steps": ["s1", "s2", "s3", "s4", "s5"],
                "evidence": ["R1#f1", "R2", "R3", "R4", "R5", "R6", "R7",
                             "bad ref with spaces", {"raw": "raw-evidence-object"}],
                "instruction": "raw-instruction-marker", "task": "raw-task-marker",
                "raw": "raw-field-marker", "error": "raw-error-marker",
                "unknownField": "raw-unknown-marker"}]},
            "feedback": {"a-1": {"status": "adopted"}},
            "error": "raw-job-error-marker", "stage": "raw-stage-marker",
            "evidence": {
                "R1#f1": {"jobId": "job-1", "findingId": "f-1", "agentId": "raw-agent-marker",
                          "agentTitle": "raw-agent-title", "projectName": "raw-project",
                          "title": "raw-evidence-title", "severity": "high",
                          "category": "failure"},
                "R2": {"jobId": "job-2", "findingId": None, "title": "raw-evidence-title"},
                "R3": {"jobId": "job-3", "findingId": "f-3", "agentTitle": "raw-agent-title"},
                "R4": {"jobId": "job-4", "findingId": "f-4"},
                "R5": {"jobId": "job-5", "findingId": "f-5"},
                "R6": {"jobId": "job-6", "findingId": "f-6"},
                "R7": {"jobId": "job-7", "findingId": "f-7"},
                "bad ref with spaces": {"jobId": "job-bad", "findingId": "f-bad"}}}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("suggestion", "show", "--job-id", "job-9", "--details")
        self.assertEqual(rc, M.RC_OK, out)
        action = json.loads(out)["actions"][0]
        self.assertEqual(action["actionId"], "a-1")
        self.assertEqual(action["status"], "adopted")
        self.assertEqual(action["scope"], "workflow")
        self.assertEqual(action["impact"], "high")
        self.assertEqual(action["effort"], "small")
        self.assertEqual(action["title"], "safe-title")
        self.assertEqual(len(action["why"]), M.DETAIL_TEXT_MAX)
        self.assertEqual(action["steps"], ["s1", "s2", "s3"])
        self.assertEqual(action["evidenceRefs"], [
            {"ref": "R1#f1", "jobId": "job-1", "findingId": "f-1"},
            {"ref": "R2", "jobId": "job-2", "findingId": None},
            {"ref": "R3", "jobId": "job-3", "findingId": "f-3"},
            {"ref": "R4", "jobId": "job-4", "findingId": "f-4"},
            {"ref": "R5", "jobId": "job-5", "findingId": "f-5"},
            {"ref": "R6", "jobId": "job-6", "findingId": "f-6"},
            {"ref": "R7", "jobId": "job-7", "findingId": "f-7"}])
        self.assertEqual(action["invalidRefs"], 2)
        for ref in action["evidenceRefs"]:
            self.assertEqual(set(ref), {"ref", "jobId", "findingId"})
            self.assertLessEqual(len(ref["jobId"]), M.JOB_ID_MAX)
            self.assertTrue(ref["findingId"] is None or len(ref["findingId"]) <= M.ENTRY_ID_MAX)
        self.assertTrue(all(len(step) <= M.DETAIL_STEP_MAX for step in action["steps"]))
        self.assertEqual(set(action), {
            "actionId", "status", "scope", "impact", "effort", "title", "why",
            "steps", "evidenceRefs", "refsTruncated", "invalidRefs", "refsMissing"})
        for marker in ("raw-instruction-marker", "raw-task-marker", "raw-field-marker",
                       "raw-error-marker", "raw-unknown-marker", "raw-job-error-marker",
                       "raw-stage-marker", "raw-evidence-object", "raw-evidence-title",
                       "raw-agent-marker", "raw-agent-title", "raw-project", "job-bad",
                       "f-bad", "bad ref with spaces"):
            self.assertNotIn(marker, out)

    def test_suggestion_show_details_skips_unmapped_or_invalid_refs(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.suggestions"]["job"] = {
            "id": "job-9", "status": "completed",
            "report": {"actions": [{
                "id": "a-1", "title": "safe-title", "why": "safe-why",
                "scope": "workflow", "impact": "medium", "effort": "small",
                "steps": ["s1"],
                "evidence": ["R1#f1", "R2", "R3", "R4", "R5", "R6"]}]},
            "feedback": {},
            "evidence": {
                "R1#f1": {"jobId": "job-1", "findingId": "f-1", "title": "raw-evidence-title"},
                "R2": {"jobId": "j" * 129, "findingId": "f-2"},
                "R3": {"jobId": "job-3", "findingId": "f" * 81},
                "R4": {"jobId": "", "findingId": "f-4"},
                "R5": "raw-evidence-string"}}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("suggestion", "show", "--job-id", "job-9", "--details")
        self.assertEqual(rc, M.RC_OK, out)
        action = json.loads(out)["actions"][0]
        self.assertEqual(action["evidenceRefs"], [
            {"ref": "R1#f1", "jobId": "job-1", "findingId": "f-1"}])
        for marker in ("raw-evidence-title", "raw-evidence-string", "R2", "R3", "R4",
                       "R5", "R6"):
            self.assertNotIn(marker, out)

    def test_report_show_details_bounded_and_default_unchanged(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.report"]["job"]["report"]["findings"][0] = {
            "id": "f-1", "severity": "high", "category": "failure",
            "title": "t" * 300, "detail": "raw-detail-marker",
            "recommendation": "r" * 300,
            "evidence": ["R1#f1", "bad ref", "R2", "R3", "R4", "R5", "R6", "R7"],
            "raw": "raw-field-marker", "error": "raw-error-marker"}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("report", "show", "--job-id", "job-1")
        self.assertEqual(rc, M.RC_OK, out)
        self.assertEqual(json.loads(out)["findings"][0],
                         {"findingId": "f-1", "status": "open"})
        rc, out = self.run_tool("report", "show", "--job-id", "job-1", "--details")
        self.assertEqual(rc, M.RC_OK, out)
        finding = json.loads(out)["findings"][0]
        self.assertEqual(finding["severity"], "high")
        self.assertEqual(finding["category"], "failure")
        self.assertEqual(len(finding["title"]), M.DETAIL_TITLE_MAX)
        self.assertEqual(len(finding["recommendation"]), M.DETAIL_TEXT_MAX)
        self.assertEqual(finding["evidenceRefs"], ["R1#f1", "R2", "R3", "R4", "R5", "R6", "R7"])
        self.assertTrue(all(len(ref) <= M.DETAIL_REF_MAX for ref in finding["evidenceRefs"]))
        for marker in ("raw-detail-marker", "raw-field-marker", "raw-error-marker", "bad ref"):
            self.assertNotIn(marker, out)
        self.assertEqual([c["method"] for c in self.calls()],
                         ["observatory.insights.report", "observatory.insights.report"])
        self.assertTrue(all(M.METHODS[c["method"]] == "read" for c in self.calls()))

    def test_suggestion_show_missing_report_is_input_error_and_zero_write(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.suggestions"]["job"] = {
            "id": "job-9", "status": "completed", "report": None}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("suggestion", "show", "--job-id", "job-9", "--details")
        self.assertEqual(rc, M.RC_INPUT, out)
        self.assertEqual(json.loads(out)["code"], "report_unavailable")
        self.assertEqual([c["method"] for c in self.calls()],
                         ["observatory.insights.suggestions"])

    def test_suggestion_show_job_mismatch_stops(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.suggestions"].pop("job")
        scenario["response"]["observatory.insights.suggestions"]["jobsById"] = {
            "job-9": {"id": "job-other", "status": "completed",
                      "report": {"actions": [{"id": "a-1"}]}}}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("suggestion", "show", "--job-id", "job-9")
        self.assertEqual(rc, M.RC_VERIFY, out)
        self.assertEqual(json.loads(out)["code"], "job_id_mismatch")
        self.assertEqual([c["method"] for c in self.calls()],
                         ["observatory.insights.suggestions"])


class DryRunTest(Base):
    def test_dry_run_sends_no_write(self):
        rc, out = self.run_tool("finding", "dry-run", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "resolved")
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertFalse(payload["write"])
        self.assertEqual(payload["plannedStatus"], "resolved")
        self.assertEqual(payload["beforeStatus"], "open")
        methods = [c["method"] for c in self.calls()]
        self.assertNotIn("observatory.insights.feedback", methods)
        self.assertEqual(methods, ["observatory.insights.report"])

    def test_dry_run_rejects_unknown_status(self):
        rc, out = self.run_tool("finding", "dry-run", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "done")
        self.assertEqual(rc, M.RC_INPUT, out)
        self.assertEqual(self.calls(), [])

    def test_no_feedback_counts_as_open(self):
        rc, out = self.run_tool("finding", "dry-run", "--job-id", "job-1",
                                "--finding-id", "f-3", "--status", "resolved")
        self.assertEqual(rc, M.RC_OK, out)
        self.assertEqual(json.loads(out)["beforeStatus"], "open")
        self.assertEqual([c["method"] for c in self.calls()], ["observatory.insights.report"])

    def test_verify_without_feedback_is_open_and_verified(self):
        rc, out = self.run_tool("finding", "verify", "--job-id", "job-1", "--finding-id", "f-3")
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertEqual(payload["status"], "open")
        self.assertTrue(payload["verified"])

    def test_verify_job_id_mismatch_zero_write(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.report"]["job"]["id"] = "job-other"
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("finding", "verify", "--job-id", "job-1", "--finding-id", "f-1")
        self.assertEqual(rc, M.RC_VERIFY, out)
        self.assertEqual([c["method"] for c in self.calls()], ["observatory.insights.report"])

    def test_suggestion_dry_run_uses_own_status_set(self):
        rc, out = self.run_tool("suggestion", "dry-run", "--job-id", "job-9",
                                "--action-id", "a-1", "--status", "adopted")
        self.assertEqual(rc, M.RC_OK, out)
        self.assertEqual(json.loads(out)["plannedStatus"], "adopted")
        self.assertEqual([c["method"] for c in self.calls()], ["observatory.insights.suggestions"])


class WriteTest(Base):
    def test_close_writes_and_verifies(self):
        write_scenario(self.sdk, base_scenario(writeOutcome="apply"))
        rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "resolved")
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertTrue(payload["verified"])
        self.assertEqual(payload["afterStatus"], "resolved")
        calls = self.calls()
        self.assertEqual([c["method"] for c in calls], [
            "observatory.insights.report", "observatory.insights.feedback",
            "observatory.insights.report"])
        self.assertEqual([c["input"]["jobId"] for c in calls], ["job-1", "job-1", "job-1"])
        self.assertEqual(calls[1]["input"]["findingId"], "f-1")

    def test_verify_fails_when_readback_not_applied(self):
        write_scenario(self.sdk, base_scenario(writeOutcome="ignore"))
        rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "resolved")
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertFalse(payload["verified"])
        self.assertFalse(payload["ok"])
        # 回执不明只回读，不重写
        calls = self.calls()
        self.assertEqual([c["method"] for c in calls], [
            "observatory.insights.report", "observatory.insights.feedback", "observatory.insights.report"])
        self.assertEqual([c["input"]["jobId"] for c in calls], ["job-1"] * 3)
        self.assertEqual(calls[1]["input"]["findingId"], "f-1")

    def test_write_throw_still_reads_back_without_rewrite(self):
        write_scenario(self.sdk, base_scenario(writeOutcome="throw"))
        rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "false_positive")
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertEqual(payload["writeState"], "unclear")
        calls = self.calls()
        self.assertEqual([c["method"] for c in calls], [
            "observatory.insights.report", "observatory.insights.feedback",
            "observatory.insights.report"])
        self.assertEqual([c["input"]["jobId"] for c in calls], ["job-1", "job-1", "job-1"])
        self.assertEqual(calls[1]["input"]["findingId"], "f-1")

    def test_identity_failure_stops_readback(self):
        write_scenario(self.sdk, base_scenario(writeOutcome="apply"))
        original = M.run_bridge
        methods = []
        def spy(cli, target, server_id, rpc_calls, allow, timeout, node=None):
            methods.extend(call[0] for call in rpc_calls)
            if rpc_calls[0][0] == "observatory.insights.feedback":
                raise M.Fail(M.RC_IDENTITY, "daemon_identity_mismatch")
            return original(cli, target, server_id, rpc_calls, allow, timeout, node)
        M.run_bridge = spy
        try:
            rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                    "--finding-id", "f-1", "--status", "resolved")
        finally:
            M.run_bridge = original
        self.assertEqual(rc, M.RC_IDENTITY, out)
        self.assertEqual(json.loads(out)["code"], "daemon_identity_mismatch")
        self.assertEqual(methods, [
            "observatory.insights.report", "observatory.insights.feedback"])

    def test_idempotent_when_already_in_target_state(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.report"]["job"]["findingFeedback"] = {
            "f-1": {"status": "resolved"}}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "resolved")
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertTrue(payload["idempotent"])
        self.assertFalse(payload["write"])
        methods = [c["method"] for c in self.calls()]
        self.assertNotIn("observatory.insights.feedback", methods)

    def test_close_needs_no_extra_confirm_flag(self):
        write_scenario(self.sdk, base_scenario(writeOutcome="apply"))
        proc = subprocess.run(
            [sys.executable, "-B", str(TOOL), "--paseo-cli", self.cli,
             "--target", "127.0.0.1:6767", "--server-id", "srv-synthetic",
             "finding", "close", "--job-id", "job-1", "--finding-id", "f-1",
             "--status", "resolved"],
            env={"PATH": os.environ["PATH"]}, capture_output=True, text=True, timeout=30)
        self.assertEqual(proc.returncode, M.RC_OK, proc.stdout + proc.stderr)
        self.assertTrue(json.loads(proc.stdout)["verified"])

    def test_missing_report_on_close_is_input_error_and_zero_write(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.report"] = {"job": None}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "resolved")
        self.assertEqual(rc, M.RC_INPUT, out)
        self.assertEqual(json.loads(out)["code"], "job_not_found")
        self.assertEqual([c["method"] for c in self.calls()], ["observatory.insights.report"])

    def test_unavailable_report_on_close_is_input_error_and_zero_write(self):
        scenario = base_scenario(writeOutcome="apply")
        scenario["response"]["observatory.insights.report"]["job"]["report"] = None
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "resolved")
        self.assertEqual(rc, M.RC_INPUT, out)
        self.assertEqual(json.loads(out)["code"], "report_unavailable")
        self.assertEqual([c["method"] for c in self.calls()], ["observatory.insights.report"])

    def test_read_job_id_mismatch_blocks_write(self):
        scenario = base_scenario(writeOutcome="apply")
        scenario["response"]["observatory.insights.report"]["job"]["id"] = "job-other"
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "resolved")
        self.assertEqual(rc, M.RC_VERIFY, out)
        self.assertEqual(json.loads(out)["code"], "job_id_mismatch")
        self.assertEqual([c["method"] for c in self.calls()], ["observatory.insights.report"])

    def test_write_receipt_job_id_mismatch_stops_without_rewrite(self):
        scenario = base_scenario(writeOutcome="apply", writeJobId="job-other")
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "resolved")
        self.assertEqual(rc, M.RC_VERIFY, out)
        self.assertEqual(json.loads(out)["code"], "job_id_mismatch")
        methods = [c["method"] for c in self.calls()]
        self.assertEqual(methods.count("observatory.insights.feedback"), 1)

    def test_unknown_entry_is_input_error(self):
        rc, out = self.run_tool("finding", "verify", "--job-id", "job-1", "--finding-id", "nope")
        self.assertEqual(rc, M.RC_INPUT, out)


class PlanningTest(Base):
    def test_missing_default_suggestion_id_keeps_readable_history(self):
        scenario = base_scenario()
        data = scenario["response"]["observatory.insights.suggestions"]
        data["jobsById"] = {"job-9": data["job"]}
        data["job"] = {"status": "completed"}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("plan")
        self.assertEqual(rc, M.RC_VERIFY, out)
        result = json.loads(out)
        self.assertIn({"kind": "suggestion", "code": "job_id_invalid"}, result["issues"])
        self.assertEqual(result["suggestions"]["unhandled"], [{"jobId": "job-9", "actionId": "a-1"}])

    def test_one_connection_two_way_plan_and_clock(self):
        scenario = base_scenario()
        report = scenario["response"]["observatory.insights.report"]["job"]
        report.update(completedAt="2026-12-01T03:00:00Z", updatedAt="2026-12-10T00:00:00Z")
        job = scenario["response"]["observatory.insights.suggestions"]["job"]
        job.update(feedback={"a-1": {"status": "adopted"}}, updatedAt="2026-12-02T00:00:00Z",
                   evidence={"R1": {"jobId": "job-1", "findingId": None},
                             "R1#f-1": {"jobId": "job-1", "findingId": "f-1"}})
        job["report"]["actions"][0].update(evidence=["R1", "R1#f-1"], title="title-marker")
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("plan", "--stats")
        self.assertEqual(rc, 0, out)
        result = json.loads(out)
        self.assertNotIn("title-marker", out)
        expected_connections = 1 if os.name == "posix" else 3
        self.assertEqual(result["stats"]["connections"], expected_connections)
        self.assertEqual(result["stats"]["rpcCalls"], 3)
        self.assertEqual(result["stats"]["repeatedReads"], 0)
        self.assertEqual(result["plan"]["needsReferenceCheck"], [{"jobId": "job-9", "actionId": "a-1"}])
        self.assertEqual(self.scenario()["connections"], expected_connections)
        self.assertEqual(result["findings"]["jobs"][0]["writtenAt"], report["completedAt"])
        self.assertIsNone(result["suggestions"]["jobs"][0]["writtenAt"])
        plan = result["plan"]
        self.assertEqual(plan["suggestions"][0]["status"], "adopted")
        self.assertEqual(plan["suggestions"][0]["references"][0]["scope"], "report")
        self.assertEqual(plan["linked"][0]["findingId"], "f-1")
        self.assertEqual(plan["linked"][0]["suggestions"], [{"jobId": "job-9", "actionId": "a-1"}])
        self.assertEqual(len(plan["unlinked"]), 4)
        self.assertTrue(all(M.METHODS[c["method"]] == "read" for c in self.calls()))

    def test_server_change_between_reads_aborts_before_second_rpc(self):
        write_scenario(self.sdk, base_scenario(changeServerAfter="observatory.insights.list"))
        rc, out = self.run_tool("plan")
        self.assertEqual(rc, M.RC_IDENTITY, out)
        self.assertEqual([c["method"] for c in self.calls()], ["observatory.insights.list"])

    def test_report_timeout_discards_connection_without_replaying(self):
        write_scenario(self.sdk, base_scenario(delayMethod="observatory.insights.report"))
        rc, out = self.run_tool("--timeout", "1", "inventory", "--stats")
        self.assertEqual(rc, M.RC_VERIFY, out)
        result = json.loads(out)
        self.assertEqual(result["issues"][0]["code"], "bridge_timeout")
        self.assertEqual(result["suggestions"]["read"], 1)
        self.assertEqual(result["stats"]["repeatedReads"], 0)
        self.assertEqual(result["stats"]["rpcCalls"], 3)
        self.assertEqual(result["stats"]["connections"], 2 if os.name == "posix" else 3)

    def test_closed_action_keeps_exact_reverse_link_without_exposing_text(self):
        scenario = base_scenario()
        job = scenario["response"]["observatory.insights.suggestions"]["job"]
        job.update(feedback={"a-1": {"status": "done"}},
                   evidence={"R1": {"jobId": "job-1", "findingId": "f-1"}})
        job["report"]["actions"][0].update(evidence=["R1"], instruction="hidden-marker")
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("plan", "--details")
        self.assertEqual(rc, M.RC_OK, out)
        self.assertNotIn("hidden-marker", out)
        plan = json.loads(out)["plan"]
        self.assertEqual(plan["suggestions"], [])
        self.assertEqual(plan["linked"][0]["suggestions"], [{"jobId": "job-9", "actionId": "a-1"}])

    def test_known_and_unknown_generation_times(self):
        generated = "2026-11-26T00:00:00Z"
        feedback = "2026-11-27T04:00:00+00:00"
        for key in ("feedback", "findingFeedback"):
            job = {"updatedAt": feedback}
            self.assertIsNone(M._times(job, key)["writtenAt"])
            job[key] = {}
            self.assertEqual(M._times(job, key)["writtenAt"], feedback)
            job[key] = {"f": {"status": "open"}}
            self.assertIsNone(M._times(job, key)["writtenAt"])
            job["completedAt"] = generated
            self.assertEqual(M._times(job, key)["writtenAt"], generated)
            job["completedAt"] = "not-a-date"
            self.assertIsNone(M._times(job, key)["writtenAt"])

    def test_all_refs_and_incomplete_mapping(self):
        scenario = base_scenario()
        job = scenario["response"]["observatory.insights.suggestions"]["job"]
        refs = ["R%d" % n for n in range(1, 14)]
        job["evidence"] = {r: {"jobId": "job-1", "findingId": None} for r in refs}
        job["report"]["actions"][0].update(evidence=refs)
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("inventory", "--details", "--unhandled-only")
        self.assertEqual(rc, M.RC_VERIFY, out)
        result = json.loads(out)
        action = result["suggestions"]["jobs"][0]["actions"][0]
        self.assertEqual(len(action["evidenceRefs"]), 12)
        self.assertTrue(action["refsTruncated"])
        self.assertEqual(len(result["findings"]["jobs"][0]["findings"]), 5)
        self.assertEqual(result["findings"]["entries"], 6)


class DeltaInventoryTest(Base):
    def test_recheck_pending_changed_unknown_and_skip_closed(self):
        import io
        scenario = base_scenario()
        response = scenario["response"]
        stamp = "2026-12-01T00:00:00Z"
        jobs = response["observatory.insights.list"]["jobs"] = []
        reports = response["observatory.insights.report"]["reportsById"] = {}
        for key in ("pending", "closed", "changed", "unknown"):
            at = stamp if key != "unknown" else None
            jobs.append({"id": key, "reportAvailable": True, "findings": 1,
                         "resolvedFindings": 1 if key == "closed" else 0, "updatedAt": at})
            reports[key] = {"id": key, "updatedAt": at, "report": {"findings": [{"id": "f"}]},
                            "findingFeedback": {} if key == "pending" else {"f": {"status": "resolved"}}}
        write_scenario(self.sdk, scenario)
        rc, original = self.run_tool("inventory", "--kind", "finding")
        self.assertEqual(rc, 0, original)
        self.assertNotIn("observatory.insights.suggestions", [c["method"] for c in self.calls()])
        jobs[2]["updatedAt"] = "2026-12-02T00:00:00Z"
        reports["changed"]["findingFeedback"] = {}
        write_scenario(self.sdk, scenario)
        with mock.patch.object(sys, "stdin", io.StringIO(original)):
            rc, out = self.run_tool("inventory", "--kind", "finding", "--baseline-stdin", "--stats")
        self.assertEqual(rc, 0, out)
        delta = json.loads(out)
        self.assertTrue(delta["delta"])
        self.assertEqual(delta["stats"]["rpcCalls"], 4)
        self.assertEqual(delta["findings"]["skippedUnchanged"], ["closed"])
        self.assertEqual(delta["findings"]["unhandledJobs"], ["pending", "changed"])
        calls = self.calls()
        for raw in (out, "{}", "[]", original.replace("srv-synthetic", "other")):
            with mock.patch.object(sys, "stdin", io.StringIO(raw)):
                rc, err = self.run_tool("inventory", "--kind", "finding", "--baseline-stdin")
            self.assertEqual(rc, M.RC_INPUT, err)
        with mock.patch.object(sys, "stdin", io.StringIO(original)):
            rc, err = self.run_tool("inventory", "--baseline-stdin")
        self.assertEqual(rc, M.RC_INPUT, err)
        self.assertEqual(self.calls(), calls)
        jobs.pop()
        write_scenario(self.sdk, scenario)
        with mock.patch.object(sys, "stdin", io.StringIO(original)):
            rc, out = self.run_tool("inventory", "--kind", "finding", "--baseline-stdin")
        self.assertEqual(rc, M.RC_VERIFY, out)
        self.assertIn("baseline_job_not_visible", out)

    def test_duplicate_entries_and_job_ids_are_not_actionable(self):
        scenario = base_scenario()
        response = scenario["response"]
        report = response["observatory.insights.report"]["job"]["report"]
        report["findings"].append({"id": "f-1"})
        history = response["observatory.insights.suggestions"]["history"]
        history.append(history[0])
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("plan")
        self.assertEqual(rc, M.RC_VERIFY, out)
        result = json.loads(out)
        self.assertEqual({x["code"] for x in result["issues"]}, {"duplicate_entry_id", "duplicate_job_id"})
        self.assertNotIn("f-1", json.dumps(result["plan"]))
        self.assertEqual(result["plan"]["suggestions"], [])

    def test_local_failure_allows_other_kind_and_identity_stops(self):
        write_scenario(self.sdk, base_scenario(rpcErrors={"observatory.insights.report": True}))
        rc, out = self.run_tool("inventory", "--stats")
        self.assertEqual(rc, M.RC_VERIFY, out)
        self.assertEqual(json.loads(out)["suggestions"]["read"], 1)
        self.assertNotIn("synthetic rpc failure", out)
        for field, value, expected in (("serverId", "wrong", M.RC_IDENTITY),
                                       ("features", {}, M.RC_ENV),
                                       ("connectError", "password_required", M.RC_AUTH)):
            write_scenario(self.sdk, base_scenario(**{field: value}))
            rc, out = self.run_tool("plan")
            self.assertEqual(rc, expected, out)
            self.assertEqual(self.calls(), [])

    def test_unmapped_reference_does_not_become_report_level(self):
        scenario = base_scenario()
        job = scenario["response"]["observatory.insights.suggestions"]["job"]
        job["report"]["actions"][0].update(evidence=["R1", "R2"])
        job["evidence"] = {"R1": {"jobId": "job-1"}, "R2": {"jobId": "job-2", "findingId": "x"}}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("plan")
        self.assertEqual(rc, M.RC_VERIFY, out)
        plan = json.loads(out)["plan"]
        self.assertEqual(len(plan["suggestions"][0]["references"]), 1)
        self.assertFalse(plan["suggestions"][0]["references"][0]["matched"])
        self.assertEqual(plan["linked"], [])


class InventoryTest(Base):
    def test_inventory_counts_and_lists_unhandled_ids(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.list"]["jobs"].append(
            {"id": "job-2", "agentId": "agent-2", "createdAt": "2026-11-26T01:00:00Z",
             "findings": 2, "resolvedFindings": 1, "reportAvailable": True})
        scenario["response"]["observatory.insights.report"]["reportsById"] = {
            "job-1": {"id": "job-1",
                      "report": {"findings": [{"id": "f-1", "detail": "raw-body-marker"},
                                              {"id": "f-2"}, {"id": "f-3"}, {"id": "f-4"},
                                              {"id": "f-5"}, {"id": "f-6"}]},
                      "findingFeedback": {"f-2": {"status": "false_positive"},
                                          "f-3": {"status": "resolved"}}},
            "job-2": {"id": "job-2",
                      "report": {"findings": [{"id": "g-1"}, {"id": "g-2"}]},
                      "findingFeedback": {"g-1": {"status": "resolved"},
                                          "g-2": {"status": "false_positive"}}}}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("inventory")
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertTrue(payload["complete"])
        self.assertNotIn("inventory_incomplete", out)
        findings = payload["findings"]
        self.assertEqual(findings["statusCounts"],
                         {"open": 4, "resolved": 2, "false_positive": 2})
        self.assertEqual(findings["entries"], 8)
        self.assertEqual(findings["read"], 2)
        self.assertEqual(findings["unhandled"], [
            {"jobId": "job-1", "findingId": "f-1"},
            {"jobId": "job-1", "findingId": "f-4"},
            {"jobId": "job-1", "findingId": "f-5"},
            {"jobId": "job-1", "findingId": "f-6"}])
        self.assertEqual(findings["unhandledJobs"], ["job-1"])
        suggestions = payload["suggestions"]
        self.assertEqual(suggestions["statusCounts"],
                         {"open": 1, "adopted": 0, "done": 0, "dismissed": 0})
        self.assertEqual(suggestions["unhandled"], [{"jobId": "job-9", "actionId": "a-1"}])
        # 只投影 ID/状态/计数：正文标记不出现。
        self.assertNotIn("raw-body-marker", out)
        methods = [c["method"] for c in self.calls()]
        self.assertTrue(all(M.METHODS[m] == "read" for m in methods), methods)
        self.assertEqual(methods.count("observatory.insights.report"), 2)
        # 首次 suggestions({}) 已附默认 completed job 的完整报告，不得再按 jobId 重取。
        suggestion_calls = [c for c in self.calls()
                            if c["method"] == "observatory.insights.suggestions"]
        self.assertEqual(suggestion_calls, [{"plugin": "agent-observatory",
                                             "method": "observatory.insights.suggestions",
                                             "input": {}}])

    def test_default_completed_job_is_reused_and_others_read_once(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.suggestions"]["history"].append(
            {"id": "job-10", "status": "completed", "actions": 2})
        scenario["response"]["observatory.insights.suggestions"]["jobsById"] = {
            "job-10": {"id": "job-10", "status": "completed",
                       "report": {"actions": [{"id": "b-1"}, {"id": "b-2"}]},
                       "feedback": {"b-1": {"status": "done"}}}}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("inventory")
        self.assertEqual(rc, M.RC_OK, out)
        suggestions = json.loads(out)["suggestions"]
        self.assertEqual(suggestions["listed"], 2)
        self.assertEqual(suggestions["read"], 2)
        self.assertEqual(suggestions["statusCounts"],
                         {"open": 2, "adopted": 0, "done": 1, "dismissed": 0})
        self.assertEqual(suggestions["unhandled"], [
            {"jobId": "job-9", "actionId": "a-1"},
            {"jobId": "job-10", "actionId": "b-2"}])
        calls = [c for c in self.calls()
                 if c["method"] == "observatory.insights.suggestions"]
        self.assertEqual(calls, [
            {"plugin": "agent-observatory",
             "method": "observatory.insights.suggestions", "input": {}},
            {"plugin": "agent-observatory",
             "method": "observatory.insights.suggestions", "input": {"jobId": "job-10"}}])

    def test_adopted_suggestion_is_unhandled(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.suggestions"]["job"]["feedback"] = {
            "a-1": {"status": "adopted"}}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("inventory")
        self.assertEqual(rc, M.RC_OK, out)
        suggestions = json.loads(out)["suggestions"]
        self.assertEqual(suggestions["statusCounts"]["adopted"], 1)
        self.assertEqual(suggestions["unhandled"], [{"jobId": "job-9", "actionId": "a-1"}])

    def test_unavailable_suggestion_entries_are_not_counted(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.suggestions"]["history"].append(
            {"id": "job-10", "status": "completed", "actions": 2})
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("inventory")
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertFalse(payload["complete"])
        self.assertEqual(payload["suggestions"]["listed"], 2)
        self.assertEqual(payload["suggestions"]["read"], 1)
        self.assertEqual(payload["suggestions"]["entries"], 1)
        self.assertEqual([(i["kind"], i["jobId"], i["code"]) for i in payload["issues"]],
                         [("suggestion", "job-10", "job_not_found")])

    def test_listed_report_missing_is_incomplete_not_zero(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.list"]["jobs"].append(
            {"id": "job-2", "agentId": "agent-2", "createdAt": "2026-11-26T01:00:00Z",
             "findings": 3, "resolvedFindings": 0, "reportAvailable": True})
        scenario["response"]["observatory.insights.report"]["reportsById"] = {
            "job-1": {"id": "job-1",
                      "report": {"findings": [{"id": "f-1"}, {"id": "f-2"}, {"id": "f-3"},
                                              {"id": "f-4"}, {"id": "f-5"}, {"id": "f-6"}]},
                      "findingFeedback": {"f-2": {"status": "false_positive"}}}}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("inventory")
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertFalse(payload["complete"])
        self.assertEqual(payload["code"], "inventory_incomplete")
        self.assertEqual(payload["findings"]["read"], 1)
        self.assertEqual(payload["findings"]["entries"], 6)
        self.assertEqual([(i["kind"], i["jobId"], i["code"]) for i in payload["issues"]],
                         [("finding", "job-2", "job_not_found")])
        methods = [c["method"] for c in self.calls()]
        self.assertNotIn("observatory.insights.feedback", methods)
        self.assertNotIn("observatory.insights.action-feedback", methods)

    def test_list_marked_unavailable_report_is_counted_not_read(self):
        # 清单明示不可读的报告不在“可读报告”范围：只计 unavailable，不当零，也不读。
        scenario = base_scenario()
        scenario["response"]["observatory.insights.list"]["jobs"].append(
            {"id": "job-2", "agentId": "agent-2", "createdAt": "2026-11-26T01:00:00Z",
             "findings": 3, "resolvedFindings": 0, "reportAvailable": False})
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("inventory")
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertEqual(payload["findings"]["unavailable"], 1)
        self.assertEqual(payload["findings"]["entries"], 6)
        self.assertEqual(payload["issues"], [])
        self.assertEqual([c["method"] for c in self.calls()].count(
            "observatory.insights.report"), 1)

    def test_inventory_non_dict_job_is_issue_not_silently_complete(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.list"]["jobs"].append("raw-job-marker")
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("inventory")
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertFalse(payload["ok"])
        self.assertFalse(payload["complete"])
        self.assertEqual(payload["code"], "inventory_incomplete")
        self.assertEqual(payload["issues"], [{"kind": "finding", "code": "job_entry_invalid"}])
        self.assertNotIn("raw-job-marker", out)
        self.assertEqual(payload["command"], "inventory")
        self.assertEqual(payload["findings"]["read"], 1)
        self.assertEqual(payload["findings"]["entries"], 6)
        self.assertEqual(payload["suggestions"]["read"], 1)

    def test_batch_timeout_stops_with_issue_and_zero_write(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.list"]["jobs"].append(
            {"id": "job-2", "agentId": "agent-2", "createdAt": "2026-11-26T01:00:00Z",
             "findings": 1, "resolvedFindings": 0, "reportAvailable": True})
        write_scenario(self.sdk, scenario)
        clock = [0.0]
        original = M._monotonic

        def fake_clock():
            clock[0] += 1.0
            return clock[0]

        M._monotonic = fake_clock
        try:
            rc, out = self.run_tool("inventory", "--batch-timeout", "4")
        finally:
            M._monotonic = original
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertFalse(payload["complete"])
        self.assertEqual(payload["findings"]["read"], 1)
        self.assertIn({"kind": "finding", "jobId": "job-2", "code": "batch_timeout"},
                      payload["issues"])
        methods = [c["method"] for c in self.calls()]
        self.assertEqual(methods.count("observatory.insights.report"), 1)
        self.assertNotIn("observatory.insights.feedback", methods)
        self.assertNotIn("observatory.insights.action-feedback", methods)

    def test_history_at_limit_is_incomplete(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.suggestions"]["history"] = [
            {"id": f"job-h{i}", "status": "completed"} for i in range(20)]
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("inventory")
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertTrue(payload["suggestions"]["historyTruncated"])
        self.assertIn("history_limit", [i["code"] for i in payload["issues"]])

    def test_per_rpc_timeout_is_bounded_by_flag(self):
        original = M.InventoryBridge.read
        seen = []

        def spy(reader, method, data, timeout):
            seen.append(timeout)
            return original(reader, method, data, timeout)

        M.InventoryBridge.read = spy
        import contextlib
        import io
        out = io.StringIO()
        try:
            with contextlib.redirect_stdout(out):
                rc = M.main(["--paseo-cli", self.cli, "--target", "127.0.0.1:6767",
                             "--server-id", "srv-synthetic", "--timeout", "7",
                             "inventory", "--batch-timeout", "60"])
        finally:
            M.InventoryBridge.read = original
        self.assertEqual(rc, M.RC_OK, out.getvalue())
        self.assertTrue(seen)
        self.assertTrue(all(value <= 7 for value in seen), seen)

    def test_job_list_at_limit_is_incomplete(self):
        scenario = base_scenario()
        base = scenario["response"]["observatory.insights.list"]["jobs"][0]
        scenario["response"]["observatory.insights.list"]["jobs"] = [
            dict(base, id=f"job-{i}", reportAvailable=False) for i in range(140)]
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("inventory")
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertIn("list_limit", [i["code"] for i in payload["issues"]])


class TimelineSummaryTest(Base):
    AGENT = "11111111-2222-3333-4444-555555555555"

    def run_socket_timeline(self, *argv, socket="/tmp/obs-test-owner.sock"):
        import contextlib
        import io
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            rc = M.main(["--paseo-cli", self.cli, "--owner-socket", socket,
                         "--server-id", "srv-synthetic", "timeline", "summary", *argv])
        return rc, out.getvalue()

    def timeline_calls(self):
        return self.scenario().get("timelineCalls", [])

    def test_single_page_read_uses_sdk_once_and_never_writes(self):
        rc, out = self.run_socket_timeline("--agent-id", self.AGENT, "--limit", "12")
        self.assertEqual(rc, M.RC_OK, out)
        self.assertEqual(self.timeline_calls(), [{
            "agentId": self.AGENT,
            "options": {"direction": "tail", "limit": 12, "projection": "projected"}}])
        self.assertEqual(self.calls(), [])
        payload = json.loads(out)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["command"], "timeline summary")
        self.assertEqual(payload["agentId"], self.AGENT)
        self.assertEqual(payload["serverId"], "srv-synthetic")
        self.assertEqual(payload["projection"], "projected")
        self.assertEqual(payload["page"]["window"], {"minSeq": 0, "maxSeq": 9, "nextSeq": 10})

    def test_output_is_minimal_projection_with_coverage(self):
        scenario = base_scenario()
        scenario["timelineResponse"]["entries"] = [
            {"item": {"type": "user_message", "text": "raw-user-marker [image]",
                      "unknown": "raw-unknown-marker"}},
            {"item": {"type": "assistant_message", "text": "raw-assistant-marker…[truncated 2.0 KB]"}},
            {"item": {"type": "reasoning", "text": "raw-reason-marker\n...[truncated 12 chars]"}},
            {"item": {"type": "tool_call", "callId": "call-1", "name": "shell",
                      "status": "completed", "detail": {"type": "shell",
                      "command": "raw-command-marker", "output": "raw-output-marker [image]"}}},
            {"item": {"type": "tool_call", "callId": "call-2", "name": "mystery_tool",
                      "status": "failed", "detail": {"type": "future_shape",
                      "blob": "raw-future-marker"}}},
            {"item": {"type": "notification", "level": "warning", "message": "raw-note-marker"}},
            {"item": {"type": "unknown_kind", "text": "raw-unknown-type-marker"}},
            "not-an-object",
        ]
        write_scenario(self.sdk, scenario)
        rc, out = self.run_socket_timeline("--agent-id", self.AGENT, "--limit", "8")
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        entries = payload["entries"]
        self.assertEqual(entries["entriesReturned"], 8)
        self.assertEqual(entries["entriesCovered"], 6)
        self.assertEqual(entries["nonObjectEntries"], 1)
        self.assertEqual(entries["shapeIssues"], 1)
        self.assertEqual(entries["typeCounts"], {
            "assistant_message": 1, "notification": 1, "reasoning": 1,
            "tool_call": 2, "user_message": 1})
        self.assertEqual(entries["toolNameCounts"], {"mystery_tool": 1, "shell": 1})
        self.assertEqual(entries["toolStatusCounts"], {"completed": 1, "failed": 1})
        self.assertEqual(entries["toolText"], {
            "knownDetailItems": 1, "unknownDetailItems": 1, "stringFieldsCovered": 2,
            "length": len("raw-command-marker") + len("raw-output-marker [image]"),
            "truncated": 0, "image": 1})
        self.assertEqual(entries["textByType"]["user_message"], {
            "stringFieldsCovered": 1, "length": len("raw-user-marker [image]"),
            "truncated": 0, "image": 1})
        self.assertEqual(entries["textByType"]["assistant_message"]["truncated"], 1)
        self.assertEqual(entries["textByType"]["reasoning"]["truncated"], 1)
        self.assertEqual(entries["textByType"]["notification"]["length"], len("raw-note-marker"))
        for marker in ("raw-user-marker", "raw-unknown-marker", "raw-assistant-marker",
                       "raw-reason-marker", "raw-command-marker", "raw-output-marker",
                       "raw-future-marker", "raw-note-marker", "raw-unknown-type-marker",
                       "not-an-object", "unknown_kind"):
            self.assertNotIn(marker, out)
        self.assertEqual(self.timeline_calls()[0]["options"]["projection"], "projected")
        self.assertEqual(self.calls(), [])

    def test_tool_name_constructor_is_counted_as_own_name(self):
        scenario = base_scenario()
        scenario["timelineResponse"]["entries"] = [
            {"item": {"type": "tool_call", "callId": "call-1", "name": "constructor",
                      "status": "completed", "detail": {"type": "shell"}}},
        ]
        write_scenario(self.sdk, scenario)
        rc, out = self.run_socket_timeline("--agent-id", self.AGENT, "--limit", "1")
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertEqual(payload["entries"]["toolNameCounts"], {"constructor": 1})
        self.assertEqual(payload["entries"]["toolNameCountsTruncated"], False)

    def test_owner_socket_uses_no_password_or_inherited_env(self):
        os.environ["PASEO_PASSWORD"] = "synthetic-pw"
        os.environ["GH_TOKEN"] = "synthetic-gh"
        rc, out = self.run_socket_timeline("--agent-id", self.AGENT, "--limit", "1")
        self.assertEqual(rc, M.RC_OK, out)
        target = json.loads((pathlib.Path(self.sdk) / "target.json").read_text(encoding="utf-8"))
        self.assertEqual(target["target"], "unix:///tmp/obs-test-owner.sock")
        self.assertFalse(target["hasPassword"])
        keys = json.loads((pathlib.Path(self.sdk) / "env-keys.json").read_text(encoding="utf-8"))
        self.assertEqual(keys, ["PATH"])

    def test_server_mismatch_stops_before_timeline_read(self):
        write_scenario(self.sdk, base_scenario(serverId="some-other-daemon"))
        rc, out = self.run_socket_timeline("--agent-id", self.AGENT, "--limit", "12")
        self.assertEqual(rc, M.RC_IDENTITY, out)
        self.assertEqual(json.loads(out)["code"], "daemon_identity_mismatch")
        self.assertEqual(self.timeline_calls(), [])
        self.assertEqual(self.calls(), [])

    def test_input_boundaries_reject_before_read(self):
        cases = [
            ("--agent-id", "not-a-uuid", "--limit", "12"),
            ("--agent-id", self.AGENT, "--limit", "0"),
            ("--agent-id", self.AGENT, "--limit", "51"),
            ("--agent-id", self.AGENT, "--limit", "-1"),
        ]
        for argv in cases:
            with self.subTest(argv=argv):
                rc, out = self.run_socket_timeline(*argv)
                self.assertEqual(rc, M.RC_INPUT, out)
                self.assertEqual(self.timeline_calls(), [])
        with self.assertRaises(SystemExit) as box:
            self.run_socket_timeline("--agent-id", self.AGENT, "--limit", "abc")
        self.assertEqual(box.exception.code, M.RC_INPUT)
        self.assertEqual(self.timeline_calls(), [])

    def test_loopback_target_cannot_use_timeline_summary(self):
        import contextlib
        import io
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            rc = M.main(["--paseo-cli", self.cli, "--target", "127.0.0.1:6767",
                         "--server-id", "srv-synthetic", "timeline", "summary",
                         "--agent-id", self.AGENT, "--limit", "12"])
        self.assertEqual(rc, M.RC_INPUT, out.getvalue())
        self.assertEqual(json.loads(out.getvalue())["code"], "owner_socket_required")
        self.assertEqual(self.timeline_calls(), [])
        self.assertEqual(self.calls(), [])

    def test_page_over_limit_is_rejected_without_partial_counts(self):
        scenario = base_scenario()
        scenario["timelineResponse"]["entries"] = [
            {"item": {"type": "assistant_message", "text": "raw-over-limit-marker"}},
            {"item": {"type": "assistant_message", "text": "raw-second-marker"}},
        ]
        write_scenario(self.sdk, scenario)
        rc, out = self.run_socket_timeline("--agent-id", self.AGENT, "--limit", "1")
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertEqual(payload["code"], "timeline_entries_exceed_limit")
        self.assertNotIn("raw-over-limit-marker", out)
        self.assertNotIn("entriesReturned", payload)
        self.assertEqual(self.timeline_calls()[0]["options"]["limit"], 1)
        self.assertEqual(self.calls(), [])

    def test_response_identity_projection_and_error_are_checked_without_raw_text(self):
        scenario = base_scenario()
        scenario["timelineResponse"]["agentId"] = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
        write_scenario(self.sdk, scenario)
        rc, out = self.run_socket_timeline("--agent-id", self.AGENT, "--limit", "12")
        self.assertEqual(rc, M.RC_VERIFY, out)
        self.assertEqual(json.loads(out)["code"], "agent_id_mismatch")

        scenario = base_scenario()
        scenario["timelineResponse"]["projection"] = "canonical"
        write_scenario(self.sdk, scenario)
        rc, out = self.run_socket_timeline("--agent-id", self.AGENT, "--limit", "12")
        self.assertEqual(rc, M.RC_VERIFY, out)
        self.assertEqual(json.loads(out)["code"], "timeline_projection_unexpected")

        scenario = base_scenario()
        scenario["timelineResponse"]["error"] = "raw-sdk-error-marker"
        write_scenario(self.sdk, scenario)
        rc, out = self.run_socket_timeline("--agent-id", self.AGENT, "--limit", "12")
        self.assertEqual(rc, M.RC_ENV, out)
        self.assertEqual(json.loads(out)["code"], "timeline_fetch_error")
        self.assertNotIn("raw-sdk-error-marker", out)

        scenario = base_scenario(timelineThrow=True)
        write_scenario(self.sdk, scenario)
        rc, out = self.run_socket_timeline("--agent-id", self.AGENT, "--limit", "12")
        self.assertEqual(rc, M.RC_ENV, out)
        self.assertEqual(json.loads(out)["code"], "timeline_fetch_failed")
        self.assertNotIn("synthetic-timeline-error-marker", out)


class WhitelistTest(Base):
    def test_only_registered_methods_reach_sdk(self):
        original = M.run_bridge

        def spy(cli, target, server_id, calls, allow, timeout, node=None):
            self.assertTrue(all(m in M.METHODS for m, _ in calls), calls)
            return original(cli, target, server_id, calls, allow, timeout, node)

        M.run_bridge = spy
        try:
            rc, out = self.run_tool("report", "list")
        finally:
            M.run_bridge = original
        self.assertEqual(rc, M.RC_OK, out)
        self.assertEqual(set(M.METHODS), {
            "observatory.insights.list", "observatory.insights.report",
            "observatory.insights.suggestions", "observatory.insights.feedback",
            "observatory.insights.action-feedback"})


class GateTest(Base):
    def test_identity_mismatch_stops_before_any_rpc(self):
        # daemon 报出的 serverId 与 --server-id 不符：必须在任何 RPC 前停止。
        write_scenario(self.sdk, base_scenario(serverId="some-other-daemon"))
        rc, out = self.run_tool("report", "list")
        self.assertEqual(rc, M.RC_IDENTITY, out)
        self.assertEqual(json.loads(out)["code"], "daemon_identity_mismatch")
        self.assertEqual(self.calls(), [])

    def test_daemon_without_plugin_capability_stops_before_rpc(self):
        write_scenario(self.sdk, base_scenario(features={"plugins": False}))
        rc, out = self.run_tool("report", "list")
        self.assertEqual(rc, M.RC_ENV, out)
        self.assertEqual(json.loads(out)["code"], "daemon_capability_missing")
        self.assertEqual(self.calls(), [])

    def test_missing_features_is_not_assumed_supported(self):
        write_scenario(self.sdk, base_scenario(features=None))
        rc, out = self.run_tool("report", "list")
        self.assertEqual(rc, M.RC_ENV, out)
        self.assertEqual(json.loads(out)["code"], "daemon_capability_missing")
        self.assertEqual(self.calls(), [])

    def test_unknown_daemon_version_does_not_block_capable_daemon(self):
        write_scenario(self.sdk, base_scenario(daemonVersion=None))
        rc, out = self.run_tool("report", "list")
        self.assertEqual(rc, M.RC_OK, out)

    def test_identity_match_allows_rpc(self):
        rc, out = self.run_tool("report", "list")
        self.assertEqual(rc, M.RC_OK, out)
        self.assertEqual([c["method"] for c in self.calls()], ["observatory.insights.list"])

    def test_non_loopback_target_rejected(self):
        with self.assertRaises(M.Fail) as box:
            M.validate_target("10.1.2.3:6767")
        self.assertEqual(box.exception.code, "target_not_loopback")

    def test_loopback_forms_accepted(self):
        for target in ("127.0.0.1:6767", "[::1]:9000"):
            self.assertEqual(M.validate_target(target), target)

    def test_localhost_rejected(self):
        # localhost 可能解析到非回环地址；只接受显式回环 IP。
        with self.assertRaises(M.Fail) as box:
            M.validate_target("localhost:6767")
        self.assertEqual(box.exception.code, "target_not_loopback")

    def test_shim_not_treated_as_package(self):
        shim = pathlib.Path(self.tmp) / "paseo-shim"
        shim.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        with self.assertRaises(M.Fail) as box:
            M.resolve_cli(str(shim))
        self.assertEqual(box.exception.code, "paseo_cli_not_package")

    def test_two_releases_run_entry_and_rpc_without_version_gate(self):
        # 两个可用 release 都走真实入口并实际发出读 RPC；版本号本身不参与准入。
        import contextlib
        import io
        for version in ("0.17.5", "0.16.0"):
            root = pathlib.Path(self.tmp) / f"cli-{version}"
            cli, sdk = make_fake_cli(root, base_scenario(), version, version)
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                rc = M.main(["--paseo-cli", cli, "--target", "127.0.0.1:6767",
                             "--server-id", "srv-synthetic", "report", "list"])
            self.assertEqual(rc, M.RC_OK, out.getvalue())
            calls = json.loads((sdk / "scenario.json").read_text(encoding="utf-8"))["calls"]
            self.assertEqual([c["method"] for c in calls], ["observatory.insights.list"])

    def test_empty_sdk_version_rejected(self):
        pkg = pathlib.Path(self.cli) / "node_modules" / "@getpaseo" / "client" / "package.json"
        pkg.write_text(json.dumps({"name": "@getpaseo/client", "version": ""}), encoding="utf-8")
        with self.assertRaises(M.Fail) as box:
            M.resolve_cli(self.cli)
        self.assertEqual(box.exception.code, "sdk_package_invalid")

    def test_sdk_package_missing_rejected(self):
        pkg = pathlib.Path(self.cli) / "node_modules" / "@getpaseo" / "client" / "package.json"
        pkg.unlink()
        with self.assertRaises(M.Fail) as box:
            M.resolve_cli(self.cli)
        self.assertEqual(box.exception.code, "sdk_package_missing")

    def test_auth_failures_map_to_auth_rc_by_name_and_reason(self):
        for reason in ("password_required", "incorrect_password"):
            write_scenario(self.sdk, base_scenario(connectError=reason))
            rc, out = self.run_tool("report", "list")
            self.assertEqual(rc, M.RC_AUTH, out)
            self.assertEqual(json.loads(out)["code"], "daemon_auth_required")

    def test_other_connect_error_is_not_auth(self):
        write_scenario(self.sdk, base_scenario(connectError="econnrefused"))
        rc, out = self.run_tool("report", "list")
        self.assertEqual(rc, M.RC_ENV, out)


class OwnerSocketTest(Base):
    def run_socket_tool(self, *argv):
        import io
        import contextlib
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            rc = M.main(["--paseo-cli", self.cli,
                         "--owner-socket", "/tmp/obs-test-owner.sock",
                         "--server-id", "srv-synthetic", *argv])
        return rc, out.getvalue()

    def test_owner_socket_connects_without_password(self):
        os.environ["PASEO_PASSWORD"] = "synthetic-pw"
        rc, out = self.run_socket_tool("report", "list")
        self.assertEqual(rc, M.RC_OK, out)
        target = json.loads((pathlib.Path(self.sdk) / "target.json").read_text(encoding="utf-8"))
        self.assertEqual(target["target"], "unix:///tmp/obs-test-owner.sock")
        self.assertFalse(target["hasPassword"])
        keys = json.loads((pathlib.Path(self.sdk) / "env-keys.json").read_text(encoding="utf-8"))
        self.assertNotIn("PASEO_PASSWORD", keys)
        self.assertTrue(set(keys) <= {"PATH"}, keys)

    def test_owner_socket_still_checks_identity_and_capability(self):
        write_scenario(self.sdk, base_scenario(serverId="other"))
        rc, out = self.run_socket_tool("report", "list")
        self.assertEqual(rc, M.RC_IDENTITY, out)
        self.assertEqual(self.calls(), [])

    def test_owner_socket_rejects_relative_path(self):
        with self.assertRaises(M.Fail) as box:
            M.validate_owner_socket("relative.sock")
        self.assertEqual(box.exception.code, "owner_socket_invalid")

    def test_owner_socket_rejects_overlong_path(self):
        with self.assertRaises(M.Fail) as box:
            M.validate_owner_socket("/" + "a" * 120)
        self.assertEqual(box.exception.code, "owner_socket_invalid")

    def test_owner_socket_and_target_are_mutually_exclusive(self):
        with self.assertRaises(SystemExit) as box:
            M.build_parser().parse_args([
                "--paseo-cli", self.cli, "--target", "127.0.0.1:6767",
                "--owner-socket", "/tmp/x.sock", "--server-id", "s", "report", "list"])
        self.assertEqual(box.exception.code, M.RC_INPUT)


class FeedbackReceiptCompatTest(Base):
    def test_single_close_accepts_direct_job_receipt(self):
        write_scenario(self.sdk, base_scenario(writeOutcome="apply"))
        rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "resolved")
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertEqual(payload["writeState"], "sent")
        self.assertTrue(payload["verified"])

    def test_single_close_accepts_legacy_wrapped_receipt(self):
        original = M.run_bridge
        calls = []

        def spy(cli, target, server_id, rpc_calls, allow, timeout, node=None):
            payload = original(cli, target, server_id, rpc_calls, allow, timeout, node)
            calls.append(rpc_calls[0][0])
            if rpc_calls[0][0] in ("observatory.insights.feedback",
                                   "observatory.insights.action-feedback"):
                payload = dict(payload)
                payload["results"] = [{"job": payload["results"][0]}]
            return payload

        M.run_bridge = spy
        try:
            write_scenario(self.sdk, base_scenario(writeOutcome="apply"))
            rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                    "--finding-id", "f-1", "--status", "resolved")
        finally:
            M.run_bridge = original
        self.assertEqual(rc, M.RC_OK, out)
        self.assertEqual(json.loads(out)["writeState"], "sent")

    def test_legacy_receipt_with_wrong_job_id_stops(self):
        original = M.run_bridge

        def spy(cli, target, server_id, rpc_calls, allow, timeout, node=None):
            payload = original(cli, target, server_id, rpc_calls, allow, timeout, node)
            if rpc_calls[0][0] == "observatory.insights.feedback":
                payload = dict(payload)
                payload["results"] = [{"job": {"id": "job-other"}}]
            return payload

        M.run_bridge = spy
        try:
            write_scenario(self.sdk, base_scenario(writeOutcome="apply"))
            rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                    "--finding-id", "f-1", "--status", "resolved")
        finally:
            M.run_bridge = original
        self.assertEqual(rc, M.RC_VERIFY, out)
        self.assertEqual(json.loads(out)["code"], "job_id_mismatch")
        self.assertEqual([c["method"] for c in self.calls()].count(
            "observatory.insights.feedback"), 1)


class BatchFeedbackTest(Base):
    def item(self, kind, job_id, entry_id, status):
        return json.dumps({"kind": kind, "jobId": job_id, "entryId": entry_id,
                           "status": status}, separators=(",", ":"))

    def test_batch_dry_run_reads_each_group_once_and_never_writes(self):
        rc, out = self.run_tool(
            "feedback", "dry-run",
            "--item", self.item("finding", "job-1", "f-1", "resolved"),
            "--item", self.item("finding", "job-1", "f-2", "resolved"),
            "--item", self.item("suggestion", "job-9", "a-1", "done"))
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertFalse(payload["write"])
        self.assertEqual(payload["counts"], {"total": 3, "verified": 0,
                                             "unverified": 0, "pending": 3})
        self.assertEqual([g["jobId"] for g in payload["groups"]], ["job-1", "job-9"])
        self.assertTrue(all(g["read"] and g["readbackCount"] == 0
                            for g in payload["groups"]))
        methods = [c["method"] for c in self.calls()]
        self.assertEqual(methods, ["observatory.insights.report",
                                   "observatory.insights.suggestions"])
        self.assertTrue(all(M.METHODS[m] == "read" for m in methods))

    def test_batch_apply_reads_once_before_and_once_after_each_report(self):
        write_scenario(self.sdk, base_scenario(writeOutcome="apply"))
        rc, out = self.run_tool(
            "feedback", "apply",
            "--item", self.item("finding", "job-1", "f-1", "resolved"),
            "--item", self.item("finding", "job-1", "f-3", "false_positive"))
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertTrue(payload["ok"])
        self.assertTrue(payload["verified"])
        self.assertEqual(payload["writeStates"], {"sent": 2})
        self.assertEqual(payload["counts"], {"total": 2, "verified": 2,
                                             "unverified": 0, "pending": 0})
        group = payload["groups"][0]
        self.assertEqual(group["readbackCount"], 1)
        self.assertEqual([i["entryId"] for i in group["items"]], ["f-1", "f-3"])
        self.assertTrue(all(i["verified"] is True and i["status"] == "verified"
                            for i in group["items"]))
        methods = [c["method"] for c in self.calls()]
        self.assertEqual(methods.count("observatory.insights.report"), 2)
        self.assertEqual(methods.count("observatory.insights.feedback"), 2)
        self.assertEqual(methods[0], "observatory.insights.report")
        self.assertEqual(methods[-1], "observatory.insights.report")

    def test_batch_apply_idempotent_skips_write_and_readback(self):
        scenario = base_scenario(writeOutcome="apply")
        scenario["response"]["observatory.insights.report"]["job"]["findingFeedback"] = {
            "f-1": {"status": "resolved"}}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool(
            "feedback", "apply",
            "--item", self.item("finding", "job-1", "f-1", "resolved"))
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertTrue(payload["ok"])
        item = payload["items"][0]
        self.assertEqual(item["writeState"], "idempotent")
        self.assertFalse(item["write"])
        self.assertTrue(item["verified"])
        self.assertEqual([c["method"] for c in self.calls()],
                         ["observatory.insights.report"])

    def test_batch_partial_failure_is_explicit_and_not_retried(self):
        scenario = base_scenario(writeOutcome="throw")
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool(
            "feedback", "apply",
            "--item", self.item("finding", "job-1", "f-1", "resolved"))
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["code"], "feedback_unverified")
        self.assertEqual(payload["counts"], {"total": 1, "verified": 0,
                                             "unverified": 1, "pending": 0})
        item = payload["items"][0]
        self.assertEqual(item["writeState"], "unclear")
        self.assertFalse(item["verified"])
        self.assertEqual(item["status"], "unverified")
        self.assertEqual([c["method"] for c in self.calls()].count(
            "observatory.insights.feedback"), 1)

    def test_batch_unclear_receipt_that_applied_is_verified(self):
        scenario = base_scenario(writeOutcome="apply")
        scenario["rpcErrors"] = {"observatory.insights.feedback": True}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool(
            "feedback", "apply",
            "--item", self.item("finding", "job-1", "f-1", "resolved"))
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        item = payload["items"][0]
        self.assertEqual(item["writeState"], "unclear")
        self.assertTrue(item["verified"])
        self.assertEqual([c["method"] for c in self.calls()].count(
            "observatory.insights.feedback"), 1)

    def test_batch_receipt_mismatch_stops_remaining_writes_but_reads_once(self):
        scenario = base_scenario(writeOutcome="apply")
        scenario["writeJobId"] = "job-other"
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool(
            "feedback", "apply",
            "--item", self.item("finding", "job-1", "f-1", "resolved"),
            "--item", self.item("finding", "job-1", "f-3", "resolved"),
            "--item", self.item("suggestion", "job-9", "a-1", "done"))
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertFalse(payload["ok"])
        self.assertTrue(payload["receiptMismatch"])
        self.assertEqual(payload["code"], "job_id_mismatch")
        first, second, third = payload["items"]
        self.assertEqual(first["status"], "unverified")
        self.assertTrue(first["receiptMismatch"])
        self.assertEqual(first["code"], "job_id_mismatch")
        self.assertEqual(second["code"], "stopped_after_receipt_mismatch")
        self.assertFalse(second["write"])
        self.assertEqual(third["code"], "stopped_after_receipt_mismatch")
        self.assertFalse(third["write"])
        methods = [c["method"] for c in self.calls()]
        self.assertEqual(methods.count("observatory.insights.feedback"), 1)
        self.assertNotIn("observatory.insights.action-feedback", methods)
        # 回执不符后仍只回读原报告一次，且不继续下一组。
        self.assertEqual(methods, ["observatory.insights.report",
                                   "observatory.insights.feedback",
                                   "observatory.insights.report"])
        self.assertEqual(payload["groups"][0]["readbackCount"], 1)
        self.assertTrue(payload["groups"][1].get("skipped"))
        self.assertEqual(payload["groups"][1]["readbackCount"], 0)

    def test_batch_write_auth_stops_remaining_writes_and_preserves_sent_item(self):
        write_scenario(self.sdk, base_scenario(writeOutcome="apply"))
        original = M.run_bridge
        writes = [0]

        def spy(cli, target, server_id, rpc_calls, allow, timeout, node=None):
            method = rpc_calls[0][0]
            if method == "observatory.insights.feedback":
                writes[0] += 1
                if writes[0] == 2:
                    raise M.Fail(M.RC_AUTH, "daemon_auth_required")
            return original(cli, target, server_id, rpc_calls, allow, timeout, node)

        M.run_bridge = spy
        try:
            rc, out = self.run_tool(
                "feedback", "apply",
                "--item", self.item("finding", "job-1", "f-1", "resolved"),
                "--item", self.item("finding", "job-1", "f-3", "resolved"),
                "--item", self.item("suggestion", "job-9", "a-1", "done"))
        finally:
            M.run_bridge = original
        self.assertEqual(rc, M.RC_AUTH, out)
        payload = json.loads(out)
        self.assertTrue(payload["stopped"])
        self.assertEqual(payload["stopRc"], M.RC_AUTH)
        self.assertEqual(payload["stopCode"], "daemon_auth_required")
        self.assertEqual(payload["code"], "daemon_auth_required")
        first, second, third = payload["items"]
        self.assertEqual(first["status"], "verified")
        self.assertTrue(first["verified"])
        self.assertEqual(first["afterStatus"], "resolved")
        self.assertEqual(second["writeState"], "unclear")
        self.assertEqual(second["status"], "unverified")
        self.assertEqual(second["code"], "daemon_auth_required")
        self.assertEqual(third["code"], "not_attempted")
        self.assertFalse(third["write"])
        self.assertEqual(third["writeState"], "not_sent")
        methods = [c["method"] for c in self.calls()]
        self.assertEqual(methods.count("observatory.insights.feedback"), 1)
        self.assertNotIn("observatory.insights.action-feedback", methods)
        self.assertEqual(methods, ["observatory.insights.report",
                                   "observatory.insights.feedback",
                                   "observatory.insights.report"])

    def test_batch_identity_error_in_second_group_preserves_first_group(self):
        scenario = base_scenario(writeOutcome="apply")
        scenario["response"]["observatory.insights.suggestions"]["jobsById"] = {
            "job-10": {"id": "job-10", "status": "completed",
                       "report": {"actions": [{"id": "b-1"}]}, "feedback": {}}}
        write_scenario(self.sdk, scenario)
        original = M.run_bridge

        def spy(cli, target, server_id, rpc_calls, allow, timeout, node=None):
            if rpc_calls[0][0] == "observatory.insights.suggestions":
                raise M.Fail(M.RC_IDENTITY, "daemon_identity_mismatch")
            return original(cli, target, server_id, rpc_calls, allow, timeout, node)

        M.run_bridge = spy
        try:
            rc, out = self.run_tool(
                "feedback", "apply",
                "--item", self.item("finding", "job-1", "f-1", "resolved"),
                "--item", self.item("suggestion", "job-9", "a-1", "done"),
                "--item", self.item("suggestion", "job-10", "b-1", "done"))
        finally:
            M.run_bridge = original
        self.assertEqual(rc, M.RC_IDENTITY, out)
        payload = json.loads(out)
        self.assertTrue(payload["stopped"])
        self.assertEqual(payload["stopRc"], M.RC_IDENTITY)
        self.assertEqual(payload["stopCode"], "daemon_identity_mismatch")
        self.assertEqual(payload["code"], "daemon_identity_mismatch")
        first, second, third = payload["items"]
        self.assertEqual(first["status"], "verified")
        self.assertTrue(first["verified"])
        self.assertEqual(second["code"], "not_attempted")
        self.assertFalse(second["write"])
        self.assertEqual(third["code"], "not_attempted")
        self.assertEqual(payload["groups"][1]["stopCode"], "daemon_identity_mismatch")
        self.assertTrue(payload["groups"][2]["skipped"])
        self.assertEqual(payload["groups"][0]["readbackCount"], 1)
        methods = [c["method"] for c in self.calls()]
        self.assertEqual(methods, ["observatory.insights.report",
                                   "observatory.insights.feedback",
                                   "observatory.insights.report"])

    def test_batch_auth_during_readback_is_preserved(self):
        write_scenario(self.sdk, base_scenario(writeOutcome="apply"))
        original = M.run_bridge
        report_calls = [0]

        def spy(cli, target, server_id, rpc_calls, allow, timeout, node=None):
            if rpc_calls[0][0] == "observatory.insights.report":
                report_calls[0] += 1
                if report_calls[0] == 2:
                    raise M.Fail(M.RC_AUTH, "daemon_auth_required")
            return original(cli, target, server_id, rpc_calls, allow, timeout, node)

        M.run_bridge = spy
        try:
            rc, out = self.run_tool(
                "feedback", "apply",
                "--item", self.item("finding", "job-1", "f-1", "resolved"),
                "--item", self.item("suggestion", "job-9", "a-1", "done"))
        finally:
            M.run_bridge = original
        self.assertEqual(rc, M.RC_AUTH, out)
        payload = json.loads(out)
        self.assertEqual(payload["code"], "daemon_auth_required")
        first, second = payload["items"]
        self.assertEqual(first["writeState"], "sent")
        self.assertFalse(first["verified"])
        self.assertEqual(first["status"], "unverified")
        self.assertEqual(first["code"], "daemon_auth_required")
        self.assertEqual(second["code"], "not_attempted")
        self.assertEqual(payload["groups"][0]["readbackState"], "daemon_auth_required")
        self.assertEqual(payload["groups"][0]["readbackCount"], 1)
        self.assertEqual([c["method"] for c in self.calls()].count(
            "observatory.insights.feedback"), 1)

    def test_batch_unknown_entry_is_unverified_not_written(self):
        write_scenario(self.sdk, base_scenario(writeOutcome="apply"))
        rc, out = self.run_tool(
            "feedback", "apply",
            "--item", self.item("finding", "job-1", "nope", "resolved"))
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertEqual(payload["items"][0]["code"], "entry_not_found")
        self.assertEqual(payload["items"][0]["status"], "unverified")
        self.assertNotIn("observatory.insights.feedback",
                         [c["method"] for c in self.calls()])

    def test_batch_rejects_duplicate_items_and_wrong_status_enum(self):
        rc, out = self.run_tool(
            "feedback", "dry-run",
            "--item", self.item("finding", "job-1", "f-1", "done"))
        self.assertEqual(rc, M.RC_INPUT, out)
        self.assertEqual(json.loads(out)["code"], "status_invalid")
        self.assertEqual(self.calls(), [])
        dup = self.item("finding", "job-1", "f-1", "resolved")
        rc, out = self.run_tool("feedback", "dry-run", "--item", dup, "--item", dup)
        self.assertEqual(rc, M.RC_INPUT, out)
        self.assertEqual(json.loads(out)["code"], "item_duplicate")
        self.assertEqual(self.calls(), [])


class ServerIdGateTest(Base):
    def main_with_server_id(self, server_id, *argv):
        import contextlib
        import io
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            rc = M.main(["--paseo-cli", self.cli, "--target", "127.0.0.1:6767",
                         "--server-id", server_id, *argv])
        return rc, out.getvalue()

    def raw_bridge(self, server_id):
        request = json.dumps({
            "cliRoot": self.cli, "target": "127.0.0.1:6767", "serverId": server_id,
            "plugin": M.RPC_PLUGIN, "timeoutMs": 5000,
            "requiredFeature": M.REQUIRED_DAEMON_FEATURE, "usePassword": False,
            "allowedMethods": sorted(M.METHODS),
            "calls": [{"method": "observatory.insights.list", "input": {}}],
        })
        proc = subprocess.run(
            [shutil.which("node"), "-e", M.NODE_BRIDGE], input=request.encode("utf-8"),
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            env={"PATH": os.environ["PATH"]}, cwd="/", timeout=30, check=False)
        return json.loads(proc.stdout.decode("utf-8"))

    def test_empty_or_blank_server_id_rejected_before_connect(self):
        for value in ("", " ", "\t \n"):
            rc, out = self.main_with_server_id(value, "report", "list")
            self.assertEqual(rc, M.RC_INPUT, out)
            self.assertEqual(json.loads(out)["code"], "server_id_invalid")
            self.assertEqual(self.calls(), [])

    def test_surrounding_space_is_not_silently_trimmed_to_the_real_id(self):
        rc, out = self.main_with_server_id(" srv-synthetic ", "report", "list")
        self.assertEqual(rc, M.RC_IDENTITY, out)
        self.assertEqual(json.loads(out)["code"], "daemon_identity_mismatch")
        self.assertEqual(self.calls(), [])

    def test_bridge_requires_strict_equality_even_when_expected_is_empty(self):
        for expected in ("", " srv-synthetic", "srv-synthetic ", "srv-other"):
            payload = self.raw_bridge(expected)
            self.assertFalse(payload["ok"], expected)
            self.assertEqual(payload["code"], "identity_mismatch", expected)
            # 空或非严格相等的负控都不得发出任何插件 RPC。
            self.assertEqual(self.calls(), [], expected)

        payload = self.raw_bridge("srv-synthetic")
        self.assertTrue(payload["ok"], payload)
        self.assertEqual([c["method"] for c in self.calls()],
                         ["observatory.insights.list"])


class SourceStatusValidationTest(Base):
    def set_finding_feedback(self, mapping):
        scenario = base_scenario(writeOutcome="apply")
        scenario["response"]["observatory.insights.report"]["job"]["findingFeedback"] = mapping
        write_scenario(self.sdk, scenario)

    def test_unknown_heterogeneous_and_missing_source_status_are_not_projected(self):
        for status_value in ("bogus", "done", None, 7):
            mapping = {"f-1": {} if status_value is None else {"status": status_value}}
            self.set_finding_feedback(mapping)
            rc, out = self.run_tool("report", "show", "--job-id", "job-1")
            self.assertEqual(rc, M.RC_OK, out)
            item = json.loads(out)["findings"][0]
            self.assertIsNone(item["status"], status_value)
            if isinstance(status_value, str):
                self.assertNotIn(status_value, out)

            rc, out = self.run_tool("finding", "verify", "--job-id", "job-1",
                                    "--finding-id", "f-1")
            self.assertEqual(rc, M.RC_VERIFY, out)
            payload = json.loads(out)
            self.assertEqual(payload["code"], "source_status_invalid")
            self.assertIsNone(payload["status"])
            self.assertFalse(payload["verified"])

            rc, out = self.run_tool("finding", "dry-run", "--job-id", "job-1",
                                    "--finding-id", "f-1", "--status", "resolved")
            self.assertEqual(rc, M.RC_INPUT, out)
            self.assertEqual(json.loads(out)["code"], "source_status_invalid")
            rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                    "--finding-id", "f-1", "--status", "resolved")
            self.assertEqual(rc, M.RC_INPUT, out)
            self.assertEqual(json.loads(out)["code"], "source_status_invalid")
            self.assertNotIn("observatory.insights.feedback",
                             [c["method"] for c in self.calls()])

    def test_suggestion_rejects_finding_status_without_writing(self):
        scenario = base_scenario(writeOutcome="apply")
        scenario["response"]["observatory.insights.suggestions"]["job"]["feedback"] = {
            "a-1": {"status": "resolved"}}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("suggestion", "show", "--job-id", "job-9")
        self.assertEqual(rc, M.RC_OK, out)
        self.assertIsNone(json.loads(out)["actions"][0]["status"])
        rc, out = self.run_tool("suggestion", "close", "--job-id", "job-9",
                                "--action-id", "a-1", "--status", "done")
        self.assertEqual(rc, M.RC_INPUT, out)
        self.assertEqual(json.loads(out)["code"], "source_status_invalid")
        self.assertNotIn("observatory.insights.action-feedback",
                         [c["method"] for c in self.calls()])

    def test_inventory_keeps_illegal_source_status_out_of_public_counts(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.report"]["job"]["findingFeedback"] = {
            "f-1": {"status": "bogus"}, "f-2": {"status": "archived"}}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("inventory")
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertFalse(payload["complete"])
        self.assertNotIn("bogus", out)
        self.assertNotIn("archived", out)
        self.assertTrue(all(isinstance(v, int)
                            for v in payload["findings"]["statusCounts"].values()))
        self.assertEqual([i["code"] for i in payload["issues"]],
                         ["status_unknown", "status_unknown"])
        self.assertEqual(payload["findings"]["entries"], 6)
        self.assertNotIn("observatory.insights.feedback", [c["method"] for c in self.calls()])

    def test_missing_feedback_item_still_defaults_to_open(self):
        self.set_finding_feedback({"f-2": {"status": "false_positive"}})
        rc, out = self.run_tool("finding", "dry-run", "--job-id", "job-1",
                                "--finding-id", "f-3", "--status", "resolved")
        self.assertEqual(rc, M.RC_OK, out)
        self.assertEqual(json.loads(out)["beforeStatus"], "open")

    def test_missing_and_malformed_feedback_maps(self):
        for view, kind, job_id, entries, key, entry_id, target in (
                ("report", "finding", "job-1", "findings", "findingFeedback", "f-1", "resolved"),
                ("suggestion", "suggestion", "job-9", "actions", "feedback", "a-1", "done")):
            method = "observatory.insights." + ("report" if kind == "finding" else "suggestions")
            for absent, invalid in ((True, None), (False, None), (False, ["fixture-marker"])):
                with self.subTest(kind=kind, absent=absent, invalid=invalid):
                    scenario = base_scenario(writeOutcome="apply")
                    job = scenario["response"][method]["job"]
                    if absent:
                        del job[key]
                    else:
                        job[key] = invalid
                    write_scenario(self.sdk, scenario)
                    rc, out = self.run_tool(view, "show", "--job-id", job_id)
                    self.assertEqual(rc, M.RC_OK, out)
                    self.assertEqual(json.loads(out)[entries][0]["status"],
                                     "open" if absent else None)
                    self.assertNotIn("fixture-marker", out)
                    if not absent:
                        rc, out = self.run_tool("feedback", "apply", "--item",
                                                self.item_json(kind, job_id, entry_id, target))
                        self.assertEqual(rc, M.RC_VERIFY, out)
                        self.assertEqual(json.loads(out)["items"][0]["code"], "source_status_invalid")
                        self.assertNotIn("fixture-marker", out)
                        self.assertEqual([c["method"] for c in self.calls()], [method, method])

    def test_batch_readback_preserves_prewrite_rejections(self):
        self.set_finding_feedback({"f-1": {"status": "bogus"}})
        method = "observatory.insights.feedback"
        original = M.run_bridge

        def spy(cli, target, server_id, rpc_calls, allow, timeout, node=None):
            payload = original(cli, target, server_id, rpc_calls, allow, timeout, node)
            if rpc_calls[0][0] == method:
                scenario = self.scenario()
                job = scenario["response"]["observatory.insights.report"]["job"]
                job["report"]["findings"].append({"id": "f-new"})
                for entry_id in ("f-1", "f-new"):
                    job["findingFeedback"][entry_id] = {"status": "resolved"}
                write_scenario(self.sdk, scenario)
            return payload

        M.run_bridge = spy
        try:
            rc, out = self.run_tool(
                "feedback", "apply",
                "--item", self.item_json("finding", "job-1", "f-1", "resolved"),
                "--item", self.item_json("finding", "job-1", "f-new", "resolved"),
                "--item", self.item_json("finding", "job-1", "f-3", "resolved"))
        finally:
            M.run_bridge = original
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        invalid, missing, sent = payload["items"]
        self.assertEqual(invalid["code"], "source_status_invalid")
        self.assertEqual(missing["code"], "entry_not_found")
        for item in (invalid, missing):
            self.assertFalse(item["write"])
            self.assertEqual(item["writeState"], "not_sent")
            self.assertEqual(item["status"], "unverified")
            self.assertIs(item["verified"], False)
            self.assertIsNone(item["afterStatus"])
        self.assertEqual(sent["status"], "verified")
        self.assertEqual(payload["groups"][0]["readbackCount"], 1)
        self.assertEqual([c["input"]["findingId"] for c in self.calls() if c["method"] == method],
                         ["f-3"])

    def test_batch_skips_only_the_illegal_entry(self):
        self.set_finding_feedback({"f-1": {"status": "bogus"}})
        rc, out = self.run_tool(
            "feedback", "dry-run",
            "--item", self.item_json("finding", "job-1", "f-1", "resolved"),
            "--item", self.item_json("finding", "job-1", "f-3", "resolved"))
        self.assertEqual(rc, M.RC_INPUT, out)
        first, second = json.loads(out)["items"]
        self.assertEqual(first["code"], "source_status_invalid")
        self.assertFalse(first["verified"])
        self.assertIsNone(first["beforeStatus"])
        self.assertIsNone(second.get("code"))

        rc, out = self.run_tool(
            "feedback", "apply",
            "--item", self.item_json("finding", "job-1", "f-1", "resolved"),
            "--item", self.item_json("finding", "job-1", "f-3", "resolved"))
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        first, second = payload["items"]
        self.assertEqual(first["code"], "source_status_invalid")
        self.assertFalse(first["write"])
        self.assertEqual(second["status"], "verified")
        writes = [c for c in self.calls()
                  if c["method"] == "observatory.insights.feedback"]
        self.assertEqual(len(writes), 1)
        self.assertEqual(writes[0]["input"]["findingId"], "f-3")

    @staticmethod
    def item_json(kind, job_id, entry_id, status):
        return json.dumps({"kind": kind, "jobId": job_id, "entryId": entry_id,
                           "status": status}, separators=(",", ":"))


class BatchGroupMismatchTest(Base):
    def item(self, kind, job_id, entry_id, status):
        return json.dumps({"kind": kind, "jobId": job_id, "entryId": entry_id,
                           "status": status}, separators=(",", ":"))

    def test_group_pre_read_mismatch_stops_before_any_write(self):
        for mode in ("apply", "dry-run"):
            with self.subTest(mode=mode):
                scenario = base_scenario(writeOutcome="apply")
                scenario["response"]["observatory.insights.report"]["job"]["id"] = "job-other"
                write_scenario(self.sdk, scenario)
                rc, out = self.run_tool(
                    "feedback", mode,
                    "--item", self.item("finding", "job-1", "f-1", "resolved"),
                    "--item", self.item("suggestion", "job-9", "a-1", "done"))
                self.assertEqual(rc, M.RC_VERIFY, out)
                payload = json.loads(out)
                self.assertTrue(payload["stopped"])
                self.assertEqual(payload["stopRc"], M.RC_VERIFY)
                self.assertEqual(payload["stopCode"], "job_id_mismatch")
                self.assertEqual(payload["code"], "job_id_mismatch")
                self.assertEqual(payload["groups"][0]["readState"], "job_id_mismatch")
                self.assertEqual(payload["items"][0]["code"], "job_id_mismatch")
                self.assertTrue(payload["groups"][1]["skipped"])
                self.assertEqual(payload["groups"][1]["readbackCount"], 0)
                self.assertEqual([c["method"] for c in self.calls()], ["observatory.insights.report"])

    def test_group_readback_mismatch_stops_without_retry_or_second_group_write(self):
        write_scenario(self.sdk, base_scenario(writeOutcome="apply"))
        original = M.run_bridge
        reads = [0]

        def spy(cli, target, server_id, rpc_calls, allow, timeout, node=None):
            payload = original(cli, target, server_id, rpc_calls, allow, timeout, node)
            if rpc_calls[0][0] == "observatory.insights.report":
                reads[0] += 1
                if reads[0] == 2:
                    payload = json.loads(json.dumps(payload))
                    payload["results"][0]["job"]["id"] = "job-other"
            return payload

        M.run_bridge = spy
        try:
            rc, out = self.run_tool(
                "feedback", "apply",
                "--item", self.item("finding", "job-1", "f-1", "resolved"),
                "--item", self.item("suggestion", "job-9", "a-1", "done"))
        finally:
            M.run_bridge = original
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertTrue(payload["stopped"])
        self.assertEqual(payload["stopCode"], "job_id_mismatch")
        self.assertEqual(payload["code"], "job_id_mismatch")
        first, second = payload["items"]
        self.assertEqual(first["writeState"], "sent")
        self.assertFalse(first["verified"])
        self.assertEqual(first["code"], "job_id_mismatch")
        self.assertEqual(second["code"], "not_attempted")
        self.assertFalse(second["write"])
        self.assertEqual(payload["groups"][0]["readbackState"], "job_id_mismatch")
        self.assertEqual(payload["groups"][0]["readbackCount"], 1)
        self.assertTrue(payload["groups"][1]["skipped"])
        methods = [c["method"] for c in self.calls()]
        self.assertEqual(methods.count("observatory.insights.report"), 2)
        self.assertEqual(methods.count("observatory.insights.feedback"), 1)
        self.assertNotIn("observatory.insights.action-feedback", methods)


class EntryReadbackStatusTest(Base):
    def test_single_close_readback_illegal_status_is_source_status_invalid(self):
        write_scenario(self.sdk, base_scenario(writeOutcome="apply"))
        original = M.run_bridge
        reads = [0]

        def spy(cli, target, server_id, rpc_calls, allow, timeout, node=None):
            payload = original(cli, target, server_id, rpc_calls, allow, timeout, node)
            if rpc_calls[0][0] == "observatory.insights.report":
                reads[0] += 1
                if reads[0] == 2:
                    payload = json.loads(json.dumps(payload))
                    payload["results"][0]["job"]["findingFeedback"]["f-1"] = {
                        "status": "bogus"}
            return payload

        M.run_bridge = spy
        try:
            rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                    "--finding-id", "f-1", "--status", "resolved")
        finally:
            M.run_bridge = original
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertEqual(payload["code"], "source_status_invalid")
        self.assertEqual(payload["writeState"], "sent")
        self.assertIsNone(payload["afterStatus"])
        self.assertFalse(payload["verified"])
        self.assertEqual([c["method"] for c in self.calls()].count(
            "observatory.insights.feedback"), 1)


class BatchEnvironmentGateTest(Base):
    def item(self, kind, job_id, entry_id, status):
        return json.dumps({"kind": kind, "jobId": job_id, "entryId": entry_id,
                           "status": status}, separators=(",", ":"))

    def run_gated(self, *argv):
        write_scenario(self.sdk, base_scenario(features={"plugins": False}))
        return self.run_tool(*argv)

    def test_capability_gate_is_preserved_for_dry_run(self):
        rc, out = self.run_gated(
            "feedback", "dry-run",
            "--item", self.item("finding", "job-1", "f-1", "resolved"),
            "--item", self.item("suggestion", "job-9", "a-1", "done"))
        self.assertEqual(rc, M.RC_ENV, out)
        payload = json.loads(out)
        self.assertTrue(payload["stopped"])
        self.assertEqual(payload["stopRc"], M.RC_ENV)
        self.assertEqual(payload["stopCode"], "daemon_capability_missing")
        self.assertEqual(payload["code"], "daemon_capability_missing")
        self.assertEqual(payload["groups"][0]["readState"], "daemon_capability_missing")
        first, second = payload["items"]
        self.assertEqual(first["code"], "daemon_capability_missing")
        self.assertFalse(first["write"])
        self.assertTrue(payload["groups"][1]["skipped"])
        self.assertEqual(self.calls(), [])

    def test_capability_gate_is_preserved_for_apply_and_blocks_writes(self):
        rc, out = self.run_gated(
            "feedback", "apply",
            "--item", self.item("finding", "job-1", "f-1", "resolved"),
            "--item", self.item("suggestion", "job-9", "a-1", "done"))
        self.assertEqual(rc, M.RC_ENV, out)
        payload = json.loads(out)
        self.assertTrue(payload["stopped"])
        self.assertEqual(payload["code"], "daemon_capability_missing")
        self.assertTrue(payload["groups"][1]["skipped"])
        for item in payload["items"]:
            self.assertFalse(item["write"])
            self.assertEqual(item["writeState"], "not_sent")
        self.assertEqual(self.calls(), [])

    def test_shared_gate_during_write_or_readback_stops_batch(self):
        original = M.run_bridge
        for stage in ("write", "readback"):
            for code in ("daemon_capability_missing", "node_unresolved"):
                with self.subTest(stage=stage, code=code):
                    events = []
                    write_scenario(self.sdk, base_scenario(writeOutcome="apply"))

                    def spy(cli, target, server_id, calls, allow, timeout, node=None):
                        method = calls[0][0]
                        events.append(method)
                        if len(events) == (2 if stage == "write" else 4):
                            raise M.Fail(M.RC_ENV, code)
                        return original(cli, target, server_id, calls, allow, timeout, node)

                    M.run_bridge = spy
                    try:
                        rc, out = self.run_tool(
                            "feedback", "apply",
                            "--item", self.item("finding", "job-1", "f-1", "resolved"),
                            "--item", self.item("finding", "job-1", "f-3", "resolved"),
                            "--item", self.item("suggestion", "job-9", "a-1", "done"))
                    finally:
                        M.run_bridge = original
                    self.assertEqual(rc, M.RC_ENV, out)
                    payload = json.loads(out)
                    self.assertEqual(payload["stopCode"], code)
                    self.assertTrue(payload["groups"][1]["skipped"])
                    report, feedback = "observatory.insights.report", "observatory.insights.feedback"
                    self.assertEqual(events, [report] + [feedback] * (1 if stage == "write" else 2) + [report])
                    self.assertEqual([i["writeState"] for i in payload["items"]],
                                     ["unclear", "not_sent", "not_sent"] if stage == "write"
                                     else ["sent", "sent", "not_sent"])

    def test_single_group_env_failure_does_not_stop_other_groups(self):
        write_scenario(self.sdk, base_scenario(writeOutcome="apply"))
        original = M.run_bridge
        reads = [0]

        def spy(cli, target, server_id, rpc_calls, allow, timeout, node=None):
            if rpc_calls[0][0] == "observatory.insights.report":
                reads[0] += 1
                if reads[0] == 1:
                    raise M.Fail(M.RC_ENV, "bridge_failed")
            return original(cli, target, server_id, rpc_calls, allow, timeout, node)

        M.run_bridge = spy
        try:
            rc, out = self.run_tool(
                "feedback", "apply",
                "--item", self.item("finding", "job-1", "f-1", "resolved"),
                "--item", self.item("suggestion", "job-9", "a-1", "done"))
        finally:
            M.run_bridge = original
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertNotIn("stopped", payload)
        first, second = payload["items"]
        self.assertEqual(first["code"], "bridge_failed")
        self.assertFalse(first["write"])
        self.assertEqual(second["status"], "verified")
        self.assertEqual([c["method"] for c in self.calls()].count(
            "observatory.insights.action-feedback"), 1)

    def test_readback_failure_keeps_sent_fact(self):
        write_scenario(self.sdk, base_scenario(writeOutcome="apply"))
        original = M.run_bridge

        def spy(cli, target, server_id, rpc_calls, allow, timeout, node=None):
            if rpc_calls[0][0] == "observatory.insights.report":
                spy.reads += 1
                if spy.reads == 2:
                    raise M.Fail(M.RC_ENV, "bridge_failed")
            return original(cli, target, server_id, rpc_calls, allow, timeout, node)

        spy.reads = 0
        M.run_bridge = spy
        try:
            rc, out = self.run_tool(
                "feedback", "apply",
                "--item", self.item("finding", "job-1", "f-1", "resolved"))
        finally:
            M.run_bridge = original
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        item = payload["items"][0]
        self.assertEqual(item["writeState"], "sent")
        self.assertFalse(item["verified"])
        self.assertEqual(item["status"], "unverified")
        self.assertEqual(item["code"], "bridge_failed")
        self.assertEqual(payload["groups"][0]["readbackState"], "bridge_failed")
        self.assertEqual([c["method"] for c in self.calls()].count(
            "observatory.insights.feedback"), 1)

class QueryTest(Base):
    """paseo-query 紧凑离线回归：身份、白名单、仅指定超限重试一次、失败退出码。"""

    AGENT = "11111111-2222-3333-4444-555555555555"

    def setUp(self):
        super().setUp()
        self.sock_path = "/synthetic/owner.sock"
        real_stat = os.stat
        def fake_stat(path, *args, **kwargs):
            if path == self.sock_path:
                return mock.Mock(st_mode=stat.S_IFSOCK)
            return real_stat(path, *args, **kwargs)
        patcher = mock.patch.object(Q.os, "stat", side_effect=fake_stat)
        patcher.start()
        self.addCleanup(patcher.stop)
        paseo = pathlib.Path(self.cli) / "bin" / "paseo"
        paseo.parent.mkdir(parents=True, exist_ok=True)
        paseo.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        paseo.chmod(0o755)

    def args(self, **over):
        cfg = dict(owner_socket=self.sock_path, server_id="srv-synthetic",
                   agent_id=self.AGENT, paseo_cli=self.cli, node="/bin/true",
                   python=sys.executable, observatory=str(TOOL),
                   path="/usr/local/bin:/usr/bin:/bin", timeline_limit="10", timeout="30")
        cfg.update(over)
        return [x for k, v in cfg.items() for x in ("--" + k.replace("_", "-"), str(v))]

    def run_query(self, fake_run, timeline_limit="10"):
        emitted = []
        original_run, original_emit = Q.run, Q.emit
        Q.run, Q.emit = fake_run, lambda payload: emitted.append(payload)
        try:
            rc = Q.main(self.args(timeline_limit=timeline_limit))
        finally:
            Q.run, Q.emit = original_run, original_emit
        return rc, emitted[-1]

    def status_payload(self, server_id="srv-synthetic"):
        return {"serverId": server_id, "daemonVersion": "9.9.9", "connectedDaemon": "connected"}

    def timeline_payload(self, limit):
        return {"ok": True, "serverId": "srv-synthetic", "agentId": self.AGENT,
                "direction": "tail", "projection": "projected",
                "page": {"hasOlder": False, "hasNewer": False,
                         "window": {"minSeq": 0, "maxSeq": 1, "nextSeq": 2}},
                "entries": {"requestedLimit": limit, "entriesReturned": 1,
                            "entriesCovered": 1, "shapeIssues": 0,
                            "typeCounts": {"user_message": 1}, "toolStatusCounts": {}}}

    def timeline_run(self, status, timeline):
        def fake_run(ctx, argv):
            if "status" in argv:
                return 0, json.dumps(status), None
            if "plugin" in argv:
                return 0, "[]", None
            return timeline(int(argv[argv.index("--limit") + 1]))
        return fake_run

    def test_validate_identity_and_white_listed_child_env(self):
        ctx = Q.validate(Q.make_parser().parse_args(self.args()))
        self.assertEqual((ctx["server_id"], ctx["socket"], ctx["paseo_cli"]),
                         ("srv-synthetic", self.sock_path, self.cli))
        self.assertEqual(ctx["env"], {"PATH": "/bin:/usr/local/bin:/usr/bin",
                                      "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8"})
        for over, code in (({"server_id": "  "}, "server_id_or_agent_id_invalid"),
                           ({"agent_id": "short"}, "server_id_or_agent_id_invalid")):
            with self.assertRaises(Q.Fail) as box:
                Q.validate(Q.make_parser().parse_args(self.args(**over)))
            self.assertEqual((box.exception.rc, box.exception.code), (1, code))
        os.environ["PYTHONPATH"] = "parent-secret"
        os.environ["SYNTHETIC_TEST_MARKER"] = "parent-marker"
        argv = [sys.executable, "-I", "-B", "-c", "print('ok')"]
        proc = mock.Mock(returncode=0, stdout=b"ok\n")
        with mock.patch.object(Q.subprocess, "run", return_value=proc) as run:
            rc, out, err = Q.run(ctx, argv)
        self.assertEqual((rc, out, err), (0, "ok\n", None))
        run.assert_called_once_with(argv, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                    env={"PATH": "/bin:/usr/local/bin:/usr/bin",
                                         "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8"},
                                    cwd="/", timeout=30, check=False)

    def test_daemon_identity_mismatch_exits_4_before_plugins(self):
        calls = []
        def fake_run(ctx, argv):
            calls.append(argv[-1])
            return 0, json.dumps(self.status_payload("srv-other")), None
        rc, payload = self.run_query(fake_run)
        self.assertEqual((rc, payload["ok"], payload["code"]),
                         (4, False, "daemon_identity_mismatch"))
        self.assertEqual(calls, ["--json"])

    def test_limit_error_retries_once_at_50_then_succeeds(self):
        seen = []
        def timeline(limit):
            seen.append(limit)
            if limit < 50:
                return 5, json.dumps({"ok": False, "code": "timeline_entries_exceed_limit"}), None
            return 0, json.dumps(self.timeline_payload(limit)), None
        rc, payload = self.run_query(self.timeline_run(self.status_payload(), timeline))
        self.assertEqual((rc, seen), (0, [10, 50]))
        self.assertEqual(payload["timeline"]["attempts"], [
            {"limit": 10, "exitCode": 5, "code": "timeline_entries_exceed_limit"},
            {"limit": 50, "exitCode": 0, "code": None}])
        self.assertEqual(payload["timeline"]["requestedLimit"], 50)

    def test_only_exceed_limit_retries_and_failure_exit_code_is_kept(self):
        cases = (("timeline_fetch_failed", 2, 10, [10]),
                 ("daemon_auth_required", 3, 10, [10]),
                 ("agent_id_mismatch", 5, 10, [10]),
                 ("timeline_entries_exceed_limit", 1, 10, [10]),
                 ("timeline_entries_exceed_limit", 2, 10, [10]),
                 ("timeline_entries_exceed_limit", 3, 10, [10]),
                 ("timeline_entries_exceed_limit", 4, 10, [10]),
                 ("timeline_entries_exceed_limit", 5, 50, [50]),
                 ("timeline_entries_exceed_limit", 5, 10, [10, 50]))
        for code, want_rc, initial, want_calls in cases:
            with self.subTest(code=code, rc=want_rc, initial=initial):
                seen = []
                def timeline(limit):
                    seen.append(limit)
                    return want_rc, json.dumps({"ok": False, "code": code}), None
                rc, payload = self.run_query(self.timeline_run(self.status_payload(), timeline),
                                             timeline_limit=str(initial))
                self.assertEqual((rc, seen), (want_rc, want_calls))
                self.assertEqual(payload["timeline"]["code"], code)
                self.assertEqual(payload["timeline"]["initialRequestedLimit"], initial)
                self.assertEqual(payload["timeline"]["requestedLimit"], want_calls[-1])
                self.assertEqual(payload["timeline"]["attempts"], [
                    {"limit": limit, "exitCode": want_rc, "code": code}
                    for limit in want_calls])


class FeedbackGuardTest(Base):
    """反馈写入防护：同报告重复 entry ID、expectedStatus 漂移与批量独立性。"""

    def item(self, kind, job_id, entry_id, status, expected=None):
        obj = {"kind": kind, "jobId": job_id, "entryId": entry_id, "status": status}
        if expected is not None:
            obj["expectedStatus"] = expected
        return json.dumps(obj, separators=(",", ":"))

    def duplicate_finding_scenario(self):
        scenario = base_scenario(writeOutcome="apply")
        job = scenario["response"]["observatory.insights.report"]["job"]
        job["report"]["findings"].insert(1, {"id": "f-1", "severity": "high"})
        return scenario

    def test_single_duplicate_entry_refuses_write_and_never_false_verifies(self):
        write_scenario(self.sdk, self.duplicate_finding_scenario())
        rc, out = self.run_tool("finding", "verify", "--job-id", "job-1",
                                "--finding-id", "f-1")
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertFalse(payload["verified"])
        self.assertEqual(payload["code"], "source_entry_duplicate")
        self.assertIsNone(payload["status"])
        rc, out = self.run_tool("finding", "dry-run", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "resolved")
        self.assertEqual(rc, M.RC_INPUT, out)
        self.assertEqual(json.loads(out)["code"], "source_entry_duplicate")
        rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "resolved")
        self.assertEqual(rc, M.RC_INPUT, out)
        self.assertEqual(json.loads(out)["code"], "source_entry_duplicate")
        self.assertNotIn("observatory.insights.feedback",
                         [c["method"] for c in self.calls()])

    def test_single_close_readback_duplicate_does_not_verify(self):
        write_scenario(self.sdk, base_scenario(writeOutcome="apply"))
        original = M.run_bridge
        reads = [0]

        def spy(cli, target, server_id, rpc_calls, allow, timeout, node=None):
            payload = original(cli, target, server_id, rpc_calls, allow, timeout, node)
            if rpc_calls[0][0] == "observatory.insights.report":
                reads[0] += 1
                if reads[0] == 2:
                    payload = json.loads(json.dumps(payload))
                    findings = payload["results"][0]["job"]["report"]["findings"]
                    findings.append({"id": "f-1", "severity": "high"})
            return payload

        M.run_bridge = spy
        try:
            rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                    "--finding-id", "f-1", "--status", "resolved")
        finally:
            M.run_bridge = original
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertEqual(payload["writeState"], "sent")
        self.assertFalse(payload["verified"])
        self.assertEqual(payload["code"], "source_entry_duplicate")
        self.assertIsNone(payload["afterStatus"])
        self.assertEqual([c["method"] for c in self.calls()].count(
            "observatory.insights.feedback"), 1)

    def test_batch_duplicate_entry_keeps_other_items_running(self):
        write_scenario(self.sdk, self.duplicate_finding_scenario())
        rc, out = self.run_tool(
            "feedback", "apply",
            "--item", self.item("finding", "job-1", "f-1", "resolved"),
            "--item", self.item("finding", "job-1", "f-3", "resolved"),
            "--item", self.item("suggestion", "job-9", "a-1", "done"))
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertEqual(payload["code"], "source_entry_duplicate")
        dup, ok_item, sug = payload["items"]
        self.assertEqual(dup["code"], "source_entry_duplicate")
        self.assertFalse(dup["write"])
        self.assertEqual(dup["writeState"], "not_sent")
        self.assertIs(dup["verified"], False)
        self.assertIsNone(dup["beforeStatus"])
        self.assertEqual(ok_item["status"], "verified")
        self.assertEqual(sug["status"], "verified")
        writes = [c for c in self.calls()
                  if c["method"] in ("observatory.insights.feedback",
                                     "observatory.insights.action-feedback")]
        self.assertEqual([(c["method"], c["input"].get("findingId") or c["input"].get("actionId"))
                          for c in writes],
                         [("observatory.insights.feedback", "f-3"),
                          ("observatory.insights.action-feedback", "a-1")])
        write_scenario(self.sdk, self.duplicate_finding_scenario())
        rc, out = self.run_tool(
            "feedback", "dry-run",
            "--item", self.item("finding", "job-1", "f-1", "resolved"),
            "--item", self.item("finding", "job-1", "f-3", "resolved"))
        self.assertEqual(rc, M.RC_INPUT, out)
        payload2 = json.loads(out)
        self.assertEqual(payload2["code"], "source_entry_duplicate")
        self.assertEqual(payload2["items"][0]["code"], "source_entry_duplicate")
        self.assertIsNone(payload2["items"][1].get("code"))

    def test_batch_readback_duplicate_does_not_verify(self):
        write_scenario(self.sdk, base_scenario(writeOutcome="apply"))
        original = M.run_bridge
        reads = [0]

        def spy(cli, target, server_id, rpc_calls, allow, timeout, node=None):
            payload = original(cli, target, server_id, rpc_calls, allow, timeout, node)
            if rpc_calls[0][0] == "observatory.insights.report":
                reads[0] += 1
                if reads[0] == 2:
                    payload = json.loads(json.dumps(payload))
                    findings = payload["results"][0]["job"]["report"]["findings"]
                    findings.append({"id": "f-1", "severity": "high"})
            return payload

        M.run_bridge = spy
        try:
            rc, out = self.run_tool(
                "feedback", "apply",
                "--item", self.item("finding", "job-1", "f-1", "resolved"))
        finally:
            M.run_bridge = original
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        item = payload["items"][0]
        self.assertEqual(item["writeState"], "sent")
        self.assertFalse(item["verified"])
        self.assertEqual(item["status"], "unverified")
        self.assertEqual(item["code"], "source_entry_duplicate")
        self.assertIsNone(item["afterStatus"])
        self.assertEqual([c["method"] for c in self.calls()].count(
            "observatory.insights.feedback"), 1)

    def test_single_expected_status_detects_drift_and_keeps_idempotency(self):
        write_scenario(self.sdk, base_scenario(writeOutcome="apply"))
        rc, out = self.run_tool("finding", "dry-run", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "resolved",
                                "--expected-status", "resolved")
        self.assertEqual(rc, M.RC_INPUT, out)
        payload = json.loads(out)
        self.assertFalse(payload["ok"])
        self.assertFalse(payload["write"])
        self.assertFalse(payload["verified"])
        self.assertEqual(payload["code"], "status_drift")
        self.assertEqual(payload["beforeStatus"], "open")
        self.assertEqual(payload["expectedStatus"], "resolved")
        self.assertEqual([c["method"] for c in self.calls()], ["observatory.insights.report"])
        rc, out = self.run_tool("finding", "dry-run", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "resolved",
                                "--expected-status", "open")
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertFalse(payload["write"])
        self.assertEqual(payload["beforeStatus"], "open")
        self.assertEqual(payload["expectedStatus"], "open")
        rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "resolved",
                                "--expected-status", "resolved")
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertFalse(payload["write"])
        self.assertFalse(payload["verified"])
        self.assertEqual(payload["code"], "status_drift")
        self.assertEqual(payload["beforeStatus"], "open")
        self.assertEqual(payload["expectedStatus"], "resolved")
        self.assertNotIn("observatory.insights.feedback",
                         [c["method"] for c in self.calls()])
        rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "resolved",
                                "--expected-status", "open")
        self.assertEqual(rc, M.RC_OK, out)
        self.assertTrue(json.loads(out)["verified"])
        write_scenario(self.sdk, base_scenario(writeOutcome="apply"))
        scenario = self.scenario()
        scenario["response"]["observatory.insights.report"]["job"]["findingFeedback"] = {
            "f-1": {"status": "resolved"}}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "resolved",
                                "--expected-status", "resolved")
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertTrue(payload["idempotent"])
        self.assertFalse(payload["write"])
        self.assertNotIn("observatory.insights.feedback",
                         [c["method"] for c in self.calls()])
        rc, out = self.run_tool("finding", "dry-run", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "resolved",
                                "--expected-status", "open")
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertFalse(payload["write"])
        self.assertTrue(payload["alreadyAtTarget"])
        self.assertEqual(payload["beforeStatus"], "resolved")
        self.assertEqual(payload["expectedStatus"], "open")
        self.assertNotIn("observatory.insights.feedback",
                         [c["method"] for c in self.calls()])

    def test_at_target_with_other_expected_status_stays_idempotent(self):
        for kind, job_id, entry_id, target, feedback_key, rpc in (
                ("finding", "job-1", "f-1", "resolved", "findingFeedback",
                 "observatory.insights.feedback"),
                ("suggestion", "job-9", "a-1", "done", "feedback",
                 "observatory.insights.action-feedback")):
            with self.subTest(kind=kind):
                scenario = base_scenario(writeOutcome="apply")
                method = ("observatory.insights.report" if kind == "finding"
                          else "observatory.insights.suggestions")
                scenario["response"][method]["job"][feedback_key] = {
                    entry_id: {"status": target}}
                write_scenario(self.sdk, scenario)
                entry_flag = "--finding-id" if kind == "finding" else "--action-id"
                rc, out = self.run_tool(kind, "dry-run", "--job-id", job_id,
                                        entry_flag, entry_id, "--status", target,
                                        "--expected-status", "open")
                self.assertEqual(rc, M.RC_OK, out)
                payload = json.loads(out)
                self.assertFalse(payload["write"])
                self.assertTrue(payload["alreadyAtTarget"])
                self.assertEqual(payload["beforeStatus"], target)
                self.assertEqual(payload["expectedStatus"], "open")
                self.assertEqual([c["method"] for c in self.calls()], [method])
                write_scenario(self.sdk, scenario)
                rc, out = self.run_tool(kind, "close", "--job-id", job_id,
                                        entry_flag, entry_id, "--status", target,
                                        "--expected-status", "open")
                self.assertEqual(rc, M.RC_OK, out)
                payload = json.loads(out)
                self.assertTrue(payload["idempotent"])
                self.assertFalse(payload["write"])
                self.assertTrue(payload["verified"])
                self.assertEqual(payload["expectedStatus"], "open")
                self.assertEqual([c["method"] for c in self.calls()], [method])
                write_scenario(self.sdk, scenario)
                rc, out = self.run_tool(
                    "feedback", "dry-run",
                    "--item", self.item(kind, job_id, entry_id, target, "open"))
                self.assertEqual(rc, M.RC_OK, out)
                payload = json.loads(out)
                item = payload["items"][0]
                self.assertTrue(item["alreadyAtTarget"])
                self.assertNotIn("code", item)
                self.assertEqual(item["expectedStatus"], "open")
                self.assertEqual(payload["code"] if "code" in payload else None, None)
                self.assertEqual([c["method"] for c in self.calls()], [method])
                write_scenario(self.sdk, scenario)
                rc, out = self.run_tool(
                    "feedback", "apply",
                    "--item", self.item(kind, job_id, entry_id, target, "open"))
                self.assertEqual(rc, M.RC_OK, out)
                item = json.loads(out)["items"][0]
                self.assertEqual(item["writeState"], "idempotent")
                self.assertFalse(item["write"])
                self.assertTrue(item["verified"])
                self.assertEqual(item["expectedStatus"], "open")
                self.assertEqual([c["method"] for c in self.calls()], [method])

    def test_expected_status_rejects_wrong_enum_and_batch_item_types(self):
        for argv in (
            ("finding", "dry-run", "--job-id", "job-1", "--finding-id", "f-1",
             "--status", "resolved", "--expected-status", "done"),
            ("finding", "close", "--job-id", "job-1", "--finding-id", "f-1",
             "--status", "resolved", "--expected-status", "bogus"),
            ("suggestion", "dry-run", "--job-id", "job-9", "--action-id", "a-1",
             "--status", "done", "--expected-status", "resolved"),
            ("suggestion", "close", "--job-id", "job-9", "--action-id", "a-1",
             "--status", "done", "--expected-status", "bogus"),
        ):
            with self.subTest(argv=argv):
                rc, out = self.run_tool(*argv)
                self.assertEqual(rc, M.RC_INPUT, out)
                self.assertEqual(json.loads(out)["code"], "expected_status_invalid")
                self.assertEqual(self.calls(), [])
        for kind, job_id, entry_id, status, expected in (
                ("finding", "job-1", "f-1", "resolved", "done"),
                ("finding", "job-1", "f-1", "resolved", 7),
                ("finding", "job-1", "f-1", "resolved", None),
                ("suggestion", "job-9", "a-1", "done", "resolved"),
        ):
            with self.subTest(kind=kind, expected=expected):
                if expected is None:
                    raw = json.dumps({"kind": kind, "jobId": job_id,
                                      "entryId": entry_id, "status": status,
                                      "expectedStatus": None}, separators=(",", ":"))
                else:
                    raw = self.item(kind, job_id, entry_id, status, expected)
                rc, out = self.run_tool("feedback", "dry-run", "--item", raw)
                self.assertEqual(rc, M.RC_INPUT, out)
                self.assertEqual(json.loads(out)["code"], "expected_status_invalid")
                self.assertEqual(self.calls(), [])

    def test_batch_expected_status_blocks_drift_and_continues_independent_items(self):
        write_scenario(self.sdk, base_scenario(writeOutcome="apply"))
        rc, out = self.run_tool(
            "feedback", "dry-run",
            "--item", self.item("finding", "job-1", "f-1", "resolved", "open"),
            "--item", self.item("finding", "job-1", "f-3", "resolved", "resolved"),
            "--item", self.item("finding", "job-1", "f-4", "resolved", "open"))
        self.assertEqual(rc, M.RC_INPUT, out)
        payload = json.loads(out)
        self.assertEqual(payload["code"], "status_drift")
        good, drift, other = payload["items"]
        self.assertIsNone(good.get("code"))
        self.assertEqual(drift["code"], "status_drift")
        self.assertIs(drift["verified"], False)
        self.assertEqual(drift["beforeStatus"], "open")
        self.assertEqual(drift["expectedStatus"], "resolved")
        self.assertIsNone(other.get("code"))
        self.assertTrue(all(not c["method"].endswith("feedback") for c in self.calls()))
        write_scenario(self.sdk, base_scenario(writeOutcome="apply"))
        rc, out = self.run_tool(
            "feedback", "apply",
            "--item", self.item("finding", "job-1", "f-1", "resolved", "open"),
            "--item", self.item("finding", "job-1", "f-3", "resolved", "resolved"),
            "--item", self.item("finding", "job-1", "f-2", "resolved", "false_positive"),
            "--item", self.item("suggestion", "job-9", "a-1", "done", "open"))
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertEqual(payload["code"], "status_drift")
        f1, drift, f2, a1 = payload["items"]
        self.assertEqual(f1["status"], "verified")
        self.assertEqual(drift["status"], "unverified")
        self.assertEqual(drift["code"], "status_drift")
        self.assertFalse(drift["write"])
        self.assertEqual(drift["writeState"], "not_sent")
        self.assertEqual(drift["beforeStatus"], "open")
        self.assertEqual(f2["status"], "verified")
        self.assertEqual(a1["status"], "verified")
        written = [(c["input"].get("findingId") or c["input"].get("actionId"))
                   for c in self.calls()
                   if c["method"] in ("observatory.insights.feedback",
                                      "observatory.insights.action-feedback")]
        self.assertEqual(written, ["f-1", "f-2", "a-1"])
        write_scenario(self.sdk, base_scenario(writeOutcome="apply"))
        scenario = self.scenario()
        scenario["response"]["observatory.insights.report"]["job"]["findingFeedback"] = {
            "f-1": {"status": "resolved"}}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool(
            "feedback", "apply",
            "--item", self.item("finding", "job-1", "f-1", "resolved", "open"))
        self.assertEqual(rc, M.RC_OK, out)
        item = json.loads(out)["items"][0]
        self.assertEqual(item["writeState"], "idempotent")
        self.assertFalse(item["write"])
        self.assertTrue(item["verified"])
        self.assertEqual([c["method"] for c in self.calls()], ["observatory.insights.report"])

    def test_expected_status_preserves_receipt_mismatch_and_stop_boundary(self):
        write_scenario(self.sdk, base_scenario(writeOutcome="apply", writeJobId="job-other"))
        rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "resolved",
                                "--expected-status", "open")
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertEqual(payload["code"], "job_id_mismatch")
        self.assertEqual(payload["writeState"], "sent")
        self.assertEqual(payload["expectedStatus"], "open")
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["plannedStatus"], "resolved")
        methods = [c["method"] for c in self.calls()]
        self.assertEqual(methods.count("observatory.insights.feedback"), 1)
        write_scenario(self.sdk, base_scenario(writeOutcome="apply", writeJobId="job-other"))
        rc, out = self.run_tool(
            "feedback", "apply",
            "--item", self.item("finding", "job-1", "f-1", "resolved", "open"),
            "--item", self.item("finding", "job-1", "f-3", "resolved", "resolved"),
            "--item", self.item("suggestion", "job-9", "a-1", "done", "open"))
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        first, second, third = payload["items"]
        self.assertTrue(first["receiptMismatch"])
        self.assertEqual(first["code"], "job_id_mismatch")
        self.assertEqual(second["code"], "status_drift")
        self.assertEqual(second["writeState"], "not_sent")
        self.assertEqual(third["code"], "stopped_after_receipt_mismatch")
        methods = [c["method"] for c in self.calls()]
        self.assertEqual(methods.count("observatory.insights.feedback"), 1)
        self.assertNotIn("observatory.insights.action-feedback", methods)


class EfficiencyGuardTest(Base):
    """清点范围、状态和增量读取的离线回归。"""

    def test_delta_checks_embedded_report_even_when_summary_unchanged(self):
        import io
        scenario = base_scenario()
        data = scenario["response"]["observatory.insights.suggestions"]
        stamp = "2026-12-01T00:00:00Z"
        data["history"][0].update(updatedAt=stamp, openActions=0)
        data["job"].update(updatedAt=stamp, feedback={"a-1": {"status": "done"}})
        write_scenario(self.sdk, scenario)
        rc, original = self.run_tool("inventory", "--kind", "suggestion")
        self.assertEqual(rc, 0, original)
        data["job"]["feedback"]["a-1"]["status"] = "adopted"
        write_scenario(self.sdk, scenario)
        with mock.patch.object(sys, "stdin", io.StringIO(original)):
            rc, out = self.run_tool("inventory", "--kind", "suggestion", "--baseline-stdin")
        self.assertEqual(rc, 0, out)
        self.assertEqual(json.loads(out)["suggestions"]["unhandled"],
                         [{"jobId": "job-9", "actionId": "a-1"}])
        self.assertEqual([c["input"] for c in self.calls()], [{}])

    def test_unlisted_default_status_does_not_hide_history(self):
        for status in (None, "invalid", "analyzing"):
            scenario = base_scenario()
            data = scenario["response"]["observatory.insights.suggestions"]
            data["jobsById"] = {"job-9": data["job"]}
            data["job"] = {"id": "new", "report": {"actions": [{"id": "other"}]}}
            if status is not None:
                data["job"]["status"] = status
            write_scenario(self.sdk, scenario)
            rc, out = self.run_tool("inventory", "--kind", "suggestion")
            self.assertEqual(rc, 0 if status == "analyzing" else M.RC_VERIFY, out)
            result = json.loads(out)
            self.assertEqual(result["suggestions"]["unhandledJobs"], ["job-9"])
            self.assertEqual([i["code"] for i in result["issues"]],
                             [] if status == "analyzing" else ["job_status_invalid"])

    def test_r1_agent_filter_ownership_missing_mismatch_and_mixed_dup(self):
        scenario = base_scenario()
        rows = scenario["response"]["observatory.insights.list"]["jobs"]
        rows[:] = [
            {"id": "job-a", "agentId": "agent-A", "findings": 1, "resolvedFindings": 0,
             "reportAvailable": True},
            {"id": "job-b", "agentId": "agent-B", "findings": 1, "resolvedFindings": 0,
             "reportAvailable": True},
            {"id": "job-noid", "findings": 1, "resolvedFindings": 0,
             "reportAvailable": True},
            {"id": "job-mismatch", "agentId": "agent-A", "findings": 1,
             "resolvedFindings": 0, "reportAvailable": True},
            # 同 ID 分属 A 与 B：先去重再归属过滤，整项零请求。
            {"id": "job-dup", "agentId": "agent-A", "findings": 1, "resolvedFindings": 0,
             "reportAvailable": True},
            {"id": "job-dup", "agentId": "agent-B", "findings": 1, "resolvedFindings": 0,
             "reportAvailable": True},
        ]
        scenario["response"]["observatory.insights.report"] = {"reportsById": {
            "job-a": {"id": "job-a", "agentId": "agent-A",
                      "report": {"findings": [{"id": "f-1"}]}, "findingFeedback": {}},
            # 报告返回明确不同归属：拒投影，不计入未处理。
            "job-mismatch": {"id": "job-mismatch", "agentId": "agent-B",
                             "report": {"findings": [{"id": "g-1"}]},
                             "findingFeedback": {}},
        }}
        write_scenario(self.sdk, scenario)
        for command in ("inventory", "plan"):
            with self.subTest(command=command):
                rows[-2:] = reversed(rows[-2:])
                write_scenario(self.sdk, scenario)
                rc, out = self.run_tool(command, "--agent-id", "agent-A")
                self.assertEqual(rc, M.RC_VERIFY, out)
                payload = json.loads(out)
                self.assertFalse(payload["complete"])
                self.assertEqual(payload["code"], "inventory_incomplete")
                issues = {(i["jobId"], i["code"]) for i in payload["issues"]
                          if i["kind"] == "finding"}
                self.assertEqual(issues, {
                    ("job-b", "agent_mismatch"), ("job-noid", "agent_mismatch"),
                    ("job-mismatch", "agent_mismatch"),
                    ("job-dup", "duplicate_job_id")})
                self.assertEqual(payload["findings"]["available"], 2)
                self.assertEqual(payload["findings"]["unhandled"],
                                 [{"jobId": "job-a", "findingId": "f-1"}])
                requested = [c["input"].get("jobId") for c in self.calls()
                             if c["method"] == "observatory.insights.report"
                             and isinstance(c["input"], dict) and c["input"].get("jobId")]
                self.assertEqual(requested, ["job-a", "job-mismatch"])
                for skipped_id in ("job-b", "job-noid", "job-dup"):
                    self.assertNotIn(skipped_id, requested)
                self.assertEqual([c["method"] for c in self.calls()
                                  if M.METHODS[c["method"]] != "read"], [])

    def test_r2_list_summary_never_infers_generation_time(self):
        scenario = base_scenario()
        rows = scenario["response"]["observatory.insights.list"]["jobs"]
        rows[0].update(updatedAt="2026-12-10T00:00:00Z", completedAt=None)
        rows.append({"id": "job-c", "findings": 1, "resolvedFindings": 0,
                     "reportAvailable": True, "updatedAt": "2026-12-10T00:00:00Z",
                     "completedAt": "2026-11-01T00:00:00Z"})
        rows.append({"id": "job-d", "findings": 1, "resolvedFindings": 0,
                     "reportAvailable": True, "updatedAt": "2026-12-10T00:00:00Z",
                     "findingFeedback": {}})
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("report", "list")
        self.assertEqual(rc, M.RC_OK, out)
        jobs = {j["jobId"]: j for j in json.loads(out)["jobs"]}
        self.assertIsNone(jobs["job-1"]["writtenAt"])
        self.assertEqual(jobs["job-c"]["writtenAt"], "2026-11-01T00:00:00Z")
        self.assertIsNone(jobs["job-d"]["writtenAt"])
        # 完整报告：缺失/非对象反馈映射不能证明无反馈 -> null；空对象映射为既有旧版回退。
        fb_time = "2026-12-10T00:00:00Z"
        self.assertIsNone(M._times({"updatedAt": fb_time, "findingFeedback": []},
                                   "findingFeedback")["writtenAt"])
        self.assertIsNone(M._times({"updatedAt": fb_time, "findingFeedback": None},
                                   "findingFeedback")["writtenAt"])
        self.assertIsNone(M._times({"updatedAt": fb_time}, "findingFeedback")["writtenAt"])
        self.assertEqual(M._times({"updatedAt": fb_time, "findingFeedback": {}},
                                  "findingFeedback")["writtenAt"], fb_time)
        self.assertIsNone(M._times({"updatedAt": fb_time,
                                    "findingFeedback": {"f": {"status": "open"}}},
                                   "findingFeedback")["writtenAt"])

    def test_r3_delta_resolved_count_catches_same_timestamp_reopen_and_false_positive(self):
        import io
        stamp = "2026-12-01T00:00:00Z"
        for change in ("reopen", "false_positive"):
            with self.subTest(change=change):
                scenario = base_scenario()
                response = scenario["response"]
                response["observatory.insights.list"]["jobs"] = [
                    {"id": "job-1", "findings": 2, "resolvedFindings": 2,
                     "reportAvailable": True, "updatedAt": stamp}]
                job = response["observatory.insights.report"]["job"]
                job.update(updatedAt=stamp)
                job["report"] = {"findings": [{"id": "f-1"}, {"id": "f-2"}]}
                job["findingFeedback"] = {"f-1": {"status": "resolved"},
                                          "f-2": {"status": "resolved"}}
                write_scenario(self.sdk, scenario)
                rc, original = self.run_tool("inventory", "--kind", "finding")
                self.assertEqual(rc, 0, original)
                self.assertTrue(json.loads(original)["complete"])
                # 同时间戳、同条目数：resolved 数变化（重开或改 false_positive）必须重读。
                if change == "reopen":
                    job["findingFeedback"]["f-2"] = {"status": "open"}
                else:
                    job["findingFeedback"]["f-2"] = {"status": "false_positive"}
                response["observatory.insights.list"]["jobs"][0]["resolvedFindings"] = 1
                write_scenario(self.sdk, scenario)
                with mock.patch.object(sys, "stdin", io.StringIO(original)):
                    rc, out = self.run_tool("inventory", "--kind", "finding",
                                            "--baseline-stdin", "--stats")
                self.assertEqual(rc, 0, out)
                delta = json.loads(out)
                self.assertEqual(delta["findings"]["skippedUnchanged"], [])
                self.assertEqual(delta["stats"]["rpcCalls"], 2)
                self.assertEqual(delta["findings"]["statusCounts"]["resolved"], 1)
                if change == "reopen":
                    self.assertEqual(delta["findings"]["statusCounts"]["open"], 1)
                    self.assertEqual(delta["findings"]["unhandled"],
                                     [{"jobId": "job-1", "findingId": "f-2"}])
                else:
                    self.assertEqual(delta["findings"]["statusCounts"]["false_positive"], 1)
                    self.assertEqual(delta["findings"]["unhandled"], [])
        # 缺 resolved 证据（旧基线无该字段或清单缺 resolvedFindings）时不跳过。
        scenario = base_scenario()
        response = scenario["response"]
        response["observatory.insights.list"]["jobs"] = [
            {"id": "job-1", "findings": 1, "reportAvailable": True, "updatedAt": stamp}]
        job = response["observatory.insights.report"]["job"]
        job.update(updatedAt=stamp, report={"findings": [{"id": "f-1"}]},
                   findingFeedback={"f-1": {"status": "resolved"}})
        write_scenario(self.sdk, scenario)
        rc, original = self.run_tool("inventory", "--kind", "finding")
        self.assertEqual(rc, 0, original)
        snapshot = json.loads(original)
        snapshot["findings"]["jobs"][0].pop("resolved")
        with mock.patch.object(sys, "stdin", io.StringIO(json.dumps(snapshot))):
            rc, out = self.run_tool("inventory", "--kind", "finding",
                                    "--baseline-stdin", "--stats")
        self.assertEqual(rc, 0, out)
        self.assertEqual(json.loads(out)["findings"]["skippedUnchanged"], [])
        self.assertEqual(json.loads(out)["stats"]["rpcCalls"], 2)

    def test_r4_bad_entry_ids_are_isolated_for_findings_and_suggestions(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.report"]["job"]["report"]["findings"] = [
            {"id": "f-1", "evidence": ["R1"]},
            {"severity": "high"},
            {"id": "  "},
            "raw-entry-marker",
            {"id": "f-2", "evidence": ["R2"]},
            {"id": "f-1"},
            {"id": "f-3", "evidence": ["R3"]}]
        job = scenario["response"]["observatory.insights.suggestions"]["job"]
        job["report"]["actions"] = [
            {"id": "a-1", "evidence": ["R1"], "title": "safe-1"},
            {"broken": True},
            {"id": 7},
            {"id": "a-2", "evidence": ["R2"], "title": "safe-2"},
            {"id": "a-1"},
            {"id": "a-3", "evidence": ["R3"], "title": "safe-3"}]
        job["evidence"] = {
            "R1": {"jobId": "job-1", "findingId": "f-1"},
            "R2": {"jobId": "job-1", "findingId": "f-2"},
            "R3": {"jobId": "job-1", "findingId": "f-3"}}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("plan", "--details")
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertNotIn("raw-entry-marker", out)
        codes = {(i["kind"], i.get("jobId"), i["code"]) for i in payload["issues"]}
        self.assertIn(("finding", "job-1", "report_entry_invalid"), codes)
        self.assertIn(("suggestion", "job-9", "report_entry_invalid"), codes)
        self.assertIn(("finding", "job-1", "duplicate_entry_id"), codes)
        self.assertIn(("suggestion", "job-9", "duplicate_entry_id"), codes)
        self.assertEqual(payload["findings"]["statusCounts"]["open"], 1)
        self.assertEqual(payload["findings"]["statusCounts"]["false_positive"], 1)
        self.assertEqual(payload["findings"]["entries"], 4)
        self.assertEqual(payload["suggestions"]["statusCounts"]["open"], 2)
        self.assertEqual(payload["suggestions"]["entries"], 4)
        self.assertEqual(payload["findings"]["unhandled"],
                         [{"jobId": "job-1", "findingId": "f-3"}])
        sug_actions = payload["suggestions"]["jobs"][0]["actions"]
        by_id = {a["actionId"]: a for a in sug_actions}
        self.assertEqual(sorted(by_id), ["a-2", "a-3"])
        self.assertEqual([r["ref"] for r in by_id["a-2"]["evidenceRefs"]], ["R2"])
        self.assertEqual([r["ref"] for r in by_id["a-3"]["evidenceRefs"]], ["R3"])
        self.assertEqual(by_id["a-2"]["title"], "safe-2")
        self.assertEqual(by_id["a-3"]["title"], "safe-3")
        f_by_id = {f["findingId"]: f for f in payload["findings"]["jobs"][0]["findings"]}
        self.assertEqual(sorted(f_by_id), ["f-2", "f-3"])

    def test_r5_default_suggestion_status_conflict_not_handled_and_others_kept(self):
        scenario = base_scenario()
        data = scenario["response"]["observatory.insights.suggestions"]
        data["history"] = [
            {"id": "job-9", "status": "completed", "actions": 1},
            {"id": "job-10", "status": "completed", "actions": 1}]
        data["job"] = {"id": "job-9", "status": "failed",
                       "report": {"actions": [{"id": "a-1"}]}, "feedback": {}}
        data["jobsById"] = {"job-10": {"id": "job-10", "status": "completed",
                                       "report": {"actions": [{"id": "b-1"}]},
                                       "feedback": {"b-1": {"status": "done"}}}}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("plan")
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertFalse(payload["complete"])
        self.assertIn({"kind": "suggestion", "jobId": "job-9",
                       "code": "suggestion_status_conflict"}, payload["issues"])
        self.assertEqual(payload["suggestions"]["jobs"][0]["jobId"], "job-10")
        self.assertEqual(payload["suggestions"]["unhandled"], [])
        self.assertEqual(payload["suggestions"]["statusCounts"]["done"], 1)
        calls = self.calls()
        self.assertNotIn({"plugin": "agent-observatory",
                          "method": "observatory.insights.suggestions",
                          "input": {"jobId": "job-9"}}, calls)
        self.assertIn({"plugin": "agent-observatory",
                       "method": "observatory.insights.suggestions",
                       "input": {"jobId": "job-10"}}, calls)
        self.assertTrue(all(M.METHODS[c["method"]] == "read" for c in calls))
        # 反向冲突：历史失败、默认报告的 ID 状态为 completed，同样不误办。
        scenario = base_scenario()
        data = scenario["response"]["observatory.insights.suggestions"]
        data["history"] = [
            {"id": "job-9", "status": "failed", "actions": 1},
            {"id": "job-10", "status": "completed", "actions": 1}]
        data["job"] = {"id": "job-9", "status": "completed",
                       "report": {"actions": [{"id": "a-1"}]}, "feedback": {}}
        data["jobsById"] = {"job-10": {"id": "job-10", "status": "completed",
                                       "report": {"actions": [{"id": "b-1"}]},
                                       "feedback": {"b-1": {"status": "done"}}}}
        write_scenario(self.sdk, scenario)
        rc, out = self.run_tool("inventory")
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertIn({"kind": "suggestion", "jobId": "job-9",
                       "code": "suggestion_status_conflict"}, payload["issues"])
        self.assertEqual([j["jobId"] for j in payload["suggestions"]["jobs"]], ["job-10"])

    def test_r6_non_posix_uses_single_rpc_connections_with_identity_and_zero_write(self):
        scenario = base_scenario()
        scenario["response"]["observatory.insights.list"]["jobs"].append(
            {"id": "job-2", "findings": 1, "resolvedFindings": 0, "reportAvailable": True})
        scenario["response"]["observatory.insights.report"]["reportsById"] = {
            "job-1": dict(scenario["response"]["observatory.insights.report"]["job"],
                          id="job-1"),
            "job-2": {"id": "job-2", "report": {"findings": [{"id": "g-1"}]},
                      "findingFeedback": {}}}
        write_scenario(self.sdk, scenario)
        with mock.patch.object(M.os, "name", "nt"):
            rc, out = self.run_tool("inventory", "--stats")
        self.assertEqual(rc, M.RC_OK, out)
        payload = json.loads(out)
        self.assertEqual(payload["stats"]["connections"], payload["stats"]["rpcCalls"])
        self.assertEqual(payload["stats"]["rpcCalls"], 4)
        self.assertEqual(self.scenario()["connections"], 4)
        self.assertTrue(all(M.METHODS[c["method"]] == "read" for c in self.calls()))
        # 非 POSIX 逐次桥仍保留身份门禁与零写。
        write_scenario(self.sdk, base_scenario(serverId="wrong", calls=[]))
        with mock.patch.object(M.os, "name", "nt"):
            rc, out = self.run_tool("inventory", "--stats")
        self.assertEqual(rc, M.RC_IDENTITY, out)
        self.assertEqual(self.calls(), [])


if __name__ == "__main__":
    unittest.main()
