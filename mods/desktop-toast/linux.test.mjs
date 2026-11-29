import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { linuxLauncher, linuxScript } from "./linux.mjs";

test("Linux toast runs guarded commands only on Open and keeps untrusted characters as argv", () => {
  const root = mkdtempSync(join(tmpdir(), "herdr-toast-"));
  try {
    const bins = { notifier: join(root, "fake notify"), herdr: join(root, "fake herdr") };
    writeFileSync(bins.notifier, '#!/bin/sh\nprintf "%s\\n" "$@" > "$PR_TOAST_ARGS"\nprintf "%s\\n" "$PR_TOAST_RESULT"\n', { mode: 0o700 });
    writeFileSync(bins.herdr, '#!/bin/sh\nprintf "%s\\n" "$@" >> "$PR_TOAST_CALLS"\n', { mode: 0o700 });
    const title = "-x '$(false)' `false`";
    const body = "A review says \"fix it\"; exit 42";
    const steps = [{ name: "space.select", args: { id: "machine.box/repo's folder" } }, { name: "agents-servers.pr-machine.box%2Frepo" }];
    const script = linuxScript(bins, { title, body, level: "warning" }, steps);
    const args = join(root, "args"), calls = join(root, "calls");
    const run = (action) => execFileSync("sh", ["-c", script], { env: { ...process.env, PR_TOAST_ARGS: args, PR_TOAST_RESULT: action, PR_TOAST_CALLS: calls } });
    for (const ignored of ["", "dismissed", "default-other"]) run(ignored);
    assert.throws(() => readFileSync(calls), { code: "ENOENT" });
    run("default");
    assert.deepEqual(readFileSync(args, "utf8").trimEnd().split("\n"), ["--app-name=Herdr", "--urgency=normal", "--action=default=Open", "--wait", "--", title, body]);
    assert.deepEqual(readFileSync(calls, "utf8").trimEnd().split("\n"), ["do", "space.select", JSON.stringify(steps[0].args), "do", steps[1].name, "{}"]);
    assert.match(linuxLauncher(script), /setsid sh -c /);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
