# Changelog

## 0.3.1 — 2026-12-02
- tmuse now has its own config file only (`~/.tmuse.conf` or `~/.config/tmuse/tmuse.conf`); it no longer falls back to `~/.tmux.conf`.
- `tmuse init` writes a commented template; `tmuse init --from-tmux [file]` converts a tmux config into a new `~/.tmuse.conf`.

## 0.3.0 — 2026-12-02
- Sessions: background server per session; `tmuse`, `new`, `a`, `ls`, `kill-session`, `kill-server`, and any tmux command from the shell (`tmuse split-window -h`).
- Automatic save and restore of sessions (layout, folders, history, safe programs) after a reboot or crash.
- Shell integration for bash/zsh: ✓/✗ exit-status badges with durations, a per-command menu (copy output, rerun, Ask Claude), prompt jumps in copy mode, and desktop notifications for long commands.
- Clickable URLs, OSC 8 links and `file:line` paths (open in `$EDITOR`); floating popups (`display-popup`); drag a pane onto a window tab; command palette; search across all panes.
- Kitty keyboard protocol passthrough; sixel and iTerm2 inline images; cell-size and DA replies.
- Project layout files (`tmuse up`, `save-layout`), tmuxinator-style.
- Ask Claude about a command's output (Claude Code CLI or Anthropic API).
- Linux support (clipboard via wl-copy/xclip/xsel, xdg-open, notify-send, /proc).

## 0.2.0
- tmux-compatible config: `set`/`setw`, `bind`/`unbind` with `-n -r -T`, `\;`, `{ }`, tmux default bindings, vi/emacs copy-mode tables, command prompt, layouts, Dracula theme.

## 0.1.0
- First version: tabs, split panes, mouse-driven focus, resize, menus and selection.
