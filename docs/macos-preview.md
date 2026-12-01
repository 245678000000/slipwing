# Slipwing on Apple Silicon (preview)

This separate package adapts Slipwing's workflow runner to macOS using official
Apple Silicon builds of agent-desktop and agent-browser. The existing Windows
build and package name are unchanged. This fork preview is based on the upstream
`v0.3.0` source tag, and uses the official agent-browser release rather than
the Windows bundle’s browser fork. This is a CLI and a local stdio MCP
server, not a macOS GUI application.

**Requirements:** Apple Silicon, arm64 Node.js 22 or later, and Google Chrome
for web workflows. Desktop actions require macOS Accessibility permission.
The preview targets already-open windows that expose usable Accessibility
controls. It does not use screen coordinates, move the physical pointer, or
fall back to keyboard input. The web browser runs headlessly in a fresh,
isolated session per workflow; the preview never attaches to the user's
already-open Chrome or carries its sign-ins over.

## Build an npm package

From the source checkout, fetch the exact upstream release assets and license
notices. The pack script checks the SHA-256 digests of the two release assets
before it extracts or bundles anything. It does not run a postinstall script.

```sh
assets="$(mktemp -d)"
mkdir -p "$assets/licenses"
gh release download v1.4.0 --repo vercel-labs/agent-desktop \
  --pattern agent-desktop-v1.4.0-aarch64-apple-darwin.tar.gz --dir "$assets"
gh release download v0.45.0 --repo vercel-labs/agent-browser \
  --pattern agent-browser-darwin-arm64 --dir "$assets"
curl -fsSL https://raw.githubusercontent.com/vercel-labs/agent-desktop/v1.4.0/LICENSE \
  -o "$assets/licenses/agent-desktop-LICENSE"
curl -fsSL https://raw.githubusercontent.com/vercel-labs/agent-browser/v0.45.0/LICENSE \
  -o "$assets/licenses/agent-browser-LICENSE"
for name in LICENSE-axe-core.txt LICENSE-axe-core-THIRD-PARTY.txt; do
  curl -fsSL "https://raw.githubusercontent.com/vercel-labs/agent-browser/v0.45.0/cli/src/native/a11y/$name" \
    -o "$assets/licenses/$name"
done
node scripts/pack-macos.mjs "$assets" "$PWD/dist/macos"
```

## Install and connect

Install into a dedicated prefix to avoid replacing another global CLI:

```sh
prefix="$HOME/.local/slipwing"
npm install --global --prefix "$prefix" --ignore-scripts \
  "$PWD/dist/macos/slipwing-mac-0.3.0-macos.1.tgz"
"$prefix/bin/slipwing" --version
"$prefix/bin/slipwing" desktop status
"$prefix/bin/slipwing" run --api
```

If desktop actions report that Accessibility permission is missing, run
`slipwing desktop permissions --guide` from the installed prefix and follow
the macOS prompt for the app that launches the tool.

For a stdio MCP client, set the command to the absolute path returned by
`node -p 'process.execPath'` and the arguments to the absolute path of
`lib/node_modules/slipwing-mac/bin/workflow.js` under the installation prefix,
followed by `mcp`. The two advertised tools are `workflow_guide` and
`workflow_run`. For example, with Codex:

```sh
codex mcp add slipwing-mac -- "$(node -p 'process.execPath')" \
  "$prefix/lib/node_modules/slipwing-mac/bin/workflow.js" mcp
```

Try a read-only workflow first:

```sh
printf '%s\n' 'await web.open(args.url); return await web.title();' |
  "$prefix/bin/slipwing" run --args '{"url":"https://example.com"}'
```

For a desktop workflow, use `desktop.windows()` to identify the intended
window, `desktop.read(id)` to find an exposed control, and
`desktop.value(id, label)` to check that a `desktop.fill(id, label, value)`
actually took effect. An unsupported control should be reported, not retried
with real mouse or keyboard input. Persistent browser sessions, visual clicks,
Windows file pickers, detached jobs, and watches are outside this preview.

Use only trusted local workflows. Script execution is not sandboxed; do not
expose stdio MCP over a network or execute scripts from untrusted web pages.

## Verify the preview

```sh
node --test tests/macos-preview.test.js
```

For a real local smoke test, build the AppKit fixture, then start it without
activating it. The monitor reports foreground app/window and pointer samples.
For a stricter check in an undisturbed desktop session, set
`SLIPWING_QA_STRICT_FOCUS=1` and leave the mouse and foreground window alone.

```sh
qa="$(mktemp -d)"
app="$qa/SlipwingFixture.app"
mkdir -p "$app/Contents/MacOS"
cp tests/macos/Info.plist "$app/Contents/Info.plist"
swiftc tests/macos/Fixture.swift -o "$app/Contents/MacOS/SlipwingFixture"
open -g -j "$app" --args "$qa/field.txt" "Slipwing Transfer Fixture"
node tests/macos/e2e.mjs "$prefix/bin/slipwing" \
  "$app/Contents/MacOS/SlipwingFixture" "$qa" "$qa/field.txt" \
  "Slipwing Transfer Fixture"
```

The smoke test runs the installed CLI and its stdio MCP against a loopback
page, writes text to the background AppKit field, and independently verifies
the field value, fresh browser cookies, and lack of foreground activation.
