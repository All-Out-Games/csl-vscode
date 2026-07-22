# Privacy

CSL Language Tools does not include analytics or telemetry and does not send source code to All
Out Games.

For language analysis, the extension:

- reads `.csl` files in the active workspace;
- copies them to an operating-system temporary directory;
- overlays the contents of open editor buffers;
- launches the locally installed or user-selected `AllOutClient.exe`; and
- deletes temporary project mirrors when the language server shuts down.

The AO debugger connects only to the debug-server URL configured by the user. Its default is
`http://localhost:3334`.

Visual Studio Code, Cursor, the Visual Studio Marketplace, and GitHub may process data according
to their own privacy policies. The All Out privacy policy is available at
[allout.game/privacy-policy](https://allout.game/privacy-policy).
