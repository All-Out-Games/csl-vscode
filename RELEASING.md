# Release procedure

## Prerequisites

1. Create or select the Visual Studio Marketplace publisher with ID `AllOut`.
2. Add the publishing account to that publisher.
3. Create an Azure DevOps Personal Access Token scoped to **All accessible organizations** with
   **Marketplace → Manage** permission.
4. Store it as the GitHub Actions secret `VSCE_PAT`, or run `npx vsce login AllOut`
   locally.

## Validate

```powershell
npm ci
npm audit
npm run validate:release
$env:CSL_COMPILER_PATH = "C:\allout-working-dir\build_client\Debug\AllOutClient.exe"
npm test
npm run package
npm run test:claude-plugin
```

Install the generated universal VSIX into clean Windows and macOS editor profiles and test one
real game in both Visual Studio Code and Cursor before publishing. On macOS, verify automatic
discovery from `/Applications/AllOutEditor.app` and explicit selection of the app bundle.

## Publish

The **Release** GitHub workflow always builds and retains a universal VSIX artifact. CI validates
the extension on both Windows and macOS. Run the release manually with
`publish_marketplace` left off for final review. Run it again with publishing enabled only after
the artifact and Marketplace listing have been approved.

For a local release:

```powershell
$env:VSCE_PAT = "<Marketplace Manage token>"
npm run publish:vsce
```

Every Marketplace update must use a new semantic version. Never remove a published extension
unless its permanent Marketplace identity should be abandoned; unpublish it instead.

## Cursor / Open VSX

The Microsoft Marketplace listing keeps the permanent identity `AllOut.csl-language-tools`.
Open VSX rejected `AllOut` because it resembles an existing namespace, so the Cursor listing uses
the distinct namespace `AllOutGames`. Build that manifest variant without changing the source
manifest:

```powershell
npm run package:open-vsx
npx ovsx create-namespace AllOutGames -p $env:OVSX_PAT # first release only
$version = (Get-Content .\package.json -Raw | ConvertFrom-Json).version
npx ovsx publish ".\csl-language-tools-open-vsx-universal-$version.vsix" -p $env:OVSX_PAT
```

Both packages contain the same universal runtime; only the registry publisher identity differs.

## Claude Code plugin

The Claude plugin version, marketplace version, and Visual Studio extension version are kept in
lockstep. `npm run build:claude-plugin` copies the production `dist/server.js` bundle and repository
license into `claude-plugin`; commit both generated files with each release.

Validate the plugin with Claude Code's strict validator and the deployed-client smoke test:

```powershell
npm run test:claude-plugin
```

After the repository is accessible to its intended users, it acts as a Claude Code marketplace:

```powershell
claude plugin marketplace add All-Out-Games/csl-vscode
claude plugin install csl-lsp@all-out-games
```

The repository may remain private for internal distribution, but each installer must have GitHub
credentials that can clone it. Public distribution requires completing the repository privacy and
licensing review before changing its visibility.
