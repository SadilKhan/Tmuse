# weave

A tmux-style terminal multiplexer built around the mouse. It has tabs and split panes, and you can click or drag nearly everything.

```bash
npm install
npm link            # puts `weave` on your PATH
weave               # or: weave htop   /   weave --prefix C-a
```

## Mouse

| Gesture | Action |
|---|---|
| Click a pane | focus it |
| Drag in a pane | select text, copied to clipboard on release |
| Double / triple click | select word / line |
| Middle click | paste |
| Right click pane / tab | context menu (copy, paste, split, zoom, swap, move to tab, close…) |
| Wheel | scroll history (scrollbar is draggable); over the tab bar it switches tabs |
| Drag a `│` divider or a lower pane's header | resize |
| Drag a header sideways onto another pane | swap the two panes |
| Double-click a header | zoom / unzoom |
| Header buttons `⤢ │ ─ ✕` | zoom, split right, split down, close |
| Tabs | click to switch, drag to reorder, double-click to rename, middle-click or `✕` to close, `+` for new |
| Shift / Alt + mouse | bypass apps that capture the mouse (vim, htop) so weave can select |

Apps that turn on mouse reporting (vim, htop, less --mouse…) get clicks, drags and wheel events forwarded to them with pane-relative coordinates.

## Keys (prefix `Ctrl-b`)

`c` new tab · `&` close tab · `n`/`p`/`1-9` switch tab · `%` `|` split right · `"` `-` split down ·
arrows / `o` move focus · `z` zoom · `x` close pane · `{` `}` swap · `!` move pane to a new tab ·
`,` rename tab · `?` help · `Q` quit · prefix twice sends a literal prefix.

## Notes

- Built on `node-pty` and `@xterm/headless` (the VS Code terminal emulator), so 256-color/truecolor, wide characters, the alternate screen and cursor shapes all work.
- New panes and tabs open in the focused pane's working directory.
- No detach/attach yet: weave runs as a single process, and closing the terminal closes your panes.
- `npm test` drives a real weave instance through a PTY using keyboard and SGR mouse input.
