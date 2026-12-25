import { createRequire } from "node:module";
import esbuild from "esbuild";

const require = createRequire(import.meta.url);

/** Bundles a source file with a stand-in for the Obsidian API. */
export async function load(entry, obsidian = {}) {
  const built = await esbuild.build({ entryPoints: [entry], bundle: true, format: "cjs", platform: "neutral", external: ["obsidian"], write: false });
  const module = { exports: {} };
  new Function("module", "exports", "require", built.outputFiles[0].text)(module, module.exports, (name) => name === "obsidian" ? obsidian : require(name));
  return module.exports;
}
