## CSL Language Tools (Cursor / VS Code)
**NOTE: This is a rudimentary vibe coded MVP... please don't expand too much on this (famous last words). The real version will need to hook directly into the compiler frontend/ast etc...**

This folder contains a VS Code extension + language server that provides:

- **Go to Definition** for `Name :: proc/struct/class/...` declarations
- **Go to Definition** for `import "relative/path"` strings
- **Hover** on symbol names (shows the declaration line)
- **Workspace Symbols** (Ctrl+T style)

### Run it in Cursor/VS Code (dev mode)

1. Open **this** folder: `csl-vscode/` in Cursor/VS Code.
2. In a terminal:

```bash
npm install
npm run compile
```

3. Press **F5** (or Run → Start Debugging). This launches an “Extension Development Host”.
4. In the dev host window, open your game folder (the repo root), then open a `*.csl` file.
5. Try **F12** / “Go to Definition” on a symbol like `Foo` in `Foo :: proc/method(...) { ... }`.

### Packaging & Installing the Extension

To package the extension as a `.vsix` file:

```bash
npm install
npm run package
```

This creates a `csl-language-tools-X.X.X.vsix` file in the project root.

**To install the packaged extension:**

1. **Via Command Palette:** Open Cursor/VS Code, press `Ctrl+Shift+P`, type `Extensions: Install from VSIX...`, and select the `.vsix` file.

2. **Via CLI:**
   ```bash
   code --install-extension csl-language-tools-0.0.2.vsix
   ```

3. **Via Extensions Sidebar:** Click the `...` menu in the Extensions view → `Install from VSIX...`

### Notes / limitations (MVP)

- Indexing is regex-based (fast to build, not a full parser yet).
- If multiple symbols share the same name, "Go to Definition" may return multiple locations.
