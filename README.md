# tmuse

A tmux-compatible terminal multiplexer that adds full mouse control. It reads your existing `~/.tmux.conf`, so your prefix, bindings and options carry over, and nearly everything can also be clicked or dragged.

```bash
npm install && npm link
tmuse                 # uses ~/.tmuse.conf, else ~/.tmux.conf
tmuse --check         # show how each line of your config was interpreted
tmuse -f other.conf   # explicit config;  tmuse -n  ignores config
```

## Coming from tmux

- **Config syntax:** `set`/`setw` (`-g -a -u -q -o`), `bind`/`unbind` (`-n`, `-r`, `-T table`), `\;` chains, `{ }` blocks, `if-shell`, `source-file`, quotes and `$VARS`.
- **Options that take effect:** `prefix`, `prefix2`, `mouse`, `base-index`, `pane-base-index`, `mode-keys`, `status`, `status-position`, `history-limit`, `default-shell`, `default-command`, `repeat-time`, `display-time`, `set-titles`, `allow-rename`, `remain-on-exit`, `synchronize-panes`, `word-separators`, `status-style`/`status-bg`/`status-fg`, `pane-active-border-style`, `window-status-current-style`, `mode-style`.
- **Other options:** cosmetic ones like `status-right` are accepted and reported by `--check`.
- **Default bindings:** tmux's defaults, including `c n p l 0-9 , $ & % " x z o ; { } ! [ ] ? : w s q Space E`, the `M-1..5` layouts, `C-o`, arrow keys with `-r` repeat, and `C-`/`M-`arrow resizing.
- **Copy mode:** the `copy-mode-vi` and `copy-mode` key tables, so `bind -T copy-mode-vi v send -X begin-selection` works. Supported actions are cursor and word motions, pages, counts (`5j`), `v`/`V`/`C-v` selection, `y`/`Enter` to copy, `/ ? n N` search, `copy-pipe`, and others.
- **Commands:** most tmux commands work from bindings and from the `prefix :` prompt: new-window, split-window (`-h -v -b -l -p -c '#{pane_current_path}'`), select-/resize-/swap-/break-pane, rotate-window, select-layout, kill-*, rename-*, choose-tree, display-panes, display-message, send-keys, send-prefix, paste-buffer, list-keys, show-options, respawn-pane, run-shell, and more.
- **Plugins:** `dracula/tmux` turns on a built-in Dracula theme. tpm, tmux-sensible and tmux-yank aren't needed. Other plugins are ignored.
- **Lenient parsing:** run-on lines such as `bind | split-window -h bind - split-window -v` are split into separate commands. Real tmux rejects the whole file when it sees one. `--check` lists every such line.
- **Not supported yet:** detach/attach (tmuse runs as one process) and join-pane.

## Mouse

| Gesture | Action |
|---|---|
| Click a pane | focus it |
| Drag in a pane | select text, copied to clipboard on release |
| Double / triple click | select word / line |
| Middle click | paste |
| Right click pane / window tab | context menu, showing *your* key binding for each action |
| Wheel | scroll history (scrollbar is draggable); over the window list it switches windows |
| Drag a `│` divider or a lower pane's header | resize |
| Drag a header sideways onto another pane | swap panes |
| Double-click a header | zoom / unzoom |
| Header buttons `⤢ │ ─ ✕` | zoom, split right, split down, close |
| Window tabs | click, drag to reorder, double-click to rename, middle-click or `✕` to close, `+` for new |
| `prefix ?` list | click any binding to run it; wheel to scroll |
| Session name (bottom left) | window/pane chooser |
| In copy mode | click moves the cursor; drag selects, copies and leaves copy mode |
| Shift / Alt + mouse | bypass apps that capture the mouse (vim, htop) |

## Tests

`npm test` runs tmuse in a PTY with `test/fixtures/user-tmux.conf` and drives it with real keys and SGR mouse events.
