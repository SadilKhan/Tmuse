<p align="center">
  <img src="docs/logo.svg" width="128" height="128" alt="tmuse logo">
</p>

<h1 align="center">tmuse</h1>

<p align="center">
  <b>A tmux-compatible terminal multiplexer you can drive with the mouse.</b><br>
  It has its own config, <code>~/.tmuse.conf</code>, written in tmux's syntax, and detach and reattach, splits, copy mode and key tables behave like tmux.<br>
  On top of that: clickable panes and tabs, exit-status badges, clickable links, popups, a command palette, inline images and an "Ask Claude" button.
</p>

<p align="center">
  <a href="https://github.com/SadilKhan/Tmuse/actions/workflows/ci.yml"><img src="https://github.com/SadilKhan/Tmuse/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-informational" alt="macOS | Linux">
  <img src="https://img.shields.io/badge/node-%E2%89%A518-brightgreen" alt="Node 18+">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT"></a>
</p>

<p align="center">
  <img src="docs/screenshot.svg" alt="tmuse with three panes: exit-status badges, a running-command timer and a hovered link">
</p>

---

## Contents

- [Why tmuse](#why-tmuse)
- [Install](#install)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [Mouse](#mouse)
- [Sessions: detach, reattach, restore](#sessions-detach-reattach-restore)
- [Shell integration](#shell-integration)
- [Links, popups, palette, search](#links-popups-palette-search)
- [Modern terminal support](#modern-terminal-support)
- [Project layouts](#project-layouts)
- [Ask Claude](#ask-claude)
- [Key bindings](#key-bindings)
- [Options](#options)
- [Troubleshooting](#troubleshooting)
- [Development](#development)

## Why tmuse

tmux is great, but you have to remember everything. tmuse keeps tmux's model (sessions, windows, panes, a prefix key, the same config *syntax*), and adds the things you'd expect from a modern UI. It's a separate program with its own config file; it never reads or changes your tmux setup.

| | tmux | tmuse |
|---|:-:|:-:|
| tmux config syntax (`set`, `bind`, `unbind`, `-n`, `-r`, `-T`, `\;`, `{ }`) | ✅ | ✅ (in `~/.tmuse.conf`) |
| Detach / attach / `ls` / run commands from outside | ✅ | ✅ |
| Click, drag-resize, wheel scroll | basic | ✅ |
| Buttons on every pane header (zoom, split, close) | | ✅ |
| Window tabs you can drag, rename and close | | ✅ |
| Drag a pane onto another pane to swap, or onto a tab to move it | | ✅ |
| Right-click menus that show *your* key binding for every action | | ✅ |
| ✓/✗ badge with exit status and duration on every command | | ✅ |
| Copy a command's output with one click; jump between prompts | | ✅ |
| Notification when a long command finishes somewhere you're not looking | | ✅ |
| Clickable URLs and `file.py:42`, which open in your `$EDITOR` | | ✅ |
| Command palette, search across all panes | | ✅ |
| Save and restore sessions after a reboot (like tmux-resurrect, built in) | plugin | ✅ |
| Kitty keyboard protocol (Shift+Enter, Ctrl+Enter reach your apps) | partial | ✅ |
| Inline images (sixel, iTerm2) | sixel only | ✅ |
| Dracula theme when your config uses `dracula/tmux` | plugin | ✅ |

<p align="center"><img src="docs/screenshot-menu.svg" width="49%" alt="right-click menu"> <img src="docs/screenshot-palette.svg" width="49%" alt="command palette"></p>

## Install

Requirements: **Node.js 18+** on **macOS** or **Linux**. On Linux you also need a C/C++ toolchain, because the PTY library (`node-pty`) compiles there.

```bash
# Linux only: build tools for node-pty
sudo apt install -y build-essential python3        # Debian/Ubuntu
# sudo dnf install -y gcc-c++ make python3         # Fedora
```

Install from GitHub:

```bash
git clone https://github.com/SadilKhan/Tmuse.git
cd Tmuse
npm install
npm link            # puts `tmuse` on your PATH
tmuse --version
```

Or in one step, without cloning:

```bash
npm install -g github:SadilKhan/Tmuse
```

> **npm 11 tip:** if `npm install` warns about install scripts "not yet covered by allowScripts", run `npm rebuild node-pty` once. On macOS tmuse fixes the prebuilt binary's permissions itself.

To uninstall, run `npm unlink -g tmuse` (or `npm uninstall -g tmuse`).

## Quick start

```bash
tmuse init            # optional: create ~/.tmuse.conf from a commented template
tmuse                 # attach to session "main", creating (or restoring) it if needed
```

| Do this | With the mouse | With keys (default prefix `C-b`) |
|---|---|---|
| Split | header `│` / `─` buttons, or the `│ Split` / `─ Split` buttons in the bottom bar | `prefix %` / `prefix "` |
| Focus a pane | click it | `prefix ←↑→↓` |
| Resize | drag a `│` divider, or a lower pane's header | `prefix C-←↑→↓` |
| New window | `+` in the tab bar | `prefix c` |
| Zoom | double-click the pane header | `prefix z` |
| Copy text | drag to select; it's copied when you let go | `prefix [`, then select and `y` |
| Everything else | right-click, or `⌕ Palette` | `prefix /` (palette), `prefix ?` (all keys) |
| Detach | | `prefix d` |

```bash
tmuse ls                        # list sessions (running and saved)
tmuse a -t main                 # reattach
tmuse new -s work -c ~/code     # another session
tmuse split-window -h 'htop'    # any tmux command, sent to the current/most recent session
tmuse kill-session -t work
tmuse --check                   # show how your config is interpreted, line by line
```

## Configuration

tmuse has its **own** config file, separate from tmux:

- **Location:** `~/.tmuse.conf`, or `~/.config/tmuse/tmuse.conf`, or `-f file`.
- **Getting started:** `tmuse init` writes a commented template. `tmuse --check` shows how each line is read.
- **Reloading:** `prefix :` then `source-file ~/.tmuse.conf`, or bind it to a key as the template does with `r`.
- **Without a config file:** tmuse starts with tmux's defaults (prefix `C-b`).

It uses tmux's syntax, so anything you know from tmux works:

- **Config syntax:** `set`/`setw` (`-g -a -u -q -o`), `bind`/`unbind` (`-n`, `-r`, `-T table`), `\;` chains, `{ … }` blocks, `if-shell`, `source-file`, quotes, `$VARS`, `~`.
- **Default bindings:** tmux's whole default table, including `c n p l 0-9 , $ & % " x z o ; { } ! [ ] ? : w s q Space E`, the `M-1…5` layouts, `C-o`, arrows with `-r`, and `C-`/`M-` arrow resizing.
- **Copy mode:** the `copy-mode-vi` and `copy-mode` key tables, so lines like `bind -T copy-mode-vi v send -X begin-selection` work. Supported actions are motions, counts (`5j`), `v`/`V`/`C-v` selection, `y`, `/ ? n N` search, `copy-pipe`, and `previous-prompt`/`next-prompt`.
- **Commands:** most tmux commands work from bindings, from `prefix :` and from the command line: `new-window`, `split-window -h/-v/-b/-l/-p/-c '#{pane_current_path}'`, `select-/resize-/swap-/break-/join-/move-pane`, `rotate-window`, `select-layout`, `kill-*`, `rename-*`, `choose-tree`, `display-panes`, `display-message -p`, `display-popup`, `send-keys`, `capture-pane`, `list-*`, `show-options`, `respawn-pane`, `run-shell`, `set-environment`, and more.

A small example:

```tmux
# ~/.tmuse.conf
set -g prefix C-a
unbind C-b
bind C-a send-prefix
set -g base-index 1
setw -g mode-keys vi
bind | split-window -h
bind - split-window -v
bind -n M-Left select-pane -L
bind -n M-Right select-pane -R
bind r source-file ~/.tmuse.conf \; display "Config reloaded!"
set -g @theme dracula
```

### Starting from an existing tmux config

`tmuse init --from-tmux` (optionally with a path; the default is `~/.tmux.conf`) **copies** a tmux config into a new `~/.tmuse.conf`. Your tmux config isn't changed, and tmuse doesn't read it afterwards. The conversion:

- keeps comments;
- splits run-on lines such as `bind | split-window -h bind - split-window -v` (real tmux rejects the whole file when it hits one);
- points `source-file ~/.tmux.conf` at `~/.tmuse.conf`;
- turns `@plugin 'dracula/tmux'` into `set -g @theme dracula`;
- comments out tpm and other tmux plugins. tmuse already does what tmux-sensible, tmux-yank and tmux-resurrect do.

## Mouse

| Gesture | Action |
|---|---|
| Click a pane | focus it |
| Drag in a pane | select text; it's copied to the clipboard when you let go |
| Double / triple click | select a word / a line |
| Middle click | paste |
| Right click | context menu (on a tab: window menu; on a link: open or copy it) |
| Wheel | scroll history; the scrollbar is draggable. Over the tab bar, the wheel switches windows |
| Drag a `│` divider or a lower pane's header | resize |
| Drag a header sideways onto another pane | swap the two panes |
| Drag a header onto a window tab, or onto `+` | move the pane to that window, or to a new one |
| Double-click a header | zoom / unzoom |
| Header buttons `⤢ │ ─ ✕` | zoom, split right, split down, close |
| Tabs | click, drag to reorder, double-click to rename, middle-click or `✕` to close |
| `prefix ?` list | click any binding to run it |
| Ctrl-click a link or `path:line` | open it |
| Shift/Alt + mouse | bypass apps that capture the mouse (vim, htop) so tmuse can select |

## Sessions: detach, reattach, restore

Each session runs in a background server, so closing the terminal or losing SSH doesn't kill your panes. Detach with `prefix d` and come back with `tmuse a`.

tmuse also **saves every session automatically**: the layout, each pane's working directory, the last 2,000 lines of each pane's history, and safe programs (`vim`, `nvim`, `less`, `htop`, `man`, `tail`, `ssh` and others). It saves every 15 seconds and whenever you detach. After a reboot, crash or logout, `tmuse` (or `tmuse restore <name>`) brings everything back. `prefix C-s` saves right away. Quitting on purpose (`prefix Q` or `kill-session`) deletes the saved copy.

## Shell integration

bash and zsh panes get prompt marks automatically (fish has them built in). They're added through a small rc file that loads your own config first. With them you get:

- **Badges** on each prompt line: `✓ 0.4s`, `✗ 2 · 12s`, or `⋯ 3s` while a command is running. Click a badge to **copy that command's output**, copy the command, rerun it, select its output, or ask Claude about it.
- **Copy mode `{` / `}`** to jump between prompts.
- **Desktop notifications** when a command that took more than 10 s finishes while you're looking elsewhere (another window or pane, or another app). They're sent through iTerm2/WezTerm/kitty, `osascript` on macOS, or `notify-send` on Linux.
- **Exact working directories** for new panes and for session restore.

Turn it off with `set -g @shell-integration off`.

## Links, popups, palette, search

- **Links.** URLs, OSC 8 hyperlinks and file paths like `src/app.ts:42:7` are underlined when you hover them. **Ctrl-click** opens URLs in your browser (`open` on macOS, `xdg-open` on Linux). File paths open in `$VISUAL`/`$EDITOR` at the right line, in a popup; VS Code, Cursor, Zed and Sublime open in their own window.
- **Popups:** `prefix P` or `display-popup [-E] [-w 80%] [-h 60%] [cmd]` opens a floating terminal. Drag its title bar to move it, drag the `◢` corner to resize, and use `⤢` to maximise.
- **Command palette:** `prefix /` fuzzy-finds commands, key bindings, windows, panes and recent folders.
- **Search all panes:** `prefix F` lists every match across every window. Click a match to jump there in copy mode, with the matches highlighted.

## Modern terminal support

- **Kitty keyboard protocol:** when an app turns it on (Neovim, Helix, Claude Code, …), tmuse turns it on in your terminal too. Shift+Enter and Ctrl+Enter then reach the app exactly, while your prefix and bindings keep working.
- **Inline images:** sixel and iTerm2 images (`imgcat`, `chafa`, `timg`, `yazi` previews) are shown in place, with cells reserved for them, so they scroll with the output. Apps are told about sixel support only when your terminal has it. Supported in iTerm2 and WezTerm, plus foot, Konsole, Windows Terminal and xterm for sixel. Kitty's own image protocol isn't supported yet.
- Truecolor, wide characters, focus events, bracketed paste, OSC 52 clipboard (works over SSH), cursor shapes, and synchronized output.

## Project layouts

Start a whole workspace with one command: `tmuse up <name>` reads `~/.tmuse/layouts/<name>.yml`. Most tmuxinator files also work.

```yaml
# ~/.tmuse/layouts/acme.yml
root: ~/code/acme
windows:
  - name: editor
    layout: main-vertical          # even-horizontal | even-vertical | main-horizontal | main-vertical | tiled
    panes:
      - nvim .
      - cmd: npm run dev
        cwd: web
      - git status
  - logs: tail -f log/development.log
```

```bash
tmuse up acme        # starts (or attaches to) session "acme"
tmuse layouts        # list layout files
```

Inside tmuse, `save-layout <name>` (also in the palette) writes the current session out as a layout file.

## Ask Claude

Click a ✗ badge and choose **Ask Claude about this output…**. You can also select text and right-click, or run `ask-claude` from `prefix :` or the palette. The command, its exit status and its output go to Claude, and the answer streams into a popup.

tmuse uses your installed **Claude Code CLI** (`claude -p`), so your existing login is used. If `claude` isn't installed, it uses the Anthropic API (`ANTHROPIC_API_KEY` or an `ant auth login` profile) with `claude-opus-5-5`. Up to the last 2,000 lines of output are sent, and the popup says when output was cut. Set `TMUSE_ASK_CMD` to use any other command that reads a prompt on stdin.

## Key bindings

tmuse uses tmux's default table plus a few extras (shown with the default prefix `C-b`; yours may differ):

| Keys | Action |
|---|---|
| `prefix /` | command palette |
| `prefix P` | popup shell |
| `prefix F` | search all panes |
| `prefix C-s` | save session now |
| `prefix Q` | quit tmuse (with confirmation) |
| copy mode `{` `}` (vi) / `M-{` `M-}` (emacs) | previous / next prompt |

`prefix ?` shows every binding, and you can click any of them to run it.

## Options

All standard tmux options are accepted; `tmuse --check` tells you which ones have a visible effect. tmuse adds these:

| Option | Default | |
|---|---|---|
| `@shell-integration` | `on` | prompt marks for bash/zsh |
| `@command-badges` | `on` | ✓/✗ badges on prompt lines |
| `@notify` | `on` | notify when long commands finish |
| `@notify-after` | `10` | seconds before a command counts as "long" |
| `@links` | `on` | hover/Ctrl-click links |
| `@resurrect` | `on` | autosave sessions for restore |
| `@resurrect-processes` | `vi vim nvim emacs nano man less more tail top htop btop watch ssh` | programs restarted on restore |
| `@theme` | | `dracula` (also enabled by `set -g @plugin 'dracula/tmux'`) |

Files and environment variables:

- `~/.tmuse.conf` (or `~/.config/tmuse/tmuse.conf`) is the config file.

- `~/.tmuse/` holds saved sessions, layouts and server logs.
- Sockets live in `$TMPDIR/tmuse-UID` on macOS and `$XDG_RUNTIME_DIR/tmuse-UID` on Linux.
- `TMUSE_HOME` and `TMUSE_TMPDIR` override those locations.

## Troubleshooting

- **`node-pty is not built for this system`:** run `npm rebuild node-pty` in the tmuse folder. On Linux, install `build-essential python3` first.
- **"permission denied" right after installing:** re-run `npm link`, or `chmod +x $(npm root -g)/tmuse/tmuse.js`.
- **Option+arrow doesn't switch panes on macOS:** set your terminal's Option key to send Meta/Esc+ (iTerm2: *Profiles → Keys → Left Option key → Esc+*; Terminal.app: *Use Option as Meta key*).
- **The terminal's own text selection doesn't work:** tmuse owns the mouse. Hold **Option** (iTerm2) or **Fn** (Terminal.app) to use your terminal's selection, or just drag; tmuse copies to the system clipboard.
- **Logs:** each server writes to `~/.tmuse/server-<session>.log`.

## Development

```bash
npm install
npm test                       # end-to-end tests: real tmuse in a PTY, driven by keys and mouse events
npm run test:linux             # same tests in a Debian container (needs Docker)
node scripts/screenshot.js     # regenerate the README screenshots
```

How it's built:

- `tmuse.js` is the CLI and client.
- `lib/server.js` is a session server: PTYs through [node-pty](https://github.com/microsoft/node-pty), terminal emulation through [@xterm/headless](https://github.com/xtermjs/xterm.js), and its own diff-based renderer.
- The other modules in `lib/`:
  - `keys.js`: tmux key names
  - `config.js`: tmux config syntax
  - `images.js`: sixel and iTerm2 images
  - `platform.js`: macOS/Linux specifics
  - `ask.js`: Ask Claude

Not done yet: kitty image protocol, `join-pane` for whole windows, `pipe-pane`, and multiple attached clients mirroring one session (a new attach takes over from the old one).

## License

[MIT](LICENSE) © SadilKhan
