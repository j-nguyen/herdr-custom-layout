// Native modules must resolve inside one mod folder. Stage local, unmodified source files for the fixture.
import { spawnSync } from "node:child_process";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fixture = new URL("./", import.meta.url);
const source = new URL("../", fixture);
const dir = await mkdtemp(join(tmpdir(), "herdr-tracker-fixture-"));
try {
  const names = (await readdir(source)).filter(name => name.endsWith(".mjs") && !name.endsWith(".test.mjs"));
  await Promise.all([
    ...names.map(name => copyFile(new URL(name, source), join(dir, name))),
    ...["main.js", "mod.json"].map(name => copyFile(new URL(name, fixture), join(dir, name))),
  ]);
  const checked = spawnSync("herdr-app", ["check", dir], { stdio: "inherit" });
  if (checked.error) throw checked.error;
  process.exitCode = checked.status ?? 1;
} finally {
  await rm(dir, { recursive: true });
}
