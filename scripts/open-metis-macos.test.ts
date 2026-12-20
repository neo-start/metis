import { spawnProcessSync } from "@synara/shared/processRuntime";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it.skipIf(process.platform !== "darwin")(
  "Finder prepares the saved workspace before opening the bundle and stops on errors",
  () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "Metis Finder ")));
    try {
      const bin = join(root, "scripts");
      const script = join(bin, "open-metis-macos.sh");
      const desktop = join(root, "apps/desktop");
      const bundle = join(desktop, ".electron-runtime/Metis.app");
      const home = join(root, "saved home");
      for (const dir of [bin, bundle, join(desktop, "dist-electron"), home]) {
        mkdirSync(dir, { recursive: true });
      }
      copyFileSync(join(import.meta.dirname, "open-metis-macos.sh"), script);
      writeFileSync(join(desktop, "dist-electron/main.js"), "// fixture");
      symlinkSync(process.execPath, join(bin, "node"));
      writeFileSync(join(bin, "bun"), '#!/bin/sh\necho "$METIS_HOME $*"\nexit "$RESULT"\n', {
        mode: 0o700,
      });
      writeFileSync(join(bin, "open"), '#!/bin/sh\necho "open $1"\n', { mode: 0o700 });
      const run = (result: number) =>
        spawnProcessSync("/bin/sh", [script], {
          cwd: "/",
          env: { PATH: `${bin}:/usr/bin:/bin`, METIS_HOME: "/wrong", RESULT: String(result) },
          encoding: "utf8",
        });
      const configure = (value: string) =>
        writeFileSync(
          `${bundle}.launch.json`,
          JSON.stringify({ SYNARA_HOME: value, METIS_REQUIRE_SHARED_SERVICE: "1" }),
        );
      configure(home);
      const prepare = `${home} scripts/workbench-remote.ts --local --background\n`;
      expect(run(0)).toMatchObject({ status: 0, stdout: `${prepare}open ${bundle}\n` });
      expect(run(7)).toMatchObject({ status: 7, stdout: prepare });
      configure(join(root, "missing"));
      expect(run(0)).toMatchObject({ status: 1, stdout: "" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
