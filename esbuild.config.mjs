import esbuild from "esbuild";

await esbuild.build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian"],
  format: "cjs",
  target: "es2022",
  outfile: "main.js",
  logLevel: "info",
  banner: { js: "/* Monomind Sync for Notion. Copyright (C) 2026 Monomind. GPL-3.0 with a section 7(b) attribution term; see NOTICE. */" }
});
