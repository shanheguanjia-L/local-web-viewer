import { readFileSync } from "node:fs";
import esbuild from "esbuild";
import { builtinModules as builtins } from "node:module";

await esbuild.build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian", "electron", ...builtins],
  format: "cjs",
  target: "es2020",
  platform: "browser",
  outfile: "main.js",
  banner: { js: "/*!\n" + readFileSync("LICENSE", "utf8").trim() + "\n*/" },
  logLevel: "info",
  sourcemap: false,
});
