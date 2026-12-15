"""Paseo 观测台窄入口：离线、合成夹具；opt-in case，不进 full。

覆盖：子进程环境不继承秘密、dry-run 零写、写后回读成功与失败、loopback 与
CLI 版本门禁、同状态幂等；inventory 全量清点、缺报告/超时定位与零写。
"""
import importlib.util
import json
import os
import pathlib
import shutil
import tempfile
import unittest

TOOL = pathlib.Path(__file__).resolve().parents[1] / "tools" / "paseo-observatory.py"
spec = importlib.util.spec_from_file_location("paseo_observatory", TOOL)
M = importlib.util.module_from_spec(spec)
spec.loader.exec_module(M)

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
            "actions": 1, "openActions": 1})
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
            {"ref": "R6", "jobId": "job-6", "findingId": "f-6"}])
        for ref in action["evidenceRefs"]:
            self.assertEqual(set(ref), {"ref", "jobId", "findingId"})
            self.assertLessEqual(len(ref["jobId"]), M.JOB_ID_MAX)
            self.assertTrue(ref["findingId"] is None or len(ref["findingId"]) <= M.ENTRY_ID_MAX)
        self.assertTrue(all(len(step) <= M.DETAIL_STEP_MAX for step in action["steps"]))
        self.assertEqual(set(action), {
            "actionId", "status", "scope", "impact", "effort", "title", "why",
            "steps", "evidenceRefs"})
        for marker in ("raw-instruction-marker", "raw-task-marker", "raw-field-marker",
                       "raw-error-marker", "raw-unknown-marker", "raw-job-error-marker",
                       "raw-stage-marker", "raw-evidence-object", "raw-evidence-title",
                       "raw-agent-marker", "raw-agent-title", "raw-project", "job-bad",
                       "f-bad", "R7", "bad ref with spaces"):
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
        self.assertEqual(finding["evidenceRefs"], ["R1#f1", "R2", "R3", "R4", "R5", "R6"])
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
        methods = [c["method"] for c in self.calls()]
        self.assertEqual(methods.count("observatory.insights.feedback"), 1)

    def test_verify_fails_when_readback_not_applied(self):
        write_scenario(self.sdk, base_scenario(writeOutcome="ignore"))
        rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "resolved")
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertFalse(payload["verified"])
        self.assertFalse(payload["ok"])
        # 回执不明只回读，不重写
        methods = [c["method"] for c in self.calls()]
        self.assertEqual(methods.count("observatory.insights.feedback"), 1)

    def test_write_throw_still_reads_back_without_rewrite(self):
        write_scenario(self.sdk, base_scenario(writeOutcome="throw"))
        rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "false_positive")
        self.assertEqual(rc, M.RC_VERIFY, out)
        payload = json.loads(out)
        self.assertEqual(payload["writeState"], "unclear")
        methods = [c["method"] for c in self.calls()]
        self.assertEqual(methods.count("observatory.insights.feedback"), 1)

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
        rc, out = self.run_tool("finding", "close", "--job-id", "job-1",
                                "--finding-id", "f-1", "--status", "resolved")
        self.assertEqual(rc, M.RC_OK, out)
        self.assertTrue(json.loads(out)["verified"])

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
        original = M.run_bridge
        seen = []

        def spy(cli, target, server_id, calls, allow, timeout, node=None):
            seen.append(timeout)
            return original(cli, target, server_id, calls, allow, timeout, node)

        M.run_bridge = spy
        import contextlib
        import io
        out = io.StringIO()
        try:
            with contextlib.redirect_stdout(out):
                rc = M.main(["--paseo-cli", self.cli, "--target", "127.0.0.1:6767",
                             "--server-id", "srv-synthetic", "--timeout", "7",
                             "inventory", "--batch-timeout", "60"])
        finally:
            M.run_bridge = original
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


if __name__ == "__main__":
    unittest.main()
