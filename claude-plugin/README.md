# CSL LSP for Claude Code

Compiler-backed CSL diagnostics and code intelligence for Claude Code. This plugin runs the same
language-server bundle as the CSL Language Tools extension for Visual Studio Code and Cursor.

## Requirements

- Windows x64 or macOS
- Node.js 20 or newer on `PATH`
- An analysis-enabled All Out client

On Windows, the language server selects the newest installed client under `%APPDATA%\AllOut`. On
macOS, it selects the newest launcher-managed build under
`~/Library/Application Support/AllOut` or a compatible app in `/Applications` or
`~/Applications`, including editor bundles with a nested client. To use a development build
instead, set `CSL_COMPILER_PATH` before starting Claude Code:

```powershell
$env:CSL_COMPILER_PATH = "C:\allout-working-dir\build_client\Debug\AllOutClient.exe"
claude
```

```zsh
export CSL_COMPILER_PATH="$HOME/Applications/AllOutEditor.app"
claude
```

## Local installation

From the repository root:

```powershell
npm ci
npm run build:claude-plugin
claude --plugin-dir .\claude-plugin
```

Use `/reload-plugins` in a running Claude Code session after rebuilding the plugin.

## Marketplace installation

Once this repository is accessible to the user:

```powershell
claude plugin marketplace add All-Out-Games/csl-vscode
claude plugin install csl-lsp@all-out-games
```

Private GitHub repositories work when the local Git/GitHub credentials can clone them. A public
repository removes that authentication requirement.

## What Claude receives

Claude Code can use compiler diagnostics, definitions, references, hover information, document and
workspace symbols, completions, signatures, rename, and semantic tokens exposed by the CSL language
server. Analysis runs locally against a temporary mirror so unsaved changes do not modify the game
project.

This plugin does not include the Visual Studio Code debugger or timeline UI.
