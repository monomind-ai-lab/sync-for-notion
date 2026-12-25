// Monomind Sync for Notion. Copyright (C) 2026 Monomind. Additional terms under GPL section 7(b) are in NOTICE.
// SPDX-License-Identifier: GPL-3.0-only
// Code block languages. Notion guesses a language when it doesn't know the one it is given.

/** Names Notion accepts, grouped so that different spellings of one language compare as equal. The first is used in Obsidian. */
const GROUPS = `cpp c++|csharp cs c#|objectivec objective-c objc m|fsharp fs f#|vb vbnet visual-basic vb.net|dockerfile docker|javascript js jsx mjs cjs dataviewjs
typescript ts tsx|python py|ruby rb|rust rs|kotlin kt|yaml yml|markdown md|latex tex|makefile make mk|powershell ps1|haskell hs|asm assembly nasm|wasm webassembly
protobuf proto|bash sh shell zsh console fish|graphql gql|perl pl|elixir ex exs|coffeescript coffee|ocaml ml mli|erlang erl|go golang|hcl terraform tf|json jsonc json5
html vue svelte|xml markup svg|mermaid|c|java|css|scss|sass|less|sql|php|r|swift|scala|dart|lua|matlab|diff|toml|groovy|julia|clojure|elm|abap|arduino|basic|bnf|ebnf
dhall|flow|fortran|gherkin|glsl|idris|lisp|livescript|mathematica|nix|pascal|prolog|purescript|racket|reason|scheme|smalltalk|solidity|verilog|vhdl|agda|coq|abc`
  .split(/[|\n]/).map((group) => group.split(" "));

/** What Notion is sent where it doesn't know the name Obsidian uses. */
const SENT: Record<string, string> = {
  cpp: "c++", csharp: "cs", dataviewjs: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript", tsx: "typescript", zsh: "bash", console: "bash", fish: "bash",
  golang: "go", terraform: "hcl", tf: "hcl", vue: "html", svelte: "html", jsonc: "json", json5: "json", markup: "html", svg: "xml", make: "makefile", nasm: "assembly"
};

const groupOf = (language: string): string[] | undefined => GROUPS.find((group) => group.includes(language.toLowerCase()));

/** One name for every spelling of a language, or nothing for a language Notion doesn't have. */
export const sameLanguage = (language: string): string => groupOf(language)?.[0] ?? "";

export function languageForNotion(language: string): string {
  const name = language.toLowerCase();
  return groupOf(name) ? SENT[name] ?? name : "txt";
}

/** Uses the name that Obsidian highlights. */
export const languageForObsidian = (language: string): string => sameLanguage(language) || (/^(?:txt|text|plain(?:text)?)$/i.test(language) ? "" : language);
